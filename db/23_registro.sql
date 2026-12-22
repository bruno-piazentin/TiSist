-- SisTI 1.15.0: número de registro das operações e cancelamento por registro (etapa 1).
-- Cada ação (transação) que grava algo ligado a equipamento recebe um número de registro, ex.: 2026-000123.
-- Tudo o que a ação gravou leva o mesmo registro: movimentações, chamado, custos, orçamento, baixa,
-- cadastro de equipamento e os eventos do histórico.
-- Cancelar um registro desfaz o que ele fez (etapa 1: movimentações, custos e abertura de chamado), num registro
-- novo que aponta para o cancelado. Nada é apagado.
SET search_path = sisti, public;

CREATE SEQUENCE IF NOT EXISTS seq_registro;

CREATE TABLE IF NOT EXISTS registro (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero              varchar(20) NOT NULL UNIQUE,
  usuario_id          uuid REFERENCES usuario(id),
  criado_em           timestamptz NOT NULL DEFAULT now(),
  cancela_registro_id uuid REFERENCES registro(id),   -- preenchido quando este registro é o cancelamento de outro
  motivo              text                             -- motivo do cancelamento
);
-- Um registro só pode ser cancelado uma vez
CREATE UNIQUE INDEX IF NOT EXISTS ux_registro_cancela ON registro (cancela_registro_id) WHERE cancela_registro_id IS NOT NULL;

GRANT SELECT, INSERT ON registro TO sisti_app;
GRANT UPDATE (cancela_registro_id, motivo) ON registro TO sisti_app;
GRANT USAGE, SELECT ON SEQUENCE seq_registro TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN
    GRANT SELECT ON registro TO sisti_leitura;
  END IF;
END $$;

-- Registro da transação atual: cria na primeira gravação e reaproveita até o fim da transação
CREATE OR REPLACE FUNCTION fn_registro_atual() RETURNS uuid AS $$
DECLARE v text := nullif(current_setting('sisti.registro_id', true), '');
BEGIN
  IF v IS NULL THEN
    INSERT INTO registro (numero, usuario_id)
    VALUES (to_char(now(), 'YYYY') || '-' || lpad(nextval('seq_registro')::text, 6, '0'), fn_usuario_sessao())
    RETURNING id::text INTO v;
    PERFORM set_config('sisti.registro_id', v, true);
  END IF;
  RETURN v::uuid;
END $$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION fn_registro_atual() TO sisti_app;

-- Coluna "registro" nas tabelas de operação (as linhas antigas ficam sem registro)
ALTER TABLE movimentacao      ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE chamado           ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE custo_lancamento  ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE orcamento         ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE solicitacao_baixa ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE equipamento       ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
ALTER TABLE evento            ADD COLUMN IF NOT EXISTS registro_id uuid REFERENCES registro(id);
CREATE INDEX IF NOT EXISTS ix_mov_registro    ON movimentacao (registro_id);
CREATE INDEX IF NOT EXISTS ix_cham_registro   ON chamado (registro_id);
CREATE INDEX IF NOT EXISTS ix_custo_registro  ON custo_lancamento (registro_id);
CREATE INDEX IF NOT EXISTS ix_evento_registro ON evento (registro_id);

-- Preenche o registro na inclusão. Nos eventos, só nos ligados a equipamento (login, parâmetros etc. não são operações)
CREATE OR REPLACE FUNCTION fn_atribui_registro() RETURNS trigger AS $$
BEGIN
  IF NEW.registro_id IS NOT NULL THEN RETURN NEW; END IF;
  -- (o teste do evento fica separado: nas outras tabelas não existe a coluna equipamento_id)
  IF TG_TABLE_NAME = 'evento' THEN
    IF NEW.equipamento_id IS NOT NULL THEN NEW.registro_id := fn_registro_atual(); END IF;
  ELSE
    NEW.registro_id := fn_registro_atual();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['movimentacao','chamado','custo_lancamento','orcamento','solicitacao_baixa','equipamento','evento'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS tg_registro ON %I', t);
    EXECUTE format('CREATE TRIGGER tg_registro BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION fn_atribui_registro()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- Cancelar um registro (etapa 1): desfaz movimentações (da mais nova para a mais antiga), estorna custos e
-- cancela o chamado aberto por ele. Tudo ou nada.
-- p_simular: faz tudo sem criar número de registro novo (a aplicação desfaz em seguida), para mostrar a prévia.
-- Quem pode cancelar (Gestor de TI e Coordenador) é controlado pela aplicação.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_cancelar_registro(p_registro uuid, p_usuario uuid, p_motivo text, p_simular boolean DEFAULT false)
RETURNS jsonb AS $$
DECLARE
  r registro%ROWTYPE; novo uuid; texto text; nao_suportados text;
  m record; c custo_lancamento%ROWTYPE; ch chamado%ROWTYPE;
  n_mov int := 0; n_custo int := 0; n_cham int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM usuario WHERE id = p_usuario AND ativo) THEN
    RAISE EXCEPTION 'Usuário inativo não executa ações';
  END IF;
  IF coalesce(trim(p_motivo), '') = '' THEN RAISE EXCEPTION 'Informe o motivo do cancelamento'; END IF;

  SELECT * INTO r FROM registro WHERE id = p_registro FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registro inexistente'; END IF;
  IF r.cancela_registro_id IS NOT NULL THEN
    RAISE EXCEPTION 'O registro % é um cancelamento e não pode ser cancelado', r.numero;
  END IF;
  IF EXISTS (SELECT 1 FROM registro WHERE cancela_registro_id = p_registro) THEN
    RAISE EXCEPTION 'O registro % já foi cancelado', r.numero;
  END IF;

  -- Ações que a etapa 1 ainda não desfaz
  SELECT string_agg(DISTINCT CASE
           WHEN tipo LIKE 'ORCAMENTO%' THEN 'orçamento'
           WHEN tipo IN ('CUSTO_ESTORNADO','ESTORNO_MOTIVO') THEN 'estorno de custo'
           WHEN tipo = 'MOVIMENTACAO_CANCELADA' THEN 'cancelamento de movimentação'
           WHEN tipo IN ('CHAMADO_ENCERRADO','CHAMADO_CANCELADO') THEN 'encerramento ou cancelamento de chamado'
           WHEN tipo = 'CHAMADO_EM_ORCAMENTO' THEN 'orçamento do chamado'
           WHEN tipo = 'DIAGNOSTICO_REGISTRADO' THEN 'diagnóstico do chamado'
           WHEN tipo = 'EQUIPAMENTO_CADASTRADO' THEN 'cadastro de equipamento'
           WHEN tipo = 'CADASTRO_ALTERADO' THEN 'alteração de cadastro'
           WHEN tipo IN ('BAIXA_SOLICITADA','BAIXA_REJEITADA') THEN 'baixa ou descarte'
           ELSE lower(replace(tipo, '_', ' ')) END, ', ')
    INTO nao_suportados
    FROM evento
   WHERE registro_id = p_registro
     AND tipo NOT IN ('STATUS_ALTERADO','CHAMADO_ABERTO','CUSTO_LANCADO','CHAMADO_EM_REPARO','CHAMADO_EM_RETORNO');
  IF EXISTS (SELECT 1 FROM movimentacao WHERE registro_id = p_registro AND status_novo IN ('BAIXADO','DESCARTADO')) THEN
    nao_suportados := concat_ws(', ', nao_suportados, 'baixa ou descarte');
  END IF;
  IF nao_suportados IS NOT NULL THEN
    RAISE EXCEPTION 'O registro % tem ações que ainda não podem ser canceladas por registro: %', r.numero, nao_suportados;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM movimentacao WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM custo_lancamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM chamado WHERE registro_id = p_registro) THEN
    RAISE EXCEPTION 'O registro % não tem movimentação, custo ou chamado para cancelar', r.numero;
  END IF;

  -- Registro do cancelamento: tudo o que for gravado agora fica nele
  IF p_simular THEN
    PERFORM set_config('sisti.registro_id', p_registro::text, true);
  ELSE
    novo := fn_registro_atual();
    UPDATE registro SET cancela_registro_id = p_registro, motivo = trim(p_motivo) WHERE id = novo;
  END IF;
  texto := format('Cancelamento do registro %s: %s', r.numero, trim(p_motivo));

  -- 1. Chamados abertos por este registro: não podem ter atividade de outros registros
  FOR ch IN SELECT * FROM chamado WHERE registro_id = p_registro LOOP
    IF ch.situacao IN ('ENCERRADO','CANCELADO') THEN
      RAISE EXCEPTION 'O chamado nº % já foi %', ch.numero, lower(ch.situacao);
    END IF;
    IF EXISTS (SELECT 1 FROM orcamento o WHERE o.chamado_id = ch.id) THEN
      RAISE EXCEPTION 'O chamado nº % já tem orçamento: cancele o orçamento antes', ch.numero;
    END IF;
    IF EXISTS (SELECT 1 FROM movimentacao mv WHERE mv.chamado_id = ch.id AND mv.registro_id IS DISTINCT FROM p_registro
                 AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento mc WHERE mc.movimentacao_id = mv.id)) THEN
      RAISE EXCEPTION 'O chamado nº % tem movimentações de outros registros: cancele-as antes', ch.numero;
    END IF;
    IF EXISTS (SELECT 1 FROM custo_lancamento cl WHERE cl.chamado_id = ch.id AND cl.registro_id IS DISTINCT FROM p_registro
                 AND cl.estorno_de IS NULL AND NOT EXISTS (SELECT 1 FROM custo_lancamento x WHERE x.estorno_de = cl.id)) THEN
      RAISE EXCEPTION 'O chamado nº % tem custos de outros registros: estorne-os antes', ch.numero;
    END IF;
  END LOOP;

  -- 2. Movimentações: da mais nova para a mais antiga (cada uma precisa ser a última do equipamento)
  FOR m IN SELECT mv.id FROM movimentacao mv
            WHERE mv.registro_id = p_registro
              AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento mc WHERE mc.movimentacao_id = mv.id)
            ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LOOP
    PERFORM fn_cancelar_movimentacao(m.id, p_usuario, texto);
    n_mov := n_mov + 1;
  END LOOP;

  -- 3. Custos: estorno (no mês corrente, se o mês do custo já foi fechado)
  FOR c IN SELECT * FROM custo_lancamento WHERE registro_id = p_registro AND estorno_de IS NULL LOOP
    IF EXISTS (SELECT 1 FROM custo_lancamento x WHERE x.estorno_de = c.id) THEN
      RAISE EXCEPTION 'Um custo deste registro já foi estornado';
    END IF;
    INSERT INTO custo_lancamento (equipamento_id, loja_id, departamento_id, chamado_id, orcamento_id, fornecedor_id, tipo, valor,
                                  competencia, nfe_chave, estorno_de, usuario_id)
    VALUES (c.equipamento_id, c.loja_id, c.departamento_id, c.chamado_id, c.orcamento_id, c.fornecedor_id, c.tipo, -c.valor,
            CASE WHEN EXISTS (SELECT 1 FROM fechamento_mensal WHERE competencia = c.competencia)
                 THEN date_trunc('month', now())::date ELSE c.competencia END,
            c.nfe_chave, c.id, p_usuario);
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES ('ESTORNO_MOTIVO', 'custo', c.id, c.equipamento_id, jsonb_build_object('motivo', texto, 'estorno_de', c.id), p_usuario, now());
    n_custo := n_custo + 1;
  END LOOP;

  -- 4. Chamados: cancelados (as movimentações acima já devolveram o equipamento)
  FOR ch IN SELECT * FROM chamado WHERE registro_id = p_registro LOOP
    UPDATE chamado SET situacao = 'CANCELADO', encerrado_em = now(), causa_raiz = texto WHERE id = ch.id;
    n_cham := n_cham + 1;
  END LOOP;

  RETURN jsonb_build_object('registro_cancelado', r.numero,
                            'registro', (SELECT numero FROM registro WHERE id = novo),
                            'movimentacoes', n_mov, 'custos', n_custo, 'chamados', n_cham);
END $$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION fn_cancelar_registro(uuid, uuid, text, boolean) TO sisti_app;
