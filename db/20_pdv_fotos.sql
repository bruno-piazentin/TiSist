-- SisTI 1.7.0: fotos do PDV (estado geral, conexões...) para documentação.
-- Usa a tabela genérica "anexo" (entidade = 'pdv'). O arquivo fica no próprio banco, em anexo_conteudo,
-- e por isso entra no backup diário sem configuração extra. As fotos chegam reduzidas pelo aparelho
-- (até 1600 px, JPEG), em geral com 200–500 KB cada.
-- "Excluir" uma foto só a esconde (excluido_em); nada é apagado, como no restante do sistema.
SET search_path = sisti, public;

ALTER TABLE anexo ALTER COLUMN storage_key DROP NOT NULL;            -- NULL = conteúdo em anexo_conteudo
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS categoria    varchar(20);
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS legenda      varchar(200);
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS mime         varchar(40);
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS tamanho      integer;
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS largura      integer;
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS altura       integer;
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS excluido_em  timestamptz;
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS excluido_por uuid REFERENCES usuario(id);
CREATE INDEX IF NOT EXISTS ix_anexo_entidade ON anexo (entidade, entidade_id) WHERE excluido_em IS NULL;

CREATE TABLE IF NOT EXISTS anexo_conteudo (
  anexo_id   uuid PRIMARY KEY REFERENCES anexo(id),
  dados      bytea NOT NULL,
  miniatura  bytea NOT NULL
);

-- Restrição por loja: anexo de PDV só é visto/gravado por quem enxerga o PDV (a política de "pdv" vale na subconsulta).
ALTER TABLE anexo ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_anexo_sel ON anexo;
DROP POLICY IF EXISTS p_anexo_ins ON anexo;
DROP POLICY IF EXISTS p_anexo_upd ON anexo;
CREATE POLICY p_anexo_sel ON anexo FOR SELECT
  USING (entidade <> 'pdv' OR EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id));
CREATE POLICY p_anexo_ins ON anexo FOR INSERT
  WITH CHECK (entidade <> 'pdv' OR EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id));
CREATE POLICY p_anexo_upd ON anexo FOR UPDATE
  USING (entidade <> 'pdv' OR EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id));

ALTER TABLE anexo_conteudo ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_anexo_conteudo_sel ON anexo_conteudo;
DROP POLICY IF EXISTS p_anexo_conteudo_ins ON anexo_conteudo;
CREATE POLICY p_anexo_conteudo_sel ON anexo_conteudo FOR SELECT
  USING (EXISTS (SELECT 1 FROM anexo a WHERE a.id = anexo_conteudo.anexo_id));
CREATE POLICY p_anexo_conteudo_ins ON anexo_conteudo FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM anexo a WHERE a.id = anexo_conteudo.anexo_id));

GRANT SELECT, INSERT, UPDATE ON anexo TO sisti_app;
GRANT SELECT, INSERT ON anexo_conteudo TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN
    GRANT SELECT ON anexo, anexo_conteudo TO sisti_leitura;
  END IF;
END $$;
