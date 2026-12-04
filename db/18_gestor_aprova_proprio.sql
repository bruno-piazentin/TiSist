-- SisTI 1.5.4: o Gestor de TI pode aprovar orçamento que ele mesmo registrou.
-- A segregação de funções (quem registra não aprova) continua valendo para os demais perfis.
-- A alçada continua valendo para todos (fn_valida_aprovacao).
-- Troca o CHECK fixo da tabela por um trigger que conhece o perfil do aprovador.
SET search_path = sisti, public;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'sisti.orcamento'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%aprovador_id <> solicitante_id%' LOOP
    EXECUTE format('ALTER TABLE sisti.orcamento DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

-- SECURITY DEFINER: lê o perfil do aprovador mesmo com as políticas de linha do usuário da sessão
CREATE OR REPLACE FUNCTION fn_orcamento_segregacao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sisti, public AS $$
BEGIN
  IF NEW.aprovador_id IS NOT NULL AND NEW.aprovador_id = NEW.solicitante_id
     AND NOT EXISTS (SELECT 1 FROM usuario u JOIN perfil p ON p.id = u.perfil_id
                      WHERE u.id = NEW.aprovador_id AND p.codigo = 'GESTOR_TI') THEN
    RAISE EXCEPTION 'Quem registrou o orçamento não pode aprová-lo (segregação de funções)';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS tg_orcamento_segregacao ON orcamento;
CREATE TRIGGER tg_orcamento_segregacao BEFORE INSERT OR UPDATE OF aprovador_id, solicitante_id ON orcamento
  FOR EACH ROW EXECUTE FUNCTION fn_orcamento_segregacao();
