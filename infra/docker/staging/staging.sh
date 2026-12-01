#!/usr/bin/env bash
# STG-1 (DP-417): operator script of the staging stack (compose project dream-petroleum-staging).
# Runs on the staging host from a release directory (ship.sh puts one there). Runbook:
# docs/ops/staging-runbook.md.
#
#   staging.sh init --host <tailnet name> [--tailnet-ip <ip>]   secrets file (once) + directories
#   staging.sh certs                                           staging CA + service certificates
#   staging.sh deploy <image> [--label <text>]                 the safe deploy order (below)
#   staging.sh backup <label>                                  database dump + media archive
#   staging.sh restore-verify <backup dir>                     restore into a throwaway DB, compare
#   staging.sh smoke                                           HTTP smoke over the edge (TLS verified)
#   staging.sh fail-closed                                     API refuses to start without TLS/S3/https/…
#   staging.sh serve on|off|status                             tailnet ports (tailscale serve --tcp)
#   staging.sh status | budget | psql | export-ca <file> | stop | start
#
# Deploy order (STG-1 §8): backup → backup verified by a restore → image checked → migrate →
# IAM sync → API (only if both exited 0) → sites/admin → edge → /health/ready → smoke. A failed
# migration stops the deploy with the old API untouched where it still runs; migrations are never
# rolled back automatically. Never `down -v`, never prune: volumes are data.
set -euo pipefail

export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_DIR="$(cd "$HERE/.." && pwd)"
REPO_DIR="$(cd "$DOCKER_DIR/../.." && pwd)"
STG_HOME="${DP_STAGING_HOME:-$HOME/dream-petroleum-staging}"
ENV_FILE="$STG_HOME/.env.staging"
PROJECT=dream-petroleum-staging
COMPOSE_FILE="$DOCKER_DIR/compose.staging.yaml"
TAILSCALE="${TAILSCALE_BIN:-/Applications/Tailscale.app/Contents/MacOS/Tailscale}"
PG_IMAGE=postgres:17.11-alpine

log() { printf '%s  %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }
die() { log "FAIL: $*"; exit 1; }

load_env() {
  [[ -f "$ENV_FILE" ]] || die "$ENV_FILE missing (staging.sh init)"
  [[ "$(stat -f %Lp "$ENV_FILE" 2>/dev/null || stat -c %a "$ENV_FILE")" == "600" ]] || die "$ENV_FILE must be mode 600"
  set -a; . "$ENV_FILE"; set +a
  export DP_STAGING_IMAGE="${DP_STAGING_IMAGE:-$(cat "$STG_HOME/current-image" 2>/dev/null || true)}"
  [[ -n "$DP_STAGING_IMAGE" ]] || export DP_STAGING_IMAGE=unset:unset
}
dc() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }
psql_q() { docker exec -i dream-staging-postgres psql -X -q -t -A -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"; }

rand() { openssl rand -base64 "$1" | tr '+/' '-_' | tr -d '=\n'; }

cmd_init() {
  local host="" tip=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --host) host="$2"; shift 2 ;;
      --tailnet-ip) tip="$2"; shift 2 ;;
      *) die "init: unknown argument $1" ;;
    esac
  done
  [[ -n "$host" ]] || die "init: --host is required"
  mkdir -p "$STG_HOME"/{backups,deploy-logs,releases,out}; chmod 700 "$STG_HOME" "$STG_HOME"/backups "$STG_HOME"/out
  if [[ -f "$ENV_FILE" ]]; then log "init: $ENV_FILE exists, secrets kept"; return 0; fi
  umask 077
  cat > "$ENV_FILE" <<ENV
# Dream Petroleum staging secrets (STG-1). Generated on this host by staging.sh init on $(date -u +%FT%TZ).
# Never copy into the repository, chat or tickets. Keys: infra/docker/staging/env.staging.example
STAGING_HOST=$host
STAGING_TAILNET_IP=$tip
POSTGRES_DB=dream_platform_staging
POSTGRES_USER=dream_staging_superuser
POSTGRES_PASSWORD=$(rand 32)
DP_APP_PASSWORD=$(rand 32)
DP_MIGRATOR_PASSWORD=$(rand 32)
DP_IAM_BOOTSTRAP_PASSWORD=$(rand 32)
DP_PROXY_KEY_ADMIN=$(rand 32)
DP_PROXY_KEY_WEB_BV=$(rand 32)
DP_PROXY_KEY_WEB_CORPORATE=$(rand 32)
IAM_MFA_ENC_KEYS=1:$(rand 32)
IAM_HMAC_KEY=$(rand 32)
DP_EMAIL_ENC_KEYS=1:$(rand 32)
DP_CALENDAR_ENC_KEYS=1:$(rand 32)
DP_AI_ENC_KEYS=1:$(rand 32)
MINIO_ROOT_USER=stg-root-$(rand 6 | tr -cd 'a-z0-9' | head -c 6)
MINIO_ROOT_PASSWORD=$(rand 32)
DP_S3_BUCKET=dream-staging-media
DP_S3_ACCESS_KEY_ID=stg-api-$(rand 9 | tr -cd 'a-z0-9' | head -c 8)
DP_S3_SECRET_ACCESS_KEY=$(rand 32)
MAILPIT_UI_AUTH=staging:$(rand 18)
ENV
  chmod 600 "$ENV_FILE"
  log "init: $ENV_FILE written (mode 600)"
}

cmd_certs() {
  load_env
  dc --profile tools run --rm -T certs
}

wait_healthy() { # container timeout
  local c="$1" t="${2:-120}" s
  for _ in $(seq 1 "$t"); do
    s="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo missing)"
    [[ "$s" == healthy ]] && return 0
    [[ "$s" == unhealthy || "$s" == exited ]] && break
    sleep 1
  done
  docker logs --tail 40 "$c" >&2 || true
  die "$c is $s"
}

migration_count() {
  psql_q -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL" 2>/dev/null || echo 0
}

cmd_backup() {
  load_env
  local label="${1:?backup <label>}" ts dir
  ts="$(date -u +%Y%m%dT%H%M%SZ)"; dir="$STG_HOME/backups/$ts-${label//[^A-Za-z0-9._-]/-}"
  umask 077; mkdir -p "$dir"
  docker exec dream-staging-postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6 > "$dir/db.dump"
  # Exact row counts of every table at dump time (the restore check compares against these).
  psql_q > "$dir/counts.tsv" <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname = 'public' ORDER BY 1 \gexec
SQL
  psql_q -c "SELECT rolname FROM pg_roles WHERE rolname LIKE 'dp\_%' ORDER BY 1" > "$dir/roles.txt"
  docker run --rm --network none -v "${PROJECT}_minio-data:/data:ro" -v "$dir:/out" "$PG_IMAGE" \
    sh -c 'tar -C /data -czf /out/media.tar.gz . && chown '"$(id -u):$(id -g)"' /out/media.tar.gz'
  (cd "$dir" && shasum -a 256 db.dump media.tar.gz counts.tsv roles.txt > SHA256SUMS)
  printf '{"label":"%s","at":"%s","image":"%s","migrations":%s,"tables":%s}\n' "$label" "$ts" \
    "$DP_STAGING_IMAGE" "$(migration_count)" "$(wc -l < "$dir/counts.tsv" | tr -d ' ')" > "$dir/manifest.json"
  log "backup: $dir ($(du -sh "$dir" | cut -f1))"
  printf '%s\n' "$dir"
}

cmd_restore_verify() { ( restore_verify "$@" ); }
restore_verify() { # runs in a subshell: the EXIT trap removes the throwaway container on every path
  load_env
  local dir="${1:?restore-verify <backup dir>}" name="dream-staging-restore-check-$$-$RANDOM"
  (cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null) || die "restore-verify: checksum mismatch in $dir"
  docker run -d --name "$name" --network none --tmpfs /var/lib/postgresql/data:size=1g \
    -e POSTGRES_USER=restore -e POSTGRES_PASSWORD=restore-check-only -e POSTGRES_DB=restore \
    --memory 384m --memory-swap 384m "$PG_IMAGE" >/dev/null
  trap 'docker rm -f "'"$name"'" >/dev/null 2>&1 || true' EXIT
  for _ in $(seq 1 60); do docker exec "$name" pg_isready -U restore -d restore >/dev/null 2>&1 && break; sleep 1; done
  sleep 2
  # RLS policies and grants name the ADR-012A roles: create them (NOLOGIN) in the throwaway cluster.
  local role
  for role in $(cat "$dir/roles.txt"); do
    docker exec "$name" psql -X -q -U restore -d restore -c "CREATE ROLE \"$role\" NOLOGIN" >/dev/null
  done
  docker exec -i "$name" pg_restore -U restore -d restore --no-owner --no-acl --exit-on-error < "$dir/db.dump" \
    || die "restore-verify: pg_restore failed"
  local got
  got="$(docker exec -i "$name" psql -X -q -t -A -U restore -d restore <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname = 'public' ORDER BY 1 \gexec
SQL
)"
  if [[ "$got" != "$(cat "$dir/counts.tsv")" ]]; then
    diff <(printf '%s\n' "$got") "$dir/counts.tsv" >&2 || true
    die "restore-verify: row counts differ"
  fi
  local tables rows
  tables="$(wc -l < "$dir/counts.tsv" | tr -d ' ')"; rows="$(awk -F'|' '{s+=$2} END {print s+0}' "$dir/counts.tsv")"
  tar -tzf "$dir/media.tar.gz" >/dev/null || die "restore-verify: media archive unreadable"
  printf 'PASS %s tables, %s rows identical; media archive readable (%s entries)\n' "$tables" "$rows" \
    "$(tar -tzf "$dir/media.tar.gz" | grep -vc '/$')" | tee "$dir/restore-verify.txt" >&2
}

image_revision() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1" 2>/dev/null; }

cmd_deploy() {
  load_env
  local image="${1:?deploy <image>}" label=""; shift
  [[ "${1:-}" == "--label" ]] && label="$2"
  local rev; rev="$(image_revision "$image")" || die "image $image is not loaded on this host"
  [[ "$rev" =~ ^[0-9a-f]{40}$ ]] || die "image $image has no revision label"
  export DP_STAGING_IMAGE="$image"
  local logf="$STG_HOME/deploy-logs/$(date -u +%Y%m%dT%H%M%SZ)-${rev:0:12}.log"
  exec > >(tee -a "$logf") 2>&1
  log "deploy: image $image (revision $rev) ${label:+label $label}"

  log "1/9 infrastructure (postgres, minio, mailpit) and the media bucket"
  dc up -d postgres minio mailpit
  wait_healthy dream-staging-postgres 120
  wait_healthy dream-staging-minio 120
  dc run --rm -T minio-init

  local before; before="$(migration_count)"
  if [[ "$before" -gt 0 ]]; then
    log "2/9 backup before deploy ($before migrations)"
    local bdir; bdir="$(cmd_backup "pre-deploy-${rev:0:12}")"
    log "3/9 backup verified by a restore"
    cmd_restore_verify "$bdir"
  else
    log "2-3/9 empty database: nothing to back up"
  fi

  log "4/9 image checked: $image = $rev"
  log "5/9 migrations (prisma migrate deploy as dp_migrator)"
  if ! dc run --rm -T --no-deps migrate; then
    die "migration failed: the new API is NOT started; database left as is (no automatic rollback). See docs/ops/staging-runbook.md §Migration failure"
  fi
  local after; after="$(migration_count)"
  log "   migrations: $before → $after"
  dc run --rm -T --no-deps iam-sync || die "IAM catalogue sync failed: the new API is NOT started"

  log "6/9 API (HTTPS)"
  dc up -d --no-deps api
  wait_healthy dream-staging-api 180
  log "7/9 sites and admin"
  dc up -d --no-deps web-bv web-corporate admin
  wait_healthy dream-staging-web-bv 180
  wait_healthy dream-staging-web-corporate 180
  wait_healthy dream-staging-admin 180
  dc up -d --no-deps edge
  wait_healthy dream-staging-edge 60

  log "8/9 /health/ready"
  docker exec dream-staging-api node -e "fetch('https://localhost:3000/health/ready').then(async r=>{console.log(r.status, await r.text());process.exit(r.ok?0:1)},e=>{console.error(e.message);process.exit(1)})" \
    || die "/health/ready is not 200"
  log "9/9 smoke"
  cmd_smoke
  printf '%s\n' "$image" > "$STG_HOME/current-image"
  printf '{"image":"%s","revision":"%s","at":"%s","migrations":%s,"label":"%s"}\n' "$image" "$rev" \
    "$(date -u +%FT%TZ)" "$after" "$label" > "$STG_HOME/deployed.json"
  log "deploy: DONE ($logf)"
}

# HTTP smoke over the edge with the staging CA verified (no -k): every app answers, staging policy
# holds (noindex, robots disallow, API not published, plain HTTP refused by the API).
cmd_smoke() {
  load_env
  local ca; ca="$(mktemp)"; docker run --rm -v "${PROJECT}_certs:/c:ro" "$PG_IMAGE" cat /c/ca.crt > "$ca"
  local pass=0 fail=0
  chk() { # name expected_status url [grep]
    local code body; body="$(mktemp)"
    code="$(curl -sS --cacert "$ca" -o "$body" -w '%{http_code}' --max-time 20 "$3" || echo 000)"
    if [[ "$code" == "$2" ]] && { [[ -z "${4:-}" ]] || grep -qiE "$4" "$body"; }; then pass=$((pass+1)); printf '  PASS %-38s %s\n' "$1" "$code"
    else fail=$((fail+1)); printf '  FAIL %-38s %s (want %s%s)\n' "$1" "$code" "$2" "${4:+, /$4/}"; fi
    rm -f "$body"
  }
  local BV="https://localhost:${STAGING_LOCAL_PORT_BV:-18443}" CO="https://localhost:${STAGING_LOCAL_PORT_CORPORATE:-18444}" AD="https://localhost:${STAGING_LOCAL_PORT_ADMIN:-18445}"
  chk "bv health" 200 "$BV/api/health"
  chk "bv /en" 200 "$BV/en"
  chk "bv robots disallow" 200 "$BV/robots.txt" "Disallow: /"
  chk "bv sitemap" 200 "$BV/sitemap.xml" "urlset"
  chk "bv privacy" 200 "$BV/en/privacy"
  chk "bv products" 200 "$BV/en/products"
  chk "corporate health" 200 "$CO/api/health"
  chk "corporate robots disallow" 200 "$CO/robots.txt" "Disallow: /"
  chk "corporate privacy" 200 "$CO/en/privacy"
  chk "admin health" 200 "$AD/api/health"
  chk "admin login page" 200 "$AD/login"
  chk "admin api session (no cookie)" 401 "$AD/api/v1/auth/staff/session"
  chk "mailpit ui needs password" 401 "https://localhost:${STAGING_LOCAL_PORT_MAIL:-18446}/"
  local h; h="$(curl -sS --cacert "$ca" -D - -o /dev/null "$BV/en" | tr -d '\r' | grep -i '^x-robots-tag' || true)"
  if [[ "$h" == *noindex* ]]; then pass=$((pass+1)); echo "  PASS edge X-Robots-Tag noindex"; else fail=$((fail+1)); echo "  FAIL edge X-Robots-Tag missing"; fi
  if docker exec dream-staging-api node -e "fetch('http://localhost:3000/health').then(()=>process.exit(1),()=>process.exit(0))"; then
    pass=$((pass+1)); echo "  PASS api refuses plain HTTP"; else fail=$((fail+1)); echo "  FAIL api answered plain HTTP"; fi
  if docker port dream-staging-api 2>/dev/null | grep -q .; then fail=$((fail+1)); echo "  FAIL api has a published port"; else pass=$((pass+1)); echo "  PASS api not published on the host"; fi
  rm -f "$ca"
  printf 'smoke: %d passed, %d failed\n' "$pass" "$fail"
  [[ "$fail" -eq 0 ]]
}

# Fail-closed proof (DP-417): the deployed API image, with the running API's environment and ONE
# value broken, must refuse to start and name the reason. Runs with --network none (never reaches
# the database or anything else) and is removed afterwards.
cmd_fail_closed() {
  load_env
  local envf; envf="$(mktemp)"; chmod 600 "$envf"
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' dream-staging-api | grep -v '^$' > "$envf"
  local pass=0 fail=0
  scenario() { # name expected_message VAR=value...
    local name="$1" want="$2"; shift 2
    local -a e=(); for kv in "$@"; do e+=(-e "$kv"); done
    local out rc=0
    out="$(docker run --rm --network none --memory 384m --env-file "$envf" "${e[@]}" -v "${PROJECT}_certs:/certs:ro" \
      -w /repo/apps/api "$DP_STAGING_IMAGE" sh -c 'timeout 60 node dist/main.js' 2>&1)" || rc=$?
    if [[ "$rc" -ne 0 ]] && grep -qF "$want" <<<"$out"; then pass=$((pass+1)); printf '  PASS %-34s refused: %s\n' "$name" "$want"
    else fail=$((fail+1)); printf '  FAIL %-34s exit %s, wanted "%s"\n' "$name" "$rc" "$want"; fi
  }
  scenario "no TLS between proxy and API" "DP_API_REQUIRE_TLS=true is mandatory" DP_API_REQUIRE_TLS=false
  scenario "TLS without certificate" "DP_API_TLS_CERT_FILE or DP_API_TLS_KEY_FILE cannot be read" DP_API_TLS_CERT_FILE=/certs/missing.crt
  scenario "filesystem media instead of S3" "DP_MEDIA_STORAGE must be s3" DP_MEDIA_STORAGE=filesystem
  scenario "no media storage" "DP_MEDIA_STORAGE must be s3" DP_MEDIA_STORAGE=
  scenario "http admin origin" "origins must use https" "DP_ALLOWED_ORIGINS_ADMIN=http://localhost:18445"
  scenario "plain SMTP" "plain SMTP is refused" DP_SMTP_SECURITY=none
  scenario "placeholder secret" "placeholder value" IAM_HMAC_KEY=change-me-change-me-change-me-change-me-1234
  rm -f "$envf"
  printf 'fail-closed: %d passed, %d failed\n' "$pass" "$fail"
  [[ "$fail" -eq 0 ]]
}

cmd_serve() {
  load_env
  local -a map=("${STAGING_PORT_BV:-8443}:${STAGING_LOCAL_PORT_BV:-18443}" "${STAGING_PORT_CORPORATE:-8444}:${STAGING_LOCAL_PORT_CORPORATE:-18444}"
    "${STAGING_PORT_ADMIN:-8445}:${STAGING_LOCAL_PORT_ADMIN:-18445}" "${STAGING_PORT_MAIL:-8446}:${STAGING_LOCAL_PORT_MAIL:-18446}")
  case "${1:-status}" in
    on) for m in "${map[@]}"; do "$TAILSCALE" serve --bg --tcp "${m%%:*}" "tcp://127.0.0.1:${m##*:}" >/dev/null; done; "$TAILSCALE" serve status ;;
    off) for m in "${map[@]}"; do "$TAILSCALE" serve --tcp "${m%%:*}" off >/dev/null 2>&1 || true; done; "$TAILSCALE" serve status ;;
    status) "$TAILSCALE" serve status; "$TAILSCALE" funnel status 2>/dev/null | head -3 ;;
    *) die "serve on|off|status" ;;
  esac
}

cmd_status() {
  load_env
  dc ps --format 'table {{.Name}}\t{{.Status}}\t{{.Ports}}'
  echo "migrations: $(migration_count)"; cat "$STG_HOME/deployed.json" 2>/dev/null || true
}

# Memory picture of the shared Docker VM: limits and use of every running container.
cmd_budget() {
  local total; total="$(docker info --format '{{.MemTotal}}')"
  docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}' | sort
  printf 'VM total: %d MiB\n' $((total / 1048576))
}

cmd_export_ca() {
  load_env
  docker run --rm -v "${PROJECT}_certs:/c:ro" "$PG_IMAGE" cat /c/ca.crt > "${1:?export-ca <file>}"
  openssl x509 -in "$1" -noout -subject -fingerprint -sha256
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  certs) cmd_certs ;;
  deploy) shift; cmd_deploy "$@" ;;
  backup) shift; cmd_backup "$@" ;;
  restore-verify) shift; cmd_restore_verify "$@" ;;
  smoke) cmd_smoke ;;
  fail-closed) cmd_fail_closed ;;
  serve) shift; cmd_serve "$@" ;;
  status) cmd_status ;;
  budget) cmd_budget ;;
  psql) load_env; docker exec -it dream-staging-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" ;;
  export-ca) shift; cmd_export_ca "$@" ;;
  stop) load_env; dc stop ;;
  start) load_env; dc start ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
