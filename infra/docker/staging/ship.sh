#!/usr/bin/env bash
# STG-1 (DP-417): put a release on the staging host from a developer machine (run in the repo).
#
#   infra/docker/staging/ship.sh release <git rev> <ssh target>
#       git archive of the operator files of <rev> (infra/docker, tools/staging, docs/ops, the Corporate
#       redirect import files, the BV catalogue mapping and content proposals, the NL-1 Dutch
#       draft package) into
#       ~/dream-petroleum-staging/releases/<rev12>/ on the host; `current` points at it.
#   infra/docker/staging/ship.sh image <image> <ssh target>
#       docker save | gzip | ssh docker load, then the revision label is checked on both sides.
#       The image must carry org.opencontainers.image.revision (local-mode images do).
#   infra/docker/staging/ship.sh base-images <ssh target>
#       the pinned infrastructure images (postgres, caddy, minio, mc, mailpit) the stack uses with
#       pull_policy: never; skipped when the host already has the same image id.
#
# Nothing here builds, and nothing is sent anywhere but the named SSH target (a tailnet address).
set -euo pipefail
REMOTE_HOME='~/dream-petroleum-staging'
BASE_IMAGES=(postgres:17.11-alpine caddy:2.11.6-alpine minio/minio:RELEASE.2025-09-07T16-13-09Z
  minio/mc:RELEASE.2025-08-13T08-35-41Z axllent/mailpit:v1.28.0)
rpath='export PATH=/usr/local/bin:/opt/homebrew/bin:$PATH;'

case "${1:-}" in
  release)
    rev="$(git rev-parse --verify "${2:?release <rev> <ssh>}^{commit}")"; target="${3:?ssh target}"
    dir="releases/${rev:0:12}"
    git archive --format=tar "$rev" infra/docker tools/staging docs/ops docs/cms/corporate-content/redirects \
      docs/catalog/bv-catalog-mapping.json docs/catalog/proposals docs/i18n/nl-drafts \
      | ssh -o BatchMode=yes "$target" "mkdir -p $REMOTE_HOME/$dir && tar -x -C $REMOTE_HOME/$dir && printf '%s\n' $rev > $REMOTE_HOME/$dir/REVISION && ln -sfn $dir $REMOTE_HOME/current && echo release $rev"
    ;;
  image)
    image="${2:?image <image> <ssh>}"; target="${3:?ssh target}"
    rev="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")"
    [[ "$rev" =~ ^[0-9a-f]{40}$ ]] || { echo "ship: $image has no revision label" >&2; exit 1; }
    docker save "$image" | gzip -1 | ssh -o BatchMode=yes "$target" "$rpath gunzip | docker load"
    got="$(ssh -o BatchMode=yes "$target" "$rpath docker image inspect -f '{{index .Config.Labels \"org.opencontainers.image.revision\"}}' $image")"
    [[ "$got" == "$rev" ]] || { echo "ship: revision mismatch on the host ($got)" >&2; exit 1; }
    echo "image $image ($rev) loaded"
    ;;
  base-images)
    target="${2:?base-images <ssh>}"
    for i in "${BASE_IMAGES[@]}"; do
      local_id="$(docker image inspect -f '{{.Id}}' "$i")"
      remote_id="$(ssh -o BatchMode=yes "$target" "$rpath docker image inspect -f '{{.Id}}' $i 2>/dev/null" || true)"
      if [[ "$local_id" == "$remote_id" ]]; then echo "$i: present"; continue; fi
      docker save "$i" | gzip -1 | ssh -o BatchMode=yes "$target" "$rpath gunzip | docker load" >/dev/null
      echo "$i: loaded"
    done
    ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
