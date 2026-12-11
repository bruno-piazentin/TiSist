// Fotos do PDV (estado geral, conexões...). O arquivo fica no banco (anexo_conteudo); veja db/20_pdv_fotos.sql.
// O aparelho reduz a foto antes de enviar (até 1600 px, JPEG) e manda também uma miniatura para a lista.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { tx } from '../db';
import { exigir, pode } from '../auth';
import { HttpError, validar, type Router } from '../http';
import { registrarEvento } from '../evento';
import { opcional } from '../validacao';

export const CATEGORIAS_FOTO = ['ESTADO', 'CONEXOES', 'OUTRO'] as const;
const MAX_IMAGEM = 4 * 1024 * 1024;     // depois de reduzida a foto fica bem abaixo disto
const MAX_MINIATURA = 200 * 1024;
const MAX_FOTOS_POR_PDV = 60;

/** Aceita "data:image/jpeg;base64,..." ou só o base64. */
const base64 = z.string().min(20).transform(s => s.replace(/^data:[^,]*,/, ''));
const novaFoto = z.object({
  imagem: base64,
  miniatura: base64,
  categoria: z.enum(CATEGORIAS_FOTO).default('OUTRO'),
  legenda: opcional(z.string().trim().max(200)),
  largura: opcional(z.coerce.number().int().min(1).max(20000)),
  altura: opcional(z.coerce.number().int().min(1).max(20000)),
});

/** Tipo pela assinatura do arquivo (não confia no que o cliente diz). */
function tipoImagem(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function decodificar(s: string, max: number, nome: string) {
  const b = Buffer.from(s, 'base64');
  if (!b.length) throw new HttpError(400, `${nome} vazia`);
  if (b.length > max) throw new HttpError(413, `${nome} muito grande (máx. ${Math.round(max / 1024)} KB)`);
  const mime = tipoImagem(b);
  if (!mime) throw new HttpError(400, `${nome}: formato não aceito (use JPEG, PNG ou WebP)`);
  return { b, mime };
}

const podeExcluir = (u: { id: string; perfil: string }, autor: string) =>
  autor === u.id || ['ADMIN', 'GESTOR_TI', 'COORDENADOR'].includes(u.perfil);

export function rotasAnexos(r: Router) {
  r.get('/api/pdvs/:id/fotos', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      if (!await db.one('SELECT id FROM pdv WHERE id = $1', [params.id])) throw new HttpError(404, 'PDV não encontrado');
      const fotos = await db.query(
        `SELECT a.id, a.categoria, a.legenda, a.registrado_em, a.tamanho, a.largura, a.altura, a.usuario_id,
                us.nome AS usuario, c.miniatura
           FROM anexo a JOIN anexo_conteudo c ON c.anexo_id = a.id JOIN usuario us ON us.id = a.usuario_id
          WHERE a.entidade = 'pdv' AND a.entidade_id = $1 AND a.excluido_em IS NULL
          ORDER BY a.registrado_em DESC`, [params.id]);
      return fotos.map((f: any) => {
        const { miniatura, usuario_id, ...resto } = f;
        return { ...resto, miniatura: `data:${tipoImagem(miniatura) || 'image/jpeg'};base64,${miniatura.toString('base64')}`,
                 pode_excluir: podeExcluir(u, usuario_id) };
      });
    });
  });

  r.post('/api/pdvs/:id/fotos', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'pdv.foto');
    const d = validar(novaFoto, body);
    const img = decodificar(d.imagem, MAX_IMAGEM, 'Foto');
    const mini = decodificar(d.miniatura, MAX_MINIATURA, 'Miniatura');
    return tx(u.id, async db => {
      const pdv = await db.one('SELECT id, numero FROM pdv WHERE id = $1 FOR UPDATE', [params.id]);
      if (!pdv) throw new HttpError(404, 'PDV não encontrado ou sem acesso');
      const { qtd } = await db.one(`SELECT count(*)::int AS qtd FROM anexo WHERE entidade = 'pdv' AND entidade_id = $1 AND excluido_em IS NULL`, [pdv.id]);
      if (qtd >= MAX_FOTOS_POR_PDV) throw new HttpError(422, `O PDV já tem ${qtd} fotos. Exclua as antigas antes de enviar novas.`);
      const sha = createHash('sha256').update(img.b).digest('hex');
      const a = await db.one(
        `INSERT INTO anexo (entidade, entidade_id, tipo, sha256, usuario_id, categoria, legenda, mime, tamanho, largura, altura)
         VALUES ('pdv', $1, 'FOTO', $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, registrado_em`,
        [pdv.id, sha, u.id, d.categoria, d.legenda, img.mime, img.b.length, d.largura, d.altura]);
      await db.query('INSERT INTO anexo_conteudo (anexo_id, dados, miniatura) VALUES ($1, $2, $3)', [a.id, img.b, mini.b]);
      await registrarEvento(db, { tipo: 'PDV_FOTO_ANEXADA', entidade: 'pdv', entidadeId: pdv.id, usuarioId: u.id,
                                  payload: { anexo_id: a.id, categoria: d.categoria, legenda: d.legenda, tamanho: img.b.length, sha256: sha } });
      return { id: a.id, registrado_em: a.registrado_em };
    });
  }, 8 * 1024 * 1024);   // base64 aumenta ~33%: 4 MB de foto + miniatura cabem com folga

  // Arquivo da foto (binário). O front busca com o token e mostra via URL de objeto.
  r.get('/api/anexos/:id/arquivo', async ({ usuario, params, res }) => {
    const u = exigir(usuario);
    const f = await tx(u.id, db => db.one(
      `SELECT a.mime, c.dados FROM anexo a JOIN anexo_conteudo c ON c.anexo_id = a.id
        WHERE a.id = $1 AND a.excluido_em IS NULL`, [validar(z.string().uuid(), params.id)]));
    if (!f) throw new HttpError(404, 'Foto não encontrada');
    res.writeHead(200, { 'Content-Type': f.mime || 'application/octet-stream', 'Content-Length': f.dados.length,
                         'Cache-Control': 'private, max-age=86400', 'Content-Disposition': 'inline' });
    res.end(f.dados);
  });

  r.post('/api/anexos/:id/excluir', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      const a = await db.one(`SELECT id, entidade, entidade_id, usuario_id, categoria, legenda FROM anexo
                               WHERE id = $1 AND excluido_em IS NULL FOR UPDATE`, [validar(z.string().uuid(), params.id)]);
      if (!a) throw new HttpError(404, 'Foto não encontrada');
      if (!pode(u, 'pdv.foto') || !podeExcluir(u, a.usuario_id)) throw new HttpError(403, 'Só quem enviou a foto, o coordenador ou o gestor de TI podem excluí-la');
      await db.query('UPDATE anexo SET excluido_em = now(), excluido_por = $2 WHERE id = $1', [a.id, u.id]);
      await registrarEvento(db, { tipo: 'PDV_FOTO_EXCLUIDA', entidade: a.entidade, entidadeId: a.entidade_id, usuarioId: u.id,
                                  payload: { anexo_id: a.id, categoria: a.categoria, legenda: a.legenda } });
      return { ok: true };
    });
  });
}
