-- SisTI 1.16.0: cancelamento por registro, etapa 2 — orçamento e baixa/descarte.
-- Cada alteração em orçamento, solicitação de baixa e chamado guarda como a linha estava antes (registro_alteracao).
-- Cancelar o registro devolve os campos que ele mudou. Também passa a valer a regra de ordem geral: se uma ação
-- posterior (de outro registro) mexeu no mesmo equipamento, ela precisa ser cancelada antes.
SET search_path = sisti, public;

-- Orçamento registrado por engano fica "Cancelado"; solicitação de baixa, "CANCELADA"
ALTER TYPE status_orcamento ADD VALUE IF NOT EXISTS 'CANCELADO';

DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'sisti.solicitacao_baixa'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%PENDENTE%' LOOP
    EXECUTE format('ALTER TABLE sisti.solicitacao_baixa DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE solicitacao_baixa ADD CONSTRAINT solicitacao_baixa_situacao_check
  CHECK (situacao IN ('PENDENTE','APROVADA','REJEITADA','CANCELADA'));

-- ---------------------------------------------------------------------
-- Como a linha estava antes de cada alteração (somente inclusão)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS registro_alteracao (
  id          bigserial PRIMARY KEY,
  registro_id uuid NOT NULL REFERENCES registro(id),
  tabela      varchar(40) NOT NULL,
  linha_id    uuid NOT NULL,
  antes       jsonb NOT NULL,
  depois      jsonb NOT NULL,
  criado_em   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ix_alteracao_registro ON registro_alteracao (registro_id);
CREATE INDEX IF NOT EXISTS ix_alteracao_linha    ON registro_alteracao (tabela, linha_id);
GRANT SELECT, INSERT ON registro_alteracao TO sisti_app;
GRANT USAGE, SELECT ON SEQUENCE registro_alteracao_id_seq TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN
    GRANT SELECT ON registro_alteracao TO sisti_leitura;
  END IF;
END $$;
DROP TRIGGER IF EXISTS tg_alteracao_imutavel ON registro_alteracao;
CREATE TRIGGER tg_alteracao_imutavel BEFORE UPDATE OR DELETE ON registro_alteracao
  FOR EACH ROW EXECUTE FUNCTION fn_bloqueia_alteracao();

-- Orçamento e baixa: toda alteração é uma operação (ganha registro). Chamado: só dentro de uma operação que já
-- tem registro (editar dados do chamado não vira registro por si só).
CREATE OR REPLACE FUNCTION fn_registra_alteracao() RETURNS trigger AS $$
BEGIN
  IF to_jsonb(OLD) = to_jsonb(NEW) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'chamado' AND nullif(current_setting('sisti.registro_id', true), '') IS NULL THEN RETURN NULL; END IF;
  INSERT INTO registro_alteracao (registro_id, tabela, linha_id, antes, depois)
  VALUES (fn_registro_atual(), TG_TABLE_NAME, NEW.id, to_jsonb(OLD), to_jsonb(NEW));
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['orcamento','solicitacao_baixa','chamado'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS tg_registra_alteracao ON %I', t);
    EXECUTE format('CREATE TRIGGER tg_registra_alteracao AFTER UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fn_registra_alteracao()', t);
  END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS ix_orc_registro   ON orcamento (registro_id);
CREATE INDEX IF NOT EXISTS ix_baixa_registro ON solicitacao_baixa (registro_id);

-- ---------------------------------------------------------------------
-- Orçamento decidido não muda, exceto: virar SUBSTITUIDO (nova versão) ou o cancelamento de um registro
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_orcamento_imutavel() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Orçamento não pode ser excluído';
  END IF;
  IF current_setting('sisti.desfazendo_registro', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('APROVADO','REPROVADO','SUBSTITUIDO','CANCELADO') THEN
    IF NOT (OLD.status = 'APROVADO' AND NEW.status = 'SUBSTITUIDO'
            AND (to_jsonb(NEW) - 'status' - 'valor_total') = (to_jsonb(OLD) - 'status' - 'valor_total')) THEN
      RAISE EXCEPTION 'Orçamento % v% já decidido: gere nova versão', OLD.numero, OLD.versao;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------
-- Linha do tempo: o que o cancelamento devolve aparece como "restaurado" (e não como aprovação ou abertura nova)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_evento_chamado() RETURNS trigger AS $$
DECLARE v_tipo text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES ('CHAMADO_ABERTO','chamado', NEW.id, NEW.equipamento_id,
            jsonb_build_object('numero',NEW.numero,'tipo',NEW.tipo,'prioridade',NEW.prioridade,'relato',NEW.relato,
                               'em_garantia',NEW.em_garantia,'reincidente',NEW.reincidente,
                               'categoria_falha_id',coalesce(NEW.categoria_falha_id,NEW.categoria_falha_relatada_id)),
            NEW.solicitante_id, NEW.aberto_em);
  ELSE
    IF NEW.situacao IS DISTINCT FROM OLD.situacao THEN
      v_tipo := CASE
        WHEN NEW.situacao = 'CANCELADO' THEN 'CHAMADO_CANCELADO'
        WHEN NEW.situacao = 'ABERTO' OR current_setting('sisti.desfazendo_registro', true) = 'on' THEN 'CHAMADO_RESTAURADO'
        ELSE 'CHAMADO_' || NEW.situacao END;
      INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
      VALUES (v_tipo, 'chamado', NEW.id, NEW.equipamento_id,
              jsonb_build_object('numero',NEW.numero,'situacao_anterior',OLD.situacao,'situacao_nova',NEW.situacao,
                                 'diagnostico',NEW.diagnostico,'causa_raiz',NEW.causa_raiz,
                                 'categoria_falha_id',NEW.categoria_falha_id),
              fn_usuario_sessao(), CASE WHEN NEW.situacao IN ('ENCERRADO','CANCELADO') THEN coalesce(NEW.encerrado_em, now()) ELSE now() END);
    ELSIF NEW.diagnostico IS DISTINCT FROM OLD.diagnostico THEN
      INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
      VALUES ('DIAGNOSTICO_REGISTRADO','chamado', NEW.id, NEW.equipamento_id,
              jsonb_build_object('numero',NEW.numero,'diagnostico',NEW.diagnostico,'causa_raiz',NEW.causa_raiz),
              fn_usuario_sessao(), now());
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION fn_evento_orcamento() RETURNS trigger AS $$
DECLARE v_tipo text; v_desfazendo boolean := current_setting('sisti.desfazendo_registro', true) = 'on';
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_tipo := CASE
      WHEN TG_OP = 'INSERT' THEN 'ORCAMENTO_REGISTRADO'
      WHEN NEW.status = 'CANCELADO' THEN 'ORCAMENTO_CANCELADO'
      WHEN v_desfazendo THEN 'ORCAMENTO_RESTAURADO'
      ELSE 'ORCAMENTO_' || NEW.status END;
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES (v_tipo, 'orcamento', NEW.id, NEW.equipamento_id,
            jsonb_build_object('numero',NEW.numero,'versao',NEW.versao,'status',NEW.status,
                               'status_anterior', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
                               'valor_total',NEW.valor_total,'fornecedor_id',NEW.fornecedor_id,
                               'aprovador_id',NEW.aprovador_id,'justificativa',NEW.justificativa_decisao),
            coalesce(fn_usuario_sessao(), NEW.solicitante_id),
            CASE WHEN TG_OP = 'INSERT' THEN least(now(), coalesce(NEW.decidido_em - interval '1 day', now()))
                 WHEN v_desfazendo THEN now()
                 ELSE coalesce(NEW.decidido_em, now()) END);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------
-- Cancelar movimentação: a baixa/descarte só é desfeita pelo cancelamento do registro da aprovação;
-- orçamento cancelado não conta como "o chamado tem orçamento".
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_cancelar_movimentacao(p_mov uuid, p_usuario uuid, p_motivo text) RETURNS jsonb AS $$
DECLARE
  x movimentacao%ROWTYPE; e equipamento%ROWTYPE; ultima uuid; lc record; ch chamado%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM usuario WHERE id = p_usuario AND ativo) THEN
    RAISE EXCEPTION 'Usuário inativo não executa ações';
  END IF;
  IF coalesce(trim(p_motivo), '') = '' THEN RAISE EXCEPTION 'Informe o motivo do cancelamento'; END IF;

  SELECT * INTO x FROM movimentacao WHERE id = p_mov;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movimentação inexistente'; END IF;
  SELECT * INTO e FROM equipamento WHERE id = x.equipamento_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Equipamento inexistente'; END IF;

  IF EXISTS (SELECT 1 FROM movimentacao_cancelamento WHERE movimentacao_id = p_mov) THEN
    RAISE EXCEPTION 'Esta movimentação já foi cancelada';
  END IF;
  IF (x.status_novo IN ('BAIXADO','DESCARTADO') OR e.status IN ('BAIXADO','DESCARTADO'))
     AND current_setting('sisti.desfazendo_registro', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Baixa e descarte só são desfeitos cancelando o registro da aprovação (tela Registros)';
  END IF;
  SELECT mv.id INTO ultima FROM movimentacao mv
   WHERE mv.equipamento_id = e.id
     AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento c WHERE c.movimentacao_id = mv.id)
   ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LIMIT 1;
  IF ultima IS DISTINCT FROM p_mov THEN
    RAISE EXCEPTION 'Só a última movimentação do equipamento pode ser cancelada';
  END IF;
  IF e.status <> x.status_novo THEN
    RAISE EXCEPTION 'O status do equipamento não corresponde a esta movimentação';
  END IF;

  IF x.chamado_id IS NOT NULL THEN
    SELECT * INTO ch FROM chamado WHERE id = x.chamado_id;
    IF ch.situacao IN ('ENCERRADO','CANCELADO') THEN
      RAISE EXCEPTION 'O chamado nº % já foi %: a movimentação não pode ser cancelada', ch.numero, lower(ch.situacao);
    END IF;
  END IF;

  lc := fn_local_antes_movimentacao(p_mov);

  PERFORM set_config('sisti.via_movimentacao', 'on', true);
  UPDATE equipamento SET status = x.status_anterior,
         local_tipo = lc.local_tipo, local_loja_id = lc.local_loja_id, local_fornecedor_id = lc.local_fornecedor_id,
         loja_id = x.loja_origem_id
   WHERE id = e.id;
  PERFORM set_config('sisti.via_movimentacao', 'off', true);

  INSERT INTO movimentacao_cancelamento (movimentacao_id, equipamento_id, motivo, usuario_id, status_restaurado,
         local_tipo, local_loja_id, local_fornecedor_id, loja_id)
  VALUES (p_mov, e.id, trim(p_motivo), p_usuario, x.status_anterior,
         lc.local_tipo, lc.local_loja_id, lc.local_fornecedor_id, x.loja_origem_id);

  -- Chamado: desfaz só as datas gravadas por esta movimentação (mesmo horário, com 5 s de folga)
  IF x.chamado_id IS NOT NULL THEN
    UPDATE chamado SET
      enviado_em             = CASE WHEN fn_mesmo_horario(enviado_em, x.ocorrido_em) THEN NULL ELSE enviado_em END,
      recebido_fornecedor_em = CASE WHEN fn_mesmo_horario(recebido_fornecedor_em, x.ocorrido_em) THEN NULL ELSE recebido_fornecedor_em END,
      reparo_inicio_em       = CASE WHEN fn_mesmo_horario(reparo_inicio_em, x.ocorrido_em) THEN NULL ELSE reparo_inicio_em END,
      reparo_fim_em          = CASE WHEN fn_mesmo_horario(reparo_fim_em, x.ocorrido_em) THEN NULL ELSE reparo_fim_em END,
      teste_ok               = CASE WHEN fn_mesmo_horario(retorno_loja_em, x.ocorrido_em) THEN NULL ELSE teste_ok END,
      retorno_loja_em        = CASE WHEN fn_mesmo_horario(retorno_loja_em, x.ocorrido_em) THEN NULL ELSE retorno_loja_em END,
      situacao = CASE
        WHEN x.status_novo = 'EM_MANUTENCAO' AND situacao = 'EM_REPARO' AND fn_mesmo_horario(reparo_inicio_em, x.ocorrido_em)
          THEN CASE WHEN EXISTS (SELECT 1 FROM orcamento o WHERE o.chamado_id = x.chamado_id AND o.status <> 'CANCELADO')
                    THEN 'EM_ORCAMENTO' ELSE 'ABERTO' END
        WHEN x.status_novo = 'TRANSITO' AND situacao = 'EM_RETORNO' AND fn_mesmo_horario(reparo_fim_em, x.ocorrido_em) THEN 'EM_REPARO'
        ELSE situacao END
     WHERE id = x.chamado_id;
  END IF;

  INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
  VALUES ('MOVIMENTACAO_CANCELADA', 'equipamento', e.id, e.id,
          jsonb_build_object('movimentacao_id', p_mov, 'status_anterior', x.status_novo, 'status_novo', x.status_anterior,
                             'motivo', trim(p_motivo), 'motivo_original', x.motivo, 'ocorrido_em_original', x.ocorrido_em),
          p_usuario, now());

  RETURN jsonb_build_object('equipamento_id', e.id, 'status', x.status_anterior,
                            'local_tipo', lc.local_tipo, 'local_loja_id', lc.local_loja_id, 'local_fornecedor_id', lc.local_fornecedor_id);
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------
-- Cancelar um registro (etapas 1 e 2). Tudo ou nada.
--  1. movimentações desfeitas da mais nova para a mais antiga (inclui baixa/descarte aprovados)
--  2. custos estornados
--  3. orçamentos registrados por ele ficam Cancelados; solicitações de baixa, Canceladas
--  4. o que ele alterou em orçamento, baixa e chamado volta a como estava (registro_alteracao)
--  5. chamados abertos por ele ficam Cancelados
-- Ordem: se uma ação posterior de outro registro mexeu no mesmo equipamento, ela precisa ser cancelada antes.
-- Baixa/descarte aprovados: quem aprovou não cancela (outro gestor de TI ou coordenador confirma).
-- p_simular: faz tudo sem criar número de registro novo (a aplicação desfaz em seguida), para mostrar a prévia.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_cancelar_registro(p_registro uuid, p_usuario uuid, p_motivo text, p_simular boolean DEFAULT false)
RETURNS jsonb AS $$
DECLARE
  r registro%ROWTYPE; novo uuid; texto text; nao_suportados text; posteriores text; corte bigint;
  m record; c custo_lancamento%ROWTYPE; ch chamado%ROWTYPE; o orcamento%ROWTYPE; sb solicitacao_baixa%ROWTYPE;
  a record; atual jsonb; col text; cols text[]; mudou text[]; aprovador uuid;
  n_mov int := 0; n_custo int := 0; n_cham int := 0; n_orc int := 0; n_baixa int := 0;
  orcs uuid[] := '{}'; baixas uuid[] := '{}';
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

  -- Ações que ainda não são desfeitas por registro
  SELECT string_agg(DISTINCT CASE
           WHEN tipo IN ('CUSTO_ESTORNADO','ESTORNO_MOTIVO') THEN 'estorno de custo'
           WHEN tipo = 'MOVIMENTACAO_CANCELADA' THEN 'cancelamento de movimentação'
           WHEN tipo IN ('CHAMADO_ENCERRADO','CHAMADO_CANCELADO') THEN 'encerramento ou cancelamento de chamado'
           WHEN tipo = 'DIAGNOSTICO_REGISTRADO' THEN 'diagnóstico do chamado'
           WHEN tipo = 'EQUIPAMENTO_CADASTRADO' THEN 'cadastro de equipamento'
           WHEN tipo = 'CADASTRO_ALTERADO' THEN 'alteração de cadastro'
           ELSE lower(replace(tipo, '_', ' ')) END, ', ')
    INTO nao_suportados
    FROM evento
   WHERE registro_id = p_registro
     AND tipo NOT IN ('STATUS_ALTERADO','CHAMADO_ABERTO','CUSTO_LANCADO','CHAMADO_EM_REPARO','CHAMADO_EM_RETORNO',
                      'CHAMADO_EM_ORCAMENTO','ORCAMENTO_REGISTRADO','ORCAMENTO_APROVADO','ORCAMENTO_REPROVADO',
                      'ORCAMENTO_SUBSTITUIDO','BAIXA_SOLICITADA','BAIXA_REJEITADA');
  IF nao_suportados IS NOT NULL THEN
    RAISE EXCEPTION 'O registro % tem ações que ainda não podem ser canceladas por registro: %', r.numero, nao_suportados;
  END IF;

  -- Decisões gravadas antes da versão 1.16.0 não guardaram como a linha estava: não há como devolver
  IF EXISTS (SELECT 1 FROM evento ev
              WHERE ev.registro_id = p_registro
                AND ev.tipo IN ('ORCAMENTO_APROVADO','ORCAMENTO_REPROVADO','ORCAMENTO_SUBSTITUIDO','BAIXA_REJEITADA')
                AND NOT EXISTS (SELECT 1 FROM registro_alteracao ra WHERE ra.registro_id = p_registro AND ra.linha_id = ev.entidade_id))
     OR EXISTS (SELECT 1 FROM movimentacao mv WHERE mv.registro_id = p_registro AND mv.status_novo IN ('BAIXADO','DESCARTADO')
                AND NOT EXISTS (SELECT 1 FROM registro_alteracao ra WHERE ra.registro_id = p_registro AND ra.tabela = 'solicitacao_baixa')) THEN
    RAISE EXCEPTION 'O registro % é de antes da versão 1.16.0 e tem decisão de orçamento ou baixa: não pode ser cancelado por registro', r.numero;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM movimentacao WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM custo_lancamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM chamado WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM orcamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM solicitacao_baixa WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM registro_alteracao WHERE registro_id = p_registro AND tabela IN ('orcamento','solicitacao_baixa')) THEN
    RAISE EXCEPTION 'O registro % não tem nada que possa ser cancelado', r.numero;
  END IF;

  -- Ordem: ações posteriores de outros registros no mesmo equipamento precisam ser canceladas antes.
  -- Não contam: cancelamentos, estornos, movimentações já canceladas, custos já estornados e edições de cadastro/diagnóstico.
  SELECT string_agg(DISTINCT rl.numero, ', ') INTO posteriores
    FROM evento ev JOIN registro rl ON rl.id = ev.registro_id
   WHERE ev.equipamento_id IN (SELECT equipamento_id FROM evento WHERE registro_id = p_registro AND equipamento_id IS NOT NULL)
     AND rl.id <> p_registro
     AND (rl.criado_em, rl.numero) > (r.criado_em, r.numero)
     AND rl.cancela_registro_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM registro x WHERE x.cancela_registro_id = rl.id)
     AND NOT EXISTS (SELECT 1 FROM evento x WHERE x.registro_id = rl.id AND x.tipo = 'MOVIMENTACAO_CANCELADA')
     AND ev.tipo NOT IN ('CUSTO_ESTORNADO','ESTORNO_MOTIVO','CHAMADO_RESTAURADO','CADASTRO_ALTERADO','DIAGNOSTICO_REGISTRADO')
     AND NOT (ev.tipo = 'STATUS_ALTERADO' AND EXISTS (SELECT 1 FROM movimentacao_cancelamento mc
                                                       WHERE mc.movimentacao_id::text = ev.payload->>'movimentacao_id'))
     AND NOT (ev.tipo = 'CUSTO_LANCADO' AND EXISTS (SELECT 1 FROM custo_lancamento x WHERE x.estorno_de = ev.entidade_id));
  IF posteriores IS NOT NULL THEN
    RAISE EXCEPTION 'Há ações posteriores de outros registros no mesmo equipamento (%): cancele-as antes, da mais nova para a mais antiga', posteriores;
  END IF;

  -- Baixa/descarte aprovados: segregação de funções
  SELECT (ra.depois->>'decidido_por')::uuid INTO aprovador
    FROM registro_alteracao ra
   WHERE ra.registro_id = p_registro AND ra.tabela = 'solicitacao_baixa' AND ra.depois->>'situacao' = 'APROVADA'
   LIMIT 1;
  IF aprovador IS NOT NULL AND aprovador = p_usuario THEN
    RAISE EXCEPTION 'Quem aprovou a baixa ou o descarte não pode cancelar a aprovação: outro gestor de TI ou coordenador precisa confirmar';
  END IF;

  -- Até aqui, as alterações que este registro fez; o que o próprio cancelamento gravar fica de fora
  SELECT coalesce(max(id), 0) INTO corte FROM registro_alteracao;

  -- Registro do cancelamento: tudo o que for gravado agora fica nele
  IF p_simular THEN
    PERFORM set_config('sisti.registro_id', p_registro::text, true);
  ELSE
    novo := fn_registro_atual();
    UPDATE registro SET cancela_registro_id = p_registro, motivo = trim(p_motivo) WHERE id = novo;
  END IF;
  PERFORM set_config('sisti.desfazendo_registro', 'on', true);
  texto := format('Cancelamento do registro %s: %s', r.numero, trim(p_motivo));

  -- Chamados abertos por este registro: não podem ter atividade de outros registros
  FOR ch IN SELECT * FROM chamado WHERE registro_id = p_registro LOOP
    IF ch.situacao IN ('ENCERRADO','CANCELADO') THEN
      RAISE EXCEPTION 'O chamado nº % já foi %', ch.numero, lower(ch.situacao);
    END IF;
    IF EXISTS (SELECT 1 FROM orcamento o2 WHERE o2.chamado_id = ch.id AND o2.status <> 'CANCELADO') THEN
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

  -- 1. Movimentações: da mais nova para a mais antiga
  FOR m IN SELECT mv.id FROM movimentacao mv
            WHERE mv.registro_id = p_registro
              AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento mc WHERE mc.movimentacao_id = mv.id)
            ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LOOP
    PERFORM fn_cancelar_movimentacao(m.id, p_usuario, texto);
    n_mov := n_mov + 1;
  END LOOP;

  -- 2. Custos: estorno (no mês corrente, se o mês do custo já foi fechado)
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

  -- 3a. Orçamentos registrados por este registro: Cancelados (os itens ficam guardados)
  FOR o IN SELECT * FROM orcamento WHERE registro_id = p_registro LOOP
    IF o.status NOT IN ('RASCUNHO','SOLICITADO','RECEBIDO','EM_ANALISE') THEN
      RAISE EXCEPTION 'O orçamento nº % v% já foi %: cancele a decisão antes', o.numero, o.versao, lower(o.status::text);
    END IF;
    UPDATE orcamento SET status = 'CANCELADO', justificativa_decisao = texto WHERE id = o.id;
    orcs := orcs || o.id;
  END LOOP;

  -- 3b. Solicitações de baixa feitas por este registro: Canceladas
  FOR sb IN SELECT * FROM solicitacao_baixa WHERE registro_id = p_registro LOOP
    IF sb.situacao <> 'PENDENTE' THEN
      RAISE EXCEPTION 'A solicitação de % já foi %: cancele a decisão antes',
        CASE WHEN sb.tipo = 'DESCARTE' THEN 'descarte' ELSE 'baixa' END, lower(sb.situacao);
    END IF;
    UPDATE solicitacao_baixa SET situacao = 'CANCELADA', justificativa = texto WHERE id = sb.id;
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES ('BAIXA_CANCELADA', 'baixa', sb.id, sb.equipamento_id,
            jsonb_build_object('tipo', sb.tipo, 'motivo', sb.motivo, 'justificativa', texto), p_usuario, now());
    baixas := baixas || sb.id;
  END LOOP;

  -- 4. O que este registro alterou volta a como estava (só os campos que ele mudou)
  FOR a IN SELECT ra.tabela, ra.linha_id,
                  (array_agg(ra.antes ORDER BY ra.id))[1] AS antes,
                  (array_agg(ra.depois ORDER BY ra.id DESC))[1] AS depois
             FROM registro_alteracao ra
            WHERE ra.registro_id = p_registro AND ra.id <= corte
            GROUP BY ra.tabela, ra.linha_id
            ORDER BY CASE ra.tabela WHEN 'orcamento' THEN 1 WHEN 'solicitacao_baixa' THEN 2 ELSE 3 END LOOP
    cols := CASE a.tabela
      WHEN 'orcamento'         THEN ARRAY['status','aprovador_id','decidido_em','justificativa_decisao']
      WHEN 'solicitacao_baixa' THEN ARRAY['situacao','decidido_por','decidido_em','justificativa']
      ELSE                          ARRAY['situacao','orcamento_em','aprovado_em','fornecedor_id'] END;
    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', a.tabela) INTO atual USING a.linha_id;
    mudou := '{}';
    FOREACH col IN ARRAY cols LOOP
      IF a.antes->col IS DISTINCT FROM a.depois->col THEN
        -- orçamento e baixa precisam estar como este registro deixou (o chamado é ajustado também pelas movimentações)
        IF a.tabela <> 'chamado' AND atual->col IS DISTINCT FROM a.depois->col THEN
          RAISE EXCEPTION 'O % foi alterado depois deste registro: cancele a alteração posterior antes',
            CASE a.tabela WHEN 'orcamento' THEN format('orçamento nº %s v%s', atual->>'numero', atual->>'versao')
                          ELSE 'pedido de baixa ou descarte' END;
        END IF;
        mudou := mudou || col;
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(mudou) = 0;
    EXECUTE format('UPDATE %I t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%I, $1) x) WHERE t.id = $2',
                   a.tabela,
                   (SELECT string_agg(quote_ident(v), ', ') FROM unnest(mudou) v),
                   (SELECT string_agg('x.' || quote_ident(v), ', ') FROM unnest(mudou) v),
                   a.tabela)
      USING a.antes, a.linha_id;
    IF a.tabela = 'orcamento' THEN
      orcs := orcs || a.linha_id;
    ELSIF a.tabela = 'solicitacao_baixa' THEN
      baixas := baixas || a.linha_id;
      IF a.antes->>'situacao' = 'PENDENTE' THEN
        INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
        SELECT 'BAIXA_REABERTA', 'baixa', s.id, s.equipamento_id,
               jsonb_build_object('tipo', s.tipo, 'motivo', s.motivo, 'situacao_anterior', a.depois->>'situacao', 'justificativa', texto),
               p_usuario, now()
          FROM solicitacao_baixa s WHERE s.id = a.linha_id;
      END IF;
    END IF;
  END LOOP;

  -- 5. Chamados abertos por este registro: cancelados (as movimentações acima já devolveram o equipamento)
  FOR ch IN SELECT * FROM chamado WHERE registro_id = p_registro LOOP
    UPDATE chamado SET situacao = 'CANCELADO', encerrado_em = now(), causa_raiz = texto WHERE id = ch.id;
    n_cham := n_cham + 1;
  END LOOP;

  PERFORM set_config('sisti.desfazendo_registro', 'off', true);
  SELECT count(DISTINCT v) INTO n_orc FROM unnest(orcs) v;
  SELECT count(DISTINCT v) INTO n_baixa FROM unnest(baixas) v;

  RETURN jsonb_build_object('registro_cancelado', r.numero,
                            'registro', (SELECT numero FROM registro WHERE id = novo),
                            'movimentacoes', n_mov, 'custos', n_custo, 'chamados', n_cham,
                            'orcamentos', n_orc, 'baixas', n_baixa);
END $$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION fn_cancelar_registro(uuid, uuid, text, boolean) TO sisti_app;
