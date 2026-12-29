-- SisTI 1.22.0: anexos do chamado (documentos e imagens para registro do problema).
-- Usa a mesma tabela "anexo" das fotos do PDV (entidade = 'chamado'); o arquivo fica no banco (anexo_conteudo)
-- e entra no backup diário. Imagens chegam reduzidas pelo aparelho; documentos (PDF, Word, Excel, texto) como estão.
SET search_path = sisti, public;

ALTER TABLE anexo ADD COLUMN IF NOT EXISTS nome_arquivo varchar(200);      -- nome original do arquivo
ALTER TABLE anexo_conteudo ALTER COLUMN miniatura DROP NOT NULL;           -- documento não tem miniatura
-- "Impressão digital" visual da imagem (dHash de 64 bits, calculado no aparelho): imagens iguais ou muito
-- parecidas (ex.: a mesma tela de erro) têm poucos bits diferentes. Base para sugerir a solução de chamados
-- anteriores com a mesma imagem.
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS phash bit(64);

-- Acesso: anexo de PDV ou de chamado só é visto/gravado por quem enxerga o PDV ou o chamado
-- (as políticas de "pdv" e "chamado", por loja, valem dentro da subconsulta).
DROP POLICY IF EXISTS p_anexo_sel ON anexo;
DROP POLICY IF EXISTS p_anexo_ins ON anexo;
DROP POLICY IF EXISTS p_anexo_upd ON anexo;
CREATE POLICY p_anexo_sel ON anexo FOR SELECT USING (CASE entidade
  WHEN 'pdv'     THEN EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id)
  WHEN 'chamado' THEN EXISTS (SELECT 1 FROM chamado c WHERE c.id = anexo.entidade_id)
  ELSE true END);
CREATE POLICY p_anexo_ins ON anexo FOR INSERT WITH CHECK (CASE entidade
  WHEN 'pdv'     THEN EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id)
  WHEN 'chamado' THEN EXISTS (SELECT 1 FROM chamado c WHERE c.id = anexo.entidade_id)
  ELSE true END);
CREATE POLICY p_anexo_upd ON anexo FOR UPDATE USING (CASE entidade
  WHEN 'pdv'     THEN EXISTS (SELECT 1 FROM pdv p WHERE p.id = anexo.entidade_id)
  WHEN 'chamado' THEN EXISTS (SELECT 1 FROM chamado c WHERE c.id = anexo.entidade_id)
  ELSE true END);

-- Editar e excluir chamado de serviço. "Excluir" não apaga: o chamado fica Cancelado, some das listas e
-- contagens e guarda quem excluiu, quando e por quê (como no restante do sistema).
ALTER TABLE chamado ADD COLUMN IF NOT EXISTS excluido_em     timestamptz;
ALTER TABLE chamado ADD COLUMN IF NOT EXISTS excluido_por    uuid REFERENCES usuario(id);
ALTER TABLE chamado ADD COLUMN IF NOT EXISTS motivo_exclusao text;
-- loja do chamado de serviço: também ao editar, precisa estar ativa
DROP TRIGGER IF EXISTS tg_chamado_loja_ativa ON chamado;
CREATE TRIGGER tg_chamado_loja_ativa BEFORE INSERT OR UPDATE OF loja_id ON chamado
  FOR EACH ROW WHEN (NEW.equipamento_id IS NULL) EXECUTE FUNCTION fn_ref_ativa('loja_id', 'loja', 'ativo', 'nome_fantasia', 'A loja');
