// Relatório de despesas por período: manutenção lançada, manutenção aprovada sem custo lançado e compra de equipamentos.
import { z } from 'zod';
import { tx } from '../db';
import { exigir } from '../auth';
import { validar, type Router } from '../http';
import { opcional, uuid } from '../validacao';

const LIMITE = 5000;

const filtrosSchema = z.object({
  de: z.string().date('Data inicial inválida'),
  ate: z.string().date('Data final inválida'),
  loja: opcional(uuid),
  fornecedor: opcional(uuid),
  departamento: opcional(uuid),
  origem: opcional(z.enum(['MANUTENCAO', 'ORCADO', 'COMPRA'])),
  tipo: opcional(z.enum(['PECA', 'MAO_DE_OBRA', 'FRETE', 'DESLOCAMENTO', 'OUTROS', 'EQUIPAMENTO'])),
  ordem: z.enum(['data', 'valor']).default('data'),
  dir: z.enum(['asc', 'desc']).default('desc'),
}).refine(f => f.de <= f.ate, 'A data inicial deve ser anterior à final');

/*
 * Origens (cada linha tem: data = quando aconteceu; competencia = mês contábil):
 *  MANUTENCAO: custo_lancamento (peça, mão de obra, frete, deslocamento, outros; estornos negativos).
 *              Filtra pela competência (o lançamento é mensal): entra o mês inteiro que toca o período.
 *  ORCADO:     itens de orçamento APROVADO ainda sem custo lançado (mesma regra do dashboard), pela data da aprovação.
 *  COMPRA:     equipamento com valor de aquisição, pela data de aquisição.
 */
const SQL = `
  WITH d AS (
    SELECT 'MANUTENCAO' AS origem, c.tipo::text AS tipo, c.registrado_em::date AS data, c.competencia, c.valor,
           c.loja_id, c.departamento_id, c.fornecedor_id, c.equipamento_id, c.chamado_id,
           c.nfe_chave AS documento, CASE WHEN c.estorno_de IS NOT NULL THEN 'Estorno' END AS descricao
      FROM custo_lancamento c
     WHERE c.competencia BETWEEN date_trunc('month', $1::date) AND $2::date
    UNION ALL
    SELECT 'ORCADO', i.tipo::text, o.decidido_em::date, date_trunc('month', o.decidido_em)::date, i.valor_total,
           o.loja_id, e.departamento_id, o.fornecedor_id, o.equipamento_id, o.chamado_id,
           'Orçamento ' || o.numero || ' v' || o.versao, i.descricao
      FROM orcamento o JOIN orcamento_item i ON i.orcamento_id = o.id JOIN equipamento e ON e.id = o.equipamento_id
     WHERE o.status = 'APROVADO' AND o.decidido_em::date BETWEEN $1::date AND $2::date
       AND NOT EXISTS (SELECT 1 FROM custo_lancamento c WHERE c.orcamento_id = o.id)
    UNION ALL
    SELECT 'COMPRA', 'EQUIPAMENTO', e.data_aquisicao, date_trunc('month', e.data_aquisicao)::date, e.valor_aquisicao,
           e.loja_id, e.departamento_id, e.fornecedor_compra_id, e.id, NULL::uuid,
           e.nota_fiscal, NULL
      FROM equipamento e
     WHERE e.valor_aquisicao > 0 AND e.status <> 'CANCELADO' AND e.data_aquisicao BETWEEN $1::date AND $2::date
  )
  SELECT d.*, l.codigo AS loja_codigo, l.nome_fantasia AS loja, dp.nome AS departamento, f.razao_social AS fornecedor,
         eq.descricao AS equipamento, eq.numero_serie, ch.numero AS chamado_numero
    FROM d JOIN loja l ON l.id = d.loja_id
    LEFT JOIN departamento dp ON dp.id = d.departamento_id LEFT JOIN fornecedor f ON f.id = d.fornecedor_id
    LEFT JOIN equipamento eq ON eq.id = d.equipamento_id LEFT JOIN chamado ch ON ch.id = d.chamado_id`;

export function rotasDespesas(r: Router) {
  r.get('/api/despesas', async ({ usuario, query }) => {
    const u = exigir(usuario);
    const f = validar(filtrosSchema, Object.fromEntries([...query.entries()].filter(([, v]) => v !== '')));
    const p: unknown[] = [f.de, f.ate];
    const cond: string[] = [];
    const add = (sql: string, v: unknown) => { p.push(v); cond.push(sql.replace('?', '$' + p.length)); };
    if (f.loja) add('d.loja_id = ?', f.loja);
    if (f.fornecedor) add('d.fornecedor_id = ?', f.fornecedor);
    if (f.departamento) add('d.departamento_id = ?', f.departamento);
    if (f.origem) add('d.origem = ?', f.origem);
    if (f.tipo) add('d.tipo = ?', f.tipo);
    // ordem e direção vêm de enum validado (nunca texto livre)
    const ordem = f.ordem === 'valor' ? `d.valor ${f.dir}, d.data DESC` : `d.data ${f.dir}, d.valor DESC`;
    const linhas = await tx(u.id, db => db.query(
      `${SQL} ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY ${ordem} LIMIT ${LIMITE + 1}`, p));
    return { linhas: linhas.slice(0, LIMITE), limite_atingido: linhas.length > LIMITE };
  });
}
