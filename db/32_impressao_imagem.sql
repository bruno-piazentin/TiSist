-- SisTI 1.23.0: impressão digital da imagem com 256 bits (média por blocos 16×16 comparada à mediana).
-- A de 64 bits (script 31) quase não distinguia prints de tela claros: o mesmo print reduzido e uma tela
-- diferente davam quase a mesma diferença. A nova separa bem (6% contra 40% dos bits, no teste).
-- As impressões antigas são descartadas: só existiam em imagens de teste (a 1.22.0 não chegou à produção).
SET search_path = sisti, public;
ALTER TABLE anexo DROP COLUMN IF EXISTS phash;
ALTER TABLE anexo ADD COLUMN IF NOT EXISTS phash bit(256);
