#!/usr/bin/env bash
# Static mirror of this repo's pull-request CI (.github/workflows/ci.yml). Read-only: writes only to .preflight-cache/.
# CI runs the worker tests on every PR, so they are NOT run here: run `node --test workers/*.test.mjs` as well.
set -uo pipefail
# >>> agent-squad preflight verdict cache (added by standards-reuse-check.sh; keep) >>>
# Same clean commit, same verdict: a clean tree whose HEAD tree has a stored verdict prints it. PREFLIGHT_NO_CACHE=1 runs for real.
if [ "${PREFLIGHT_NO_CACHE:-}" != 1 ] && [ -z "${PF_VERDICT_RUN:-}" ] && [ -f "$0" ]; then
  PF_TOP="$(git rev-parse --show-toplevel 2>/dev/null)"; PF_TREE="$(git rev-parse 'HEAD^{tree}' 2>/dev/null)"
  pf_clean() { [ -z "$(git -C "$PF_TOP" status --porcelain --untracked-files=all 2>/dev/null)" ]; }
  if [ -n "$PF_TOP" ] && [ -n "$PF_TREE" ] && pf_clean && git -C "$PF_TOP" check-ignore -q .preflight-cache/verdicts/x 2>/dev/null; then
    PF_V="$PF_TOP/.preflight-cache/verdicts/$PF_TREE-$(git hash-object -- "$0" 2>/dev/null)"
    if [ -s "$PF_V.rc" ] && [ -f "$PF_V.out" ]; then
      echo "REUSED (ran $(cat "$PF_V.at" 2>/dev/null)) - same clean commit, same verdict; PREFLIGHT_NO_CACHE=1 forces a real run"
      cat "$PF_V.out"; exit "$(cat "$PF_V.rc")"
    fi
    mkdir -p "${PF_V%/*}"
    PF_VERDICT_RUN=1 bash "$0" "$@" 2>&1 | tee "$PF_V.out.tmp.$$"; PF_RC=${PIPESTATUS[0]}
    if pf_clean && [ "$(git rev-parse 'HEAD^{tree}' 2>/dev/null)" = "$PF_TREE" ]; then
      date -u +%Y-%m-%dT%H:%M:%SZ > "$PF_V.at"; mv -f "$PF_V.out.tmp.$$" "$PF_V.out"; echo "$PF_RC" > "$PF_V.rc"
    else rm -f "$PF_V.out.tmp.$$"; fi
    exit "$PF_RC"
  fi
fi
# <<< agent-squad preflight verdict cache <<<
REPO_ROOT="$(git rev-parse --show-toplevel)"; cd "$REPO_ROOT" || exit 1
BR="$(git branch --show-current)"   # PR base: epic branch, else release base, else main
BASE="origin/$(git config --get "branch.$BR.norg-epic-base" || git config --get "branch.$BR.norg-release-base" || echo main)"
# Dirty-tree guard (keep first): every check below reads COMMITTED files, so uncommitted work would false-green.
DIRTY="$(git status --porcelain --untracked-files=all)"
if [ -n "$DIRTY" ]; then echo "FAIL dirty-tree: commit your changes first - preflight only sees committed work"; echo "$DIRTY" | head -20; echo "PREFLIGHT: FAIL"; exit 1; fi
echo "PASS dirty-tree"
CHANGED="$(git diff --name-only --diff-filter=ACMR "$BASE"...HEAD)" || { echo "FAIL diff-base: cannot diff against $BASE (git fetch origin)"; echo "PREFLIGHT: FAIL"; exit 1; }
echo "INFO base $BASE, $(printf '%s' "$CHANGED" | grep -c .) changed file(s); CI has no path filter, so every check always runs"
FAILED=0
# PREFLIGHT_FAST=1 stops at the fast stop below. A verdict cache that does not key the fast stage apart (PF_V without -fast)
# would replay it as the full verdict, so under one the full run is done instead.
FAST=0; if [ "${PREFLIGHT_FAST:-}" = 1 ]; then case "${PF_VERDICT_RUN:-}:${PF_V:-}" in :*|*-fast) FAST=1;; esac; fi
CACHE="$REPO_ROOT/.preflight-cache"; mkdir -p "$CACHE"
# toolchain NAME WANT CMD...: FAIL unless CMD reports the version CI pins.
toolchain() { local name="$1" want="${2#v}" got; shift 2; got="$("$@" 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)*' | head -1)"
  case "$got" in "$want"|"$want".*) echo "PASS toolchain-$name ($got)";;
    *) echo "FAIL toolchain-$name: host has ${got:-none}, CI pins $want (nvm install $want)"; FAILED=1;; esac; }
# use_node MAJOR: put the newest installed node of CI's major first on PATH without sourcing nvm.sh.
use_node() { local want="${1#v}" d; while IFS= read -r d; do [ -x "$d/node" ] && { PATH="$d:$PATH"; export PATH; hash -r; return 0; }
  done < <(ls -td "${NVM_DIR:-$HOME/.nvm}"/versions/node/v"$want".*/bin "$HOME"/.local/share/fnm/node-versions/v"$want".*/installation/bin 2>/dev/null)
  return 1; }

# CI's version is read from the workflow, so a bump there is followed here.
CI_NODE="$(sed -nE 's/^[[:space:]]*node-version:[[:space:]]*"?([0-9.]+)"?.*/\1/p' .github/workflows/ci.yml | head -1)"
use_node "${CI_NODE:-unset}" || true
toolchain node "${CI_NODE:-unset}" node --version

# CI: `node build.mjs`, then src/ must be unchanged. build.mjs rewrites src/ next to itself, so run it on a copy of HEAD.
# It also enforces the forbidden-name, import-free and syntax guards on the bundle.
WORK="$(mktemp -d "$CACHE/build.XXXXXX")"; trap 'rm -rf "$WORK"' EXIT
if git archive HEAD | tar -x -C "$WORK" && ( cd "$WORK" && node build.mjs ) > "$CACHE/build.log" 2>&1; then
  echo "PASS build"
  if [ ! -s "$WORK/src/edge-router-worker.js" ]; then echo "FAIL bundle-fresh: the build wrote no bundle"; FAILED=1
  elif diff -r "$REPO_ROOT/src" "$WORK/src" > "$CACHE/bundle.diff" 2>&1; then echo "PASS bundle-fresh"
  else echo "FAIL bundle-fresh: src/ differs from a fresh build - run: npm run build && git add src/"; head -20 "$CACHE/bundle.diff"; FAILED=1; fi
else echo "FAIL build (log: .preflight-cache/build.log)"; tail -15 "$CACHE/build.log"
  echo "FAIL bundle-fresh: not comparable, the build failed"; FAILED=1; fi

# Read-only guard: a check that rewrote or created any file broke the read-only contract.
AFTER="$(git status --porcelain --untracked-files=all)"
if [ -n "$AFTER" ]; then echo "FAIL read-only: the preflight modified files"; echo "$AFTER" | head -20; FAILED=1; else echo "PASS read-only"; fi

# FAST STOP: everything above finishes in seconds. CI has no slow static check, so nothing follows it today.
if [ "$FAST" = 1 ]; then
  [ "$FAILED" -eq 0 ] && echo "PREFLIGHT-FAST: PASS - not the gate, run 'bash standards-preflight.sh' before you finish" || echo "PREFLIGHT-FAST: FAIL"
  exit "$FAILED"
fi
[ "$FAILED" -eq 0 ] && echo "PREFLIGHT: PASS" || echo "PREFLIGHT: FAIL"
exit "$FAILED"
