// Agenda: agendamentos de visitas técnicas, preventivas, instalações, coletas/entregas e reuniões.
import { z } from 'zod';
import { tx } from '../db';
import { exigir } from '../auth';
import { HttpError, validar, type Router } from '../http';
import { registrarEvento } from '../evento';
import { dia, hora, opcional, uuid, vazioNulo } from '../validacao';


const schema = z.object({
  titulo: z.string().trim().min(3, 'Informe o título'),
  tipo: z.enum(['VISITA_TECNICA', 'PREVENTIVA', 'INSTALACAO', 'COLETA_ENTREGA', 'REUNIAO', 'OUTRO']),
  data: dia,
  hora_inicio: z.preprocess(vazioNulo, hora.nullish()).transform(v => v ?? null),
  hora_fim: z.preprocess(vazioNulo, hora.nullish()).transform(v => v ?? null),
  loja_id: z.preprocess(vazioNulo, opcional(uuid)),
  fornecedor_id: z.preprocess(vazioNulo, opcional(uuid)),
  responsavel_id: z.preprocess(vazioNulo, opcional(uuid)),
  chamado_numero: z.preprocess(vazioNulo, z.coerce.number().int().positive().nullish()).transform(v => v ?? null),
  descricao: z.preprocess(vazioNulo, opcional(z.string().trim())),
  situacao: z.enum(['AGENDADO', 'CONCLUIDO', 'CANCELADO']).default('AGENDADO'),
}).refine(d => !d.hora_inicio || !d.hora_fim || d.hora_fim > d.hora_inicio, { message: 'Hora final deve ser depois da inicial', path: ['hora_fim'] });

const SELECT = `
  SELECT a.id, a.titulo, a.tipo, to_char(a.data, 'YYYY-MM-DD') AS data,
         to_char(a.hora_inicio, 'HH24:MI') AS hora_inicio, to_char(a.hora_fim, 'HH24:MI') AS hora_fim,
         a.loja_id, l.codigo AS loja_codigo, l.nome_fantasia AS loja_nome,
         a.fornecedor_id, f.razao_social AS fornecedor,
         a.chamado_id, c.numero AS chamado_numero,
         a.responsavel_id, r.nome AS responsavel, a.descricao, a.situacao,
         cr.nome AS criado_por, a.criado_em
    FROM agendamento a
    LEFT JOIN loja l ON l.id = a.loja_id
    LEFT JOIN fornecedor f ON f.id = a.fornecedor_id
    LEFT JOIN chamado c ON c.id = a.chamado_id
    LEFT JOIN usuario r ON r.id = a.responsavel_id
    JOIN usuario cr ON cr.id = a.criado_por`;

/** Expressão SQL em minúsculas e sem acentos (o banco não tem a extensão unaccent). */
const semAcento = (expr: string) =>
  `translate(lower(${expr}), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')`;

/** Palavras da pesquisa, sem acentos; descarta as curtas ("de", "a") quando há outras. */
export function palavrasBusca(q: string): string[] {
  const todas = q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
  const uteis = todas.filter(p => p.length >= 3 || /^\d+$/.test(p));
  return [...new Set(uteis.length ? uteis : todas)].slice(0, 8);
}

/** Converte o nº do chamado (visível ao usuário pelo RLS) em id. */
async function chamadoId(db: any, numero: number | null) {
  if (!numero) return null;
  const c = await db.one('SELECT id FROM chamado WHERE numero = $1', [numero]);
  if (!c) throw new HttpError(422, `Chamado nº ${numero} não encontrado`);
  return c.id;
}

export function rotasAgenda(r: Router) {
  // Agendamentos de um período (o calendário pede o mês exibido)
  r.get('/api/agenda', async ({ usuario, query }) => {
    const u = exigir(usuario);
    const { de, ate } = validar(z.object({ de: dia, ate: dia }), Object.fromEntries(query));
    return tx(u.id, db => db.query(`${SELECT} WHERE a.data BETWEEN $1 AND $2
      ORDER BY a.data, a.hora_inicio NULLS FIRST, a.titulo`, [de, ate]));
  });

  // Pesquisa por texto em toda a agenda (ex.: "troca de versão"): cada palavra precisa aparecer no título,
  // na descrição, na loja, no responsável, no fornecedor ou no nº do chamado. Ignora acentos e maiúsculas.
  r.get('/api/agenda/buscar', async ({ usuario, query }) => {
    const u = exigir(usuario);
    const { q } = validar(z.object({ q: z.string().trim().min(2, 'Digite ao menos 2 letras').max(100) }), Object.fromEntries(query));
    const palavras = palavrasBusca(q);
    const texto = semAcento(`concat_ws(' ', a.titulo, a.descricao, l.codigo, l.nome_fantasia, r.nome, f.razao_social, c.numero::text)`);
    const cond = palavras.map((_, i) => `${texto} LIKE $${i + 1}`).join(' AND ');
    return tx(u.id, db => db.query(`${SELECT} WHERE ${cond}
      ORDER BY a.data DESC, a.hora_inicio NULLS FIRST, a.titulo LIMIT 2000`,
      palavras.map(p => '%' + p.replace(/[\\%_]/g, m => '\\' + m) + '%')));
  });

  // Pessoas que podem ser responsáveis por um agendamento (equipe de TI ativa)
  r.get('/api/agenda/responsaveis', async ({ usuario }) => {
    const u = exigir(usuario);
    return tx(u.id, db => db.query(`SELECT u.id, u.nome FROM usuario u JOIN perfil p ON p.id = u.perfil_id
      WHERE u.ativo AND p.codigo IN ('GESTOR_TI','COORDENADOR','TECNICO') ORDER BY u.nome`));
  });

  // Agenda do dia (alerta da barra do topo): tudo de hoje + o que ficou sem confirmar nos últimos 30 dias.
  // A data vem do aparelho (fuso local do usuário).
  r.get('/api/agenda/dia', async ({ usuario, query }) => {
    const u = exigir(usuario);
    const { data } = validar(z.object({ data: dia }), Object.fromEntries(query));
    return tx(u.id, db => db.query(`${SELECT}
      WHERE a.data = $1 OR (a.situacao = 'AGENDADO' AND a.data < $1 AND a.data >= $1::date - 30)
      ORDER BY a.data, a.hora_inicio NULLS FIRST, a.titulo`, [data]));
  });

  // Confirma (CONCLUIDO), marca como não realizado (CANCELADO) ou reabre (AGENDADO) sem editar o restante.
  r.post('/api/agenda/:id/situacao', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'agenda.gerir');
    const { situacao } = validar(z.object({ situacao: z.enum(['AGENDADO', 'CONCLUIDO', 'CANCELADO']) }), body);
    return tx(u.id, async db => {
      const antes = await db.one('SELECT situacao FROM agendamento WHERE id = $1', [validar(uuid, params.id)]);
      if (!antes) throw new HttpError(404, 'Agendamento não encontrado');
      if (antes.situacao === situacao) return { id: params.id, situacao };
      await db.query('UPDATE agendamento SET situacao = $2 WHERE id = $1', [params.id, situacao]);
      await registrarEvento(db, { tipo: 'AGENDAMENTO_ALTERADO', entidade: 'agendamento', entidadeId: params.id,
                                  payload: { anterior: { situacao: antes.situacao }, novo: { situacao } }, usuarioId: u.id });
      return { id: params.id, situacao };
    });
  });

  // Importação de atividades (arquivo texto lido no navegador). Não inclui a que já tem agendamento
  // na mesma data e com o mesmo horário (início e fim), exceto os cancelados.
  r.post('/api/agenda/importar', async ({ usuario, body }) => {
    const u = exigir(usuario, 'agenda.gerir');
    const { itens } = validar(z.object({ itens: z.array(schema).min(1, 'Nenhuma atividade para importar').max(200, 'No máximo 200 atividades por arquivo') }), body);
    return tx(u.id, async db => {
      const criados: { indice: number; id: string }[] = [];
      const ignorados: { indice: number; motivo: string }[] = [];
      for (const [indice, item] of itens.entries()) {
        const { chamado_numero, ...d } = item;
        const existente = await db.one(
          `SELECT titulo FROM agendamento WHERE data = $1 AND hora_inicio IS NOT DISTINCT FROM $2::time
              AND hora_fim IS NOT DISTINCT FROM $3::time AND situacao <> 'CANCELADO' LIMIT 1`,
          [d.data, d.hora_inicio, d.hora_fim]);
        if (existente) { ignorados.push({ indice, motivo: `Já existe na agenda: ${existente.titulo}` }); continue; }
        const chamado_id = await chamadoId(db, chamado_numero);
        const row = await db.one(
          `INSERT INTO agendamento (titulo, tipo, data, hora_inicio, hora_fim, loja_id, fornecedor_id, chamado_id, responsavel_id, descricao, situacao, criado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [d.titulo, d.tipo, d.data, d.hora_inicio, d.hora_fim, d.loja_id, d.fornecedor_id, chamado_id, d.responsavel_id, d.descricao, d.situacao, u.id]);
        await registrarEvento(db, { tipo: 'AGENDAMENTO_CRIADO', entidade: 'agendamento', entidadeId: row.id,
                                    payload: { ...d, chamado_id, origem: 'importacao' }, usuarioId: u.id });
        criados.push({ indice, id: row.id });
      }
      return { criados, ignorados };
    });
  });

  r.post('/api/agenda', async ({ usuario, body }) => {
    const u = exigir(usuario, 'agenda.gerir');
    const { chamado_numero, ...d } = validar(schema, body);
    return tx(u.id, async db => {
      const chamado_id = await chamadoId(db, chamado_numero);
      const row = await db.one(
        `INSERT INTO agendamento (titulo, tipo, data, hora_inicio, hora_fim, loja_id, fornecedor_id, chamado_id, responsavel_id, descricao, situacao, criado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [d.titulo, d.tipo, d.data, d.hora_inicio, d.hora_fim, d.loja_id, d.fornecedor_id, chamado_id, d.responsavel_id, d.descricao, d.situacao, u.id]);
      await registrarEvento(db, { tipo: 'AGENDAMENTO_CRIADO', entidade: 'agendamento', entidadeId: row.id, payload: { ...d, chamado_id }, usuarioId: u.id });
      return row;
    });
  });

  r.put('/api/agenda/:id', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'agenda.gerir');
    const { chamado_numero, ...d } = validar(schema, body);
    return tx(u.id, async db => {
      const antes = await db.one('SELECT * FROM agendamento WHERE id = $1', [params.id]);
      if (!antes) throw new HttpError(404, 'Agendamento não encontrado');
      const chamado_id = await chamadoId(db, chamado_numero);
      await db.query(
        `UPDATE agendamento SET titulo=$2, tipo=$3, data=$4, hora_inicio=$5, hora_fim=$6, loja_id=$7, fornecedor_id=$8,
                chamado_id=$9, responsavel_id=$10, descricao=$11, situacao=$12 WHERE id = $1`,
        [params.id, d.titulo, d.tipo, d.data, d.hora_inicio, d.hora_fim, d.loja_id, d.fornecedor_id, chamado_id, d.responsavel_id, d.descricao, d.situacao]);
      await registrarEvento(db, { tipo: 'AGENDAMENTO_ALTERADO', entidade: 'agendamento', entidadeId: params.id,
                                  payload: { anterior: antes, novo: { ...d, chamado_id } }, usuarioId: u.id });
      return { id: params.id };
    });
  });
}
