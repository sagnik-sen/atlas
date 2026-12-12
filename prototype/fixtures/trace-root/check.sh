#!/usr/bin/env bash
# trace-exact.ts when the id namespace root is ABOVE the rewritten sources.
#
# Zod is extracted from the same directory that gets rewritten, so TRACE_ROOT
# and TRACE_SRC coincide and the Zod gate never executes the code that keeps
# them apart. An Nx-style corpus is extracted from its repository root while
# one library is rewritten, and getting that wrong is not a subtle error: it
# renamed every traced file and the static join fell to 0 of 8116 sites. The
# second corpus found that, and the second corpus needs a 1.3 GB install, so
# nothing in CI guards it. This does, with four files.
#
# Also covers two other branches only a non-Zod layout reaches: a rewritten
# package with no package.json of its own, and a corpus whose runtime imports
# a third-party package, which resolves only through the node_modules symlink
# into the work tree. A break in either one fails the trace outright.
#
# The corpus is generated rather than committed because it needs a literal
# node_modules directory, which .gitignore excludes. Run from anywhere.
set -euo pipefail
cd "$(dirname "$0")/../.."
C="$(mktemp -d)"
trap 'rm -rf "$C"' EXIT
mkdir -p "$C/libs/thing/src/lib" "$C/node_modules/tiny"

cat > "$C/tsconfig.json" <<'EOF'
{ "compilerOptions": { "target": "es2020", "module": "commonjs", "moduleResolution": "node", "noEmit": true, "strict": true }, "include": ["libs"] }
EOF

# A dependency, so the run has to resolve a bare specifier from the rewritten
# copy -- which only works through the symlink trace-exact.ts makes.
echo '{ "name": "tiny", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }' > "$C/node_modules/tiny/package.json"
echo 'export declare function bump(n: number): number;'                                 > "$C/node_modules/tiny/index.d.ts"
echo 'exports.bump = function bump(n) { return n + 1; };'                               > "$C/node_modules/tiny/index.js"

# No package.json in libs/thing: an Nx library has none, and the driver must
# not assume one. `outer` calls `inner`, so there is a corpus-internal edge
# whose two ends both have to join against facts.json by id.
cat > "$C/libs/thing/src/lib/helper.ts" <<'EOF'
import { bump } from "tiny";

export function inner(n: number): number {
  return n * 2;
}

export function outer(n: number): number {
  return inner(bump(n)) + inner(n);
}
EOF

cat > "$C/workload.ts" <<'EOF'
import { outer } from "./helper";
export async function workload(iters: number) {
  let n = 0;
  for (let i = 0; i < iters; i++) n = outer(i);
  if (n !== 10) throw new Error(`workload did not run as written: ${n}`);
}
EOF

fail() { echo "trace-root fixture FAILED: $1"; for f in trace.out trace.err extract.err; do
  [ -s "$C/$f" ] && { echo "--- $f ---"; tail -20 "$C/$f"; }; done; exit 1; }

# Extracted from the repository root, as an Nx monorepo is: ids read
# `ts:libs/thing/src/lib/helper.ts:outer`, not `ts:helper.ts:outer`.
ATLAS_TARGET="$C" ATLAS_TSCONFIG="$C/tsconfig.json" ATLAS_OUT="$C/facts.json" \
  npx tsx extract.ts > /dev/null 2> "$C/extract.err" || fail "the extractor exited non-zero"

# TRACE_OUT is mandatory here: the default path is the committed Zod golden.
ATLAS_ZOD_REPO="$C" \
TRACE_PKG=libs/thing \
TRACE_SRC=src/lib \
TRACE_TSCONFIG="$C/tsconfig.json" \
TRACE_ROOT="$C" \
TRACE_WORKLOAD="$C/workload.ts" \
ATLAS_FACTS="$C/facts.json" \
TRACE_OUT="$C/runtime.json" \
TRACE_ITERS=3 \
  npx tsx trace-exact.ts > "$C/trace.out" 2> "$C/trace.err" \
  || fail "the trace itself exited non-zero -- a missing package.json or an unresolvable dependency lands here"

# `A of B`, from a line the driver prints. Both numbers go to 0 in the
# numerator when ids are built against the wrong root.
nums() { sed -n "s/.*$1: \([0-9]*\) of \([0-9]*\).*/\1 \2/p" "$C/trace.out"; }

read -r got want <<<"$(nums 'corpus edges with both ends declared in facts.json')"
[ -n "${want:-}" ] || fail "the driver printed no corpus-edge line at all"
[ "$want" -gt 0 ] || fail "the workload produced no corpus edges, so the fixture tests nothing"
[ "$got" = "$want" ] \
  || fail "$got of $want corpus edges joined the fact base; ids were built against the wrong root"

read -r reached sites <<<"$(nums 'static call and instantiation sites the workload reached')"
[ "${reached:-0}" -gt 0 ] \
  || fail "0 of $sites static call sites joined by file:line:name -- the exact symptom of a root mismatch"

# Ids carry the path from the repository root, which is the whole point.
grep -q '"ts:libs/thing/src/lib/helper.ts:inner"' "$C/runtime.json" \
  || fail "no runtime edge names inner by its root-relative id"

echo "trace-root fixture OK: $got of $want corpus edges and $reached of $sites static sites joined with TRACE_ROOT above TRACE_SRC"
