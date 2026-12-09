# shellcheck shell=bash
# LOCAL-DOCKER (DP-472): bounded Docker disk use on a developer machine. Sourced by stack.sh (after
# lib.sh and local-mode.sh), not executed; bash 3.2 compatible (macOS /bin/bash).
#
#   infra/docker/stack.sh hygiene report            # disk summary + what `prune` would remove
#   infra/docker/stack.sh hygiene prune [--apply]   # dry run by default; --apply removes
#
# sync-main runs `prune --apply` by itself when it ends (success or failure; DREAM_HYGIENE=0 turns
# that off). The test scripts tear their disposable project down themselves (lib.sh test_teardown).
#
# What it may remove, and only that (everything else is never looked at):
#   1. leftovers of the disposable test project dream-petroleum-platform-test (Compose labels):
#      stopped containers, its network and its own named volumes; skipped while a test runs;
#   2. sha-tagged builds of origin/main, <local repo>:<12 hex>, except the images of :current,
#      :previous and :failed, any image a container (any project, any state) was created from, and
#      the DP_HYGIENE_KEEP_BUILDS (default 1) newest other builds (the next deploy candidate);
#   3. local copies of staging images, dream-petroleum-staging-app:<12 hex>, with the same
#      protection and DP_HYGIENE_KEEP_STAGING (default 1) newest other copies; the staging host
#      keeps its own images and rollback target (docs/ops/staging-runbook.md), so this step refuses
#      to run where ~/dream-petroleum-staging exists;
#   4. BuildKit cache records of infra/docker/Dockerfile builds (a step command only that
#      Dockerfile runs, or a record built on top of one) that no image shares, older than
#      DP_HYGIENE_CACHE_HOURS (default 72); the pnpm store cache mount is kept.
# Images are removed by tag (`docker rmi <repo>:<tag>`, never -f), cache records by id; there is no
# prune of images, containers or volumes, and no volume outside the test project is ever removed:
# the DEV/local/prod databases, media and toolbox caches are out of reach by construction.

HYGIENE_KEEP_BUILDS="${DP_HYGIENE_KEEP_BUILDS:-1}"
HYGIENE_KEEP_STAGING="${DP_HYGIENE_KEEP_STAGING:-1}"
HYGIENE_CACHE_HOURS="${DP_HYGIENE_CACHE_HOURS:-72}"
STAGING_REPO="${DP_STAGING_IMAGE_REPO:-dream-petroleum-staging-app}"
STAGING_HOST_DIR="${DP_STAGING_HOST_DIR:-$HOME/dream-petroleum-staging}"
# Step commands of infra/docker/Dockerfile that no other project's build runs (awk regex).
HYGIENE_CACHE_MARKERS='dream-petroleum-platform-pnpm|pnpm fetch --frozen-lockfile|pnpm install --frozen-lockfile --(prefer-)?offline|max-old-space-size=1536 pnpm turbo run|chown -R node:node apps/web-bv/[.]next'

# Image ids that are never removed, one per line: the promotion tags and every image a container
# was created from.
hygiene_protected_ids() {
  local t c
  for t in current previous failed; do image_id "$LOCAL_REPO:$t"; done
  for c in $(docker ps -aq); do docker inspect -f '{{.Image}}' "$c" 2>/dev/null || true; done
}

# hygiene_image_candidates <repo> <keep> <protected-ids-file>: "<repo>:<tag>" per line, newest
# first, for the sha-tagged images of <repo> that are not protected, after the <keep> newest of them.
hygiene_image_candidates() {
  local repo="$1" keep="$2" protected="$3" tag created id ref n=0
  docker image ls "$repo" --format '{{.Tag}}' | { grep -E '^[0-9a-f]{12}$' || true; } | while read -r tag; do
    docker image inspect -f '{{.Created}} {{.Id}}' "$repo:$tag" 2>/dev/null | sed "s|\$| $repo:$tag|"
  done | LC_ALL=C sort -r | while read -r created id ref; do
    [[ -n "$id" ]] || continue
    if grep -qxF "$id" "$protected"; then continue; fi
    n=$((n + 1))
    if (( n > keep )); then echo "$ref"; fi
  done
}

# BuildKit cache records, one per line: "<id>|<shared>|<type>|<parent,parent>|<description>". A record
# ends at a blank line; the totals after the last record (Shared:, Total:, ...) belong to none.
hygiene_cache_records() {
  { docker buildx du --verbose 2>/dev/null || true; } | awk '
    function flush() { if (id != "") print id "|" sh "|" ty "|" par "|" d; id = ""; sh = ""; ty = ""; par = ""; d = ""; inpar = 0 }
    /^ID:/ { flush(); id = $2; next }
    /^[ \t]*$/ { flush(); next }
    id == "" { next }
    /^Parents:/ { inpar = 1; next }
    inpar && /^ *- / { sub(/^ *- */, ""); par = (par == "" ? $0 : par "," $0); next }
    { inpar = 0 }
    /^Shared:/ { sh = $2 }
    /^Type:/ { ty = $2 }
    /^Description:/ { sub(/^Description:[ \t]*/, ""); d = $0 }
    END { flush() }'
}

# Ids of the Dream records that may go: marked by a Dockerfile step (or built on a marked record),
# not shared with an image, not a cache mount. Age is enforced by the prune itself (until=).
hygiene_cache_candidates() {
  awk -F'|' -v re="$HYGIENE_CACHE_MARKERS" '
    { n++; id[n] = $1; sh[n] = $2; ty[n] = $3; par[n] = $4; if ($0 ~ re) dream[$1] = 1 }
    END {
      changed = 1
      while (changed) {
        changed = 0
        for (i = 1; i <= n; i++) {
          if (dream[id[i]]) continue
          k = split(par[i], p, ",")
          for (j = 1; j <= k; j++) if (dream[p[j]]) { dream[id[i]] = 1; changed = 1; break }
        }
      }
      for (i = 1; i <= n; i++) if (dream[id[i]] && sh[i] == "false" && ty[i] != "exec.cachemount") print id[i]
    }'
}

# hygiene_prune <dry|apply>: prints what it removes (or would remove); never fails the caller.
hygiene_prune() {
  local how="$1" protected ref id busy left removed=0 kept=0 c pass
  protected="$(mktemp "${TMPDIR:-/tmp}/dream-hygiene.XXXXXX")"
  hygiene_protected_ids | sed '/^$/d' | sort -u >"$protected"

  # 1. Disposable test project.
  busy="$(docker ps -q --filter "label=com.docker.compose.project=$TEST_PROJECT" 2>/dev/null || true)"
  left="$( { docker ps -aq --filter "label=com.docker.compose.project=$TEST_PROJECT"
             docker volume ls -q --filter "label=com.docker.compose.project=$TEST_PROJECT"; } 2>/dev/null | sed '/^$/d' | wc -l | tr -d ' ')"
  if [[ -n "$busy" ]]; then
    info "hygiene: a test of $TEST_PROJECT is running; its resources are left alone"
  elif (( left > 0 )); then
    if [[ "$how" == apply ]]; then test_teardown; else info "hygiene: would tear down $left leftover resource(s) of $TEST_PROJECT"; fi
  fi

  # 2./3. Sha-tagged images.
  local list
  list="$(hygiene_image_candidates "$LOCAL_REPO" "$HYGIENE_KEEP_BUILDS" "$protected" || true)"
  if [[ -d "$STAGING_HOST_DIR" ]]; then
    info "hygiene: $STAGING_HOST_DIR exists (staging host); staging images are left alone"
  else
    list="$list
$(hygiene_image_candidates "$STAGING_REPO" "$HYGIENE_KEEP_STAGING" "$protected" || true)"
  fi
  while read -r ref; do
    [[ -n "$ref" ]] || continue
    if [[ "$how" == apply ]]; then
      if docker rmi "$ref" >/dev/null 2>&1; then info "hygiene: removed image $ref"; removed=$((removed + 1))
      else echo "warning: hygiene: could not remove $ref (kept)" >&2; kept=$((kept + 1)); fi
    else
      info "hygiene: would remove image $ref"
    fi
  done <<<"$list"

  # 4. Build cache (two passes: a parent record goes once its children are gone).
  if docker buildx version >/dev/null 2>&1; then
    local ids
    for pass in 1 2; do
      ids="$(hygiene_cache_records | hygiene_cache_candidates || true)"
      [[ -n "$ids" ]] || break
      if [[ "$how" != apply ]]; then
        info "hygiene: $(echo "$ids" | wc -l | tr -d ' ') unshared Dream build-cache record(s); --apply prunes those unused for ${HYGIENE_CACHE_HOURS}h"
        break
      fi
      for id in $ids; do
        docker buildx prune --force --filter "id=$id" --filter "until=${HYGIENE_CACHE_HOURS}h" >/dev/null 2>&1 || true
      done
    done
    [[ "$how" != apply ]] || info "hygiene: Dream build cache pruned (unshared records older than ${HYGIENE_CACHE_HOURS}h)"
  fi
  [[ "$how" != apply ]] || info "hygiene: $removed image tag(s) removed, $kept kept after an error"
  rm -f "$protected"
  return 0
}

cmd_hygiene() {
  case "${1:-}" in
    report)
      docker_disk_summary
      hygiene_prune dry ;;
    prune)
      if [[ "${2:-}" == --apply ]]; then
        acquire_heavy_lock "hygiene prune"
        hygiene_prune apply
        docker_disk_summary
      elif [[ -z "${2:-}" ]]; then
        hygiene_prune dry
        info "dry run; nothing removed. Remove with: infra/docker/stack.sh hygiene prune --apply"
      else
        die "hygiene prune [--apply]"
      fi ;;
    *) die "hygiene report | hygiene prune [--apply]" ;;
  esac
}
