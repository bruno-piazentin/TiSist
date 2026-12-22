-- SisTI 1.17.0: cancelamento por registro, etapa 3 — cadastro de equipamento e alterações de cadastro
-- (inclusive a entrada da nota: nota fiscal, data e valor de compra, fornecedor e garantia).
--  - Cancelar o cadastro: o equipamento fica com o status "Cadastro cancelado" (não pode ser excluído: o histórico
--    aponta para ele). Sai das listas e contagens e libera a série e o patrimônio para um cadastro correto.
--  - Cancelar uma alteração de cadastro: os campos voltam a como estavam.
SET search_path = sisti, public;

-- Série (por modelo) e patrimônio só precisam ser únicos entre os cadastros válidos
ALTER TABLE equipamento DROP CONSTRAINT IF EXISTS equipamento_produto_id_numero_serie_key;
ALTER TABLE equipamento DROP CONSTRAINT IF EXISTS equipamento_patrimonio_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_equip_produto_serie ON equipamento (produto_id, numero_serie) WHERE status <> 'CANCELADO';
CREATE UNIQUE INDEX IF NOT EXISTS ux_equip_patrimonio    ON equipamento (patrimonio) WHERE status <> 'CANCELADO';

-- Proteção do equipamento: cadastro cancelado não muda; toda alteração de cadastro entra no histórico
-- (antes eram só departamento, responsável, ponto, série e patrimônio; agora também a nota e os demais campos)
CREATE OR REPLACE FUNCTION fn_protege_equipamento() RETURNS trigger AS $$
DECLARE ant jsonb; nov jsonb; campos text[] := ARRAY[
  'descricao','cor','departamento_id','responsavel_uso','ponto_instalacao','setor_instalacao','numero_serie','patrimonio',
  'data_aquisicao','nota_fiscal','valor_aquisicao','fornecedor_compra_id','garantia_inicio','garantia_fim','garantia_tipo',
  'ip','mac','hostname','firmware_versao','reserva_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Equipamento não pode ser excluído: use baixa';
  END IF;
  IF (NEW.loja_id, NEW.status, NEW.local_tipo, NEW.local_loja_id, NEW.local_fornecedor_id)
     IS DISTINCT FROM (OLD.loja_id, OLD.status, OLD.local_tipo, OLD.local_loja_id, OLD.local_fornecedor_id)
     AND current_setting('sisti.via_movimentacao', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Loja, status e localização só mudam por movimentação (fn_movimentar)';
  END IF;
  IF OLD.status IN ('BAIXADO','DESCARTADO','CANCELADO')
     AND current_setting('sisti.via_movimentacao', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Equipamento %: não pode ser alterado',
      CASE OLD.status WHEN 'CANCELADO' THEN 'com cadastro cancelado' ELSE 'baixado ou descartado' END;
  END IF;
  -- registra a alteração cadastral no histórico (só os campos que mudaram)
  SELECT jsonb_object_agg(k, to_jsonb(OLD)->k), jsonb_object_agg(k, to_jsonb(NEW)->k) INTO ant, nov
    FROM unnest(campos) k WHERE to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k;
  IF ant IS NOT NULL THEN
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES ('CADASTRO_ALTERADO','equipamento', NEW.id, NEW.id, jsonb_build_object('anterior', ant, 'novo', nov),
            nullif(current_setting('sisti.usuario_id', true),'')::uuid, now());
  END IF;
  NEW.versao := OLD.versao + 1;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Alterações do equipamento também guardam como a linha estava (só dentro de uma operação com registro)
CREATE OR REPLACE FUNCTION fn_registra_alteracao() RETURNS trigger AS $$
BEGIN
  IF to_jsonb(OLD) = to_jsonb(NEW) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN ('chamado','equipamento') AND nullif(current_setting('sisti.registro_id', true), '') IS NULL THEN RETURN NULL; END IF;
  INSERT INTO registro_alteracao (registro_id, tabela, linha_id, antes, depois)
  VALUES (fn_registro_atual(), TG_TABLE_NAME, NEW.id, to_jsonb(OLD), to_jsonb(NEW));
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tg_registra_alteracao ON equipamento;
CREATE TRIGGER tg_registra_alteracao AFTER UPDATE ON equipamento FOR EACH ROW EXECUTE FUNCTION fn_registra_alteracao();

-- Cadastro cancelado não conta como equipamento instalado
CREATE OR REPLACE VIEW vw_reincidencia_modelo AS
WITH par AS (
  SELECT max(valor) FILTER (WHERE chave='reincidencia_modelo_dias')      AS dias,
         max(valor) FILTER (WHERE chave='reincidencia_modelo_taxa_pct')  AS taxa,
         max(valor) FILTER (WHERE chave='reincidencia_modelo_min_equip') AS minimo
  FROM parametro),
base AS (
  SELECT produto_id, count(*) AS instalados
  FROM equipamento WHERE status NOT IN ('BAIXADO','DESCARTADO','EM_ESTOQUE','CANCELADO')
  GROUP BY produto_id),
falhas AS (
  SELECT e.produto_id, c.categoria_falha_id,
         count(DISTINCT c.equipamento_id) AS equip_afetados,
         count(*)                         AS ocorrencias
  FROM chamado c JOIN equipamento e ON e.id = c.equipamento_id, par
  WHERE c.tipo = 'CORRETIVA' AND c.situacao <> 'CANCELADO'
    AND c.aberto_em >= now() - make_interval(days => par.dias::int)
  GROUP BY e.produto_id, c.categoria_falha_id)
SELECT p.id AS produto_id, p.modelo, f.categoria_falha_id, b.instalados, f.equip_afetados, f.ocorrencias,
       round(100.0 * f.equip_afetados / b.instalados, 1) AS taxa_pct,
       (f.equip_afetados >= par.minimo AND 100.0 * f.equip_afetados / b.instalados >= par.taxa) AS sinalizar_lote
FROM falhas f JOIN base b USING (produto_id) JOIN produto p ON p.id = f.produto_id, par;

-- ---------------------------------------------------------------------
-- Cancelar um registro (etapas 1, 2 e 3). Tudo ou nada.
--  1. movimentações desfeitas da mais nova para a mais antiga (inclui baixa/descarte aprovados)
--  2. custos estornados
--  3. orçamentos registrados por ele ficam Cancelados; solicitações de baixa, Canceladas
--  4. o que ele alterou em orçamento, baixa e chamado volta a como estava (registro_alteracao)
--  5. chamados abertos por ele ficam Cancelados
--  6. equipamentos cadastrados por ele ficam com "Cadastro cancelado"; alterações de cadastro voltam a como estavam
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
  orcs uuid[] := '{}'; baixas uuid[] := '{}'; equips uuid[] := '{}'; n_equip int := 0; so_cadastro boolean; eq equipamento%ROWTYPE;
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
           ELSE lower(replace(tipo, '_', ' ')) END, ', ')
    INTO nao_suportados
    FROM evento
   WHERE registro_id = p_registro
     AND tipo NOT IN ('STATUS_ALTERADO','CHAMADO_ABERTO','CUSTO_LANCADO','CHAMADO_EM_REPARO','CHAMADO_EM_RETORNO',
                      'CHAMADO_EM_ORCAMENTO','ORCAMENTO_REGISTRADO','ORCAMENTO_APROVADO','ORCAMENTO_REPROVADO',
                      'ORCAMENTO_SUBSTITUIDO','BAIXA_SOLICITADA','BAIXA_REJEITADA',
                      'EQUIPAMENTO_CADASTRADO','CADASTRO_ALTERADO');
  IF nao_suportados IS NOT NULL THEN
    RAISE EXCEPTION 'O registro % tem ações que ainda não podem ser canceladas por registro: %', r.numero, nao_suportados;
  END IF;

  -- Decisões gravadas antes da versão 1.16.0 não guardaram como a linha estava: não há como devolver
  IF EXISTS (SELECT 1 FROM evento ev
              WHERE ev.registro_id = p_registro
                AND ev.tipo IN ('ORCAMENTO_APROVADO','ORCAMENTO_REPROVADO','ORCAMENTO_SUBSTITUIDO','BAIXA_REJEITADA','CADASTRO_ALTERADO')
                AND NOT EXISTS (SELECT 1 FROM registro_alteracao ra WHERE ra.registro_id = p_registro AND ra.linha_id = ev.entidade_id))
     OR EXISTS (SELECT 1 FROM movimentacao mv WHERE mv.registro_id = p_registro AND mv.status_novo IN ('BAIXADO','DESCARTADO')
                AND NOT EXISTS (SELECT 1 FROM registro_alteracao ra WHERE ra.registro_id = p_registro AND ra.tabela = 'solicitacao_baixa')) THEN
    RAISE EXCEPTION 'O registro % é de uma versão anterior e não guardou como estava antes (decisão de orçamento ou baixa, ou alteração de cadastro): não pode ser cancelado por registro', r.numero;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM movimentacao WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM custo_lancamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM chamado WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM orcamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM solicitacao_baixa WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM equipamento WHERE registro_id = p_registro)
     AND NOT EXISTS (SELECT 1 FROM registro_alteracao WHERE registro_id = p_registro AND tabela IN ('orcamento','solicitacao_baixa','equipamento')) THEN
    RAISE EXCEPTION 'O registro % não tem nada que possa ser cancelado', r.numero;
  END IF;

  -- Ordem: ações posteriores de outros registros no mesmo equipamento precisam ser canceladas antes.
  -- Não contam: cancelamentos, estornos, movimentações já canceladas, custos já estornados e edições de cadastro/diagnóstico.
  so_cadastro := NOT EXISTS (SELECT 1 FROM evento WHERE registro_id = p_registro AND tipo <> 'CADASTRO_ALTERADO');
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
     AND NOT (ev.tipo = 'CUSTO_LANCADO' AND EXISTS (SELECT 1 FROM custo_lancamento x WHERE x.estorno_de = ev.entidade_id))
     AND NOT so_cadastro;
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

  -- Cadastro cancelado não pode continuar como reserva de outro equipamento
  SELECT x.descricao INTO texto FROM equipamento x JOIN equipamento e2 ON e2.id = x.reserva_id
   WHERE e2.registro_id = p_registro AND x.status <> 'CANCELADO' LIMIT 1;
  IF texto IS NOT NULL THEN
    RAISE EXCEPTION 'O equipamento cadastrado por este registro é a reserva de "%": tire o vínculo antes', texto;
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
            ORDER BY CASE ra.tabela WHEN 'orcamento' THEN 1 WHEN 'solicitacao_baixa' THEN 2 WHEN 'equipamento' THEN 3 ELSE 4 END LOOP
    cols := CASE a.tabela
      WHEN 'orcamento'         THEN ARRAY['status','aprovador_id','decidido_em','justificativa_decisao']
      WHEN 'solicitacao_baixa' THEN ARRAY['situacao','decidido_por','decidido_em','justificativa']
      WHEN 'equipamento'       THEN ARRAY['descricao','cor','departamento_id','responsavel_uso','ponto_instalacao','setor_instalacao',
                                         'numero_serie','serie_gerada','patrimonio','data_aquisicao','nota_fiscal','valor_aquisicao',
                                         'fornecedor_compra_id','garantia_inicio','garantia_fim','garantia_tipo','ip','mac','hostname',
                                         'firmware_versao','reserva_id']
      ELSE                          ARRAY['situacao','orcamento_em','aprovado_em','fornecedor_id'] END;
    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', a.tabela) INTO atual USING a.linha_id;
    mudou := '{}';
    FOREACH col IN ARRAY cols LOOP
      IF a.antes->col IS DISTINCT FROM a.depois->col THEN
        -- orçamento e baixa precisam estar como este registro deixou (o chamado é ajustado também pelas movimentações)
        IF a.tabela <> 'chamado' AND atual->col IS DISTINCT FROM a.depois->col THEN
          RAISE EXCEPTION 'O % foi alterado depois deste registro: cancele a alteração posterior antes',
            CASE a.tabela WHEN 'orcamento' THEN format('orçamento nº %s v%s', atual->>'numero', atual->>'versao')
                          WHEN 'equipamento' THEN format('campo "%s" do equipamento', CASE col WHEN 'nota_fiscal' THEN 'nota fiscal' WHEN 'valor_aquisicao' THEN 'valor de compra' WHEN 'data_aquisicao' THEN 'data de compra' WHEN 'fornecedor_compra_id' THEN 'fornecedor da compra' WHEN 'garantia_inicio' THEN 'início da garantia' WHEN 'garantia_fim' THEN 'fim da garantia' WHEN 'garantia_tipo' THEN 'tipo de garantia' WHEN 'numero_serie' THEN 'número de série' WHEN 'patrimonio' THEN 'patrimônio' WHEN 'descricao' THEN 'descrição' WHEN 'departamento_id' THEN 'departamento' WHEN 'responsavel_uso' THEN 'responsável' WHEN 'ponto_instalacao' THEN 'ponto de instalação' WHEN 'setor_instalacao' THEN 'setor' WHEN 'reserva_id' THEN 'reserva' WHEN 'firmware_versao' THEN 'versão do firmware' ELSE col END)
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
    IF a.tabela = 'equipamento' THEN
      equips := equips || a.linha_id;
    ELSIF a.tabela = 'orcamento' THEN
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

  -- 6. Equipamentos cadastrados por este registro: "Cadastro cancelado" (série e patrimônio ficam livres)
  FOR eq IN SELECT * FROM equipamento WHERE registro_id = p_registro LOOP
    IF eq.status = 'CANCELADO' THEN CONTINUE; END IF;
    IF eq.status IN ('BAIXADO','DESCARTADO') THEN
      RAISE EXCEPTION 'O equipamento "%" já foi baixado ou descartado', eq.descricao;
    END IF;
    PERFORM set_config('sisti.via_movimentacao', 'on', true);
    UPDATE equipamento SET status = 'CANCELADO' WHERE id = eq.id;
    PERFORM set_config('sisti.via_movimentacao', 'off', true);
    INSERT INTO evento (tipo, entidade, entidade_id, equipamento_id, payload, usuario_id, ocorrido_em)
    VALUES ('CADASTRO_CANCELADO', 'equipamento', eq.id, eq.id,
            jsonb_build_object('status_anterior', eq.status, 'numero_serie', eq.numero_serie, 'patrimonio', eq.patrimonio,
                               'motivo', texto), p_usuario, now());
    equips := equips || eq.id;
  END LOOP;

  PERFORM set_config('sisti.desfazendo_registro', 'off', true);
  SELECT count(DISTINCT v) INTO n_equip FROM unnest(equips) v;
  SELECT count(DISTINCT v) INTO n_orc FROM unnest(orcs) v;
  SELECT count(DISTINCT v) INTO n_baixa FROM unnest(baixas) v;

  RETURN jsonb_build_object('registro_cancelado', r.numero,
                            'registro', (SELECT numero FROM registro WHERE id = novo),
                            'movimentacoes', n_mov, 'custos', n_custo, 'chamados', n_cham,
                            'orcamentos', n_orc, 'baixas', n_baixa, 'equipamentos', n_equip,
                            'cadastros_cancelados', (SELECT count(*) FROM equipamento WHERE registro_id = p_registro AND status = 'CANCELADO'));
END $$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION fn_cancelar_registro(uuid, uuid, text, boolean) TO sisti_app;
