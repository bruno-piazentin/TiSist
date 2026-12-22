#!/bin/sh
# Backup do banco SisTI (pg_dump formato custom), rodando no serviço "backup".
# - Um backup ao iniciar e depois todo dia em BACKUP_HORA.
# - Diários:  /backups/sisti-AAAAMMDD-HHMM.dump, guardados por BACKUP_DIAS dias.
# - Mensais:  o primeiro backup de cada mês é copiado para /backups/mensal/sisti-AAAAMM.dump,
#             guardado por BACKUP_MESES meses (0 desliga).
# - Cada arquivo é conferido (o pg_restore precisa ler o arquivo inteiro) e ganha um .sha256,
#   para conferir a cópia antes de restaurar em outro servidor.
# - /backups/ULTIMO-BACKUP.txt diz quando foi o último backup bom.
# Recuperação: docs/RECUPERAR-BANCO.md
set -u
HORA="${BACKUP_HORA:-02:00}"
DIAS="${BACKUP_DIAS:-30}"
MESES="${BACKUP_MESES:-12}"

log() { echo "$(date '+%F %T') $*"; }

backup() {
  arq="/backups/sisti-$(date +%Y%m%d-%H%M).dump"
  if ! pg_dump -Fc -f "$arq.tmp"; then
    rm -f "$arq.tmp"; log "ERRO: backup falhou (pg_dump)" >&2; return
  fi
  # Conferência: o pg_restore precisa ler o arquivo inteiro (pega arquivo cortado ou incompleto)
  if ! pg_restore -f /dev/null "$arq.tmp" 2>/dev/null; then
    rm -f "$arq.tmp"; log "ERRO: backup gerado está ilegível; descartado" >&2; return
  fi
  mv "$arq.tmp" "$arq"
  (cd /backups && sha256sum "$(basename "$arq")" > "$(basename "$arq").sha256")
  tam="$(du -h "$arq" | cut -f1)"
  log "backup ok: $arq ($tam)"
  printf 'Último backup bom: %s\nArquivo: %s\nTamanho: %s\n' "$(date '+%d/%m/%Y %H:%M')" "$(basename "$arq")" "$tam" > /backups/ULTIMO-BACKUP.txt

  # Cópia mensal: a primeira do mês
  if [ "$MESES" -gt 0 ] 2>/dev/null; then
    mkdir -p /backups/mensal
    mensal="/backups/mensal/sisti-$(date +%Y%m).dump"
    if [ ! -f "$mensal" ]; then
      cp "$arq" "$mensal.tmp" && mv "$mensal.tmp" "$mensal" \
        && (cd /backups/mensal && sha256sum "$(basename "$mensal")" > "$(basename "$mensal").sha256") \
        && log "cópia mensal: $mensal"
    fi
    find /backups/mensal -name 'sisti-*.dump*' -mtime +$((MESES * 31)) -delete
  fi

  find /backups -maxdepth 1 -name 'sisti-*.dump*' -mtime +"$DIAS" -delete
}

until pg_isready -q; do sleep 5; done
backup
while true; do
  agora=$(date +%s)
  alvo=$(date -d "$(date +%Y-%m-%d) $HORA" +%s)
  [ "$alvo" -le "$agora" ] && alvo=$((alvo + 86400))
  sleep $((alvo - agora))
  backup
done
