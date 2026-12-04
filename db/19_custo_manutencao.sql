-- SisTI 1.5.5: custo de manutenção para o dashboard.
-- Soma o realizado (custo_lancamento) com os orçamentos APROVADOS que ainda não têm custo lançado
-- (valor orçado, competência = mês da aprovação). Quando o custo real é lançado no chamado ele fica
-- ligado ao orçamento e o valor orçado sai da soma, sem contar duas vezes.
-- security_invoker: respeita a restrição por loja de quem consulta (como as demais visões).
SET search_path = sisti, public;

CREATE OR REPLACE VIEW vw_custo_manutencao WITH (security_invoker = true) AS
SELECT c.loja_id, c.equipamento_id, c.departamento_id, c.chamado_id, c.valor, c.competencia, false AS previsto
  FROM custo_lancamento c
UNION ALL
SELECT o.loja_id, o.equipamento_id, e.departamento_id, o.chamado_id, o.valor_total,
       date_trunc('month', coalesce(o.decidido_em, now()))::date, true
  FROM orcamento o JOIN equipamento e ON e.id = o.equipamento_id
 WHERE o.status = 'APROVADO'
   AND NOT EXISTS (SELECT 1 FROM custo_lancamento c WHERE c.orcamento_id = o.id);

GRANT SELECT ON vw_custo_manutencao TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN GRANT SELECT ON vw_custo_manutencao TO sisti_leitura; END IF;
END $$;
