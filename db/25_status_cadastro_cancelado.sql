-- SisTI 1.17.0: status "Cadastro cancelado" (equipamento cadastrado por engano).
-- Fica num script separado porque um valor novo de tipo enumerado só pode ser usado depois que a transação
-- que o criou termina (o script 26 usa este valor).
SET search_path = sisti, public;

ALTER TYPE status_equipamento ADD VALUE IF NOT EXISTS 'CANCELADO';
