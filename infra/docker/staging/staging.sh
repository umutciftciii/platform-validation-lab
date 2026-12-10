#!/usr/bin/env bash
# STG-1 (DP-417): operator script of the staging stack (compose project dream-petroleum-staging).
# Runs on the staging host from a release directory (ship.sh puts one there). Runbook:
# docs/ops/staging-runbook.md.
#
#   staging.sh init --host <tailnet name> [--tailnet-ip <ip>]   secrets file (once) + directories
#   staging.sh certs                                           staging CA + service certificates
#   staging.sh deploy <image> [--label <text>]                 the safe deploy order (below)
#   staging.sh backup <label>                                  database dump + media archive (no mailbox data)
#   staging.sh restore-verify <backup dir>                     restore into a throwaway DB, compare
#   staging.sh smoke                                           HTTP smoke over the edge (TLS verified)
#   staging.sh fail-closed                                     API refuses to start without TLS/S3/https/…
#   staging.sh serve on|off|status                             tailnet ports (tailscale serve --tcp)
#   staging.sh tls-renew                                       tailnet certificate (DP-422, below)
#   staging.sh tls-status                                      which certificate each port serves
#   staging.sh tls-schedule install|status|remove              daily tls-renew (launchd agent)
#   staging.sh external password|on|off|status                 DP-517 internet access (Funnel + gate)
#   staging.sh restart edge|gate                               DP-520 recreate, verify TLS, fail closed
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
  # DP-422: the edge serves the tailnet certificate (Let's Encrypt via `tailscale cert`) when a
  # valid one for STAGING_HOST is on the host; otherwise the staging CA certificate.
  export STAGING_EDGE_TLS_DIR="$STG_HOME/tls"
  mkdir -p "$STAGING_EDGE_TLS_DIR"; chmod 700 "$STAGING_EDGE_TLS_DIR"
  # DP-520: always named explicitly (compose and the Caddyfile have no default any more).
  if tailnet_cert_ok "$STAGING_EDGE_TLS_DIR/edge.crt" "$STAGING_EDGE_TLS_DIR/edge.key" 86400; then
    export STAGING_EDGE_CERT_FILE=/tailnet-tls/edge.crt STAGING_EDGE_KEY_FILE=/tailnet-tls/edge.key
  else
    export STAGING_EDGE_CERT_FILE=/certs/edge.crt STAGING_EDGE_KEY_FILE=/certs/edge.key
  fi
}

# A tailnet certificate is usable when it names STAGING_HOST, stays valid for <seconds> more and
# belongs to the key next to it. Nothing about the key is printed.
tailnet_cert_ok() { # cert key seconds
  [[ -s "$1" && -s "$2" ]] || return 1
  openssl x509 -in "$1" -noout -checkend "$3" >/dev/null 2>&1 || return 1
  openssl x509 -in "$1" -noout -text 2>/dev/null | grep -qF "DNS:$STAGING_HOST" || return 1
  [[ "$(openssl x509 -in "$1" -noout -pubkey 2>/dev/null)" == "$(openssl pkey -in "$2" -pubout 2>/dev/null)" ]]
}
edge_cert_mode() { # tailnet | staging-ca | missing (what the running edge container was started with)
  local env; env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' dream-staging-edge 2>/dev/null)" || { echo missing; return; }
  if grep -q '^STAGING_EDGE_CERT_FILE=/tailnet-tls/' <<<"$env"; then echo tailnet; else echo staging-ca; fi
}
dc() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

# DP-520: every edge port (the four tailnet ports and the two gated internet ports).
edge_ports() {
  printf '%s\n' "${STAGING_LOCAL_PORT_BV:-18443}" "${STAGING_LOCAL_PORT_CORPORATE:-18444}" \
    "${STAGING_LOCAL_PORT_ADMIN:-18445}" "${STAGING_LOCAL_PORT_MAIL:-18446}" \
    "${STAGING_LOCAL_PORT_EXT_BV:-18447}" "${STAGING_LOCAL_PORT_EXT_ADMIN:-18448}"
}
served_fingerprint() { # port
  openssl s_client -connect "127.0.0.1:$1" -servername "$STAGING_HOST" </dev/null 2>/dev/null \
    | openssl x509 -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2 || true
}
# DP-520: the edge serves the on-disk tailnet certificate on every port, and it verifies against
# the system trust store under the real name. Prints one line per failing port; exit 1 on any.
edge_tls_verified() {
  local want p got code bad=0
  [[ "$(edge_cert_mode)" == tailnet ]] || { echo "  edge runs with the staging CA certificate"; return 1; }
  want="$(openssl x509 -in "$STAGING_EDGE_TLS_DIR/edge.crt" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2 || true)"
  [[ -n "$want" ]] || { echo "  no tailnet certificate on disk"; return 1; }
  for p in $(edge_ports); do
    got=""; code=000
    for _ in 1 2 3 4 5; do
      got="$(served_fingerprint "$p")"
      [[ "$got" == "$want" ]] && code="$(curl -sS --resolve "$STAGING_HOST:$p:127.0.0.1" -o /dev/null -w '%{http_code}' --max-time 20 "https://$STAGING_HOST:$p/" 2>/dev/null || echo 000)"
      [[ "$got" == "$want" && "$code" != 000 ]] && break
      sleep 2
    done
    [[ "$got" == "$want" && "$code" != 000 ]] || { bad=1; printf '  port %s serves %s (HTTP %s)\n' "$p" "${got:0:23}" "$code"; }
  done
  [[ "$bad" == 0 ]]
}
funnel_published() { "$TAILSCALE" funnel status 2>/dev/null | grep -qE ':(443|10000) \(Funnel on\)'; }
# DP-520: recreate the edge with the certificate load_env selected, then verify. While the internet
# entries are published, a failed verification turns them off at once (fail closed) and the
# command fails; the tailnet ports stay up for the operator.
edge_recreate() {
  dc up -d --no-deps --force-recreate edge
  wait_healthy dream-staging-edge 60
  edge_guard "edge recreated"
}
edge_guard() { # context
  local why
  if why="$(edge_tls_verified)"; then log "$1: TLS verified on all $(edge_ports | wc -l | tr -d ' ') edge ports"; return 0; fi
  printf '%s\n' "$why" >&2
  if funnel_published; then
    log "$1: TLS NOT verified while the internet entries are published: turning external access off"
    cmd_external off >/dev/null 2>&1 || true
    die "$1: external access turned off (fail closed); fix the certificate, then staging.sh external on"
  fi
  log "$1: TLS not verified (tailnet certificate missing or not served); external access is off"
  return 1
}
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

# BACKUP PRIVACY (owner decision 2026-12-10, ADR-032 D28): mailbox data is a copy of the mail
# provider's mailbox and is NOT backed up by default: messages, mailbox sightings, CRM e-mail links,
# CRM outbound mail, OAuth states and the mailboxes themselves (their tokens). The schema of these
# tables stays in the dump; their rows do not. After a restore, mailboxes are connected again by
# their owners (interactive OAuth) and re-synchronise from the provider. Notifications that point
# at a message hold ids only. DP_BACKUP_MAIL=shared-only is reserved for the shared-mailbox policy
# (docs/ops/staging-runbook.md §6.1) and refused while it is not implemented.
BACKUP_MAIL_TABLES=(CrmEmailMessage CrmEmailMailboxMessage CrmEmailLink CrmEmailOutbound CrmMailboxOAuthState CrmMailbox)

cmd_backup() {
  load_env
  local label="${1:?backup <label>}" ts dir t
  case "${DP_BACKUP_MAIL:-none}" in
    none) ;;
    *) die "backup: DP_BACKUP_MAIL=${DP_BACKUP_MAIL} is not supported (mailbox data is never backed up; see runbook §6.1)" ;;
  esac
  ts="$(date -u +%Y%m%dT%H%M%SZ)"; dir="$STG_HOME/backups/$ts-${label//[^A-Za-z0-9._-]/-}"
  umask 077; mkdir -p "$dir"
  local exclude=()
  for t in "${BACKUP_MAIL_TABLES[@]}"; do exclude+=("--exclude-table-data=public.\"$t\""); done
  docker exec dream-staging-postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6 "${exclude[@]}" > "$dir/db.dump"
  # Exact row counts of every table at dump time (the restore check compares against these). The
  # mailbox tables are expected empty after a restore: their live counts go to mail-excluded.tsv
  # (numbers only) and counts.tsv records 0 for them.
  local live
  live="$(psql_q <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname = 'public' ORDER BY 1 \gexec
SQL
)"
  local split='BEGIN { n = split(tables, a, " "); for (i = 1; i <= n; i++) m["public." a[i]] = 1 }'
  printf '%s\n' "$live" | awk -F'|' -v tables="${BACKUP_MAIL_TABLES[*]}" "$split"' ($1 in m)' > "$dir/mail-excluded.tsv"
  printf '%s\n' "$live" | awk -F'|' -v tables="${BACKUP_MAIL_TABLES[*]}" "$split"' ($1 in m) { print $1 "|0"; next } { print }' > "$dir/counts.tsv"
  psql_q -c "SELECT rolname FROM pg_roles WHERE rolname LIKE 'dp\_%' ORDER BY 1" > "$dir/roles.txt"
  docker run --rm --network none -v "${PROJECT}_minio-data:/data:ro" -v "$dir:/out" "$PG_IMAGE" \
    sh -c 'tar -C /data -czf /out/media.tar.gz . && chown '"$(id -u):$(id -g)"' /out/media.tar.gz'
  # CRM-EMAIL-UX (ADR-032 D26): the e-mail key file (keys set up or rotated in the panel) belongs
  # with the dump: it decrypts the mailbox tokens and OAuth client secrets in it. 0600 like the
  # rest of the directory (umask 077, backups 0700). Nothing is printed from it.
  local keyring_files=""
  if docker volume inspect "${PROJECT}_email-keyring" >/dev/null 2>&1; then
    docker run --rm --network none -v "${PROJECT}_email-keyring:/keyring:ro" -v "$dir:/out" "$PG_IMAGE" \
      sh -c 'tar -C /keyring -cf /out/email-keyring.tar . && chmod 600 /out/email-keyring.tar && chown '"$(id -u):$(id -g)"' /out/email-keyring.tar'
    keyring_files="email-keyring.tar"
  fi
  (cd "$dir" && shasum -a 256 db.dump media.tar.gz counts.tsv roles.txt mail-excluded.tsv $keyring_files > SHA256SUMS)
  printf '{"label":"%s","at":"%s","image":"%s","migrations":%s,"tables":%s,"mailData":"excluded"}\n' "$label" "$ts" \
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
  # DP-520: published internet entries must keep the tailnet certificate (else fail closed).
  if funnel_published; then edge_guard "deploy"; fi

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
  local pass=0 fail=0 host=localhost
  # DP-422: with the tailnet certificate the edge is checked under its real name against the
  # system trust store (what a browser does); --resolve keeps the request on the loopback port.
  local -a tls=(--cacert "$ca")
  if [[ "$(edge_cert_mode)" == tailnet ]]; then
    host="$STAGING_HOST"; tls=()
    for p in "${STAGING_LOCAL_PORT_BV:-18443}" "${STAGING_LOCAL_PORT_CORPORATE:-18444}" "${STAGING_LOCAL_PORT_ADMIN:-18445}" "${STAGING_LOCAL_PORT_MAIL:-18446}"; do
      tls+=(--resolve "$host:$p:127.0.0.1")
    done
    echo "  edge certificate: tailnet (verified against the system trust store as $host)"
  fi
  chk() { # name expected_status url [grep]
    local code body; body="$(mktemp)"
    code="$(curl -sS "${tls[@]}" -o "$body" -w '%{http_code}' --max-time 20 "$3" || echo 000)"
    if [[ "$code" == "$2" ]] && { [[ -z "${4:-}" ]] || grep -qiE "$4" "$body"; }; then pass=$((pass+1)); printf '  PASS %-38s %s\n' "$1" "$code"
    else fail=$((fail+1)); printf '  FAIL %-38s %s (want %s%s)\n' "$1" "$code" "$2" "${4:+, /$4/}"; fi
    rm -f "$body"
  }
  local BV="https://$host:${STAGING_LOCAL_PORT_BV:-18443}" CO="https://$host:${STAGING_LOCAL_PORT_CORPORATE:-18444}" AD="https://$host:${STAGING_LOCAL_PORT_ADMIN:-18445}"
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
  chk "mailpit ui needs password" 401 "https://$host:${STAGING_LOCAL_PORT_MAIL:-18446}/"
  local h; h="$(curl -sS "${tls[@]}" -D - -o /dev/null "$BV/en" | tr -d '\r' | grep -i '^x-robots-tag' || true)"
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

# DP-517: external test access. Tailscale Funnel publishes exactly two ports to the internet, each
# to a gated edge port: 443 → BV (127.0.0.1:18447 → edge 9443), 10000 → admin (127.0.0.1:18448 →
# edge 9445). Raw TCP (TLS stays the edge's) with a PROXY protocol v2 header (the visitor's address).
# Corporate, Mailpit, SSH and the tailnet ports 8443–8446 are never funnelled. `off` removes both
# Funnel entries and stops the gate, so a gated port that is still reached answers 502.
EXT_FUNNEL=("443:${STAGING_LOCAL_PORT_EXT_BV:-18447}" "10000:${STAGING_LOCAL_PORT_EXT_ADMIN:-18448}")
ext_local() { # loopback port → "<http code> <redirect target>" of an anonymous page request
  local p="$1" h="$STAGING_HOST" ca="" out
  local -a tls=(--resolve "$STAGING_HOST:$p:127.0.0.1")
  if [[ "$(edge_cert_mode)" != tailnet ]]; then
    ca="$(mktemp)"; docker run --rm -v "${PROJECT}_certs:/c:ro" "$PG_IMAGE" cat /c/ca.crt > "$ca"; h=localhost; tls=(--cacert "$ca")
  fi
  out="$(curl -sS "${tls[@]}" -o /dev/null -H 'Accept: text/html' -w '%{http_code} %{redirect_url}' --max-time 20 "https://$h:$p/" 2>/dev/null || echo "000 -")"
  [[ -n "$ca" ]] && rm -f "$ca"
  printf '%s\n' "$out"
}
cmd_external() {
  load_env
  local pwfile="$STG_HOME/out/external-gate-password.txt"
  case "${1:-status}" in
    password)
      # A new random password: the hash into .env.staging, the password into a 600 file. Neither is
      # printed. A running gate is recreated, so every open gate session ends.
      [[ -x "$(command -v openssl)" ]] || die "openssl missing"
      umask 077; mkdir -p "$STG_HOME/out"
      local pw hash tmp; pw="$(rand 18)"
      hash="$(printf '%s' "$pw" | docker run --rm -i --network none --memory 128m -v "$DOCKER_DIR/staging/gate:/gate:ro" \
        "$DP_STAGING_IMAGE" node /gate/gate.mjs hash)" || die "external password: hashing failed"
      [[ "$hash" =~ ^scrypt\$ ]] || die "external password: unexpected hash output"
      tmp="$(mktemp "$STG_HOME/.env.staging.XXXXXX")"
      grep -v '^DP_GATE_PASSWORD_SCRYPT=' "$ENV_FILE" > "$tmp" || true
      # Single quotes: the hash contains '$', which `. .env.staging` (bash) and Compose's env file
      # would otherwise expand. Neither expands inside single quotes; the hash has no quote.
      printf "DP_GATE_PASSWORD_SCRYPT='%s'\n" "$hash" >> "$tmp"
      chmod 600 "$tmp"; mv -f "$tmp" "$ENV_FILE"
      printf '%s\n' "$pw" > "$pwfile"; chmod 600 "$pwfile"; pw=""
      log "external password: new password in $pwfile (mode 600), hash in .env.staging; nothing printed"
      load_env
      if docker ps -q -f name='^dream-staging-gate$' | grep -q .; then
        dc --profile external up -d --no-deps --force-recreate gate; wait_healthy dream-staging-gate 60
        log "external password: gate recreated, every gate session ended"
      fi ;;
    on)
      [[ -n "${DP_GATE_PASSWORD_SCRYPT:-}" ]] || die "external on: no DP_GATE_PASSWORD_SCRYPT (staging.sh external password)"
      if ! docker port dream-staging-edge 9443 >/dev/null 2>&1 || ! docker port dream-staging-edge 9445 >/dev/null 2>&1 \
        || [[ "$(edge_cert_mode)" != tailnet ]]; then
        log "external on: recreating the edge (gated ports or tailnet certificate missing)"
        dc up -d --no-deps --force-recreate edge; wait_healthy dream-staging-edge 60
      fi
      # DP-520: never publish an edge whose certificate a browser would refuse.
      local why
      why="$(edge_tls_verified)" || { printf '%s\n' "$why" >&2; die "external on: TLS not verified on every edge port; nothing published (staging.sh tls-renew)"; }
      dc --profile external up -d --no-deps gate; wait_healthy dream-staging-gate 60
      # Gate first: both gated ports must send an anonymous visitor to the login page.
      local p r
      for p in "${STAGING_LOCAL_PORT_EXT_BV:-18447}" "${STAGING_LOCAL_PORT_EXT_ADMIN:-18448}"; do
        r="$(ext_local "$p")"; [[ "$r" == 302\ */__gate/login* ]] || die "external on: port $p is not gated ($r); nothing published"
      done
      local m
      for m in "${EXT_FUNNEL[@]}"; do
        "$TAILSCALE" funnel --bg --yes --proxy-protocol 2 --tcp "${m%%:*}" "tcp://127.0.0.1:${m##*:}" >/dev/null \
          || { cmd_external off >/dev/null 2>&1 || true; die "external on: tailscale funnel ${m%%:*} failed (ACL nodeAttr funnel?); everything turned off again"; }
      done
      cmd_external status ;;
    off)
      local m
      for m in "${EXT_FUNNEL[@]}"; do
        "$TAILSCALE" funnel --tcp "${m%%:*}" off >/dev/null 2>&1 || true
        "$TAILSCALE" serve --tcp "${m%%:*}" off >/dev/null 2>&1 || true
      done
      dc --profile external stop gate >/dev/null 2>&1 || true
      cmd_external status ;;
    status)
      local ok=1 p fs
      fs="$("$TAILSCALE" funnel status 2>&1 || true)"
      echo "funnel:"; grep -E '^\S|Funnel on' <<<"$fs" | sed 's/^/  /' || true
      for p in 443 10000; do
        if grep -qE ":$p \(Funnel on\)" <<<"$fs"; then echo "  port $p: PUBLISHED (Funnel on)"; else echo "  port $p: not published"; fi
      done
      local other; other="$(grep -E '\(Funnel on\)' <<<"$fs" | grep -vE ':(443|10000) \(Funnel on\)' || true)"
      [[ -z "$other" ]] || { ok=0; echo "  UNEXPECTED Funnel entries: $other"; }
      echo "gate container: $(docker inspect -f '{{.State.Status}}' dream-staging-gate 2>/dev/null || echo absent)"
      for p in "${STAGING_LOCAL_PORT_EXT_BV:-18447}" "${STAGING_LOCAL_PORT_EXT_ADMIN:-18448}"; do
        echo "gated port $p (anonymous): $(ext_local "$p")"
      done
      echo "password file: $([[ -s "$pwfile" ]] && echo "present ($(stat -f %Lp "$pwfile" 2>/dev/null || stat -c %a "$pwfile"))" || echo absent)"
      [[ "$ok" == 1 ]] ;;
    *) die "external password|on|off|status" ;;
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

# DP-422: the tailnet certificate. `tailscale cert` returns the cached Let's Encrypt certificate
# while it stays valid for --min-validity, else a renewed one. A changed certificate is moved in
# (key first, each with mv), the edge is recreated to load it and every port is checked under the
# real name against the system trust store (no -k, no --cacert). On any failure the current
# certificate stays in place and the edge is left as it was. The key is never printed.
cmd_tls_renew() {
  load_env
  local d="$STAGING_EDGE_TLS_DIR" min="${STAGING_TLS_MIN_VALIDITY:-720h}" changed=0
  umask 077
  rm -f "$d/edge.crt.new" "$d/edge.key.new"
  "$TAILSCALE" cert --min-validity "$min" --cert-file "$d/edge.crt.new" --key-file "$d/edge.key.new" "$STAGING_HOST" >/dev/null 2>&1 \
    || { rm -f "$d/edge.crt.new" "$d/edge.key.new"; tls_expiry_warning; die "tls-renew: tailscale cert failed (MagicDNS + HTTPS certificates on in the tailnet?)"; }
  tailnet_cert_ok "$d/edge.crt.new" "$d/edge.key.new" 86400 \
    || { rm -f "$d/edge.crt.new" "$d/edge.key.new"; die "tls-renew: tailscale returned an unusable certificate"; }
  if cmp -s "$d/edge.crt.new" "$d/edge.crt" && cmp -s "$d/edge.key.new" "$d/edge.key"; then
    rm -f "$d/edge.crt.new" "$d/edge.key.new"
  else
    mv -f "$d/edge.key.new" "$d/edge.key"; mv -f "$d/edge.crt.new" "$d/edge.crt"; chmod 600 "$d/edge.key"; chmod 644 "$d/edge.crt"
    changed=1
  fi
  log "tls-renew: $([[ $changed == 1 ]] && echo 'new certificate' || echo 'certificate unchanged'), $(openssl x509 -in "$d/edge.crt" -noout -enddate), sha256 $(openssl x509 -in "$d/edge.crt" -noout -fingerprint -sha256 | cut -d= -f2 | cut -c1-23)…"
  load_env # selects the tailnet certificate now that it is in place
  if [[ $changed == 1 || "$(edge_cert_mode)" != tailnet ]]; then
    log "tls-renew: recreating the edge to load it"
    edge_recreate || true
  fi
  cmd_tls_status
}

tls_expiry_warning() {
  local c="$STAGING_EDGE_TLS_DIR/edge.crt"
  [[ -s "$c" ]] && ! openssl x509 -in "$c" -noout -checkend $((7 * 86400)) >/dev/null 2>&1 \
    && log "WARNING: the tailnet certificate expires within 7 days ($(openssl x509 -in "$c" -noout -enddate))"
  return 0
}

# Every edge port, under the real name, against the system trust store: the certificate it serves
# must be the one on disk and must verify. Exit 1 when any port fails.
cmd_tls_status() {
  load_env
  local want ok=0 bad=0 p got code
  echo "edge certificate mode: $(edge_cert_mode)"
  want="$(openssl x509 -in "$STAGING_EDGE_TLS_DIR/edge.crt" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2 || true)"
  # DP-520: the gated internet ports (18447/18448) too.
  for p in $(edge_ports); do
    got="$(served_fingerprint "$p")"
    code="$(curl -sS --resolve "$STAGING_HOST:$p:127.0.0.1" -o /dev/null -w '%{http_code}' --max-time 20 "https://$STAGING_HOST:$p/" 2>/dev/null || echo 000)"
    if [[ -n "$want" && "$got" == "$want" && "$code" != 000 ]]; then ok=$((ok+1)); printf '  PASS %-6s served = on-disk tailnet certificate, verified (HTTP %s)\n' "$p" "$code"
    else bad=$((bad+1)); printf '  FAIL %-6s served %s, HTTP %s\n' "$p" "${got:0:23}" "$code"; fi
  done
  openssl x509 -in "$STAGING_EDGE_TLS_DIR/edge.crt" -noout -issuer -enddate 2>/dev/null | sed 's/^/  /'
  printf 'tls-status: %d passed, %d failed\n' "$ok" "$bad"
  [[ "$bad" -eq 0 ]]
}

# A launchd agent of the staging user runs `tls-renew` daily (missed runs fire after wake). It calls
# the script through `current`, so a new release is picked up without reinstalling.
TLS_AGENT=nl.dreampetroleum.staging-tls-renew
cmd_tls_schedule() {
  local plist="$HOME/Library/LaunchAgents/$TLS_AGENT.plist" dom="gui/$(id -u)"
  case "${1:-status}" in
    install)
      mkdir -p "$HOME/Library/LaunchAgents" "$STG_HOME/deploy-logs"
      cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$TLS_AGENT</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$STG_HOME/current/infra/docker/staging/staging.sh</string><string>tls-renew</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>17</integer></dict>
  <key>StandardOutPath</key><string>$STG_HOME/deploy-logs/tls-renew.log</string>
  <key>StandardErrorPath</key><string>$STG_HOME/deploy-logs/tls-renew.log</string>
</dict></plist>
PLIST
      plutil -lint "$plist" >/dev/null || die "tls-schedule: invalid plist"
      launchctl bootout "$dom/$TLS_AGENT" >/dev/null 2>&1 || true
      launchctl bootstrap "$dom" "$plist" || die "tls-schedule: launchctl bootstrap failed"
      log "tls-schedule: $TLS_AGENT installed (daily 04:17, log deploy-logs/tls-renew.log)" ;;
    remove) launchctl bootout "$dom/$TLS_AGENT" >/dev/null 2>&1 || true; rm -f "$plist"; log "tls-schedule: removed" ;;
    status) launchctl print "$dom/$TLS_AGENT" 2>/dev/null | grep -E '^\s*(state|last exit code|runs) =' || echo "tls-schedule: not installed" ;;
    *) die "tls-schedule install|status|remove" ;;
  esac
}

# DP-520: the only supported way to recreate the edge or the gate outside a deploy: with the
# certificate load_env selected, then verified on every port (fail closed while published).
cmd_restart() {
  load_env
  case "${1:-}" in
    edge) edge_recreate ;;
    gate)
      docker ps -q -f name='^dream-staging-gate$' | grep -q . || die "restart gate: the gate is not running (staging.sh external on)"
      dc --profile external up -d --no-deps --force-recreate gate; wait_healthy dream-staging-gate 60
      local p r
      for p in "${STAGING_LOCAL_PORT_EXT_BV:-18447}" "${STAGING_LOCAL_PORT_EXT_ADMIN:-18448}"; do
        r="$(ext_local "$p")"
        [[ "$r" == 302\ */__gate/login* ]] || { cmd_external off >/dev/null 2>&1 || true; die "restart gate: port $p is not gated ($r); external access turned off"; }
      done
      edge_guard "gate recreated" ;;
    *) die "restart edge|gate" ;;
  esac
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  restart) shift; cmd_restart "$@" ;;
  certs) cmd_certs ;;
  deploy) shift; cmd_deploy "$@" ;;
  backup) shift; cmd_backup "$@" ;;
  restore-verify) shift; cmd_restore_verify "$@" ;;
  smoke) cmd_smoke ;;
  fail-closed) cmd_fail_closed ;;
  serve) shift; cmd_serve "$@" ;;
  tls-renew) cmd_tls_renew ;;
  tls-status) cmd_tls_status ;;
  tls-schedule) shift; cmd_tls_schedule "$@" ;;
  external) shift; cmd_external "$@" ;;
  status) cmd_status ;;
  budget) cmd_budget ;;
  psql) load_env; docker exec -it dream-staging-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" ;;
  export-ca) shift; cmd_export_ca "$@" ;;
  stop) load_env; dc stop ;;
  start) load_env; dc start ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
