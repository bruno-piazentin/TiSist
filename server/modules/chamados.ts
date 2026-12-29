// Chamados (ordens de manutenção): abertura com garantia/reincidência, tratamento e encerramento.
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { tx, type Db } from '../db';
import { exigir, pode, PERFIS_REDE, type Usuario } from '../auth';
import { enviarCsv, HttpError, validar, type Router } from '../http';
import { movimentar } from './equipamentos';
import { opcional, uuid } from '../validacao';
import { registrarEvento } from '../evento';


export const abrirChamadoSchema = z.object({
  id: uuid,                                     // UUID gerado no aparelho
  equipamento_id: opcional(uuid),             // obrigatório, menos no chamado de serviço
  tipo: z.enum(['CORRETIVA', 'PREVENTIVA', 'INSTALACAO', 'TROCA', 'SERVICO']).default('CORRETIVA'),
  // Chamado de serviço (configuração de impressora, relatório, usuário...): loja e categoria do serviço
  loja_id: opcional(uuid),
  categoria_servico_id: opcional(uuid),
  executado: z.boolean().default(false),      // serviço já feito: o chamado é registrado encerrado
  solucao: opcional(z.string().trim().max(4000)),
  tempo_gasto_min: opcional(z.coerce.number().int().min(1, 'Tempo gasto: informe ao menos 1 minuto').max(14400, 'Tempo gasto: no máximo 10 dias')),   // serviço: esforço do técnico, em minutos
  prioridade: z.enum(['BAIXA', 'MEDIA', 'ALTA', 'CRITICA']).default('MEDIA'),
  categoria_falha_relatada_id: opcional(uuid),
  relato: z.string().min(5, 'Descreva o problema'),
  resolvido_remoto: z.boolean().default(false), // diagnóstico remoto resolveu: equipamento segue Ativo
  aberto_em: z.string().datetime({ offset: true }).optional(),
  // Onde será atendido: no local, no Laboratório de TI (só registro), manutenção externa (fornecedor) ou trânsito
  local_atendimento: z.enum(['LOCAL', 'LAB_TI', 'EXTERNA', 'TRANSITO']).nullish(),
  // Opcional: já envia o equipamento em trânsito (sai do local atual para o destinatário) na mesma operação
  transito: z.object({
    destino_tipo: z.enum(['LOJA', 'CD', 'FORNECEDOR']),
    loja_destino_id: opcional(uuid),
    fornecedor_destino_id: opcional(uuid),
    documento: z.string().trim().min(1, 'Informe a nota de remessa ou romaneio'),
    motivo: opcional(z.string()),
  }).nullish(),
});
export type AbrirChamado = z.infer<typeof abrirChamadoSchema>;

/** Abre chamado (idempotente pelo id). Usado pela tela e pela sincronização offline. */
export async function abrirChamado(db: Db, u: Usuario, d: AbrirChamado) {
  // Conferido aqui (e não só na rota) porque a sincronização offline também chama esta função
  if (!pode(u, 'chamado.abrir')) throw new HttpError(403, 'Seu perfil não permite abrir chamado');
  const existente = await db.one('SELECT id, numero FROM chamado WHERE id = $1', [d.id]);
  if (existente) return { ...existente, duplicado: true };
  if (d.tipo === 'SERVICO') return abrirServico(db, u, d);
  if (!d.equipamento_id) throw new HttpError(400, 'Escolha o equipamento do chamado');
  const e = await db.one(`SELECT e.id, e.status, e.loja_id, l.critica, p.modelo, g.codigo AS grupo
                            FROM equipamento e JOIN loja l ON l.id = e.loja_id
                            JOIN produto p ON p.id = e.produto_id JOIN grupo_produto g ON g.id = e.grupo_id
                           WHERE e.id = $1`, [d.equipamento_id]);
  if (!e) throw new HttpError(404, 'Equipamento não encontrado ou sem acesso');
  if (['BAIXADO', 'DESCARTADO', 'CANCELADO'].includes(e.status)) throw new HttpError(422, 'Não é possível abrir chamado para equipamento baixado, descartado ou com cadastro cancelado');
  if (d.tipo === 'CORRETIVA') {
    const aberto = await db.one(`SELECT numero FROM chamado WHERE equipamento_id = $1 AND tipo = 'CORRETIVA'
                                   AND situacao NOT IN ('ENCERRADO','CANCELADO')`, [e.id]);
    if (aberto) throw new HttpError(409, `Já existe chamado corretivo aberto para este equipamento (nº ${aberto.numero})`);
  }

  // Equipamento que para operação (PDV, balança, impressora de caixa) em loja crítica sem reserva: prioridade crítica
  let prioridade = d.prioridade;
  if (d.tipo === 'CORRETIVA' && e.critica && ['AUT', 'BAL', 'IMP'].includes(e.grupo)) {
    const reserva = await db.one(`SELECT 1 FROM equipamento WHERE status = 'EM_RESERVA' AND local_loja_id = $1
                                    AND produto_id = (SELECT produto_id FROM equipamento WHERE id = $2) LIMIT 1`, [e.loja_id, e.id]);
    if (!reserva) prioridade = 'CRITICA';
  }
  // Local de atendimento: manutenção externa vai a fornecedor; trânsito exige destinatário; remoto não sai do lugar
  let local = d.resolvido_remoto ? 'LOCAL' : d.local_atendimento ?? (d.transito ? 'TRANSITO' : null);
  if (local === 'EXTERNA' && d.transito?.destino_tipo !== 'FORNECEDOR') {
    throw new HttpError(400, 'Manutenção externa: escolha o fornecedor que vai receber o equipamento');
  }
  if (local === 'TRANSITO' && !d.transito) throw new HttpError(400, 'Envio em trânsito: informe o destinatário');
  if ((local === 'LOCAL' || local === 'LAB_TI') && d.transito) local = 'TRANSITO';
  const fornecedorExterno = local === 'EXTERNA' ? d.transito!.fornecedor_destino_id ?? null : null;
  const aberto = d.aberto_em ?? new Date().toISOString();
  const ch = await db.one(
    `INSERT INTO chamado (id, tipo, prioridade, equipamento_id, loja_id, categoria_falha_relatada_id, relato, solicitante_id, aberto_em,
                          situacao, encerrado_em, local_atendimento, fornecedor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10 THEN 'ENCERRADO' ELSE 'ABERTO' END, CASE WHEN $10 THEN $9::timestamptz END, $11, $12)
     RETURNING id, numero, em_garantia, reincidente, prioridade`,
    [d.id, d.tipo, prioridade, e.id, e.loja_id, d.categoria_falha_relatada_id, d.relato, u.id, aberto, d.resolvido_remoto, local, fornecedorExterno]);

  // Reincidência calculada pela categoria relatada na abertura (a confirmada vem no encerramento)
  if (d.categoria_falha_relatada_id && !ch.reincidente) {
    const r = await db.one(
      `SELECT count(*) + 1 >= (SELECT valor FROM parametro WHERE chave = 'reincidencia_equip_qtd') AS reinc
         FROM chamado WHERE equipamento_id = $1 AND id <> $2 AND situacao <> 'CANCELADO'
          AND coalesce(categoria_falha_id, categoria_falha_relatada_id) = $3
          AND aberto_em >= $4::timestamptz - make_interval(days => (SELECT valor::int FROM parametro WHERE chave = 'reincidencia_equip_dias'))`,
      [e.id, ch.id, d.categoria_falha_relatada_id, aberto]);
    if (r.reinc) { await db.query('UPDATE chamado SET reincidente = true WHERE id = $1', [ch.id]); ch.reincidente = true; }
  }
  // Corretiva com equipamento ativo: Ativo -> Aguardando orçamento
  if (d.tipo === 'CORRETIVA' && !d.resolvido_remoto && e.status === 'ATIVO') {
    await movimentar(db, u, e.id, {
      id: randomUUID(), status_novo: 'AGUARDANDO_ORCAMENTO', motivo: `Chamado ${ch.numero}: ${d.relato.slice(0, 120)}`,
      chamado_id: ch.id, confirmou_receb: false, ocorrido_em: aberto,
      destino_tipo: null, loja_destino_id: null, fornecedor_destino_id: null, documento: null, orcamento_id: null, teste_ok: null,
    });
  }
  // Movimentação junto com a abertura: status atual -> Trânsito para o destinatário (a matriz de transições valida)
  if (d.transito) {
    if (d.resolvido_remoto) throw new HttpError(422, 'Chamado resolvido no diagnóstico remoto não envia o equipamento em trânsito');
    const t = d.transito;
    await movimentar(db, u, e.id, {
      id: randomUUID(), status_novo: 'TRANSITO', motivo: t.motivo || `Chamado ${ch.numero}: envio para diagnóstico`,
      chamado_id: ch.id, confirmou_receb: false, ocorrido_em: new Date(Date.parse(aberto) + 1000).toISOString(),
      destino_tipo: t.destino_tipo, loja_destino_id: t.destino_tipo === 'FORNECEDOR' ? null : t.loja_destino_id,
      fornecedor_destino_id: t.destino_tipo === 'FORNECEDOR' ? t.fornecedor_destino_id : null,
      documento: t.documento, orcamento_id: null, teste_ok: null,
    });
  }
  // Histórico recente para a tela alertar
  const historico = await db.query(
    `SELECT c.numero, c.aberto_em, c.situacao, cf.nome AS categoria FROM chamado c
       LEFT JOIN categoria_falha cf ON cf.id = coalesce(c.categoria_falha_id, c.categoria_falha_relatada_id)
      WHERE c.equipamento_id = $1 AND c.id <> $2 AND c.aberto_em >= now() - interval '180 days' ORDER BY c.aberto_em DESC LIMIT 5`, [e.id, ch.id]);
  const modelo = await db.one(`SELECT taxa_pct, sinalizar_lote FROM vw_reincidencia_modelo
                                WHERE produto_id = (SELECT produto_id FROM equipamento WHERE id = $1) AND categoria_falha_id = $2`,
                              [e.id, d.categoria_falha_relatada_id]);
  return { ...ch, historico_recente: historico, modelo_em_alerta: modelo?.sinalizar_lote ?? false,
           aviso_garantia: ch.em_garantia ? 'Equipamento em garantia: acione o fabricante antes de orçar com fornecedor local.' : null };
}

/**
 * Chamado de serviço: não movimenta equipamento. A loja vem do equipamento, se houver um, ou da abertura.
 * "Já executado" registra o chamado encerrado, com o que foi feito, e só a equipe de TI pode usar.
 */
async function abrirServico(db: Db, u: Usuario, d: AbrirChamado) {
  if (!d.categoria_servico_id) throw new HttpError(400, 'Escolha a categoria do serviço');
  if (d.transito || d.resolvido_remoto) throw new HttpError(400, 'Chamado de serviço não movimenta equipamento');
  let loja = d.loja_id;
  if (d.equipamento_id) {
    const e = await db.one('SELECT id, status, loja_id FROM equipamento WHERE id = $1', [d.equipamento_id]);
    if (!e) throw new HttpError(404, 'Equipamento não encontrado ou sem acesso');
    if (['BAIXADO', 'DESCARTADO', 'CANCELADO'].includes(e.status)) throw new HttpError(422, 'Não é possível abrir chamado para equipamento baixado, descartado ou com cadastro cancelado');
    loja = e.loja_id;
  }
  if (!loja) throw new HttpError(400, 'Escolha a loja do chamado');
  const aberto = d.aberto_em ?? new Date().toISOString();
  if (Date.parse(aberto) > Date.now() + 5 * 60_000) throw new HttpError(422, 'A data do serviço não pode ser no futuro');
  if (d.executado) {
    if (!pode(u, 'chamado.tratar')) throw new HttpError(403, 'Só a equipe de TI registra serviço já executado');
    if (!d.solucao || d.solucao.length < 3) throw new HttpError(400, 'Descreva o que foi feito');
  }
  return db.one(
    `INSERT INTO chamado (id, tipo, prioridade, equipamento_id, loja_id, categoria_servico_id, relato, solicitante_id, aberto_em,
                          situacao, encerrado_em, solucao, tecnico_id, tempo_gasto_min)
     VALUES ($1, 'SERVICO', $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9 THEN 'ENCERRADO' ELSE 'ABERTO' END,
             CASE WHEN $9 THEN $8::timestamptz END, $10, CASE WHEN $9 THEN $7::uuid END, CASE WHEN $9 THEN $11::int END)
     RETURNING id, numero, prioridade, situacao, em_garantia, reincidente`,
    [d.id, d.prioridade, d.equipamento_id, loja, d.categoria_servico_id, d.relato, u.id, aberto, d.executado, d.solucao, d.tempo_gasto_min]);
}

const SELECT_CHAMADO = `
  SELECT c.*, e.descricao AS equipamento, cs.nome AS categoria_servico, (SELECT rg.numero FROM registro rg WHERE rg.id = c.registro_id) AS registro, (SELECT ux.nome FROM usuario ux WHERE ux.id = c.excluido_por) AS excluido_por_nome, e.numero_serie, e.status AS status_equipamento, p.modelo,
         l.codigo AS loja_codigo, l.nome_fantasia AS loja, f.razao_social AS fornecedor,
         cr.nome AS categoria_relatada, cf.nome AS categoria_confirmada, us.nome AS solicitante, tc.nome AS tecnico,
         extract(day FROM now() - coalesce((SELECT max(ocorrido_em) FROM movimentacao mv WHERE mv.chamado_id = c.id), c.aberto_em))::int AS dias_sem_movimento
    FROM chamado c LEFT JOIN equipamento e ON e.id = c.equipamento_id LEFT JOIN produto p ON p.id = e.produto_id
    LEFT JOIN categoria_servico cs ON cs.id = c.categoria_servico_id
    JOIN loja l ON l.id = c.loja_id LEFT JOIN fornecedor f ON f.id = c.fornecedor_id
    LEFT JOIN categoria_falha cr ON cr.id = c.categoria_falha_relatada_id LEFT JOIN categoria_falha cf ON cf.id = c.categoria_falha_id
    JOIN usuario us ON us.id = c.solicitante_id LEFT JOIN usuario tc ON tc.id = c.tecnico_id`;

export function rotasChamados(r: Router) {
  r.get('/api/chamados', async (ctx) => {
    const u = exigir(ctx.usuario);
    const q = ctx.query;
    const f: string[] = []; const p: unknown[] = [];
    const add = (cond: string, v: unknown) => { p.push(v); f.push(cond.replace('?', '$' + p.length)); };
    const sit = q.get('situacao') || 'abertos';
    // chamado de serviço excluído só aparece no filtro "Excluídos"
    if (sit === 'EXCLUIDO') f.push('c.excluido_em IS NOT NULL'); else f.push('c.excluido_em IS NULL');
    if (sit === 'abertos') f.push(`c.situacao NOT IN ('ENCERRADO','CANCELADO')`);
    else if (sit !== 'todos' && sit !== 'EXCLUIDO') add('c.situacao = ?', sit);
    if (q.get('loja')) add('c.loja_id = ?', q.get('loja'));
    if (q.get('equipamento')) add('c.equipamento_id = ?', q.get('equipamento'));
    if (q.get('prioridade')) add('c.prioridade = ?::prioridade', q.get('prioridade'));
    if (q.get('tipo') === 'SERVICO') f.push(`c.tipo = 'SERVICO'`);
    else if (q.get('tipo') === 'EQUIPAMENTO') f.push(`c.tipo <> 'SERVICO'`);
    if (/^[0-9a-f-]{36}$/i.test(q.get('categoria_servico') || '')) add('c.categoria_servico_id = ?', q.get('categoria_servico'));
    const at = q.get('atendente');
    if (at === 'eu') add('c.tecnico_id = ?', u.id);
    else if (at === 'sem') f.push('c.tecnico_id IS NULL');
    else if (at && /^[0-9a-f-]{36}$/i.test(at)) add('c.tecnico_id = ?', at);
    if (q.get('q')) add(`(e.descricao ILIKE ? OR e.numero_serie ILIKE $${p.length + 1} OR c.relato ILIKE $${p.length + 1} OR cs.nome ILIKE $${p.length + 1} OR c.solucao ILIKE $${p.length + 1} OR c.numero::text = $${p.length + 2})`, `%${q.get('q')}%`);
    if (q.get('q')) p.push(q.get('q'));
    const linhas = await tx(u.id, db => db.query(
      `${SELECT_CHAMADO} ${f.length ? 'WHERE ' + f.join(' AND ') : ''}
       ORDER BY CASE c.prioridade WHEN 'CRITICA' THEN 0 WHEN 'ALTA' THEN 1 WHEN 'MEDIA' THEN 2 ELSE 3 END, c.aberto_em DESC LIMIT 500`, p));
    if (q.get('format') === 'csv') { enviarCsv(ctx.res, 'chamados', linhas); return undefined; }
    return linhas;
  });

  r.get('/api/chamados/:id', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      const c = await db.one(`${SELECT_CHAMADO} WHERE c.id = $1`, [params.id]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado');
      const [orcamentos, movimentacoes, custos] = await Promise.all([
        db.query(`SELECT o.*, f.razao_social AS fornecedor, s.nome AS solicitante, a.nome AS aprovador
                    FROM orcamento o JOIN fornecedor f ON f.id = o.fornecedor_id JOIN usuario s ON s.id = o.solicitante_id
                    LEFT JOIN usuario a ON a.id = o.aprovador_id WHERE o.chamado_id = $1 ORDER BY o.numero, o.versao`, [params.id]),
        db.query(`SELECT m.*, us.nome AS usuario FROM movimentacao m JOIN usuario us ON us.id = m.usuario_id
                   WHERE m.chamado_id = $1 OR (m.equipamento_id = $2 AND m.ocorrido_em >= $3) ORDER BY m.ocorrido_em`,
                 [params.id, c.equipamento_id, c.aberto_em]),
        db.query('SELECT * FROM custo_lancamento WHERE chamado_id = $1 ORDER BY registrado_em', [params.id]),
      ]);
      return { ...c, orcamentos, movimentacoes, custos };
    });
  });

  r.post('/api/chamados', async ({ usuario, body }) => {
    const u = exigir(usuario, 'chamado.abrir');
    const d = validar(abrirChamadoSchema, body);
    return tx(u.id, db => abrirChamado(db, u, d));
  });

  r.put('/api/chamados/:id', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.tratar');
    const d = validar(z.object({
      diagnostico: opcional(z.string()), causa_raiz: opcional(z.string()), categoria_falha_id: opcional(uuid),
      fornecedor_id: opcional(uuid), tecnico_id: opcional(uuid), prioridade: z.enum(['BAIXA', 'MEDIA', 'ALTA', 'CRITICA']).optional(),
    }).partial(), body) as Record<string, unknown>;
    const cols = Object.keys(d);
    if (!cols.length) return { id: params.id };
    return tx(u.id, async db => {
      if (d.fornecedor_id) {
        const f = await db.one('SELECT homologado FROM fornecedor WHERE id = $1', [d.fornecedor_id]);
        if (!f?.homologado) throw new HttpError(422, 'Somente fornecedores homologados recebem ordens de serviço');
      }
      const r2 = await db.query(`UPDATE chamado SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}
                                  WHERE id = $1 AND situacao NOT IN ('ENCERRADO','CANCELADO') RETURNING id`, [params.id, ...cols.map(c => d[c])]);
      if (!r2.length) throw new HttpError(422, 'Chamado inexistente ou já encerrado');
      return { id: params.id };
    });
  });

  // Editar chamado de serviço: loja, categoria, prioridade, o que foi pedido e, se encerrado, o que foi feito.
  // A data só muda no serviço registrado já executado (abertura = encerramento).
  r.put('/api/chamados/:id/servico', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.abrir');
    const d = validar(z.object({
      loja_id: uuid, categoria_servico_id: uuid, prioridade: z.enum(['BAIXA', 'MEDIA', 'ALTA', 'CRITICA']),
      relato: z.string().trim().min(5, 'Descreva o que foi pedido').max(4000),
      solucao: opcional(z.string().trim().max(4000)), aberto_em: opcional(z.string().datetime({ offset: true })),
      tempo_gasto_min: opcional(z.coerce.number().int().min(1, 'Tempo gasto: informe ao menos 1 minuto').max(14400, 'Tempo gasto: no máximo 10 dias')),
    }), body);
    return tx(u.id, async db => {
      const c = await db.one(`SELECT id, tipo, situacao, solicitante_id, equipamento_id, loja_id, categoria_servico_id, prioridade, relato, solucao,
                                     aberto_em, encerrado_em, excluido_em, tempo_gasto_min FROM chamado WHERE id = $1 FOR UPDATE`, [params.id]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado ou sem acesso');
      if (c.tipo !== 'SERVICO') throw new HttpError(422, 'Só o chamado de serviço é editado por aqui');
      if (c.excluido_em || c.situacao === 'CANCELADO') throw new HttpError(422, 'Chamado cancelado ou excluído não pode ser editado');
      if (!pode(u, 'chamado.tratar') && !(c.solicitante_id === u.id && c.situacao === 'ABERTO')) {
        throw new HttpError(403, 'Só a equipe de TI edita o chamado; quem abriu edita enquanto ele estiver aberto');
      }
      const encerrado = c.situacao === 'ENCERRADO';
      if (encerrado && (!d.solucao || d.solucao.length < 3)) throw new HttpError(400, 'Descreva o que foi feito');
      const loja = c.equipamento_id ? c.loja_id : d.loja_id;   // com equipamento, a loja é a do equipamento
      let aberto = c.aberto_em as Date, fim = c.encerrado_em as Date | null;
      if (d.aberto_em && Date.parse(d.aberto_em) !== new Date(c.aberto_em).getTime()) {
        if (!(encerrado && fim && fim.getTime() === aberto.getTime())) throw new HttpError(422, 'A data só pode ser alterada no serviço registrado já executado');
        if (Date.parse(d.aberto_em) > Date.now() + 5 * 60_000) throw new HttpError(422, 'A data do serviço não pode ser no futuro');
        aberto = new Date(d.aberto_em); fim = aberto;
      }
      const novo: Record<string, unknown> = { loja_id: loja, categoria_servico_id: d.categoria_servico_id, prioridade: d.prioridade, relato: d.relato,
                                              solucao: encerrado ? d.solucao : c.solucao, aberto_em: aberto.toISOString(), encerrado_em: fim ? fim.toISOString() : null,
                                              tempo_gasto_min: encerrado ? (d.tempo_gasto_min ?? null) : c.tempo_gasto_min };
      const atual: Record<string, unknown> = { loja_id: c.loja_id, categoria_servico_id: c.categoria_servico_id, prioridade: c.prioridade, relato: c.relato,
                                               solucao: c.solucao, aberto_em: new Date(c.aberto_em).toISOString(), encerrado_em: c.encerrado_em ? new Date(c.encerrado_em).toISOString() : null,
                                               tempo_gasto_min: c.tempo_gasto_min };
      const mudou = Object.keys(novo).filter(k => novo[k] !== atual[k]);
      if (!mudou.length) return { id: c.id, alterado: false };
      await db.query(`UPDATE chamado SET loja_id = $2, categoria_servico_id = $3, prioridade = $4, relato = $5, solucao = $6, aberto_em = $7, encerrado_em = $8, tempo_gasto_min = $9 WHERE id = $1`,
                     [c.id, novo.loja_id, novo.categoria_servico_id, novo.prioridade, novo.relato, novo.solucao, novo.aberto_em, novo.encerrado_em, novo.tempo_gasto_min]);
      await registrarEvento(db, { tipo: 'CHAMADO_EDITADO', entidade: 'chamado', entidadeId: c.id, usuarioId: u.id,
                                  payload: { anterior: Object.fromEntries(mudou.map(k => [k, atual[k]])), novo: Object.fromEntries(mudou.map(k => [k, novo[k]])) } });
      return { id: c.id, alterado: true };
    });
  });

  // Excluir chamado de serviço (gestor de TI, coordenador e administrador). Não apaga: fica Cancelado e
  // marcado como excluído, fora das listas e contagens, com quem excluiu, quando e o motivo.
  r.post('/api/chamados/:id/excluir', async ({ usuario, params, body }) => {
    const u = exigir(usuario);
    if (!['ADMIN', 'GESTOR_TI', 'COORDENADOR'].includes(u.perfil)) throw new HttpError(403, 'Só o gestor de TI, o coordenador ou o administrador excluem chamado');
    const d = validar(z.object({ motivo: z.string().trim().min(5, 'Informe o motivo (mínimo de 5 caracteres)').max(500) }), body);
    return tx(u.id, async db => {
      const c = await db.one('SELECT id, numero, tipo, situacao, excluido_em FROM chamado WHERE id = $1 FOR UPDATE', [params.id]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado ou sem acesso');
      if (c.tipo !== 'SERVICO') throw new HttpError(422, 'Só chamado de serviço pode ser excluído; o de equipamento é cancelado');
      if (c.excluido_em) throw new HttpError(422, 'Chamado já excluído');
      const custo = await db.one(`SELECT count(*)::int AS n FROM custo_lancamento cl WHERE cl.chamado_id = $1 AND cl.estorno_de IS NULL
                                      AND NOT EXISTS (SELECT 1 FROM custo_lancamento x WHERE x.estorno_de = cl.id)`, [c.id]);
      if (custo.n) throw new HttpError(422, 'O chamado tem custo lançado: estorne o custo antes de excluir');
      await db.query(`UPDATE chamado SET situacao = 'CANCELADO', encerrado_em = coalesce(encerrado_em, now()),
                        excluido_em = now(), excluido_por = $2, motivo_exclusao = $3 WHERE id = $1`, [c.id, u.id, d.motivo]);
      await registrarEvento(db, { tipo: 'CHAMADO_EXCLUIDO', entidade: 'chamado', entidadeId: c.id, usuarioId: u.id,
                                  payload: { numero: c.numero, situacao_anterior: c.situacao, motivo: d.motivo } });
      return { ok: true };
    });
  });

  // Atendentes possíveis do chamado: equipe de TI ativa (técnico, coordenador, gestor) com acesso à loja dele
  const PERFIS_ATENDENTE = ['TECNICO', 'COORDENADOR', 'GESTOR_TI'];
  const atendentesDa = (db: Db, lojaId: string) => db.query(
    `SELECT u.id, u.nome, pf.codigo AS perfil FROM usuario u JOIN perfil pf ON pf.id = u.perfil_id
      WHERE u.ativo AND pf.codigo = ANY($1::text[])
        AND (pf.codigo = ANY($2::text[]) OR EXISTS (SELECT 1 FROM usuario_loja ul WHERE ul.usuario_id = u.id AND ul.loja_id = $3))
      ORDER BY u.nome`, [PERFIS_ATENDENTE, PERFIS_REDE, lojaId]);

  r.get('/api/chamados/:id/atendentes', async ({ usuario, params }) => {
    const u = exigir(usuario, 'chamado.tratar');
    return tx(u.id, async db => {
      const c = await db.one('SELECT id, loja_id FROM chamado WHERE id = $1', [params.id]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado');
      return atendentesDa(db, c.loja_id);
    });
  });

  // Transferir o chamado para outro atendente (ou atribuir, se ainda não tem). Fica no histórico do chamado.
  r.post('/api/chamados/:id/transferir', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.tratar');
    const d = validar(z.object({ tecnico_id: uuid, motivo: opcional(z.string().trim().max(300)) }), body);
    return tx(u.id, async db => {
      const c = await db.one(`SELECT c.id, c.numero, c.loja_id, c.tecnico_id, c.situacao, c.excluido_em, t.nome AS tecnico
                                FROM chamado c LEFT JOIN usuario t ON t.id = c.tecnico_id WHERE c.id = $1 FOR UPDATE OF c`, [params.id]);
      if (!c) throw new HttpError(404, 'Chamado não encontrado ou sem acesso');
      if (c.excluido_em || ['ENCERRADO', 'CANCELADO'].includes(c.situacao)) throw new HttpError(422, 'Chamado encerrado, cancelado ou excluído não é transferido');
      if (c.tecnico_id === d.tecnico_id) throw new HttpError(422, 'O chamado já está com este atendente');
      const destino = (await atendentesDa(db, c.loja_id)).find((x: any) => x.id === d.tecnico_id);
      if (!destino) throw new HttpError(422, 'Atendente inválido: escolha alguém da equipe de TI, ativo e com acesso à loja do chamado');
      await db.query('UPDATE chamado SET tecnico_id = $2 WHERE id = $1', [c.id, d.tecnico_id]);
      await registrarEvento(db, { tipo: 'CHAMADO_TRANSFERIDO', entidade: 'chamado', entidadeId: c.id, usuarioId: u.id,
                                  payload: { numero: c.numero, de: c.tecnico_id ? { id: c.tecnico_id, nome: c.tecnico } : null,
                                             para: { id: destino.id, nome: destino.nome }, motivo: d.motivo ?? null } });
      return { ok: true, tecnico: destino.nome };
    });
  });

  // Histórico de atendentes do chamado (transferências)
  r.get('/api/chamados/:id/transferencias', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      if (!await db.one('SELECT id FROM chamado WHERE id = $1', [params.id])) throw new HttpError(404, 'Chamado não encontrado');
      return db.query(`SELECT ev.ocorrido_em, ev.payload, us.nome AS usuario FROM evento ev LEFT JOIN usuario us ON us.id = ev.usuario_id
                        WHERE ev.entidade = 'chamado' AND ev.entidade_id = $1 AND ev.tipo = 'CHAMADO_TRANSFERIDO' ORDER BY ev.ocorrido_em`, [params.id]);
    });
  });

  r.post('/api/chamados/:id/encerrar', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.tratar');
    return tx(u.id, async db => {
      const c = await db.one(`SELECT c.id, c.tipo, e.status FROM chamado c LEFT JOIN equipamento e ON e.id = c.equipamento_id
                               WHERE c.id = $1 AND c.situacao NOT IN ('ENCERRADO','CANCELADO')`, [params.id]);
      if (!c) throw new HttpError(404, 'Chamado inexistente ou já encerrado');
      if (c.tipo === 'SERVICO') {
        // Serviço: registra o que foi feito; não depende do status do equipamento (o serviço não o movimenta)
        const s = validar(z.object({ solucao: z.string().trim().min(3, 'Descreva o que foi feito').max(4000), categoria_servico_id: opcional(uuid),
                                     tempo_gasto_min: opcional(z.coerce.number().int().min(1, 'Tempo gasto: informe ao menos 1 minuto').max(14400, 'Tempo gasto: no máximo 10 dias')) }), body);
        await db.query(`UPDATE chamado SET situacao = 'ENCERRADO', encerrado_em = now(), solucao = $2,
                          categoria_servico_id = coalesce($3, categoria_servico_id), tecnico_id = coalesce(tecnico_id, $4),
                          tempo_gasto_min = $5 WHERE id = $1`,
                       [params.id, s.solucao, s.categoria_servico_id, u.id, s.tempo_gasto_min]);
        return { ok: true };
      }
      const d = validar(z.object({ categoria_falha_id: uuid, causa_raiz: z.string().min(3), diagnostico: opcional(z.string()) }), body);
      if (!['ATIVO', 'EM_RESERVA', 'EM_ESTOQUE'].includes(c.status)) {
        throw new HttpError(422, 'Encerre somente após o retorno do equipamento: movimente para Ativo ou Em reserva, com o teste registrado');
      }
      await db.query(`UPDATE chamado SET situacao = 'ENCERRADO', encerrado_em = now(), categoria_falha_id = $2, causa_raiz = $3,
                        diagnostico = coalesce($4, diagnostico) WHERE id = $1`, [params.id, d.categoria_falha_id, d.causa_raiz, d.diagnostico]);
      return { ok: true };
    });
  });

  r.post('/api/chamados/:id/cancelar', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'chamado.tratar');
    return tx(u.id, async db => {
      const c = await db.one(`SELECT c.id, c.tipo, c.equipamento_id, e.status FROM chamado c LEFT JOIN equipamento e ON e.id = c.equipamento_id
                               WHERE c.id = $1 AND c.situacao NOT IN ('ENCERRADO','CANCELADO')`, [params.id]);
      if (!c) throw new HttpError(404, 'Chamado inexistente ou já encerrado');
      if (c.tipo === 'SERVICO') {
        const s = validar(z.object({ motivo: z.string().trim().min(5, 'Informe o motivo (mínimo de 5 caracteres)') }), body);
        await db.query(`UPDATE chamado SET situacao = 'CANCELADO', encerrado_em = now(), causa_raiz = $2 WHERE id = $1`, [c.id, s.motivo]);
        return { ok: true };
      }
      const d = validar(z.object({ motivo: z.string().min(5), teste_ok: z.literal(true, { errorMap: () => ({ message: 'Confirme que o equipamento foi testado e funciona' }) }) }), body);
      if (c.status === 'AGUARDANDO_ORCAMENTO') {
        await movimentar(db, u, c.equipamento_id, { id: randomUUID(), status_novo: 'ATIVO', motivo: `Chamado cancelado: ${d.motivo}`,
          chamado_id: c.id, teste_ok: true, confirmou_receb: false, destino_tipo: null, loja_destino_id: null,
          fornecedor_destino_id: null, documento: null, orcamento_id: null });
      } else if (c.status !== 'ATIVO') {
        throw new HttpError(422, 'Só é possível cancelar antes da aprovação do orçamento');
      }
      await db.query(`UPDATE chamado SET situacao = 'CANCELADO', encerrado_em = now(), causa_raiz = $2 WHERE id = $1`, [c.id, d.motivo]);
      return { ok: true };
    });
  });
}
