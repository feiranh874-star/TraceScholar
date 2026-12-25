#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ ! -e .env.rehearsal ]; then
  password=$(openssl rand -hex 24)
  demo=$(openssl rand -hex 24)
  invite=$(openssl rand -hex 16)
  (set -C; printf 'TS_DB_PASSWORD=%s\nDEMO_PASSWORD=%s\nREGISTRATION_CODE=%s\n' "$password" "$demo" "$invite" > .env.rehearsal)
fi
exec docker compose --env-file .env.rehearsal -p tracescholar-rehearsal -f compose.yaml -f compose.db.yaml -f compose.rehearsal.yaml "$@"
