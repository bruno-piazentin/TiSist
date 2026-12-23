-- SisTI 1.19.0: backup pela tela Parâmetros e segunda cópia (redundância) em outra pasta.
-- Quem faz o backup continua sendo o serviço "backup" (deploy/backup.sh), que tem o pg_dump e acesso às pastas.
-- A aplicação só grava pedidos em backup_execucao; o serviço confere os pedidos a cada poucos segundos, executa e
-- grava o resultado. O serviço também publica em backup_servico que está no ar e quais pastas pode usar.
SET search_path = sisti, public;

-- Execuções de backup: as automáticas (diário), as do comando "sisti backup" e as pedidas pela tela
CREATE TABLE IF NOT EXISTS backup_execucao (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tipo          varchar(20) NOT NULL DEFAULT 'BACKUP' CHECK (tipo IN ('BACKUP', 'VERIFICAR_PASTAS')),
  origem        varchar(40) NOT NULL,                 -- diario, tela, manual, antes-1.19.0 ...
  situacao      varchar(12) NOT NULL DEFAULT 'PENDENTE'
                CHECK (situacao IN ('PENDENTE', 'EXECUTANDO', 'OK', 'PARCIAL', 'ERRO')),   -- PARCIAL: principal ok, cópia não
  pedido_por    uuid REFERENCES usuario(id),
  pedido_em     timestamptz NOT NULL DEFAULT now(),
  iniciado_em   timestamptz,
  concluido_em  timestamptz,
  arquivo       varchar(200),
  tamanho_bytes bigint,
  copia_pasta   varchar(300),                         -- segunda cópia: pasta usada (vazio = sem segunda cópia)
  copia_ok      boolean,
  mensagem      text
);
CREATE INDEX IF NOT EXISTS ix_backup_execucao_pendente ON backup_execucao (id) WHERE situacao = 'PENDENTE';

-- Situação do serviço de backup (uma linha só, atualizada por ele)
CREATE TABLE IF NOT EXISTS backup_servico (
  id               int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  visto_em         timestamptz,       -- último sinal de vida do serviço
  hora             varchar(5),        -- BACKUP_HORA
  dias             int,               -- BACKUP_DIAS
  meses            int,               -- BACKUP_MESES
  principal_livre  bigint,            -- espaço livre na pasta principal (bytes)
  principal_total  bigint,
  pastas           jsonb,             -- pastas disponíveis para a segunda cópia (dentro de BACKUP_DESTINOS)
  pastas_em        timestamptz
);

INSERT INTO configuracao (chave, grupo, rotulo, descricao, tipo, valor, ordem) VALUES
 ('backup_copia_pasta', 'BACKUP', 'Pasta da segunda cópia',
  'Pasta do servidor, dentro de BACKUP_DESTINOS (padrão /mnt), onde cada backup também é gravado. Precisa ser um disco ou compartilhamento diferente do backup principal. Vazio = sem segunda cópia.',
  'TEXTO', NULL, 1)
ON CONFLICT (chave) DO NOTHING;

GRANT SELECT, INSERT ON backup_execucao TO sisti_app;
GRANT SELECT ON backup_servico TO sisti_app;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') THEN
    GRANT SELECT ON backup_execucao, backup_servico TO sisti_leitura;
  END IF;
END $$;
