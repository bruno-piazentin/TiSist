#!/bin/sh
# Backup do banco SisTI (pg_dump formato custom), rodando no serviço "backup".
# - Um backup ao iniciar e depois todo dia em BACKUP_HORA.
# - Diários:  /backups/sisti-AAAAMMDD-HHMM.dump, guardados por BACKUP_DIAS dias.
# - Mensais:  o primeiro backup de cada mês é copiado para /backups/mensal/sisti-AAAAMM.dump,
#             guardado por BACKUP_MESES meses (0 desliga).
# - Cada arquivo é conferido (o pg_restore precisa ler o arquivo inteiro) e ganha um .sha256,
#   para conferir a cópia antes de restaurar em outro servidor.
# - /backups/ULTIMO-BACKUP.txt diz quando foi o último backup bom.
# - Segunda cópia (redundância): se a tela Parâmetros tiver uma pasta escolhida (dentro de /destinos, que é a
#   BACKUP_DESTINOS do servidor), todo backup também é gravado lá e conferido pelo sha256. Backups que faltarem
#   na segunda pasta (ela estava fora do ar, por exemplo) são copiados no backup seguinte.
#   A pasta precisa estar num disco ou compartilhamento montado à parte: se o NAS cair, a pasta vira uma pasta
#   comum do disco local, e a cópia é recusada em vez de ser gravada no lugar errado.
# - Pedidos da tela (Fazer backup agora, Atualizar lista de pastas) chegam pela tabela backup_execucao e são
#   conferidos a cada 10 segundos.
# Uso:  sh /backup.sh            serviço (fica rodando)
#       sh /backup.sh agora ROT  um backup agora (comando "sisti backup"); ROT entra no nome do arquivo
# Recuperação: docs/RECUPERAR-BANCO.md
set -u
HORA="${BACKUP_HORA:-02:00}"
DIAS="${BACKUP_DIAS:-30}"
MESES="${BACKUP_MESES:-12}"
B="${SISTI_BACKUPS:-/backups}"      # pasta principal
D="${SISTI_DESTINOS:-/destinos}"    # onde ficam as pastas que podem receber a segunda cópia

log() { echo "$(date '+%F %T') $*"; }
# SQL pela entrada padrão; variáveis com -v nome=valor e :'nome' no SQL. Erro do banco não derruba o serviço.
sql() { PGCLIENTENCODING=UTF8 psql -XAtq -v ON_ERROR_STOP=1 "$@" 2>/dev/null; }
so_digitos() { echo "${1:-}" | tr -cd '0-9'; }
dispositivo() { stat -c %d "$1" 2>/dev/null; }
espaco() { df -Pk "$1" 2>/dev/null | awk 'NR==2 { printf "%.0f %.0f", $4 * 1024, $2 * 1024 }'; }

# ------------------------------------------------------------ segunda cópia
ERRO_COPIA=""; DEST_COPIA=""; REL_COPIA=""
# Pasta da segunda cópia escolhida na tela: deixa em DEST_COPIA o caminho completo (vazio = sem segunda cópia)
# e em REL_COPIA o nome como está na tela. Em caso de problema, deixa o motivo em ERRO_COPIA.
pasta_copia() {
  ERRO_COPIA=""; DEST_COPIA=""
  rel=$(echo "SELECT coalesce(valor, '') FROM sisti.configuracao WHERE chave = 'backup_copia_pasta'" | sql)
  rel=$(echo "$rel" | sed 's#^/*##; s#/*$##'); REL_COPIA="$rel"
  [ -n "$rel" ] || return 0
  case "$rel" in
    *..*|*[!A-Za-z0-9._\ /-]*) ERRO_COPIA="nome de pasta inválido: $rel"; return 0 ;;
  esac
  alvo="$D/$rel"
  # Parte da pasta que já existe (as subpastas que faltam são criadas dentro dela)
  existe="$alvo"
  while [ ! -d "$existe" ] && [ "$existe" != "$D" ]; do existe=$(dirname "$existe"); done
  real=$(realpath "$existe" 2>/dev/null); raiz=$(realpath "$D" 2>/dev/null)
  if [ "$existe" = "$D" ] || [ -z "$real" ] || [ "${real#"$raiz"/}" = "$real" ]; then
    ERRO_COPIA="a pasta $rel não existe no servidor (o disco ou compartilhamento está montado?)"; return 0
  fi
  dev=$(dispositivo "$existe")
  if [ "$dev" = "$(dispositivo "$B")" ]; then
    ERRO_COPIA="a pasta $rel fica no mesmo disco do backup principal: escolha outro disco ou compartilhamento"; return 0
  fi
  if [ "$dev" = "$(dispositivo "$D")" ]; then
    ERRO_COPIA="a pasta $rel não está num disco ou compartilhamento montado (se for um NAS, ele pode ter caído)"; return 0
  fi
  if ! mkdir -p "$alvo" 2>/dev/null || [ ! -w "$alvo" ]; then
    ERRO_COPIA="sem permissão para gravar em $rel"; return 0
  fi
  DEST_COPIA="$alvo"
}

# Copia para a segunda pasta os backups que faltam nela (diários e mensais), conferindo o sha256, e aplica a mesma
# retenção da pasta principal. Deixa em COPIADOS e FALHAS_COPIA o resultado.
COPIADOS=0; FALHAS_COPIA=0
sincronizar() {
  dest="$1"; COPIADOS=0; FALHAS_COPIA=0
  for f in "$B"/sisti-*.dump "$B"/mensal/sisti-*.dump; do
    [ -f "$f" ] || continue
    rel=${f#"$B"/}; alvo="$dest/$rel"
    [ -f "$alvo" ] && [ -f "$alvo.sha256" ] && continue
    mkdir -p "$(dirname "$alvo")" || { FALHAS_COPIA=$((FALHAS_COPIA + 1)); continue; }
    if [ -f "$f.sha256" ]; then esperado=$(cut -d' ' -f1 "$f.sha256"); else esperado=$(sha256sum "$f" | cut -d' ' -f1); fi
    if cp -p "$f" "$alvo.tmp" 2>/dev/null && [ "$(sha256sum "$alvo.tmp" | cut -d' ' -f1)" = "$esperado" ]; then
      mv "$alvo.tmp" "$alvo"
      (cd "$(dirname "$alvo")" && sha256sum "$(basename "$alvo")" > "$(basename "$alvo").sha256")
      COPIADOS=$((COPIADOS + 1))
    else
      rm -f "$alvo.tmp"; FALHAS_COPIA=$((FALHAS_COPIA + 1))
    fi
  done
  [ -f "$B/ULTIMO-BACKUP.txt" ] && cp "$B/ULTIMO-BACKUP.txt" "$dest/ULTIMO-BACKUP.txt" 2>/dev/null
  find "$dest" -maxdepth 1 -name 'sisti-*.dump*' -mtime +"$DIAS" -delete 2>/dev/null
  if [ "$MESES" -gt 0 ] 2>/dev/null && [ -d "$dest/mensal" ]; then
    find "$dest/mensal" -name 'sisti-*.dump*' -mtime +$((MESES * 31)) -delete 2>/dev/null
  fi
}

# ------------------------------------------------------------ backup
concluir() {   # id situacao arquivo tamanho copia_pasta copia_ok mensagem
  [ -n "$1" ] || return 0
  sql -v id="$1" -v sit="$2" -v arq="$3" -v tam="$4" -v cp="$5" -v ok="$6" -v msg="$7" <<'SQL' >/dev/null
UPDATE sisti.backup_execucao SET situacao = :'sit', concluido_em = now(), arquivo = nullif(:'arq', ''),
       tamanho_bytes = nullif(:'tam', '')::bigint, copia_pasta = nullif(:'cp', ''), copia_ok = nullif(:'ok', '')::boolean,
       mensagem = nullif(:'msg', '')
 WHERE id = :'id'::bigint;
SQL
}

# executar_backup ORIGEM [ID do pedido]. Retorna 0 se o backup principal ficou bom.
executar_backup() {
  origem=$(echo "${1:-manual}" | tr -cd 'A-Za-z0-9._-'); id="${2:-}"
  if [ -z "$id" ]; then
    id=$(sql -v o="$origem" <<'SQL'
INSERT INTO sisti.backup_execucao (tipo, origem, situacao, iniciado_em) VALUES ('BACKUP', :'o', 'EXECUTANDO', now()) RETURNING id;
SQL
)
  fi
  case "$origem" in diario|inicio) sufixo="" ;; *) sufixo="-$origem" ;; esac
  arq="$B/sisti-$(date +%Y%m%d-%H%M)$sufixo.dump"
  [ -e "$arq" ] && arq="$B/sisti-$(date +%Y%m%d-%H%M%S)$sufixo.dump"
  nome=$(basename "$arq")
  if ! pg_dump -Fc -f "$arq.tmp"; then
    rm -f "$arq.tmp"; log "ERRO: backup falhou (pg_dump)" >&2
    concluir "$id" ERRO "" "" "" "" "O pg_dump falhou: veja o log do serviço de backup (sisti logs backup)"; return 1
  fi
  # Conferência: o pg_restore precisa ler o arquivo inteiro (pega arquivo cortado ou incompleto)
  if ! pg_restore -f /dev/null "$arq.tmp" 2>/dev/null; then
    rm -f "$arq.tmp"; log "ERRO: backup gerado está ilegível; descartado" >&2
    concluir "$id" ERRO "" "" "" "" "O arquivo gerado ficou ilegível e foi descartado"; return 1
  fi
  mv "$arq.tmp" "$arq"
  (cd "$B" && sha256sum "$nome" > "$nome.sha256")
  tam="$(du -h "$arq" | cut -f1)"; bytes=$(wc -c < "$arq" | tr -d ' ')
  log "backup ok: $arq ($tam)"
  echo "backup: $arq ($tam)"
  printf 'Último backup bom: %s\nArquivo: %s\nTamanho: %s\n' "$(date '+%d/%m/%Y %H:%M')" "$nome" "$tam" > "$B/ULTIMO-BACKUP.txt"

  # Cópia mensal: a primeira do mês
  if [ "$MESES" -gt 0 ] 2>/dev/null; then
    mkdir -p "$B/mensal"
    mensal="$B/mensal/sisti-$(date +%Y%m).dump"
    if [ ! -f "$mensal" ]; then
      cp -p "$arq" "$mensal.tmp" && mv "$mensal.tmp" "$mensal" \
        && (cd "$B/mensal" && sha256sum "$(basename "$mensal")" > "$(basename "$mensal").sha256") \
        && log "cópia mensal: $mensal"
    fi
    find "$B/mensal" -name 'sisti-*.dump*' -mtime +$((MESES * 31)) -delete
  fi
  find "$B" -maxdepth 1 -name 'sisti-*.dump*' -mtime +"$DIAS" -delete

  # Segunda cópia
  pasta_copia; dest="$DEST_COPIA"; rel_dest="$REL_COPIA"
  if [ -n "$ERRO_COPIA" ]; then
    log "AVISO: segunda cópia não feita: $ERRO_COPIA" >&2; echo "AVISO: segunda cópia não feita: $ERRO_COPIA"
    concluir "$id" PARCIAL "$nome" "$bytes" "$rel_dest" false "Segunda cópia não feita: $ERRO_COPIA"
  elif [ -z "$dest" ]; then
    concluir "$id" OK "$nome" "$bytes" "" "" ""
  else
    sincronizar "$dest"
    if [ "$FALHAS_COPIA" -eq 0 ]; then
      log "segunda cópia ok: $dest ($COPIADOS arquivo(s) copiado(s))"; echo "segunda cópia: $dest"
      concluir "$id" OK "$nome" "$bytes" "$rel_dest" true ""
    else
      log "AVISO: segunda cópia com $FALHAS_COPIA falha(s) em $dest" >&2; echo "AVISO: segunda cópia com $FALHAS_COPIA falha(s)"
      concluir "$id" PARCIAL "$nome" "$bytes" "$rel_dest" false "Segunda cópia: $FALHAS_COPIA arquivo(s) não copiado(s) ou com conferência diferente (disco cheio?)"
    fi
  fi
  return 0
}

# Um backup por vez (o comando "sisti backup" roda junto com o serviço)
com_trava() {
  if command -v flock >/dev/null 2>&1; then
    ( flock 9; "$@" ) 9>/tmp/sisti-backup.lock
  else
    "$@"
  fi
}

# ------------------------------------------------------------ situação do serviço e pastas disponíveis
sinal() {
  set -- $(espaco "$B")
  sql -v h="$HORA" -v d="$(so_digitos "$DIAS")" -v m="$(so_digitos "$MESES")" -v l="${1:-}" -v t="${2:-}" <<'SQL' >/dev/null
INSERT INTO sisti.backup_servico (id, visto_em, hora, dias, meses, principal_livre, principal_total)
VALUES (1, now(), :'h', nullif(:'d', '')::int, nullif(:'m', '')::int, nullif(:'l', '')::bigint, nullif(:'t', '')::bigint)
ON CONFLICT (id) DO UPDATE SET visto_em = now(), hora = EXCLUDED.hora, dias = EXCLUDED.dias, meses = EXCLUDED.meses,
       principal_livre = EXCLUDED.principal_livre, principal_total = EXCLUDED.principal_total;
SQL
}

# Pastas (até 3 níveis) dentro de /destinos, com espaço livre e se servem para a segunda cópia
listar_pastas() {
  dev_d=$(dispositivo "$D"); dev_b=$(dispositivo "$B")
  lista=/tmp/sisti-pastas.$$; : > "$lista"
  if [ -d "$D" ]; then
    find "$D" -mindepth 1 -maxdepth 3 -type d 2>/dev/null | sort | head -300 | while read -r p; do
      rel=${p#"$D"/}
      case "$rel" in .*|*/.*|*lost+found*|*[!A-Za-z0-9._\ /-]*) continue ;; esac
      # a subpasta "mensal" de uma pasta de backups não é uma escolha à parte
      [ "${p##*/}" = mensal ] && [ -f "${p%/*}/ULTIMO-BACKUP.txt" ] && continue
      dev=$(dispositivo "$p")
      set -- $(espaco "$p")
      [ "$dev" != "$dev_d" ] && montado=true || montado=false
      [ "$dev" = "$dev_b" ] && mesmo=true || mesmo=false
      [ -w "$p" ] && grav=true || grav=false
      printf '{"caminho":"%s","livre":%s,"total":%s,"montado":%s,"mesmo_disco_principal":%s,"gravavel":%s}\n' \
        "$rel" "${1:-null}" "${2:-null}" "$montado" "$mesmo" "$grav" >> "$lista"
    done
  fi
  json="[$(paste -sd, "$lista" 2>/dev/null)]"; rm -f "$lista"
  sql -v j="$json" <<'SQL' >/dev/null
INSERT INTO sisti.backup_servico (id, pastas, pastas_em) VALUES (1, :'j'::jsonb, now())
ON CONFLICT (id) DO UPDATE SET pastas = EXCLUDED.pastas, pastas_em = now();
SQL
}

proximo_horario() {
  agora=$(date +%s)
  alvo=$(date -d "$(date +%Y-%m-%d) $HORA" +%s)
  [ "$alvo" -le "$agora" ] && alvo=$((alvo + 86400))
  echo "$alvo"
}

# Próximo pedido da tela: "id|tipo" (marca como em execução)
pegar_pedido() {
  sql <<'SQL'
UPDATE sisti.backup_execucao SET situacao = 'EXECUTANDO', iniciado_em = now()
 WHERE id = (SELECT id FROM sisti.backup_execucao WHERE situacao = 'PENDENTE' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING id || '|' || tipo;
SQL
}

# ------------------------------------------------------------ início
if [ "${1:-}" = "agora" ]; then
  com_trava executar_backup "${2:-manual}"; exit $?
fi

until pg_isready -q; do sleep 5; done
# Execução interrompida por reinício do serviço não fica "em andamento" para sempre
echo "UPDATE sisti.backup_execucao SET situacao = 'ERRO', concluido_em = now(), mensagem = 'Interrompido: o serviço de backup foi reiniciado' WHERE situacao = 'EXECUTANDO'" | sql >/dev/null
sinal; listar_pastas
com_trava executar_backup inicio
proximo=$(proximo_horario); ultimo_sinal=0; ultimas_pastas=$(date +%s)
while true; do
  agora=$(date +%s)
  if [ "$agora" -ge "$proximo" ]; then com_trava executar_backup diario; proximo=$(proximo_horario); fi
  while pedido=$(pegar_pedido) && [ -n "$pedido" ]; do
    id=${pedido%%|*}
    case "${pedido#*|}" in
      BACKUP) log "backup pedido pela tela (execução $id)"; com_trava executar_backup tela "$id" ;;
      VERIFICAR_PASTAS) listar_pastas; concluir "$id" OK "" "" "" "" "" ;;
      *) concluir "$id" ERRO "" "" "" "" "Pedido desconhecido" ;;
    esac
  done
  agora=$(date +%s)
  if [ $((agora - ultimo_sinal)) -ge 60 ]; then sinal; ultimo_sinal=$agora; fi
  if [ $((agora - ultimas_pastas)) -ge 3600 ]; then listar_pastas; ultimas_pastas=$agora; fi
  sleep 10
done
