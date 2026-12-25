#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
stamp="$(date +%Y%m%d-%H%M%S)"
docker compose -f compose.prod.yaml exec -T tracescholar \
  python -c "import sys, tarfile; archive = tarfile.open(fileobj=sys.stdout.buffer, mode='w:gz'); archive.add('/app/data', arcname='data'); archive.close()" \
  > "backups/tracescholar-${stamp}.tar.gz"
printf 'Backup written: backups/tracescholar-%s.tar.gz\n' "$stamp"
