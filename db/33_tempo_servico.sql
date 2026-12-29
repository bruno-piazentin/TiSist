-- SisTI 1.24.0: tempo gasto no chamado de serviço (esforço do técnico, em minutos), informado ao encerrar ou ao
-- registrar o serviço já executado. O tempo de conclusão (abertura até encerramento) já vem das datas do chamado.
SET search_path = sisti, public;
ALTER TABLE chamado ADD COLUMN IF NOT EXISTS tempo_gasto_min integer;
ALTER TABLE chamado DROP CONSTRAINT IF EXISTS ck_chamado_tempo_gasto;
ALTER TABLE chamado ADD CONSTRAINT ck_chamado_tempo_gasto CHECK (tempo_gasto_min IS NULL OR tempo_gasto_min BETWEEN 1 AND 14400);
