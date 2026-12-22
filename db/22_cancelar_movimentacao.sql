-- SisTI 1.14.0: cancelar uma movimentação feita por engano.
-- Só a última movimentação (não cancelada) do equipamento pode ser cancelada. O equipamento volta ao status,
-- ao local e à loja de antes, e as datas que essa movimentação gravou no chamado são desfeitas.
-- O histórico continua só de inclusão: a movimentação original fica registrada e o cancelamento é um registro novo.
SET search_path = sisti, public;

-- Local do equipamento antes da movimentação (gravado a partir desta versão; nas antigas fica vazio e é deduzido)
ALTER TABLE movimentacao ADD COLUMN IF NOT EXISTS local_anterior_tipo tipo_local;
ALTER TABLE movimentacao ADD COLUMN IF NOT EXISTS local_anterior_loja_id uuid REFERENCES loja(id);
ALTER TABLE movimentacao ADD COLUMN IF NOT EXISTS local_anterior_fornecedor_id uuid REFERENCES fornecedor(id);

CREATE TABLE IF NOT EXISTS movimentacao_cancelamento (
  movimentacao_id  uuid PRIMARY KEY REFERENCES movimentacao(id),
  equipamento_id   uuid NOT NULL REFERENCES equipamento(id),
  motivo           text NOT NULL,
  usuario_id       uuid NOT NULL REFERENCES usuario(id),
  cancelado_em     timestamptz NOT NULL DEFAULT now(),
  -- como o equipamento ficou depois do cancelamento
  status_restaurado status_equipamento NOT NULL,
  local_tipo        tipo_local,
  local_loja_id     uuid REFERENCES loja(id),
  local_fornecedor_id uuid REFERENCES fornecedor(id),
  loja_id           uuid NOT NULL REFERENCES loja(id)
);
CREATE INDEX IF NOT EXISTS ix_mov_cancel_equip ON movimentacao_cancelamento (equipamento_id);

ALTER TABLE movimentacao_cancelamento ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_movc_sel ON movimentacao_cancelamento;
DROP POLICY IF EXISTS p_movc_ins ON movimentacao_cancelamento;
CREATE POLICY p_movc_sel ON movimentacao_cancelamento FOR SELECT
  USING (EXISTS (SELECT 1 FROM equipamento e WHERE e.id = movimentacao_cancelamento.equipamento_id));
CREATE POLICY p_movc_ins ON movimentacao_cancelamento FOR INSERT WITH CHECK (true);
GRANT SELECT, INSERT ON movimentacao_cancelamento TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN
    GRANT SELECT ON movimentacao_cancelamento TO sisti_leitura;
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- Local do equipamento imediatamente antes de uma movimentação.
-- Só a saída de Trânsito muda o local (vai para o destino do envio). Para movimentações antigas, sem o local
-- anterior gravado, o local é deduzido voltando pelas movimentações não canceladas.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_local_antes_movimentacao(p_mov uuid,
  OUT local_tipo tipo_local, OUT local_loja_id uuid, OUT local_fornecedor_id uuid) AS $$
DECLARE
  x movimentacao%ROWTYPE; m movimentacao%ROWTYPE; ant movimentacao%ROWTYPE;
BEGIN
  SELECT * INTO x FROM movimentacao WHERE id = p_mov;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movimentação inexistente'; END IF;
  IF x.local_anterior_tipo IS NOT NULL THEN
    local_tipo := x.local_anterior_tipo; local_loja_id := x.local_anterior_loja_id; local_fornecedor_id := x.local_anterior_fornecedor_id;
    RETURN;
  END IF;
  -- Volta pelas movimentações anteriores até achar uma que diga onde o equipamento estava
  FOR m IN SELECT * FROM movimentacao mv
            WHERE mv.equipamento_id = x.equipamento_id AND (mv.ocorrido_em, mv.registrado_em) < (x.ocorrido_em, x.registrado_em)
              AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento c WHERE c.movimentacao_id = mv.id)
            ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LOOP
    IF m.status_anterior = 'TRANSITO' THEN
      -- saída de Trânsito: o equipamento foi para o destino do envio anterior a ela
      SELECT * INTO ant FROM movimentacao mv
       WHERE mv.equipamento_id = x.equipamento_id AND (mv.ocorrido_em, mv.registrado_em) < (m.ocorrido_em, m.registrado_em)
         AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento c WHERE c.movimentacao_id = mv.id)
       ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LIMIT 1;
      IF FOUND AND ant.local_destino_tipo IS NOT NULL THEN
        local_tipo := ant.local_destino_tipo; local_loja_id := ant.loja_destino_id; local_fornecedor_id := ant.fornecedor_destino_id;
        RETURN;
      END IF;
      EXIT;
    END IF;
    IF m.local_anterior_tipo IS NOT NULL THEN
      -- não saiu de Trânsito: não mudou o local, que é o gravado antes dela
      local_tipo := m.local_anterior_tipo; local_loja_id := m.local_anterior_loja_id; local_fornecedor_id := m.local_anterior_fornecedor_id;
      RETURN;
    END IF;
  END LOOP;
  -- Sem saída de Trânsito anterior: o equipamento está no local do cadastro, a loja à qual pertencia
  SELECT CASE WHEN l.tipo = 'CD' THEN 'CD' ELSE 'LOJA' END::tipo_local, l.id, NULL
    INTO local_tipo, local_loja_id, local_fornecedor_id
    FROM loja l WHERE l.id = x.loja_origem_id;
END $$ LANGUAGE plpgsql STABLE;

-- ---------------------------------------------------------------------
-- fn_movimentar: igual à anterior, mais (1) grava o local anterior e (2) o destino de quem sai de Trânsito
-- ignora movimentações canceladas.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_movimentar(
  p_id                uuid,
  p_equipamento_id    uuid,
  p_status_novo       status_equipamento,
  p_usuario_id        uuid,
  p_ocorrido_em       timestamptz,
  p_motivo            text DEFAULT NULL,
  p_destino_tipo      tipo_local DEFAULT NULL,
  p_loja_destino_id   uuid DEFAULT NULL,
  p_fornecedor_destino_id uuid DEFAULT NULL,
  p_documento         varchar DEFAULT NULL,
  p_chamado_id        uuid DEFAULT NULL,
  p_orcamento_id      uuid DEFAULT NULL,
  p_confirmou_receb   boolean DEFAULT false,
  p_teste_ok          boolean DEFAULT NULL,
  p_aprovador_id      uuid DEFAULT NULL
) RETURNS uuid AS $$
DECLARE
  e   equipamento%ROWTYPE;
  t   transicao_status%ROWTYPE;
  mov_dest_tipo tipo_local; mov_dest_loja uuid; mov_dest_forn uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM movimentacao WHERE id = p_id) THEN
    RETURN p_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM usuario WHERE id = p_usuario_id AND ativo) THEN
    RAISE EXCEPTION 'Usuário inativo não executa ações';
  END IF;

  SELECT * INTO e FROM equipamento WHERE id = p_equipamento_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Equipamento inexistente'; END IF;

  SELECT * INTO t FROM transicao_status WHERE de = e.status AND para = p_status_novo;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transição % -> % não permitida', e.status, p_status_novo;
  END IF;

  IF t.exige_motivo AND coalesce(trim(p_motivo),'') = '' THEN
    RAISE EXCEPTION 'Motivo obrigatório para % -> %', e.status, p_status_novo;
  END IF;

  IF t.exige_orcamento_ou_preventiva AND NOT (
       EXISTS (SELECT 1 FROM orcamento o WHERE o.id = p_orcamento_id
                 AND o.equipamento_id = e.id AND o.status = 'APROVADO')
    OR EXISTS (SELECT 1 FROM chamado c WHERE c.id = p_chamado_id
                 AND c.equipamento_id = e.id AND c.tipo = 'PREVENTIVA'
                 AND c.situacao NOT IN ('ENCERRADO','CANCELADO'))) THEN
    RAISE EXCEPTION 'Em manutenção exige orçamento aprovado ou ordem preventiva';
  END IF;

  IF e.status = 'TRANSITO' AND p_status_novo = 'EM_MANUTENCAO' AND NOT EXISTS (
       SELECT 1 FROM orcamento o WHERE o.equipamento_id = e.id AND o.status = 'APROVADO'
         AND o.chamado_id = p_chamado_id) THEN
    RAISE EXCEPTION 'Recebimento para reparo exige orçamento aprovado no chamado';
  END IF;

  IF t.exige_documento_transporte AND coalesce(trim(p_documento),'') = '' THEN
    RAISE EXCEPTION 'Trânsito exige nota de remessa ou romaneio';
  END IF;
  IF t.exige_destino AND p_destino_tipo IS NULL THEN
    RAISE EXCEPTION 'Trânsito exige destino';
  END IF;
  IF t.exige_confirmacao_receb AND NOT p_confirmou_receb THEN
    RAISE EXCEPTION 'Confirmação de recebimento obrigatória';
  END IF;
  IF t.exige_teste AND p_teste_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Teste de funcionamento aprovado é obrigatório';
  END IF;
  IF t.exige_aprovacao_gestor AND (p_aprovador_id IS NULL OR p_aprovador_id = p_usuario_id
       OR NOT EXISTS (SELECT 1 FROM usuario u JOIN perfil pf ON pf.id = u.perfil_id
                      WHERE u.id = p_aprovador_id AND u.ativo AND pf.codigo IN ('GESTOR_TI','COORDENADOR','DIRETORIA'))) THEN
    RAISE EXCEPTION 'Transição exige aprovação de gestor diferente do solicitante';
  END IF;
  IF p_destino_tipo = 'FORNECEDOR' AND NOT EXISTS (
       SELECT 1 FROM fornecedor WHERE id = p_fornecedor_destino_id AND homologado) THEN
    RAISE EXCEPTION 'Somente fornecedor homologado recebe equipamento';
  END IF;

  -- destino de quem sai de TRANSITO = destino gravado na última movimentação NÃO cancelada
  IF e.status = 'TRANSITO' THEN
    SELECT local_destino_tipo, loja_destino_id, fornecedor_destino_id
      INTO mov_dest_tipo, mov_dest_loja, mov_dest_forn
      FROM movimentacao mv WHERE mv.equipamento_id = e.id
       AND NOT EXISTS (SELECT 1 FROM movimentacao_cancelamento c WHERE c.movimentacao_id = mv.id)
     ORDER BY mv.ocorrido_em DESC, mv.registrado_em DESC LIMIT 1;
  END IF;

  INSERT INTO movimentacao (id, equipamento_id, status_anterior, status_novo, loja_origem_id,
       local_destino_tipo, loja_destino_id, fornecedor_destino_id, chamado_id, orcamento_id,
       documento_transporte, motivo, usuario_id, aprovador_id, ocorrido_em,
       local_anterior_tipo, local_anterior_loja_id, local_anterior_fornecedor_id)
  VALUES (p_id, e.id, e.status, p_status_novo, e.loja_id,
       p_destino_tipo, p_loja_destino_id, p_fornecedor_destino_id, p_chamado_id, p_orcamento_id,
       p_documento, p_motivo, p_usuario_id, p_aprovador_id, p_ocorrido_em,
       e.local_tipo, e.local_loja_id, e.local_fornecedor_id);

  PERFORM set_config('sisti.via_movimentacao', 'on', true);

  UPDATE equipamento SET
    status = p_status_novo,
    local_tipo          = CASE WHEN e.status = 'TRANSITO' THEN mov_dest_tipo ELSE e.local_tipo END,
    local_loja_id       = CASE WHEN e.status = 'TRANSITO' THEN mov_dest_loja ELSE e.local_loja_id END,
    local_fornecedor_id = CASE WHEN e.status = 'TRANSITO' THEN mov_dest_forn ELSE e.local_fornecedor_id END,
    loja_id = CASE WHEN e.status = 'TRANSITO' AND mov_dest_tipo = 'LOJA'
                    AND mov_dest_loja IS DISTINCT FROM e.loja_id
                   THEN mov_dest_loja ELSE e.loja_id END
  WHERE id = e.id;

  PERFORM set_config('sisti.via_movimentacao', 'off', true);

  INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
  VALUES ('STATUS_ALTERADO','equipamento', e.id, e.id,
          jsonb_build_object('status_anterior', e.status, 'status_novo', p_status_novo,
                             'movimentacao_id', p_id, 'motivo', p_motivo, 'documento', p_documento),
          p_usuario_id, p_ocorrido_em);
  RETURN p_id;
END $$ LANGUAGE plpgsql;

-- Duas datas do mesmo instante (o servidor gravava a movimentação e o chamado com milissegundos de diferença)
CREATE OR REPLACE FUNCTION fn_mesmo_horario(a timestamptz, b timestamptz) RETURNS boolean AS $f$
  SELECT a IS NOT NULL AND b IS NOT NULL AND abs(extract(epoch FROM a - b)) <= 5
$f$ LANGUAGE sql IMMUTABLE;
GRANT EXECUTE ON FUNCTION fn_mesmo_horario(timestamptz, timestamptz) TO sisti_app;

-- ---------------------------------------------------------------------
-- Cancelar uma movimentação: só a última não cancelada do equipamento.
-- Devolve status, local e loja de antes; desfaz as datas que ela gravou no chamado.
-- Quem pode cancelar (Gestor de TI e Coordenador) é controlado pela aplicação.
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
  IF x.status_novo IN ('BAIXADO','DESCARTADO') OR e.status IN ('BAIXADO','DESCARTADO') THEN
    RAISE EXCEPTION 'Baixa e descarte não são cancelados por aqui';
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
          THEN CASE WHEN EXISTS (SELECT 1 FROM orcamento o WHERE o.chamado_id = x.chamado_id) THEN 'EM_ORCAMENTO' ELSE 'ABERTO' END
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

GRANT EXECUTE ON FUNCTION fn_local_antes_movimentacao(uuid) TO sisti_app;
GRANT EXECUTE ON FUNCTION fn_cancelar_movimentacao(uuid, uuid, text) TO sisti_app;
