#!/usr/bin/env bash
# Deterministic runtime trace of the second corpus. Usage:
#
#   bash fixtures/ghostfolio/run.sh /path/to/ghostfolio /path/to/deps.facts.json
#
# Not in CI, and deliberately so: it needs the corpus's dependencies installed,
# which is 1.3 GB and several minutes. The facts file must come from an extract
# of the SAME tree in the SAME install state — external ids differ between a
# deps-present and a deps-absent run, so joining across them invents
# mismatches.
#
# Prerequisites in the corpus checkout, both of which `npm ci --ignore-scripts`
# alone does not give you:
#   npx prisma generate
#   mkdir -p node_modules/@ghostfolio
#   ln -sfn "$PWD/prisma/generated"    node_modules/@ghostfolio/prisma
#   ln -sfn "$PWD/libs/common/src/lib" node_modules/@ghostfolio/common
# The two symlinks stand in for the Nx `paths` aliases, which the rewritten
# copy cannot see: it is imported by a tsx process using this directory's
# tsconfig, not the corpus's.
set -euo pipefail
CORPUS="${1:?corpus path}"
FACTS="${2:?deps-present facts.json path}"
cd "$(dirname "$0")/../.."
ATLAS_ZOD_REPO="$CORPUS" \
TRACE_PKG=libs/common \
TRACE_SRC=src/lib \
TRACE_TSCONFIG="$CORPUS/apps/api/tsconfig.app.json" \
TRACE_ROOT="$CORPUS" \
TRACE_WORKLOAD="$PWD/fixtures/ghostfolio/workload.ts" \
ATLAS_FACTS="$FACTS" \
TRACE_OUT="${TRACE_OUT:-/tmp/ghostfolio.runtime.exact.json}" \
  npx tsx trace-exact.ts
