#!/usr/bin/env bash
# NL-1 (DP-431): run nl.mjs (Dutch BV drafts, publication on staging, `nl` public switch) inside
# the deployed staging image on the staging network. Read-only unless --apply. On the staging host:
#   bash ~/dream-petroleum-staging/current/tools/staging/nl.sh [export|dry-run|import|publish|public|status ...] [--apply] [/release/<package>.json]
# Take `staging.sh backup` + `restore-verify` before --apply. Reports: ~/dream-petroleum-staging/out/nl/.
set -euo pipefail
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="$(cd "$HERE/../.." && pwd)"
STG_HOME="${DP_STAGING_HOME:-$HOME/dream-petroleum-staging}"
set -a; . "$STG_HOME/.env.staging"; set +a
IMAGE="$(cat "$STG_HOME/current-image")"
docker run --rm --network dream-petroleum-staging --memory 384m --memory-swap 384m \
  -v dream-petroleum-staging_certs:/certs:ro -v "$STG_HOME/out:/out" -v "$HERE:/tools:ro" \
  -v "$RELEASE:/release:ro" \
  -e NODE_EXTRA_CA_CERTS=/certs/ca.crt -e DP_DEPLOY_ENV=staging -e DP_PROXY_KEY_ADMIN \
  -e STAGING_ADMIN_ORIGIN="https://localhost:${STAGING_LOCAL_PORT_ADMIN:-18445}" \
  -w /repo/apps/api "$IMAGE" node /tools/nl.mjs "$@"
