#!/usr/bin/env bash
# STG-1 / DATA-1: run provision.mjs (synthetic staging data) inside the deployed staging image on
# the staging network. On the staging host, after the first `staging.sh deploy`:
#   bash ~/dream-petroleum-staging/current/tools/staging/provision.sh
# Credentials of the test users land in ~/dream-petroleum-staging/out/credentials.json (mode 600).
set -euo pipefail
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="$(cd "$HERE/../.." && pwd)"
STG_HOME="${DP_STAGING_HOME:-$HOME/dream-petroleum-staging}"
set -a; . "$STG_HOME/.env.staging"; set +a
IMAGE="$(cat "$STG_HOME/current-image")"
db() { printf 'postgresql://%s:%s@postgres:5432/%s?schema=public' "$1" "$2" "$POSTGRES_DB"; }
docker run --rm --network dream-petroleum-staging --memory 256m --memory-swap 256m \
  -v dream-petroleum-staging_certs:/certs:ro -v "$STG_HOME/out:/out" -v "$HERE:/tools:ro" -v "$RELEASE:/release:ro" \
  -e NODE_EXTRA_CA_CERTS=/certs/ca.crt -e DP_DEPLOY_ENV=staging -e POSTGRES_DB \
  -e DP_PROXY_KEY_ADMIN -e DP_PROXY_KEY_WEB_BV \
  -e STAGING_ADMIN_ORIGIN="https://localhost:${STAGING_LOCAL_PORT_ADMIN:-18445}" \
  -e STAGING_BV_ORIGIN="https://localhost:${STAGING_LOCAL_PORT_BV:-18443}" \
  -e DP_ADMIN_BASE_URL="https://$STAGING_HOST:${STAGING_PORT_ADMIN:-8445}" \
  -e IAM_BOOTSTRAP_DATABASE_URL="$(db dp_iam_bootstrap "$DP_IAM_BOOTSTRAP_PASSWORD")" \
  -e DATABASE_URL="$(db dp_app "$DP_APP_PASSWORD")" \
  -w /repo/apps/api "$IMAGE" node /tools/provision.mjs
