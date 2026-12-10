#!/bin/sh
# Tägliche Sicherung von Datenbank und Fotos nach /backups (auf dem Server: ./backups).
# Läuft im Container "backup" aus docker-compose.prod.yml.
#
#   Sofort sichern:  docker compose -f docker-compose.prod.yml exec backup sh /backup.sh now
#
# Sicherungen älter als BACKUP_KEEP_DAYS werden gelöscht (steht so in der Datenschutzerklärung).
set -u
# Sicherungen enthalten alle Daten: nur für root lesbar
umask 077
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
HOUR_UTC="${BACKUP_HOUR_UTC:-2}"
DIR=/backups

prune() {
  # Nach der täglichen Runde ist keine Sicherung älter als KEEP_DAYS Tage
  max_min=$(( (KEEP_DAYS - 1) * 1440 - 60 ))
  find "$DIR" -maxdepth 1 -type f \( -name 'db-*' -o -name 'photos-*' \) -mmin +"$max_min" -delete
  find "$DIR" -maxdepth 1 -type f -name '*.part' -mmin +1440 -delete
}

backup() {
  ts=$(date -u +%Y-%m-%d_%H%M%S)
  pg_dump --format=custom --file="$DIR/db-$ts.dump.part" || return 1
  mv "$DIR/db-$ts.dump.part" "$DIR/db-$ts.dump"
  tar -cf "$DIR/photos-$ts.tar.part" -C /photos . || return 1
  mv "$DIR/photos-$ts.tar.part" "$DIR/photos-$ts.tar"
  echo "Sicherung $ts fertig: Datenbank $(du -h "$DIR/db-$ts.dump" | cut -f1), Fotos $(du -h "$DIR/photos-$ts.tar" | cut -f1)"
}

run() {
  backup || echo "Sicherung fehlgeschlagen" >&2
  prune
}

if [ "${1:-}" = "now" ]; then run; exit 0; fi

trap 'exit 0' TERM INT
echo "Sicherung täglich um ${HOUR_UTC}:00 UTC nach $DIR, Aufbewahrung $KEEP_DAYS Tage."

# Nach einem (Neu-)Start sofort sichern, wenn die letzte Sicherung älter als einen Tag ist
if [ -z "$(find "$DIR" -maxdepth 1 -name 'db-*.dump' -mmin -1440)" ]; then run; fi

while :; do
  now=$(date -u +%s)
  next=$(( now / 86400 * 86400 + HOUR_UTC * 3600 ))
  [ "$next" -le "$now" ] && next=$(( next + 86400 ))
  sleep $(( next - now )) &
  wait $!
  run
done
