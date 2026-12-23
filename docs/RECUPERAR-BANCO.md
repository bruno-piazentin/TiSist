# Backup e recuperação do banco do SisTI

Este guia explica onde ficam os backups do SisTI, como conferir se estão bons e como recuperar o banco:
- no mesmo servidor;
- num servidor novo com o SisTI;
- num PostgreSQL novo, sem Docker (Linux ou Windows).

Os comandos `sisti ...` rodam no servidor do SisTI (hoje o 10.10.4.14), como root ou com `sudo`.

---

## 1. O que roda sozinho

O serviço `backup` (um dos contêineres do SisTI) faz tudo sem intervenção:

| Quando | O que grava | Por quanto tempo |
|---|---|---|
| Todo dia às 02:00 (`BACKUP_HORA`) e quando o serviço inicia | `sisti-AAAAMMDD-HHMM.dump` | 30 dias (`BACKUP_DIAS`) |
| Primeiro backup de cada mês | `mensal/sisti-AAAAMM.dump` | 12 meses (`BACKUP_MESES`) |
| Antes de cada `sisti atualizar` | `sisti-AAAAMMDD-HHMM-antes-vX.Y.Z.dump` | 30 dias |
| Antes de cada `sisti restaurar` | `sisti-AAAAMMDD-HHMM-antes-restaurar.dump` | 30 dias |
| Quando você roda `sisti backup` | `sisti-AAAAMMDD-HHMM-manual.dump` | 30 dias |
| Quando alguém clica em **Fazer backup agora** (Parâmetros → Backup) | `sisti-AAAAMMDD-HHMM-tela.dump` | 30 dias |

Cuidados que a rotina já toma:
- **Cada arquivo é conferido:** depois de gravar, o arquivo é lido por inteiro. Se estiver cortado ou ilegível, é
  descartado e o erro aparece em `sisti logs backup`.
- **Cada arquivo tem uma impressão digital** (`.sha256`). Ela permite conferir, depois de copiar o arquivo para
  outro lugar, que a cópia é idêntica.
- **O arquivo `ULTIMO-BACKUP.txt`** diz quando foi o último backup bom.
- **O backup traz tudo o que está no banco:** cadastros, chamados, histórico, custos, agenda, fotos dos PDVs e
  parâmetros. Ele **não** traz os usuários de banco (`sisti_app`, `sisti_leitura`), que são do servidor
  PostgreSQL. A recuperação abaixo trata disso.

O formato é o *custom* do PostgreSQL (`pg_dump -Fc`). O backup é feito com o PostgreSQL **16** e só pode ser
restaurado em PostgreSQL **16 ou mais novo**.

---

## 2. Onde salvar os backups

Hoje os backups ficam na pasta definida em `BACKUP_PASTA`, no arquivo `/opt/sisti/.env.producao`. Se ninguém
mudou, é `/opt/sisti/backups`, **no mesmo disco do servidor**. Para ver a pasta atual:

```bash
sisti backups
```

**Um backup no mesmo disco não serve se o servidor for perdido** (disco queimado, servidor roubado, vírus). A
recomendação é:

1. **Pasta principal num NAS ou compartilhamento de rede**, montado no servidor em `/mnt/backup-sisti`.
2. **Segunda cópia em outro disco ou compartilhamento**, escolhida na tela Parâmetros → Backup (seção 2.3).
   O SisTI grava cada backup nos dois lugares e confere as duas cópias.
3. De preferência, **uma cópia fora da empresa ou desconectada** (outro prédio, nuvem ou disco externo trocado
   semanalmente), copiando uma das duas pastas.

### 2.1 Montar um compartilhamento Windows (ou NAS com SMB) em `/mnt/backup-sisti`

Exemplo para o compartilhamento `\\servidor-arquivos\backup\sisti`. Troque pelo caminho real. Crie no Windows
ou no NAS um usuário só para isso, com permissão de escrita apenas nessa pasta.

```bash
sudo apt-get install -y cifs-utils
sudo mkdir -p /mnt/backup-sisti

# Senha do compartilhamento num arquivo que só o root lê (não vai para o fstab)
sudo sh -c 'cat > /root/.credenciais-backup-sisti <<EOF
username=USUARIO_DO_COMPARTILHAMENTO
password=SENHA_DO_COMPARTILHAMENTO
domain=DOMINIO_OU_WORKGROUP
EOF'
sudo chmod 600 /root/.credenciais-backup-sisti

# Montagem automática a cada inicialização
echo '//servidor-arquivos/backup/sisti /mnt/backup-sisti cifs credentials=/root/.credenciais-backup-sisti,uid=0,gid=0,file_mode=0600,dir_mode=0700,_netdev,nofail 0 0' | sudo tee -a /etc/fstab
sudo mount -a
df -h /mnt/backup-sisti        # deve mostrar o compartilhamento, não o disco local
```

Se for um NAS com NFS, a linha do `/etc/fstab` fica assim:
`nas:/volume1/sisti /mnt/backup-sisti nfs _netdev,nofail 0 0`.

### 2.2 Apontar o SisTI para a nova pasta

```bash
cd /opt/sisti
sudo sed -i 's#^BACKUP_PASTA=.*#BACKUP_PASTA=/mnt/backup-sisti#' .env.producao
sudo cp -a backups/. /mnt/backup-sisti/      # leva os backups que já existem
sisti iniciar                                # recria o serviço de backup com a pasta nova (faz um backup na hora)
sisti backups                                # confira: pasta /mnt/backup-sisti e um backup de agora
```

**Atenção:** se o compartilhamento cair, `/mnt/backup-sisti` vira uma pasta vazia do disco local e o backup
continua sendo gravado ali, sem avisar. Rode `df -h /mnt/backup-sisti` e `sisti backups` uma vez por semana.

### 2.3 Segunda cópia (redundância), escolhida na tela

Além da pasta principal, cada backup pode ser gravado também numa **segunda pasta, em outro disco ou
compartilhamento**. Assim o mesmo backup fica em dois lugares, e a perda de um deles não leva os backups junto.

1. **Monte o segundo destino dentro de `/mnt`** no servidor, numa pasta própria, por exemplo `/mnt/copia-sisti`.
   Use o mesmo procedimento da seção 2.1, trocando o compartilhamento e a pasta. Pode ser outro NAS, outro
   compartilhamento do Windows ou um HD externo. Não pode ser o mesmo disco da pasta principal.
2. No SisTI, abra **Parâmetros → Backup** e clique em **Atualizar lista de pastas**.
3. Em **Pasta da segunda cópia**, escolha `/mnt/copia-sisti`. Se quiser, informe uma subpasta (ex.: `sisti`),
   que é criada sozinha. Clique em **Salvar**.
4. Clique em **Fazer backup agora** e confira, em **Últimos backups**, a coluna **Segunda cópia: conferida**.

Como a segunda cópia funciona:
- Vale para **todo backup**: o diário, o mensal, o `sisti backup`, o de antes de atualizar e o da tela.
- Cada arquivo copiado é **conferido pelo `.sha256`**. Se a cópia não bater, ela é apagada e a tela mostra
  **Só na pasta principal**, com o motivo.
- Se a segunda pasta ficar fora do ar, os backups que faltarem nela são **copiados no backup seguinte**.
- A segunda pasta segue a mesma retenção da principal (`BACKUP_DIAS` e `BACKUP_MESES`).
- **Proteção contra NAS caído:** se o compartilhamento cair, `/mnt/copia-sisti` vira uma pasta comum do disco
  local. O serviço percebe que a pasta não está mais num disco montado à parte e **recusa a cópia**, em vez de
  gravá-la no disco do próprio servidor. O aviso aparece na tela, na lista de backups.
- Pastas no mesmo disco da pasta principal também são recusadas: não seriam redundância.
- A lista de pastas é atualizada sozinha a cada hora, e na hora com o botão.

As pastas oferecidas são as de `/mnt`. Para usar outra raiz (ex.: `/media`, onde alguns sistemas montam HDs
externos), troque `BACKUP_DESTINOS` no `.env.producao` e rode `sisti iniciar`.

### 2.4 Cópia numa pasta do seu computador, escolhida na tela

Uma pasta do computador de quem usa o SisTI (ex.: `C:\BackupSisTI`) também pode receber o backup, sem configurar
nada no servidor. Quem grava é o **navegador**, então só funciona com o SisTI aberto nesse computador, no
**Google Chrome ou no Microsoft Edge** (não funciona no Firefox nem no celular). O backup automático do servidor
continua igual e não depende desta cópia.

1. No computador, crie a pasta (ex.: `C:\BackupSisTI`).
2. No SisTI, abra **Parâmetros → Backup**, em **Cópia neste computador**:
   - informe o **nome deste computador** (ex.: `Desktop TI`): ele identifica a máquina no registro das cópias;
   - escolha quantos backups **manter na pasta** (padrão: os 7 mais recentes);
   - clique em **Escolher pasta neste computador**, escolha a pasta e confirme **Permitir** (ou **Editar arquivos**).
3. Clique em **Copiar agora**. A cópia aparece em **Cópias locais registradas**.

Como funciona:
- Ao entrar no SisTI, se o **backup mais recente do servidor ainda não estiver na pasta**, aparece o aviso
  **Backup local pendente**, com o botão **Copiar agora**. Se fechar o aviso, o ícone de download fica destacado
  na barra do topo, ao lado do sino da agenda, até a cópia ser feita. Clicar no ícone abre o aviso de novo.
- Copia só o **backup mais recente** (cada backup tem o banco inteiro; não é preciso ter todos os dias).
  Depois apaga da pasta os backups do SisTI mais antigos que o limite escolhido. Outros arquivos da pasta não são tocados.
- O arquivo é **conferido pelo sha256** enquanto baixa e ganha um `.sha256` ao lado. Se não conferir ou a
  conexão cair, o arquivo não fica pela metade na pasta.
- O navegador pode pedir de novo para liberar a pasta (o aviso mostra **Liberar a pasta e copiar**). No Chrome
  e no Edge atuais, escolha **Permitir em todas as visitas** para ele parar de perguntar.
- A configuração fica **no navegador deste computador**. Outro computador, outro navegador ou outro perfil do
  Chrome precisa escolher a pasta de novo. Limpar os dados do site no navegador apaga a configuração (não os backups).
- Por segurança, o navegador não mostra o caminho completo da pasta, só o nome (ex.: `BackupSisTI`).
- Só o administrador e quem tem o grupo **Backup** fazem a cópia. Cada download fica registrado com o usuário,
  o arquivo e o nome do computador.

O arquivo tem o banco inteiro, inclusive os dados dos usuários: deixe a pasta acessível só para você. Para
restaurar a partir dele, siga as seções 4 a 6, como com qualquer outro backup.

---

## 3. Conferir os backups

| Comando | O que faz |
|---|---|
| `sisti backups` | Mostra a pasta, o último backup bom e a lista de diários e mensais |
| `sisti backup` | Faz um backup agora (conferido, com `.sha256`, e também na segunda cópia, se configurada) |
| `sisti testar-backup` | Restaura o backup mais recente num banco **temporário**, mostra quantos equipamentos, chamados, usuários e lojas vieram e apaga o banco temporário. O banco em uso não é tocado |
| `sisti testar-backup mensal/sisti-202612.dump` | O mesmo, para um backup específico |
| `sisti logs backup` | Mostra o registro do serviço de backup (`backup ok` ou `ERRO`) |

Na tela **Parâmetros → Backup** aparecem a situação do serviço de backup, os últimos backups e se a segunda
cópia foi conferida.

**Rode `sisti testar-backup` uma vez por mês** e compare os números com o sistema. Um backup que nunca foi testado
não é garantia de recuperação.

---

## 4. Recuperar no mesmo servidor

Use quando o servidor está funcionando, mas os dados precisam voltar a um ponto anterior: exclusão errada,
atualização com problema, banco corrompido.

```bash
sisti backups                                  # escolha o arquivo
sisti testar-backup sisti-20261221-0200.dump   # opcional: confere antes
sisti restaurar sisti-20261221-0200.dump       # ou: sisti restaurar mensal/sisti-202611.dump
```

O `sisti restaurar` pede que você digite `RESTAURAR` e então:
1. faz um backup do estado atual (`...-antes-restaurar.dump`), para poder desfazer;
2. para o sistema, substitui **todos** os dados pelos do backup e aplica os scripts de banco que faltarem;
3. inicia o sistema de novo.

**Tudo o que foi lançado depois do horário do backup se perde.** Avise os usuários antes.

---

## 5. Recuperar num servidor novo com o SisTI (recomendado em caso de perda do servidor)

Use quando o servidor foi perdido ou vai ser trocado. É o caminho mais simples: o instalador cria os usuários do
banco e todo o resto, e depois o backup substitui os dados.

1. **Prepare o servidor novo** (Ubuntu ou Debian), com o mesmo IP do antigo se possível. Assim não é preciso
   mudar o DNS.
2. **Monte a pasta dos backups** (seção 2.1). Se o NAS também foi perdido, crie a pasta `/mnt/backup-sisti` e
   copie para ela, da cópia externa, o arquivo `.dump` escolhido **e** o `.sha256` dele.
3. **Confira o arquivo copiado:**
   ```bash
   cd /mnt/backup-sisti && sha256sum -c sisti-20261221-0200.dump.sha256     # deve responder: OK
   ```
4. **Instale o SisTI.** Quando perguntar a pasta dos backups, responda `/mnt/backup-sisti`:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/bruno-piazentin/TiSist/main/instalar.sh | sudo bash
   ```
   O instalador gera senhas novas e um administrador provisório. Não é preciso ter o `.env.producao` antigo.
5. **Restaure:**
   ```bash
   sisti backups
   sisti restaurar sisti-20261221-0200.dump
   ```
   O `sisti restaurar` também aplica os scripts de banco da versão instalada, caso o backup seja de uma versão
   anterior.
6. **Confira:** entre no sistema com um usuário de antes da perda (as senhas dos usuários do SisTI vêm no
   backup), veja equipamentos, chamados e agenda, e rode `sisti testar-backup` depois do primeiro backup do
   servidor novo.
7. **Termine a instalação:** certificado nos computadores e celulares (passo 5 do
   [IMPLANTACAO.md](IMPLANTACAO.md)). Se o servidor mudou de IP ou de nome, ajuste também o DNS (passo 2).
   Se usava o pgAdmin, rode `sisti leitura` para gerar a senha do usuário só de leitura.
8. **Informe de novo o token do Zabbix** em **Parâmetros**. O endereço do Zabbix vem no backup, mas o token é
   guardado criptografado com uma chave do servidor (`JWT_SECRET`), e o servidor novo tem outra chave.

Os usuários precisam entrar de novo no sistema (a sessão antiga não vale no servidor novo).

---

## 6. Recuperar num PostgreSQL novo, sem Docker

Use para ter os dados num servidor PostgreSQL comum: um servidor de banco da empresa, uma máquina Windows para
consulta ou um ambiente de contingência. O PostgreSQL precisa ser da **versão 16 ou mais nova**.

Este procedimento foi ensaiado: um backup foi restaurado num PostgreSQL vazio, os números de equipamentos,
chamados, usuários, movimentações e agenda conferiram, e o sistema funcionou ligado ao banco restaurado.

Você vai precisar de:
- o arquivo `.dump` escolhido e o `.sha256` dele;
- o arquivo [deploy/recuperacao/criar-perfis.sql](../deploy/recuperacao/criar-perfis.sql), que está no
  repositório do SisTI;
- a senha do usuário `postgres` do PostgreSQL novo;
- três senhas novas, que você define agora: dono do banco (`sisti_owner`), sistema (`sisti_app`) e leitura
  (`sisti_leitura`). Use só letras e números, porque a senha do sistema vai dentro de um endereço de conexão.

### 6.1 Linux

```bash
# 1. Conferir o arquivo
sha256sum -c sisti-20261221-0200.dump.sha256          # deve responder: OK

# 2. Criar os usuários de banco e o banco vazio "sisti"
sudo -u postgres psql -d postgres \
  -v senha_owner=SENHA_DONO -v senha_app=SENHA_SISTEMA -v senha_leitura=SENHA_LEITURA \
  -f criar-perfis.sql

# 3. Restaurar (para no primeiro erro)
sudo -u postgres pg_restore -d sisti --exit-on-error sisti-20261221-0200.dump

# 4. Conferir
sudo -u postgres psql -d sisti -c "SELECT (SELECT count(*) FROM sisti.equipamento) AS equipamentos,
  (SELECT count(*) FROM sisti.chamado) AS chamados, (SELECT count(*) FROM sisti.usuario) AS usuarios,
  (SELECT max(arquivo) FROM public.sisti_migracao) AS ultimo_script"
```

Se o `sudo -u postgres` não tiver acesso ao arquivo, copie o `.dump` e o `criar-perfis.sql` para `/tmp` antes.

### 6.2 Windows

No **Prompt de Comando**, na pasta onde estão o `.dump` e o `criar-perfis.sql`. Troque `16` pela versão
instalada:

```bat
set PG="C:\Program Files\PostgreSQL\16\bin"

:: 1. Conferir o arquivo: compare o resultado com o texto do arquivo .sha256 (os mesmos 64 caracteres)
certutil -hashfile sisti-20261221-0200.dump SHA256
type sisti-20261221-0200.dump.sha256

:: 2. Criar os usuários de banco e o banco vazio "sisti" (pede a senha do postgres)
%PG%\psql.exe -U postgres -d postgres -v senha_owner=SENHA_DONO -v senha_app=SENHA_SISTEMA -v senha_leitura=SENHA_LEITURA -f criar-perfis.sql

:: 3. Restaurar
%PG%\pg_restore.exe -U postgres -d sisti --exit-on-error sisti-20261221-0200.dump

:: 4. Conferir
%PG%\psql.exe -U postgres -d sisti -c "SELECT count(*) AS equipamentos FROM sisti.equipamento"
```

Também dá para restaurar pelo **pgAdmin**, conectado como `postgres`. A *Query Tool* não roda o
`criar-perfis.sql`, que usa comandos próprios do `psql`. Rode no banco `postgres` este SQL equivalente, com as
suas senhas:

```sql
CREATE ROLE sisti_owner   LOGIN PASSWORD 'SENHA_DONO';
CREATE ROLE sisti_app     LOGIN PASSWORD 'SENHA_SISTEMA';
CREATE ROLE sisti_leitura LOGIN PASSWORD 'SENHA_LEITURA' BYPASSRLS;
ALTER ROLE sisti_leitura SET default_transaction_read_only = on;
ALTER ROLE sisti_leitura SET statement_timeout = '120s';
ALTER ROLE sisti_leitura SET search_path = sisti, public;
```

Depois, num comando separado (o pgAdmin não cria banco junto com outros comandos):

```sql
CREATE DATABASE sisti OWNER sisti_owner ENCODING 'UTF8' TEMPLATE template0;
```

Por fim, clique com o botão direito no banco `sisti`, escolha **Restore...**, selecione o arquivo `.dump` e
restaure.

### 6.3 Depois de restaurar

- **Para consultar pelo pgAdmin:** conecte com o usuário `sisti_leitura`. Ele lê todas as lojas e não altera
  nada.
- **Para o SisTI usar este banco:** o sistema conecta com o usuário `sisti_app`:
  `DATABASE_URL=postgres://sisti_app:SENHA_SISTEMA@ENDERECO_DO_SERVIDOR:5432/sisti`.
  Libere o acesso no `pg_hba.conf` e no firewall só para o servidor do SisTI.
- **Atualizações de versão:** os scripts de banco das versões novas precisam rodar como `postgres`, porque
  alguns mexem em usuários de banco:
  `DATABASE_ADMIN_URL=postgres://postgres:SENHA@ENDERECO:5432/sisti sh db/migrar.sh` (na pasta do SisTI).
- **Backup deste banco novo:** a rotina automática da seção 1 só existe no servidor do SisTI com Docker. Se este
  PostgreSQL passar a ser o banco principal, agende um `pg_dump -Fc` diário nele, por exemplo no `cron` (Linux)
  ou no Agendador de Tarefas (Windows).

---

## 7. Problemas comuns

| Sintoma | Causa e solução |
|---|---|
| `pg_restore: error: unsupported version (1.15) in file header` | O PostgreSQL novo é mais antigo que o 16. Instale o 16 ou mais novo |
| `role "sisti_app" does not exist` | Faltou o passo do `criar-perfis.sql` (seção 6) |
| `database "sisti" already exists` ao rodar o `criar-perfis.sql` | Não é erro: o banco é mantido. Se ele já tem dados, use outro servidor ou apague o banco antes (`DROP DATABASE sisti;`), com cuidado |
| `sha256sum` diz `FAILED`, ou o `certutil` mostra outro valor | A cópia está corrompida. Copie de novo ou use outro backup |
| `sisti backups` não mostra backup de hoje | Veja `sisti logs backup`. Se aparecer erro de permissão, confira a pasta e a montagem (`df -h /mnt/backup-sisti`) |
| Depois de restaurar, alguém não consegue entrar | As senhas são as da data do backup. Um administrador define uma nova senha em **Cadastros → Usuários** |
| Zabbix sem conexão depois de recuperar em outro servidor | Informe o token de novo em **Parâmetros** (seção 5, passo 8) |
| `ERROR: role "sisti_owner" already exists` no pgAdmin | O usuário já existe nesse servidor. Pule a linha dele e rode as outras |
