#!/usr/bin/env bash
# Pull and (re)start one part of LendLoop. Run on the server from /opt/lendloop.
#   scripts/deploy.sh api     → new API image, migrate the database, restart the API
#   scripts/deploy.sh web     → new web image, restart the web app
#   scripts/deploy.sh all     → both
# Optional second argument: image tag (default "main"), e.g. a commit SHA to roll back.
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET=${1:-all}
TAG=${2:-main}
[[ -f .env ]] || { echo "Missing /opt/lendloop/.env — copy .env.production.example and fill it in."; exit 1; }

compose() { docker compose -f docker-compose.prod.yml "$@"; }

# Shared services first (no-op when already running with the same config).
compose up -d postgres redis storage caddy

if [[ $TARGET == api || $TARGET == all ]]; then
  export API_TAG=$TAG
  echo "==> API ($TAG): pulling"
  compose pull api migrate
  echo "==> API: database migrations"
  compose run --rm migrate
  echo "==> API: restarting"
  compose up -d --no-deps api
fi

if [[ $TARGET == web || $TARGET == all ]]; then
  export WEB_TAG=$TAG
  echo "==> Web ($TAG): pulling and restarting"
  compose pull web
  compose up -d --no-deps web
fi

# Caddy rereads the Caddyfile if it changed.
compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true

echo "==> Waiting for the API to be healthy"
for _ in $(seq 1 30); do
  if compose exec -T api wget -qO- http://127.0.0.1:3000/health/live >/dev/null 2>&1; then
    echo "API is up."; break
  fi
  sleep 2
done

docker image prune -f >/dev/null
compose ps
