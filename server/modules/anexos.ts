// Fotos do PDV (estado geral, conexões...). O arquivo fica no banco (anexo_conteudo); veja db/20_pdv_fotos.sql.
// O aparelho reduz a foto antes de enviar (até 1600 px, JPEG) e manda também uma miniatura para a lista.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { tx, type Db } from '../db';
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

// ----- Anexos do chamado (documentos e imagens) -----
const MAX_DOCUMENTO = 10 * 1024 * 1024;
const MAX_ANEXOS_POR_CHAMADO = 20;
const MIME_ZIP: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
};
const MIME_OLE: Record<string, string> = { doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' };
const MIME_TEXTO: Record<string, string> = { txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', log: 'text/plain; charset=utf-8' };
export const EXTENSOES_ANEXO = ['jpg', 'jpeg', 'png', 'webp', 'pdf', ...Object.keys(MIME_ZIP), ...Object.keys(MIME_OLE), ...Object.keys(MIME_TEXTO)];

/**
 * Tipo do anexo pela assinatura do conteúdo, conferida com a extensão do nome (não confia no tipo que o
 * navegador informa). Só aceita imagem, PDF, documentos do Office/LibreOffice e texto simples.
 */
function tipoAnexo(b: Buffer, nome: string): string | null {
  const imagem = tipoImagem(b);
  if (imagem) return imagem;
  const ext = (nome.match(/\.([a-z0-9]{1,5})$/i)?.[1] || '').toLowerCase();
  if (b.length > 5 && b.toString('ascii', 0, 5) === '%PDF-') return ext === 'pdf' ? 'application/pdf' : null;
  if (b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return MIME_ZIP[ext] ?? null;
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return MIME_OLE[ext] ?? null;
  if (MIME_TEXTO[ext] && !b.subarray(0, 65536).includes(0)) return MIME_TEXTO[ext];
  return null;
}

const novoAnexo = z.object({
  nome: z.string().trim().min(1).max(200).transform(s => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')),
  arquivo: base64,
  miniatura: opcional(base64),
  largura: opcional(z.coerce.number().int().min(1).max(20000)),
  altura: opcional(z.coerce.number().int().min(1).max(20000)),
  phash: opcional(z.string().regex(/^[0-9a-f]{64}$/, 'Impressão digital da imagem inválida')),
});

/** Até quantos bits (de 256) de diferença duas imagens contam como "a mesma" para sugerir solução (~15%). */
export const LIMIAR_IMAGEM = 40;
/** Imagem quase toda de uma cor (tela em branco, foto escura) dá impressão digital sem informação: não compara. */
export function informativo(hex: string) {
  const bits = [...hex].reduce((n, c) => n + parseInt(c, 16).toString(2).replace(/0/g, '').length, 0);
  return bits >= 16 && bits <= 240;
}

/**
 * Chamados encerrados com imagem igual ou muito parecida (impressão digital a até LIMIAR_IMAGEM bits de diferença)
 * e a solução registrada. Só chamados que o usuário enxerga (regra de acesso por loja). Até 5, os mais parecidos.
 */
async function sugestoesPorImagem(db: Db, hashes: string[], excluir: string | null) {
  const uteis = [...new Set(hashes.map(h => h.toLowerCase()))].filter(h => /^[0-9a-f]{64}$/.test(h) && informativo(h));
  if (!uteis.length) return [];
  const lista = await db.query(
    `WITH h AS (SELECT ('x' || x)::bit(256) AS b FROM unnest($1::text[]) x),
     achados AS (
       SELECT DISTINCT ON (c.id) c.id, c.numero, c.tipo, cs.nome AS categoria_servico, c.categoria_servico_id, c.relato,
              coalesce(c.solucao, c.causa_raiz) AS solucao, c.encerrado_em, l.codigo AS loja_codigo, l.nome_fantasia AS loja,
              e.descricao AS equipamento, ac.miniatura, d.dist
         FROM anexo a JOIN chamado c ON c.id = a.entidade_id JOIN loja l ON l.id = c.loja_id
         JOIN anexo_conteudo ac ON ac.anexo_id = a.id
         LEFT JOIN categoria_servico cs ON cs.id = c.categoria_servico_id LEFT JOIN equipamento e ON e.id = c.equipamento_id
         CROSS JOIN LATERAL (SELECT min(bit_count(a.phash # h.b))::int AS dist FROM h) d
        WHERE a.entidade = 'chamado' AND a.excluido_em IS NULL AND a.phash IS NOT NULL AND bit_count(a.phash) BETWEEN 16 AND 240
          AND c.situacao = 'ENCERRADO' AND c.excluido_em IS NULL AND coalesce(c.solucao, c.causa_raiz) IS NOT NULL
          AND c.id IS DISTINCT FROM $3::uuid AND d.dist <= $2
        ORDER BY c.id, d.dist)
     SELECT * FROM achados ORDER BY dist, encerrado_em DESC LIMIT 5`, [uteis, LIMIAR_IMAGEM, excluir]);
  return lista.map((s: any) => {
    const { miniatura, dist, ...resto } = s;
    return { ...resto, semelhanca: Math.round(100 * (256 - dist) / 256),
             miniatura: miniatura ? `data:${tipoImagem(miniatura) || 'image/jpeg'};base64,${miniatura.toString('base64')}` : null };
  });
}

/** Cabeçalho Content-Disposition com o nome original (também com acentos). */
function disposicao(tipo: 'inline' | 'attachment', nome: string | null) {
  if (!nome) return tipo;
  const ascii = nome.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '_') || 'arquivo';
  return `${tipo}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nome)}`;
}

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

  // ----- Anexos do chamado -----
  r.get('/api/chamados/:id/anexos', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      if (!await db.one('SELECT id FROM chamado WHERE id = $1', [validar(z.string().uuid(), params.id)])) throw new HttpError(404, 'Chamado não encontrado');
      const lista = await db.query(
        `SELECT a.id, a.nome_arquivo AS nome, a.mime, a.tamanho, a.registrado_em, a.usuario_id, us.nome AS usuario, c.miniatura
           FROM anexo a JOIN anexo_conteudo c ON c.anexo_id = a.id JOIN usuario us ON us.id = a.usuario_id
          WHERE a.entidade = 'chamado' AND a.entidade_id = $1 AND a.excluido_em IS NULL
          ORDER BY a.registrado_em`, [params.id]);
      return lista.map((f: any) => {
        const { miniatura, usuario_id, ...resto } = f;
        return { ...resto, miniatura: miniatura ? `data:${tipoImagem(miniatura) || 'image/jpeg'};base64,${miniatura.toString('base64')}` : null,
                 pode_excluir: pode(u, 'chamado.abrir') && podeExcluir(u, usuario_id) };
      });
    });
  });

  r.post('/api/chamados/:id/anexos', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.abrir');
    const d = validar(novoAnexo, body);
    const b = Buffer.from(d.arquivo, 'base64');
    if (!b.length) throw new HttpError(400, 'Arquivo vazio');
    if (b.length > MAX_DOCUMENTO) throw new HttpError(413, `"${d.nome}" é muito grande (máx. 10 MB)`);
    const mime = tipoAnexo(b, d.nome);
    if (!mime) throw new HttpError(400, `"${d.nome}": tipo de arquivo não aceito (use imagem, PDF, Word, Excel ou texto)`);
    const mini = mime.startsWith('image/') && d.miniatura ? decodificar(d.miniatura, MAX_MINIATURA, 'Miniatura') : null;
    return tx(u.id, async db => {
      const ch = await db.one('SELECT id, numero, situacao, solicitante_id FROM chamado WHERE id = $1 FOR UPDATE', [validar(z.string().uuid(), params.id)]);
      if (!ch) throw new HttpError(404, 'Chamado não encontrado ou sem acesso');
      // chamado encerrado (ex.: serviço registrado já executado) recebe anexo de quem o abriu ou da equipe de TI
      if (['ENCERRADO', 'CANCELADO'].includes(ch.situacao) && ch.solicitante_id !== u.id && !pode(u, 'chamado.tratar')) {
        throw new HttpError(422, 'Chamado encerrado: só quem o abriu ou a equipe de TI podem anexar arquivos');
      }
      const { qtd } = await db.one(`SELECT count(*)::int AS qtd FROM anexo WHERE entidade = 'chamado' AND entidade_id = $1 AND excluido_em IS NULL`, [ch.id]);
      if (qtd >= MAX_ANEXOS_POR_CHAMADO) throw new HttpError(422, `O chamado já tem ${qtd} anexos (limite de ${MAX_ANEXOS_POR_CHAMADO})`);
      const sha = createHash('sha256').update(b).digest('hex');
      const a = await db.one(
        `INSERT INTO anexo (entidade, entidade_id, tipo, sha256, usuario_id, nome_arquivo, mime, tamanho, largura, altura, phash)
         VALUES ('chamado', $1, $2, $3, $4, $5, $6, $7, $8, $9, ('x' || $10)::bit(256)) RETURNING id, registrado_em`,
        [ch.id, mime.startsWith('image/') ? 'FOTO' : 'DOCUMENTO', sha, u.id, d.nome, mime, b.length,
         mime.startsWith('image/') ? d.largura : null, mime.startsWith('image/') ? d.altura : null, mime.startsWith('image/') ? d.phash : null]);
      await db.query('INSERT INTO anexo_conteudo (anexo_id, dados, miniatura) VALUES ($1, $2, $3)', [a.id, b, mini?.b ?? null]);
      await registrarEvento(db, { tipo: 'CHAMADO_ANEXO_INCLUIDO', entidade: 'chamado', entidadeId: ch.id, usuarioId: u.id,
                                  payload: { anexo_id: a.id, nome: d.nome, mime, tamanho: b.length, sha256: sha } });
      return { id: a.id, registrado_em: a.registrado_em };
    });
  }, 15 * 1024 * 1024);   // base64 aumenta ~33%: 10 MB de arquivo + miniatura

  // Sugestão de solução pela imagem, na abertura: o aparelho manda só as impressões digitais das imagens escolhidas.
  r.get('/api/sugestoes/imagem', async ({ usuario, query }) => {
    const u = exigir(usuario, 'chamado.abrir');
    const hashes = [...new Set((query.get('h') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))];
    if (hashes.length > 10 || hashes.some(h => !/^[0-9a-f]{64}$/.test(h))) throw new HttpError(400, 'Impressão digital da imagem inválida');
    return tx(u.id, db => sugestoesPorImagem(db, hashes, null));
  });

  // No chamado já aberto: usa as imagens anexadas a ele (para o técnico que vai atender).
  r.get('/api/chamados/:id/sugestoes-imagem', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      const c = await db.one('SELECT id FROM chamado WHERE id = $1', [validar(z.string().uuid(), params.id)]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado');
      const hs = await db.query(`SELECT DISTINCT phash::text AS b FROM anexo
                                  WHERE entidade = 'chamado' AND entidade_id = $1 AND excluido_em IS NULL AND phash IS NOT NULL LIMIT 10`, [c.id]);
      // bit(256) chega como texto de 0 e 1: converte para hexadecimal
      const hex = hs.map((x: any) => (x.b.match(/.{4}/g) as string[]).map(n => parseInt(n, 2).toString(16)).join(''));
      return sugestoesPorImagem(db, hex, c.id);
    });
  });

  // Arquivo do anexo (binário). O front busca com o token e mostra via URL de objeto.
  r.get('/api/anexos/:id/arquivo', async ({ usuario, params, res }) => {
    const u = exigir(usuario);
    const f = await tx(u.id, db => db.one(
      `SELECT a.mime, a.nome_arquivo, c.dados FROM anexo a JOIN anexo_conteudo c ON c.anexo_id = a.id
        WHERE a.id = $1 AND a.excluido_em IS NULL`, [validar(z.string().uuid(), params.id)]));
    if (!f) throw new HttpError(404, 'Arquivo não encontrado');
    const mime: string = f.mime || 'application/octet-stream';
    const abreNoNavegador = mime.startsWith('image/') || mime === 'application/pdf';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': f.dados.length, 'X-Content-Type-Options': 'nosniff',
                         'Cache-Control': 'private, max-age=86400', 'Content-Disposition': disposicao(abreNoNavegador ? 'inline' : 'attachment', f.nome_arquivo) });
    res.end(f.dados);
  });

  r.post('/api/anexos/:id/excluir', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      const a = await db.one(`SELECT id, entidade, entidade_id, usuario_id, categoria, legenda, nome_arquivo FROM anexo
                               WHERE id = $1 AND excluido_em IS NULL FOR UPDATE`, [validar(z.string().uuid(), params.id)]);
      if (!a) throw new HttpError(404, 'Arquivo não encontrado');
      const chamado = a.entidade === 'chamado';
      if (!pode(u, chamado ? 'chamado.abrir' : 'pdv.foto') || !podeExcluir(u, a.usuario_id)) {
        throw new HttpError(403, `Só quem enviou ${chamado ? 'o arquivo' : 'a foto'}, o coordenador ou o gestor de TI podem excluí-l${chamado ? 'o' : 'a'}`);
      }
      await db.query('UPDATE anexo SET excluido_em = now(), excluido_por = $2 WHERE id = $1', [a.id, u.id]);
      await registrarEvento(db, chamado
        ? { tipo: 'CHAMADO_ANEXO_EXCLUIDO', entidade: 'chamado', entidadeId: a.entidade_id, usuarioId: u.id, payload: { anexo_id: a.id, nome: a.nome_arquivo } }
        : { tipo: 'PDV_FOTO_EXCLUIDA', entidade: a.entidade, entidadeId: a.entidade_id, usuarioId: u.id, payload: { anexo_id: a.id, categoria: a.categoria, legenda: a.legenda } });
      return { ok: true };
    });
  });
}
