-- SisTI: prepara um PostgreSQL NOVO (sem Docker) para receber um backup do SisTI.
-- O backup (.dump) traz tabelas, dados e permissões, mas NÃO traz os usuários de banco
-- nem as configurações deles. Este script cria:
--   sisti_owner    dono do banco (quem restaura e roda os scripts de atualização)
--   sisti_app      usuário que o sistema usa para conectar
--   sisti_leitura  usuário só de leitura (pgAdmin), opcional
-- e o banco "sisti" vazio, com dono sisti_owner.
--
-- Rode como superusuário (postgres), ANTES do pg_restore:
--   psql -U postgres -d postgres -v senha_owner=SENHA1 -v senha_app=SENHA2 [-v senha_leitura=SENHA3] -f criar-perfis.sql
-- Pode rodar de novo: o que já existe é mantido e as senhas são redefinidas.
-- Passo a passo completo: docs/RECUPERAR-BANCO.md

\set ON_ERROR_STOP on

\if :{?senha_owner}
\else
  \echo 'Informe as senhas: -v senha_owner=... -v senha_app=... (veja o cabeçalho deste arquivo)'
  \quit
\endif
\if :{?senha_app}
\else
  \echo 'Informe a senha do sistema: -v senha_app=...'
  \quit
\endif

SELECT 'CREATE ROLE sisti_owner LOGIN'   WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_owner') \gexec
SELECT 'CREATE ROLE sisti_app LOGIN'     WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_app') \gexec
SELECT 'CREATE ROLE sisti_leitura LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sisti_leitura') \gexec

ALTER ROLE sisti_owner PASSWORD :'senha_owner';
ALTER ROLE sisti_app   PASSWORD :'senha_app';

-- Usuário só de leitura: as mesmas configurações de db/11_usuario_leitura.sql
-- (sem senha ele existe mas não entra; a senha pode ser definida depois)
\if :{?senha_leitura}
  ALTER ROLE sisti_leitura PASSWORD :'senha_leitura';
\endif
ALTER ROLE sisti_leitura BYPASSRLS;
ALTER ROLE sisti_leitura SET default_transaction_read_only = on;
ALTER ROLE sisti_leitura SET statement_timeout = '120s';
ALTER ROLE sisti_leitura SET search_path = sisti, public;

-- Banco vazio, em UTF-8
SELECT 'CREATE DATABASE sisti OWNER sisti_owner ENCODING ''UTF8'' TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'sisti') \gexec

\echo 'Pronto: usuários sisti_owner, sisti_app e sisti_leitura e banco sisti criados. Agora rode o pg_restore.'
