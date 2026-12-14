#!/usr/bin/env bash
# Compressed PostgreSQL dump into /opt/lendloop/backups, keeping the newest 14.
# Cron runs it nightly (setup-server.sh). Restore: see deploy/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

mkdir -p backups
FILE="backups/lendloop-$(date -u +%Y%m%d-%H%M%S).sql.gz"
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --clean --if-exists | gzip > "$FILE"
echo "$(date -u +%FT%TZ) saved $FILE ($(du -h "$FILE" | cut -f1))"

ls -1t backups/lendloop-*.sql.gz | tail -n +15 | xargs -r rm --
