-- SisTI 1.11.0: local de atendimento do chamado e volta para reserva depois do reparo.
SET search_path = sisti, public;

-- Onde o chamado está sendo atendido, escolhido na abertura:
--   LOCAL    = equipamento mantido no local
--   LAB_TI   = levado ao Laboratório de TI (só registro: o local do equipamento não muda)
--   EXTERNA  = manutenção externa (enviado em trânsito a um fornecedor)
--   TRANSITO = enviado em trânsito a outro destinatário (loja, CD ou fornecedor)
-- Chamados anteriores ficam sem valor (NULL).
ALTER TABLE chamado ADD COLUMN IF NOT EXISTS local_atendimento varchar(12)
  CHECK (local_atendimento IN ('LOCAL', 'LAB_TI', 'EXTERNA', 'TRANSITO'));

-- Equipamento de reserva consertado volta para a reserva (com teste, como a volta para Ativo)
INSERT INTO transicao_status (de, para, exige_orcamento_ou_preventiva, exige_documento_transporte,
                              exige_destino, exige_confirmacao_receb, exige_teste, exige_aprovacao_gestor, descricao) VALUES
 ('EM_MANUTENCAO',        'EM_RESERVA', false, false, false, true,  true, false, 'Reparo concluído e testado: volta para a reserva'),
 ('AGUARDANDO_ORCAMENTO', 'EM_RESERVA', false, false, false, false, true, false, 'Resolvido sem custo: volta para a reserva')
ON CONFLICT (de, para) DO NOTHING;
