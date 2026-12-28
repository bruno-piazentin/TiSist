-- SisTI 1.21.0: tipo de chamado "Serviço" (configuração de impressora, ajuste de relatório, criação de usuário,
-- importação de vendas...), sem equipamento obrigatório.
-- Fica num script separado porque um valor novo de tipo enumerado só pode ser usado depois que a transação
-- que o criou termina (o script 30 usa este valor).
SET search_path = sisti, public;

ALTER TYPE tipo_chamado ADD VALUE IF NOT EXISTS 'SERVICO';
