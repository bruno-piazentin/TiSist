-- SisTI 1.18.0: importação de NF-e de compra.
-- O equipamento cadastrado pela nota guarda a chave de acesso (44 dígitos). Ela serve para não importar a
-- mesma nota duas vezes e para achar os equipamentos de uma nota. Equipamento com cadastro cancelado não conta:
-- depois de cancelar o registro da importação, a nota pode ser importada de novo.
SET search_path = sisti, public;

ALTER TABLE equipamento ADD COLUMN IF NOT EXISTS nfe_chave char(44);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipamento_nfe_chave_check') THEN
    ALTER TABLE equipamento ADD CONSTRAINT equipamento_nfe_chave_check CHECK (nfe_chave ~ '^\d{44}$');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ix_equip_nfe_chave ON equipamento (nfe_chave) WHERE nfe_chave IS NOT NULL;
