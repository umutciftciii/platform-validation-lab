#!/usr/bin/env bash
# CON-1 + DATA-1: run content.mjs (real Corporate content + real BV catalogue) inside the deployed
# staging image on the staging network. Dry run unless --apply. On the staging host:
#   bash ~/dream-petroleum-staging/current/tools/staging/content.sh [--apply] [--only stage,stage]
# Media bundles (not in the repository) are read from ~/dream-petroleum-staging/import:
#   dp158/ (DP-158 manifest + originals), dp205/manifest.json, dp165/{manifest,inventory}.json + files/
# Take `staging.sh backup` + `restore-verify` before --apply. Reports: ~/dream-petroleum-staging/out/content-reports/.
set -euo pipefail
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="$(cd "$HERE/../.." && pwd)"
STG_HOME="${DP_STAGING_HOME:-$HOME/dream-petroleum-staging}"
set -a; . "$STG_HOME/.env.staging"; set +a
IMAGE="$(cat "$STG_HOME/current-image")"
[[ -d "$STG_HOME/import" ]] || { echo "content: $STG_HOME/import missing" >&2; exit 1; }
docker run --rm --network dream-petroleum-staging --memory 384m --memory-swap 384m \
  -v dream-petroleum-staging_certs:/certs:ro -v "$STG_HOME/out:/out" -v "$HERE:/tools:ro" \
  -v "$RELEASE:/release:ro" -v "$STG_HOME/import:/import:ro" \
  -e NODE_EXTRA_CA_CERTS=/certs/ca.crt -e DP_DEPLOY_ENV=staging -e DP_PROXY_KEY_ADMIN \
  -e STAGING_ADMIN_ORIGIN="https://localhost:${STAGING_LOCAL_PORT_ADMIN:-18445}" \
  -w /repo/apps/api "$IMAGE" node /tools/content.mjs "$@"
