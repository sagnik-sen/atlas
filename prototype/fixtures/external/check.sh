#!/usr/bin/env bash
# Both directions of the external-identity rule in extract.ts's track().
#
# A bundler emits one function into several entry files, so two symbols with
# identical declaration text under one `external:<package>:<name>` id are ONE
# entity and must not trip the invariant. A same-name pair whose text differs
# is two entities and must still trip it. Nothing in either real corpus covers
# the second direction now that @nestjs/common's Logger.log is fixed, and an
# over-broad rule would pass every other gate silently.
#
# The corpus is generated rather than committed: it needs a literal
# node_modules directory, which `isExternalPath` keys on and .gitignore
# excludes. Run from the prototype directory.
set -euo pipefail
cd "$(dirname "$0")"
C="$(mktemp -d)"
trap 'rm -rf "$C"' EXIT
mkdir -p "$C/src" "$C/node_modules/dup/runtime" "$C/node_modules/diff/runtime"

cat > "$C/tsconfig.json" <<'EOF'
{ "compilerOptions": { "target": "es2020", "module": "commonjs", "moduleResolution": "node", "noEmit": true }, "include": ["src"] }
EOF
echo '{ "name": "dup", "version": "1.0.0" }'  > "$C/node_modules/dup/package.json"
echo '{ "name": "diff", "version": "1.0.0" }' > "$C/node_modules/diff/package.json"

# One entity, two bundle targets: byte-identical declarations.
DECL='export declare function shared<T extends Record<string, string>>(d: T): T;'
echo "$DECL" > "$C/node_modules/dup/runtime/node.d.ts"
echo "$DECL" > "$C/node_modules/dup/runtime/browser.d.ts"

# Two entities that happen to share a name, as `lodash/map` and the curried
# `lodash/fp/map` do.
echo 'export declare function clash(a: number): number;'            > "$C/node_modules/diff/runtime/node.d.ts"
echo 'export declare function clash(a: string, b: string): string;' > "$C/node_modules/diff/runtime/browser.d.ts"

cat > "$C/src/index.ts" <<'EOF'
import { shared as s1 } from "dup/runtime/node";
import { shared as s2 } from "dup/runtime/browser";
import { clash as c1 } from "diff/runtime/node";
import { clash as c2 } from "diff/runtime/browser";
export function use() { s1({}); s2({}); c1(1); c2("a", "b"); }
EOF

# The extractor is EXPECTED to exit non-zero here: `diff:clash` is a genuine
# collision and the invariant must report it.
set +e
ATLAS_TARGET="$C" ATLAS_TSCONFIG="$C/tsconfig.json" ATLAS_OUT="$C/facts.json" \
  npx tsx ../../extract.ts > /dev/null 2> "$C/err"
status=$?
set -e

fail() { echo "external-identity fixture FAILED: $1"; echo "--- extractor stderr ---"; cat "$C/err"; exit 1; }

grep -q 'external:dup:shared \[external\] 2 symbols, identical text' "$C/err" \
  || fail "identical declarations in two bundle files were not treated as one entity"
grep -q 'external:diff:clash \[external\] x2' "$C/err" \
  || fail "a same-name pair with different text was not reported as a collision"
grep -q 'UNAMBIGUOUS IDENTITY: 1 ids name more than one entity' "$C/err" \
  || fail "the invariant did not fail on the genuine collision"
[ "$status" -ne 0 ] \
  || fail "the extractor exited 0 despite a genuine collision"

echo "external-identity fixture OK: identical-text duplicates merge, different-text pairs still fire"
