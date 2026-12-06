// DP-472 (LOCAL-DOCKER): the decisions of infra/docker/hygiene.sh and lib.sh test_teardown, run
// with a fake `docker` on PATH (no Docker needed). They pin what keeps the developer machine safe:
//  - :current, :previous, :failed and every image a container uses are never removed;
//  - only sha-tagged builds/staging copies beyond the newest N go, by tag, without -f;
//  - only unshared Dream build-cache records (a Dockerfile step or built on one) are pruned, by id
//    and with an age filter; other projects' records and the pnpm cache mount stay;
//  - no volume outside the test project is removed and nothing is pruned globally;
//  - the test project teardown removes its volumes and is skipped while a test runs.
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  mkdirSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STACK = path.join(REPO, "infra/docker/stack.sh");

// Every call is appended to $FAKE/log. Images: $FAKE/img/<repo>:<tag> holds "<id> <created>".
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/log"
args="$*"
case "$1" in
  image)
    if [[ "$2" == ls ]]; then
      repo="$3"
      for f in "$FAKE"/img/"$repo":*; do [[ -f "$f" ]] && echo "\${f##*:}"; done
      exit 0
    fi
    name="\${@: -1}"; f="$FAKE/img/$name"
    [[ -f "$f" ]] || exit 1
    read -r id created < "$f"
    if [[ "$args" == *".Created"* ]]; then echo "$created $id"; else echo "$id"; fi; exit 0 ;;
  ps)
    if [[ "$args" == *"label=com.docker.compose.project=dream-petroleum-platform-test"* ]]; then
      if [[ "$args" == "ps -q "* ]]; then cat "$FAKE/test-running" 2>/dev/null; else cat "$FAKE/test-all" 2>/dev/null; fi
      exit 0
    fi
    cat "$FAKE/containers" 2>/dev/null; exit 0 ;;
  inspect) c="\${@: -1}"; cat "$FAKE/cimg-$c" 2>/dev/null; exit 0 ;;
  buildx)
    [[ "$2" == du ]] && { cat "$FAKE/du" 2>/dev/null; exit 0; }
    exit 0 ;;
  volume|network) exit 0 ;;
  *) exit 0 ;;
esac
`;

function setup({
  images = {},
  containers = {},
  du = "",
  testRunning = "",
  testAll = "",
  stagingHost = false,
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "dream-hygiene-"));
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "img"));
  writeFileSync(path.join(dir, "bin/docker"), FAKE_DOCKER);
  chmodSync(path.join(dir, "bin/docker"), 0o755);
  for (const [ref, v] of Object.entries(images)) writeFileSync(path.join(dir, "img", ref), v);
  writeFileSync(
    path.join(dir, "containers"),
    Object.keys(containers).join("\n") + (Object.keys(containers).length ? "\n" : ""),
  );
  for (const [c, img] of Object.entries(containers))
    writeFileSync(path.join(dir, `cimg-${c}`), `${img}\n`);
  writeFileSync(path.join(dir, "du"), du);
  writeFileSync(path.join(dir, "test-running"), testRunning);
  writeFileSync(path.join(dir, "test-all"), testAll);
  writeFileSync(path.join(dir, "log"), "");
  if (stagingHost) mkdirSync(path.join(dir, "staging-host"));
  return dir;
}

function run(dir, snippet, env = {}) {
  const res = spawnSync("bash", ["-c", `set -euo pipefail; source "${STACK}"; ${snippet}`], {
    env: {
      ...process.env,
      PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
      FAKE: dir,
      HOME: dir,
      DREAM_STACK_SOURCE_ONLY: "1",
      DP_LOCAL_STATE_DIR: path.join(dir, "state"),
      DP_STAGING_HOST_DIR: path.join(dir, "staging-host"),
      ...env,
    },
    encoding: "utf8",
  });
  return {
    code: res.status,
    out: res.stdout,
    err: res.stderr,
    log: readFileSync(path.join(dir, "log"), "utf8"),
  };
}

const L = "dream-petroleum-platform-local";
const S = "dream-petroleum-staging-app";
const IMAGES = {
  [`${L}:current`]: "sha256:cur 2026-12-06T15:00:00Z",
  [`${L}:previous`]: "sha256:prev 2026-12-06T12:00:00Z",
  [`${L}:aaaaaaaaaaa1`]: "sha256:cur 2026-12-06T15:00:00Z",
  [`${L}:aaaaaaaaaaa2`]: "sha256:prev 2026-12-06T12:00:00Z",
  [`${L}:aaaaaaaaaaa3`]: "sha256:new 2026-12-06T20:00:00Z",
  [`${L}:aaaaaaaaaaa4`]: "sha256:old4 2026-12-05T10:00:00Z",
  [`${L}:aaaaaaaaaaa5`]: "sha256:old5 2026-12-03T10:00:00Z",
  [`${L}:aaaaaaaaaaa6`]: "sha256:used 2026-12-01T10:00:00Z",
  [`${L}:failed`]: "sha256:fail 2026-12-04T10:00:00Z",
  [`${L}:aaaaaaaaaaa7`]: "sha256:fail 2026-12-04T10:00:00Z",
  [`${L}:not-a-sha`]: "sha256:odd 2026-11-01T10:00:00Z",
  [`${S}:aaaaaaaaaaa1`]: "sha256:cur 2026-12-06T15:00:00Z",
  [`${S}:bbbbbbbbbbb1`]: "sha256:s1 2026-12-05T10:00:00Z",
  [`${S}:bbbbbbbbbbb2`]: "sha256:s2 2026-12-04T10:00:00Z",
  [`${S}:bbbbbbbbbbb3`]: "sha256:s3 2026-12-03T10:00:00Z",
};
const CONTAINERS = { c1: "sha256:cur", c2: "sha256:used" };

const DU = `ID:           base1
Created at:   2026-12-01
Shared:       true
Size:         50MB
Description:  [base 2/3] RUN apt-get update -y
Type:         regular

ID:           fetchold
Parents:
 - base1
Shared:       false
Size:         1.5GB
Description:  mount / from exec /bin/sh -c pnpm config set store-dir /pnpm/store && pnpm fetch --frozen-lockfile
Type:         regular

ID:           copyold
Parents:
 - fetchold
Shared:       false
Size:         66MB
Description:  [build 1/3] COPY . .
Type:         regular

ID:           buildshared
Parents:
 - copyold
Shared:       true
Size:         680MB
Description:  mount / from exec /bin/sh -c NODE_OPTIONS=--max-old-space-size=1536 pnpm turbo run build
Type:         regular

ID:           storemount
Shared:       false
Size:         1.1GB
Description:  cached mount /pnpm/store from exec /bin/sh -c pnpm config set store-dir /pnpm/store && pnpm fetch --frozen-lockfile
Type:         exec.cachemount

ID:           other1
Parents:
 - base1
Shared:       false
Size:         300MB
Description:  [builder 4/6] RUN npm ci
Type:         regular

ID:           othercopy
Shared:       false
Size:         10MB
Description:  [build 1/3] COPY . .
Type:         regular

ID:           lastfetch
Parents:
 - base1
Shared:       false
Size:         1.5GB
Description:  mount / from exec /bin/sh -c pnpm config set store-dir /pnpm/store && pnpm fetch --frozen-lockfile
Type:         regular

Shared:\t\t5.677GB
Private:\t4.335GB
Reclaimable:\t10.01GB
Total:\t\t10.01GB
`;

test("protected images are never candidates; the newest other build is kept", () => {
  const dir = setup({ images: IMAGES, containers: CONTAINERS });
  try {
    const r = run(
      dir,
      `p="$(mktemp)"; hygiene_protected_ids | sed '/^$/d' | sort -u > "$p"; cat "$p"; echo ---; hygiene_image_candidates ${L} 1 "$p"`,
    );
    assert.equal(r.code, 0, r.err);
    const [prot, cand] = r.out.split("---\n");
    for (const id of ["sha256:cur", "sha256:prev", "sha256:fail", "sha256:used"])
      assert.match(prot, new RegExp(`^${id}$`, "m"));
    // new (newest unprotected) kept; old4, old5 go; cur/prev/fail/used and non-sha tags never listed.
    assert.equal(cand, `${L}:aaaaaaaaaaa4\n${L}:aaaaaaaaaaa5\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DP_HYGIENE_KEEP_BUILDS keeps more builds", () => {
  const dir = setup({ images: IMAGES, containers: CONTAINERS });
  try {
    const r = run(
      dir,
      `p="$(mktemp)"; hygiene_protected_ids | sort -u > "$p"; hygiene_image_candidates ${L} 2 "$p"`,
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `${L}:aaaaaaaaaaa5\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only unshared Dream cache records (marked or built on a marked one) are candidates", () => {
  const dir = setup({ du: DU });
  try {
    const r = run(dir, `hygiene_cache_records | hygiene_cache_candidates`);
    assert.equal(r.code, 0, r.err);
    // fetchold (marker) and copyold (child of a marked record); not: shared, cache mount, base
    // image, another project's records (even a same-looking "COPY . ." without a Dream parent).
    // The last record is read correctly although the totals (Shared:, Total:) follow it.
    assert.equal(r.out, "fetchold\ncopyold\nlastfetch\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prune --apply removes by tag and cache id only; no volume, no global prune, no -f", () => {
  const dir = setup({ images: IMAGES, containers: CONTAINERS, du: DU });
  try {
    const r = run(dir, `hygiene_prune apply`);
    assert.equal(r.code, 0, r.err);
    const rmi = r.log.split("\n").filter((l) => l.startsWith("rmi "));
    assert.deepEqual(rmi.sort(), [
      `rmi ${L}:aaaaaaaaaaa4`,
      `rmi ${L}:aaaaaaaaaaa5`,
      `rmi ${S}:bbbbbbbbbbb2`,
      `rmi ${S}:bbbbbbbbbbb3`,
    ]);
    assert.match(r.log, /^buildx prune --force --filter id=fetchold --filter until=72h$/m);
    assert.match(r.log, /^buildx prune --force --filter id=copyold --filter until=72h$/m);
    assert.match(r.log, /^buildx prune --force --filter id=lastfetch --filter until=72h$/m);
    assert.doesNotMatch(r.log, /id=(storemount|buildshared|base1|other1|othercopy)/);
    assert.doesNotMatch(
      r.log,
      /volume rm|volume prune|image prune|system prune|container prune|rmi -f|rmi --force|buildx prune (-a|--all)/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dry run removes nothing", () => {
  const dir = setup({ images: IMAGES, containers: CONTAINERS, du: DU });
  try {
    const r = run(dir, `hygiene_prune dry`);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.log, /^rmi |^buildx prune|down /m);
    assert.match(r.err, new RegExp(`would remove image ${L}:aaaaaaaaaaa4`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on the staging host the staging images are left alone", () => {
  const dir = setup({ images: IMAGES, containers: CONTAINERS, stagingHost: true });
  try {
    const r = run(dir, `hygiene_prune apply`);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.log, new RegExp(`rmi ${S}:`));
    assert.match(r.log, new RegExp(`rmi ${L}:aaaaaaaaaaa4`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test project: torn down with its volumes; left alone while a test runs", () => {
  const idle = setup({ testAll: "deadbeef\n" });
  const busy = setup({ testAll: "deadbeef\n", testRunning: "deadbeef\n" });
  try {
    const a = run(idle, `hygiene_prune apply`);
    assert.equal(a.code, 0, a.err);
    assert.match(
      a.log,
      /^compose -p dream-petroleum-platform-test .* down --remove-orphans --volumes$/m,
    );
    const b = run(busy, `hygiene_prune apply`);
    assert.equal(b.code, 0, b.err);
    assert.doesNotMatch(b.log, /down /);
    assert.match(b.err, /test of dream-petroleum-platform-test is running/);
  } finally {
    rmSync(idle, { recursive: true, force: true });
    rmSync(busy, { recursive: true, force: true });
  }
});

test("test_teardown only addresses the test project and never fails the caller", () => {
  const dir = setup({ testAll: "" });
  try {
    const r = run(dir, `test_teardown; echo ok`);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "ok\n");
    assert.match(
      r.log,
      /^compose -p dream-petroleum-platform-test .* down --remove-orphans --volumes$/m,
    );
    assert.doesNotMatch(r.log, /-p dream-petroleum-platform(?!-test)/);
    assert.match(r.err, /no container, volume or network of dream-petroleum-platform-test left/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the disk summary can be turned off and never fails", () => {
  const dir = setup();
  try {
    const off = run(dir, `DREAM_DISK_SUMMARY=0 docker_disk_summary; echo ok`);
    assert.equal(off.out, "ok\n");
    assert.equal(off.err, "");
    const on = run(dir, `docker_disk_summary; echo ok`);
    assert.equal(on.code, 0, on.err);
    assert.match(on.err, /Docker disk usage/);
    assert.ok(!existsSync(path.join(dir, "Library")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
