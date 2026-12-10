#!/bin/sh
# Läuft nur beim allerersten Start der Datenbank (leeres Volume), aus docker-compose.prod.yml.
#
# Die App bekommt eine eigene Rolle "findomat" ohne Superuser-Rechte. Selbst eine (bisher nicht
# bekannte) SQL-Lücke könnte damit keine Befehle im Container ausführen oder fremde Datenbanken lesen.
# Der Superuser "postgres" darf sich nur noch lokal im Container anmelden:
#   docker compose -f docker-compose.prod.yml exec db psql -U postgres
set -e

psql -v ON_ERROR_STOP=1 -v pw="$POSTGRES_PASSWORD" --username "$POSTGRES_USER" --dbname postgres <<'EOSQL'
CREATE ROLE findomat LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'pw';
ALTER DATABASE findomat OWNER TO findomat;
REVOKE ALL ON DATABASE findomat FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE findomat TO findomat;
EOSQL

# Superuser über das Netzwerk sperren (erste passende Zeile in pg_hba.conf gewinnt)
hba="$PGDATA/pg_hba.conf"
{
  echo "# Superuser nur lokal im Container (Find-O-Mat)"
  echo "host all $POSTGRES_USER all reject"
  cat "$hba"
} > "$hba.new"
chmod 600 "$hba.new"
mv "$hba.new" "$hba"
echo "App-Rolle findomat angelegt, Superuser nur lokal."
