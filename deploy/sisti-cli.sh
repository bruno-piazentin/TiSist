#!/usr/bin/env bash
# Comando "sisti": administração do SisTI instalado pelo instalar.sh
set -euo pipefail
DIR="${SISTI_DIR:-/opt/sisti}"
cd "$DIR" 2>/dev/null || { echo "SisTI não encontrado em $DIR"; exit 1; }
DC=(docker compose -f docker-compose.producao.yml --env-file .env.producao)

ultima_versao() { git tag -l "v*" --sort=-v:refname | head -1; }
versao_instalada() { git describe --tags --exact-match 2>/dev/null || git describe --tags --always 2>/dev/null || echo "?"; }
fazer_backup() {
  # Mesmo cuidado do backup diário: grava em .tmp, confere se o pg_restore lê o arquivo e gera o .sha256
  "${DC[@]}" exec -T backup sh -c "n=sisti-$(date +%Y%m%d-%H%M)-${1:-manual}.dump; cd /backups &&
    pg_dump -Fc -f \"\$n.tmp\" && pg_restore -f /dev/null \"\$n.tmp\" && mv \"\$n.tmp\" \"\$n\" &&
    sha256sum \"\$n\" > \"\$n.sha256\" && echo \"backup: /backups/\$n (\$(du -h \"\$n\" | cut -f1))\" ||
    { rm -f \"\$n.tmp\"; echo 'ERRO: backup falhou' >&2; exit 1; }"
}
# Nome de backup aceito pelos comandos: sisti-....dump ou mensal/sisti-....dump (sem outras pastas)
arquivo_backup() {
  [[ "$1" =~ ^(mensal/)?sisti-[A-Za-z0-9._-]+\.dump$ ]] || { echo "Nome inválido: $1 (veja: sisti backups)"; exit 1; }
  "${DC[@]}" exec -T backup test -f "/backups/$1" || { echo "Backup não encontrado: $1 (veja: sisti backups)"; exit 1; }
}
migrar() { "${DC[@]}" exec -T db sh /sql/migrar.sh; }

case "${1:-ajuda}" in
  status)    "${DC[@]}" ps --format 'table {{.Service}}\t{{.Status}}' ;;
  logs)      "${DC[@]}" logs --tail "${3:-100}" -f "${2:-app}" ;;
  iniciar)   "${DC[@]}" up -d ;;
  parar)     "${DC[@]}" stop ;;
  reiniciar) "${DC[@]}" restart ;;
  versao)
    echo "Instalada:    $(versao_instalada)"
    if git fetch -q --tags origin 2>/dev/null; then
      u="$(ultima_versao)"; echo "Mais recente: ${u:-nenhuma publicada}"
      [[ -n "$u" && "$u" != "$(versao_instalada)" ]] && echo "Para instalar: sisti atualizar"
      echo; echo "Versões publicadas:"; git tag -l "v*" --sort=-v:refname | head -10 | sed "s/^/  /"
    else
      echo "(sem acesso ao GitHub para verificar versões novas)"
    fi ;;
  atualizar)
    git config core.fileMode false
    git fetch -q --tags origin || { echo "Não consegui acessar o GitHub."; exit 1; }
    alvo="${2:-$(ultima_versao)}"
    [[ -n "$alvo" ]] || { echo "Nenhuma versão publicada no GitHub."; exit 1; }
    git rev-parse -q --verify "refs/tags/$alvo^{commit}" >/dev/null || {
      echo "A versão $alvo não existe. Publicadas:"; git tag -l "v*" --sort=-v:refname | head -10 | sed "s/^/  /"; exit 1; }
    echo ">> de $(versao_instalada) para $alvo"
    echo ">> backup antes de atualizar"; fazer_backup "antes-$alvo"
    git -c advice.detachedHead=false checkout -q "$alvo" || {
      echo "Há arquivos alterados à mão em $DIR (veja: git -C $DIR status). Nada foi mudado."; exit 1; }
    "${DC[@]}" build -q app
    "${DC[@]}" up -d db && migrar
    "${DC[@]}" up -d
    install -m 755 deploy/sisti-cli.sh /usr/local/bin/sisti 2>/dev/null || true
    echo "SisTI $alvo instalado. Para voltar: sisti atualizar VERSAO_ANTERIOR (e, se o banco mudou, sisti restaurar o backup acima)" ;;
  migrar) migrar ;;
  leitura)
    # Gera (ou troca) a senha do usuário de banco só de leitura, para o pgAdmin
    migrar >/dev/null
    senha="$(openssl rand -hex 16)"
    echo "ALTER ROLE sisti_leitura PASSWORD '$senha';" | "${DC[@]}" exec -T db psql -U sisti_owner -d sisti -v ON_ERROR_STOP=1 -q
    umask 077; sed -i "/^DB_LEITURA_PASSWORD=/d" .env.producao; echo "DB_LEITURA_PASSWORD=$senha" >> .env.producao
    echo "Usuário de banco só de leitura (pgAdmin):"
    echo "  Usuário: sisti_leitura"
    echo "  Senha:   $senha"
    echo "(guardada em $DIR/.env.producao; rodar de novo gera outra senha e invalida a anterior)" ;;
  sql)
    [[ -f "${2:-}" ]] || { echo "uso: sisti sql db/ARQUIVO.sql"; exit 1; }
    "${DC[@]}" exec -T db psql -U sisti_owner -d sisti -v ON_ERROR_STOP=1 -1 -f "/sql/$(basename "$2")" ;;
  backup) fazer_backup manual ;;
  backups)
    echo "Pasta no servidor: $(grep -E '^BACKUP_PASTA=' .env.producao | cut -d= -f2- || echo ./backups)"
    "${DC[@]}" exec -T backup sh -c 'cat /backups/ULTIMO-BACKUP.txt 2>/dev/null; echo
      echo "Diários:"; ls -lh /backups/sisti-*.dump 2>/dev/null | awk "{print \"  \" \$9 \"  \" \$5}" | sed "s#/backups/##"
      echo "Mensais:"; ls -lh /backups/mensal/sisti-*.dump 2>/dev/null | awk "{print \"  \" \$9 \"  \" \$5}" | sed "s#/backups/##"' ;;
  testar-backup)
    # Restaura o backup num banco temporário, confere os dados e apaga o banco temporário. Não mexe no banco em uso.
    alvo="${2:-$("${DC[@]}" exec -T backup sh -c 'ls -1t /backups/sisti-*.dump 2>/dev/null | head -1 | xargs -r basename')}"
    [[ -n "$alvo" ]] || { echo "Nenhum backup encontrado."; exit 1; }
    arquivo_backup "$alvo"
    echo ">> testando $alvo"
    "${DC[@]}" exec -T -e ARQ="/backups/$alvo" backup sh -c '
      set -e; T=sisti_teste_restauracao
      if [ -f "$ARQ.sha256" ]; then
        (cd "$(dirname "$ARQ")" && sha256sum -c -s "$(basename "$ARQ").sha256") || { echo "ERRO: o arquivo não confere com o .sha256 (corrompido)" >&2; exit 1; }
        echo "   arquivo íntegro (sha256 confere)"
      fi
      dropdb --if-exists "$T"; createdb "$T"
      trap "dropdb --if-exists $T" EXIT
      pg_restore --no-owner --exit-on-error -d "$T" "$ARQ"
      psql -d "$T" -qAt -F " " -c "SELECT
        (SELECT count(*) FROM sisti.equipamento), (SELECT count(*) FROM sisti.chamado),
        (SELECT count(*) FROM sisti.usuario), (SELECT count(*) FROM sisti.loja),
        (SELECT max(arquivo) FROM public.sisti_migracao)" | {
        read -r eq ch us lj mig
        echo "   restaurado num banco temporário: $eq equipamentos, $ch chamados, $us usuários, $lj lojas"
        echo "   último script de banco: $mig"
      }'
    echo "Backup OK: pode ser restaurado. (O banco temporário já foi apagado.)" ;;
  restaurar)
    [[ -n "${2:-}" ]] || { echo "uso: sisti restaurar sisti-AAAAMMDD-HHMM.dump   ou   sisti restaurar mensal/sisti-AAAAMM.dump   (veja: sisti backups)"; exit 1; }
    arquivo_backup "$2"
    read -r -p "Isso substitui TODOS os dados atuais pelo backup $2. Digite RESTAURAR para confirmar: " c
    [[ "$c" == RESTAURAR ]] || { echo "cancelado"; exit 1; }
    echo ">> backup do estado atual, por segurança"
    if ! fazer_backup "antes-restaurar"; then
      read -r -p "Não consegui fazer backup do estado atual. Restaurar mesmo assim? Digite SIM: " c
      [[ "$c" == SIM ]] || { echo "cancelado"; exit 1; }
    fi
    "${DC[@]}" stop app
    "${DC[@]}" exec -T backup pg_restore --clean --if-exists --single-transaction -d sisti "/backups/$2"
    # Backup de versão anterior (ex.: servidor novo com a última versão): aplica os scripts de banco que faltam
    migrar
    "${DC[@]}" start app
    echo "Restaurado." ;;
  certificado)
    "${DC[@]}" cp proxy:/data/caddy/pki/authorities/local/root.crt "$DIR/sisti-ca.crt" && echo "$DIR/sisti-ca.crt" ;;
  *)
    cat <<'EOF'
sisti status              situação dos serviços
sisti logs [serviço]      acompanha o log (app, db, proxy, backup)
sisti iniciar | parar | reiniciar
sisti versao              versão instalada e versões publicadas
sisti atualizar [vX.Y.Z]  instala a última versão (ou a indicada); faz backup antes
sisti migrar              aplica scripts de banco pendentes (o atualizar já faz)
sisti leitura             gera a senha do usuário só de leitura (pgAdmin)
sisti sql db/ARQ.sql      roda um script avulso no banco
sisti backup              faz um backup agora
sisti backups             mostra a pasta, o último backup bom e os backups diários e mensais
sisti testar-backup [ARQ] restaura o backup (o mais recente, se omitido) num banco temporário e confere
sisti restaurar ARQUIVO   restaura um backup (substitui os dados atuais; faz backup antes)
                          recuperação em outro servidor: docs/RECUPERAR-BANCO.md
sisti certificado         exporta de novo o certificado (sisti-ca.crt)
EOF
  ;;
esac
