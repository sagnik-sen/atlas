# Atlas Prototype Report

Analysis of whether Atlas's core hypothesis is true, based on a throwaway fact extraction prototype applied to the Zod (v4) TypeScript library.

---

## Corpus

All numbers in the 2026-08-26 update below were measured against
**colinhacks/zod at commit `e516c3b`**, 132 non-test source files under
`packages/zod/src`. Nothing in this repository recorded that commit until now,
which made every figure unreproducible: the original run used a `v4` tag that
no longer exists upstream, and upstream has since force-pushed `main` so
`e516c3b` is not an ancestor of it. `prototype/zod-repo/` is gitignored, so a
fresh clone does not reproduce the corpus either.

A second corpus was added on 2026-11-16: **ghostfolio/ghostfolio at commit
`fda19b6`**. Its figures appear only in that update and are labelled.

## Update (2026-12-13): the unusable-edge figure reproduces, and its published ratio was mixed

Two changes, both of which replace a number in a document with a number the
code produces.

**1. The id root above the traced sources is now guarded.** `trace-exact.ts`
takes `TRACE_ROOT` separately from `TRACE_SRC` because an Nx corpus is
extracted from its repository root while one library is rewritten. Zod has the
two equal, so the CI trace gate never ran that code, and the corpus that does
needs a 1.3 GB install. `fixtures/trace-root/check.sh` generates a four-file
stand-in — a library under `libs/thing/src/lib` with no `package.json`, a
dependency reachable only through the work tree's `node_modules` symlink — and
asserts that every corpus edge joins the fact base by id and that at least one
static call site joins by file, line and name. Mutation-tested against the
four reverts it exists to catch; the consistent two-line revert of `relOf`,
which is the original bug, drops the join to 2 of 3.

**2. The body test moved from a branch measurement into the extractor.**
ADR-0001 recorded that 653 of 5,707 resolved edges (11.4%) terminate at an
entity that cannot execute, measured once on a branch with a per-id body test.
No committed code computed it: `questions.ts` Q6 can only blacklist
entityTypes, because `facts.json` records no body information. The test now
runs in `extract.ts`, where the AST already is, as a log line and not an
invariant — the count is non-zero by nature and the right response per bucket
is still undecided.

It reproduces the branch figure:

| | branch, 2026-11 | extractor, now |
|---|---|---|
| cannot execute | 653 | **652** |
| in-repo transfers | 4,113 | **4,154** |
| share | 15.9% | **15.7%** |
| signature bucket | 279 | 280 |
| value-bound + factory-const | 254 | 254 |
| higher-order (parameter) | 120 | 118 |

**652 is the floor of a range, not a point.** ADR-0001 put the true magnitude
at 653 to 1,048, the band being 395 edges that end at an id merging a
`function` with a `type-method`, where the facts cannot say whether TypeScript
bound the call to the signature or the implementation. The extractor treats one
executable declaration under an id as enough, which decides all 395 in favour
of executable. So it reports the low end by construction, and the range stands.

**The 11.4% should not be quoted**, but not for the reason first written here.
Its denominator was calls and instantiations only — heritage joined the closure
metric after that measurement, which is why today's figure is 6,414 of 6,553
rather than of 5,886. What it did include is **1,593 external targets** that
the numerator excluded: an external `.d.ts` declaration has no body by
construction, so the body test cannot tell a real dependency function from a
type-only one, and it belongs in neither half of the ratio. The in-repo
figure is the one to use.

Q6 and the extractor also count different populations — Q6 counts `calls`, the
extractor counts `calls` and `instantiates` — so the gap between 946 and 652 is
not a subtraction of like for like. Per edge, **644 of Q6's 946 land on two
ids**, both declaration merges of `$constructor` in `v4/core/core.ts`:

| id | Q6 edges | declared as |
|---|---|---|
| `ts:v4/core/core.ts:$constructor.init` | 395 | `function` + `type-method` |
| `ts:v4/core/core.ts:$constructor` | 249 | `function` + `interface` |

Both have a body and both run. Two declarations in one file produce 68% of
what an entityType blacklist gets wrong — and the 395 is the same band as the
range above, seen from the other side. That is the argument for keeping the
precise test where the AST is rather than making the fact base carry a flag.

`facts.json` is byte-identical: both changes are log-only or test-only.

## Update (2026-12-12b): the tracer generalises; the edges worth tracing need a database

`trace-exact.ts` had only ever run on Zod, and its driver knew it: the corpus
layout `packages/zod`, an inlined workload importing `./v4/classic/external.js`,
and the id root fixed to the rewritten source root. The rewriter, the index and
the `__A` runtime were already corpus-independent. Only the driver was
parameterised — `TRACE_PKG`, `TRACE_SRC`, `TRACE_TSCONFIG`, `TRACE_ROOT`,
`TRACE_WORKLOAD`, `TRACE_PUBLIC` and `ATLAS_FACTS`, all defaulting to Zod's
values. Zod's `facts.runtime.exact.json` is byte-identical afterwards, which is
what makes the refactor safe to believe.

**Where a trace can add information was measured first, rather than guessed.**
A trace only tells you something static analysis could not where a resolved
edge lands on a target with no body — an interface method, an injected
dependency, a parameter. In the deps-present fact base that is **99 of 7,302
resolved call edges, 1.4%**, and they cluster in `apps/api`:
`data-provider.service.ts` 13, `accounts.controller.ts` 9,
`portfolio.controller.ts` 8, `mcp.controller.ts` 8. Across all of `libs/`,
which is the part of this corpus that runs without a database, it is **0 of
644**.

That is the finding, and it is a sharper statement than "the API is hard to
run": on this corpus the ambiguity static analysis cannot resolve comes from
NestJS dependency injection, not from the language. Every edge where runtime
evidence would help is behind a container that needs PostgreSQL and a generated
Prisma client. Zod's ambiguity was lazy property installation, which a plain
function call reaches; Ghostfolio's is constructor injection, which nothing
reaches without booting the app.

**What was traced, then, is the claim that was still open: that the rewriter
works on a corpus it was not written for.** The workload drives pure functions
in `libs/common` — `helper.ts` and `calculation-helper.ts`, chosen because
`helper.ts` holds 28 of the 47 call edges with both ends inside that library.

| | Zod | Ghostfolio |
|---|---|---|
| call sites rewritten | 5,950 | 704 |
| function bodies rewritten | 2,335 | 181 |
| left as written | 21 optional chains, 6 `super()` | 8 optional chains, 1 `import()` |
| distinct edges | 534 | 34 |
| corpus edges with both ends declared | 488 of 488 | 10 of 10 |
| static sites reached | 7.2% | 0.1% (10 of 8,116) |
| byte-identical across runs | yes | yes |

The identity layer named every entity the trace landed on, on a corpus it had
never seen: 10 of 10. The two direct edges at corpus call sites both resolve to
the same entity the static fact already named — no dead ends disambiguated,
exactly as the 0-of-644 measurement predicted. Reporting that as a
disappointment would be backwards: the prediction held.

0.1% site coverage is not a defect either. It is one library of a 568-file
corpus, and the trace is evidence for what ran, never for what cannot.

**Reproducing it.** `fixtures/ghostfolio/run.sh` takes the corpus path and a
deps-present facts path; `fixtures/ghostfolio/workload.ts` is the workload. It
is not in CI, deliberately: it needs the 1.3 GB install. Two steps that
`npm ci --ignore-scripts` does not give you are `npx prisma generate` and two
symlinks under `node_modules/@ghostfolio` standing in for the Nx `paths`
aliases, which the rewritten copy cannot see because it is imported by a tsx
process using the prototype's tsconfig rather than the corpus's. The facts must
come from the same tree in the same install state: external ids differ between
deps-present and deps-absent runs, so joining across them would manufacture
mismatches. Determinism was checked by running twice and diffing, and the
runner reproduces the same edge set.

**Still not done:** any trace of the 99 edges that would benefit. That needs
the NestJS container, PostgreSQL and a seeded database, and is a larger job
than this one — not a missing step in it.

## Update (2026-12-12): the last Ghostfolio collision was the check, not the scheme

Yesterday's update left one id naming two symbols with dependencies installed,
`external:@prisma/client:makeStrictEnum`, and read it as a granularity question
to be decided together with the `importEid` shortcut. That was the wrong
reading, and the evidence was already on disk.

The two declarations are byte-identical, and the files are
`runtime/client.d.ts` (3,490 lines, the node runtime) and
`runtime/index-browser.d.ts` (90 lines, the browser one). That is one function
emitted into two bundle targets, not two entities — the same shape as the
merged standard-library interfaces that decision 2 already holds to be one
entity declared twice. The fact base agreed all along: it emits exactly one
declaration for it. Only `track()` disagreed, because it equated an entity with
a compiler symbol.

So the fix is in the check. For `external` entities the symbol key is now the
text of the symbol's whole declaration set, not the symbol itself. Keying per
node would have been wrong: overloads and get/set pairs already share one
symbol, and `String.split` is one merged symbol across `lib.es5` and
`lib.es2015.symbol.wellknown` whose declarations differ in text, so per-node
keying would have split one entity into several and false-fired on Zod's
`external:typescript-lib:` ids.

The rule is narrow on purpose: same id AND identical declaration text. Not
"same package, one entity" — `lodash/map` and the curried `lodash/fp/map` are
different functions sharing a name, and they must still fire.

With this, Ghostfolio with dependencies installed exits 0: both invariants
pass, closure stays at 8,245 of 8,287 (99.5%), and exactly one id is reported
as merged, by name. Zod's `facts.json` is byte-identical, which is the evidence
the change stayed in the check and never reached emission.

**The negative case is now the only thing a fixture covers.** Once
`Logger.log` was fixed, no corpus here contained a same-name external pair with
different text, so a rule that exempted too much would have passed every gate
in this repository silently. `fixtures/external/check.sh` generates a corpus
with both directions — identical text under one package, and a same-name pair
whose text differs — and asserts that the first merges while the second still
fails the invariant. It is generated rather than committed because it needs a
literal `node_modules` directory, which `isExternalPath` keys on and
`.gitignore` excludes. It was mutation-tested: disabling the rule makes it
fail.

## Update (2026-12-11): the 82.3% call closure on Ghostfolio was dependencies

The 2026-11-16 run measured 82.3% call closure on Ghostfolio against 99.2% on
Zod and could not say why, because that corpus was extracted with no
`node_modules` and no generated Prisma client. 1,440 of its 1,459 unresolved
calls had a receiver the checker typed as `any`, which is consistent with two
very different causes: the packages were absent from disk, or the code is
genuinely untyped (it compiles with `noImplicitAny: false`). This run installs
the dependencies and separates them.

**Method.** `ghostfolio/ghostfolio` at `fda19b6`, `npm ci --ignore-scripts`
(1,126 packages, 70 `@types`) plus an explicit `npx prisma generate`. Scripts
are skipped because only type declarations on disk matter here, and
`prisma generate` is then run deliberately rather than as a postinstall. The
deps-absent side is a copy of the same tree with `node_modules` and
`prisma/generated` excluded, so the two runs differ in nothing else. The
deps-absent side reproduces the published figures exactly: 542 files, 64,582
facts, 6,793 of 8,257 closed (82.3%).

**Result: the ceiling was dependencies, not static analysis.**

| | deps absent | deps present |
|---|---|---|
| source files | 542 | 568 |
| facts | 64,582 | 114,058 |
| closed edges, all | 6,793 of 8,257 (82.3%) | 8,245 of 8,287 (99.5%) |
| closed edges, callers in the original 542 files | 6,793 of 8,257 (82.3%) | 8,215 of 8,257 (99.5%) |

The restricted row is the honest comparison, and it matters because installing
the client adds 26 generated files under `prisma/generated` which Atlas then
analyses as `ts:` source, nearly doubling the fact count. Restricting to
callers in the original 542 files leaves the denominator identical at 8,257, so
the two runs are measured over exactly the same edge set: the generated files
contribute only 30 edges of their own. **1,422 of the 1,464 dead ends — 97.1% —
close once the packages exist on disk.**

The 42 that survive are not dependency gaps. 37 are calls and 5 are `extends`
with an undeclared parent, and the calls are the cases static analysis actually
cannot do: a receiver that is genuinely `any` (`objectPath.split`,
`properties.reduce`), and calls on the result of a call
(`fuse.search(filterBySearchQuery.id).map`). So the honest reading of the
earlier 82.3% is that it measured the corpus's install state, not Atlas and not
TypeScript. A closure figure is only a statement about the fact base when the
dependencies the code refers to are present.

**And it breaks an invariant.** With dependencies installed the extractor exits
non-zero: `UNAMBIGUOUS IDENTITY: 2 ids name more than one entity within a
declaration space`. Two ids each name two distinct compiler symbols, and the
two have different causes:

- `external:@nestjs/common:Logger.log`. `Logger` declares an instance `log` and
  a `static log` in one class body. The id scheme has no static/instance
  distinction, so a class with both gets one id for two entities. This is a gap
  in the scheme itself, not an `external:` quirk: an analysed class with the
  same shape would collide identically under `ts:`. It has stayed latent only
  because neither corpus's own source does that — Zod has 49 static members but
  none shadowed by an instance member of the same name.
- `external:@prisma/client:makeStrictEnum`. Declared in both
  `runtime/client.d.ts` and `runtime/index-browser.d.ts`. `externalOrigin`
  collapses a package to one namespace, so two same-named entities in different
  files of one package share an id. This is the `importEid` `shortcut:` seen
  from the other side — coarse external identity — and it is a granularity
  decision, not a defect.

**The static/instance gap is fixed; the granularity one is not.** A member
segment now carries an `@static.` marker, so `ZodString.create` is
`ZodString.@static.create`. The marker is unconditional rather than applied
only when an instance member of the same name exists: an id that changed when
a sibling was added would defeat the stability the scheme is for. `@` cannot
occur in a TypeScript identifier, so it cannot collide with a real member.

On Zod the change is a clean rename and nothing else. 17,001 declared ids
before and after; 241 ids removed and 241 added; all 241 added carry
`@static.`, and every removed id has exactly one added twin differing only by
the marker. That is Zod's 43 static class members plus the parameters and
locals nested inside them. Closed edges are 6,414 of 6,553 (97.9%) before and
after, both invariants still pass, and the service fixture, the architectural
answers and the exact runtime trace are all byte-identical — the fixture has no
static members and the traced workload enters none. `facts.json` is the only
golden that moved, and any history-harness cache keyed before this is
invalidated.

With the fix, the deps-present Ghostfolio run goes from two colliding ids to
one. The survivor is `makeStrictEnum`, which is the granularity question, not
the scheme gap: resolving it means keying `external:` by subpath rather than by
package, which would also split the ids the `importEid` shortcut describes. The
two halves are one decision and are left together, with that comment widened to
record both sides.

Ghostfolio's facts are not committed: the corpus is AGPL-3.0 and the aggregates
above are all that this report needs.

## Update (2026-11-16b): deterministic runtime capture with call sites

ADR-0001 made runtime ingestion conditional on three things: ids for the
functions frames land on, capture that is deterministic and carries call-site
positions, and the traced workload's code being in the fact base. The first
was met on 2026-10-19c. This builds the second, and the half of the third that
Q5 needs.

**What was built.** `trace-exact.ts` rewrites a copy of the corpus so every
call expression and every function entry reports itself, then runs the same
workload `trace.ts` samples. `f(a)` becomes `__A.f(site, f, [a])`, `a.b(c)`
becomes `__A.m(site, a, "b", [c])`, and each body starts with `__A.e(fn)`.
5,950 call sites and 2,335 function bodies are rewritten; 27 calls are left as
written (21 optional chains, 6 `super()`). An edge is a call site and the
function entered from it, in one of four kinds:

| kind | edges | meaning |
|---|---|---|
| direct | 498 | the function entered is the one the call expression called |
| lookup | 18 | entered while the site read its callee: `x.parse` is a getter |
| native | 10 | entered while the site's callee, a builtin, was running (`xs.map(cb)`) |
| implicit | 8 | no call expression pending: a getter read, or an unrewritten call form |

The caller of the first three is static, taken from the site with the same
attribution `calls` facts use. Only an implicit edge takes its caller from
run-time state. Output is `facts.runtime.exact.json`, one edge per line.

**Against the sampler.**

| | `trace.ts` | `trace-exact.ts` |
|---|---|---|
| runs needed | 12 processes of 6,000 iterations, union still growing at run 12 | 1 process of 3 iterations; the edge set is the same at 60 |
| reproducible | no | byte-identical across runs |
| both ends are declared entities, exactly | 342 of 369 (92.7%) | 488 of 488 |
| position of an edge | start line of the caller function | file, line and column of the call |
| weight | samples | entry count |

**A site is a join key.** Static `calls` facts are unique on (file, line,
callee name), all 5,329 of them, so every runtime edge can be laid against the
static fact for the same call. Of the 469 direct edges at corpus call sites:

| what the static fact names | edges | what ran |
|---|---|---|
| the same entity | 360 | |
| a parameter | 48 | the function passed in |
| a type-method (interface member) | 26 | an implementation |
| a variable | 25 | the function behind an alias or a factory constant |
| a type-property | 4 | an implementation, or a callback the workload passed in |
| a class | 1 | its constructor |
| nothing: the callee is not a name | 5 | |

The 104 in the middle rows are ADR-0001's dead-end edges ("Correctness beyond
closure"), resolved for what the workload reaches without a points-to pass or
class-hierarchy analysis. 39 static targets never ran themselves. 10 of them
dispatched to more than one function: `$constructor.initializer` to 29,
`_$ZodTypeInternals.run` to 9, `installLazyMethods.methods` to 6.

**Q5 is answered.** `z.string().parse(x)` in the workload resolves statically
to the bodyless `ZodType.parse`, as before. At the same six sites the trace
records that reading `.parse` ran the `defineCached` getter (the lazy
installer), and that the call entered
`_zodTypeParseProps.@objectliteral[return]0.parse.fn`. 120 entities are
reached from there; 114 from `safeParse`. `questions.ts` Q5 now reads these
facts and reports 6 of 6 answered. The static half of its verdict is unchanged:
no syntactic construct names `parse` on that path.

**Limits.**

- A trace says what ran, not what can run. The workload reaches 422 of 5,886
  static call and instantiation sites (7.2%).
- The workload is resolved, not declared. Its call sites carry their static
  targets, which is what links the public method to its implementation, but
  its functions are not entities in `facts.json`. Who calls `parse` is still
  user code outside the fact base, so blast radius upward is unchanged.
- A getter read inside a native callback is attributed to the native call's
  site (one edge here). Calls left unrewritten appear as implicit edges with
  the right caller and no site.
- The rewrite reads `a.b` after evaluating the arguments, not before.
- One corpus, one workload.

Run: `cd prototype && npx tsx trace-exact.ts`. CI reruns it and fails if the
committed edges change.
## Update (2026-11-16): a second corpus

Every figure in this report came from one library. ADR-0001's Validation
section said so and named what Zod cannot test: a service codebase, external
dependencies, and file moves. This is the first run on anything else.

**Corpus.** ghostfolio/ghostfolio at commit `fda19b6`, an Nx monorepo whose
NestJS API service (`apps/api`, 351 non-test files) imports a sibling library
(`libs/common`) through tsconfig `paths`. The program is the one
`apps/api/tsconfig.app.json` defines and the analysed root is the repository
root: 542 files (the service plus the 191 library files it reaches), 52,067
lines. Dependencies are not installed, the same condition every Zod run had.
The corpus is AGPL-3.0, so its facts are not committed; the commands at the
end of this section reproduce them.

### The first run failed, on three defects Zod could not expose

Exit 1, 5 files missing from the fact base, 3,489 dangling endpoints, call
closure 52.4%. Both invariants fired; none of this was found by reading output.

- **A heritage clause can be a call.** `class JwtStrategy extends
  PassportStrategy(Strategy, 'jwt')` hands the resolver a call expression,
  which has no definition to look up, and the file threw. The parent of a mixin
  is whatever the call returns, so the heritage fact is now emitted unresolved
  and the call stays an ordinary `calls` fact. 5 of 149 heritage edges.
- **A name imported from a module that is not on disk had a fabricated id.**
  The checker stops at the import binding, and an id built from that binding
  names `ts:<importing file>:<Name>`, an entity nothing declares. All 3,489
  dangling endpoints were this. Zod has 9 external imports out of 442;
  Ghostfolio has 1,870 out of 4,631. Such a name now resolves to
  `external:<module specifier>:<name>`, declared like any other external.
  Default and namespace imports get `default` and `*`. The origin is the full
  specifier, the key `import` facts already carry, because the package alone
  would put the default exports of two subpaths on one id. The cost is that
  these ids differ from the package-level ones the same entities get once
  `node_modules` is on disk.
- **A narrow root flattens sibling packages.** With the root set to
  `apps/api/src`, everything in `libs/common` is outside it and not in
  `node_modules`, so 311 of its entities landed in one flat namespace,
  `external:unknown:<name>`. No two of them happened to share a name. Nothing
  would have reported it if they had: declarations emitted by the resolver
  were not in the symbol check added on 2026-11-15. They are now. For a
  monorepo the root is the repository root, which needed no code change.

### Three more, found by asking a question

With the invariants passing, the import-evidence heuristic (`analyze2.ts`, the
one that had already produced four artifacts on Zod) flagged **251 of 1,946
value imports (12.9%)** as having no call, instantiation or reference behind
them. Zod's figure is 1 of 154. This corpus sets `noUnusedLocals`, so an
unused import is a compile error there and the true number should be 0: every
one of the 251 had to be a defect. They were three:

- **A barrel written as import-then-export emitted no `reexport` fact.**
  `import type { X } from './x'; export { X };` produced an `import` and a
  `references` fact and nothing a query could follow from the barrel to the
  module behind it. 174 names across 5 barrels, among them the most imported
  module in the repository. It is now a `reexport` like
  `export { X } from './x'`. Zod has 8 such names.
- **A decorator applied without a call was skipped as a declaration name.**
  `@LogPerformance` is an identifier under a `Decorator` node, whose name node
  is that same identifier, so the reference pass took it for the name of a
  declaration. 8 occurrences, now value references.
- **A relative import of a directory resolved to the directory.** `./types`
  matched the first candidate path because the test was existence, not
  file-ness, so 9 imports named a directory (`lib/types`) instead of its
  `index.ts`.
  Zod writes explicit `.js` extensions and never hit it.

After the fixes `analyze2.ts` flags **0 of 1,908** on Ghostfolio and 1 of 152
on Zod (two Zod imports became barrel pass-throughs; the survivor is still the
`out_of_scope` `Mocker`). That makes seven artifacts in this one heuristic and
no genuinely unused import on either corpus, which on Ghostfolio is the known
right answer.

`questions.ts` Q4 did not follow barrels transitively, recorded on 2026-10-19b
as 20 of 194. On a barrel-heavy corpus that limitation is the whole result:
492 of 2,521. Q4 now follows re-exports and reports 1 of 192 on Zod and 0 of
2,521 on Ghostfolio. `questions.ts` takes `ATLAS_FACTS` to read another fact
base; Q1, Q3 and Q5 seed on Zod entity ids and say so.

**Effect on Zod.** 37 references to the default import `Benchmark`, from an
uninstalled package, were unresolved because an import clause has no name.
They now resolve to `external:benchmark:default`. 8 import-then-export names
gain `reexport` facts (263, was 255), which makes one more file a barrel (20).
17,371 declarations, 17,001 ids, 50,623 facts; reference closure 9,266 of
9,286 (was 9,229). Call closure and `trace-analyze.ts` output are unchanged.

### After the fixes

Both invariants pass at 0 on both corpora.

| | Zod `e516c3b` | Ghostfolio `fda19b6` |
|---|---|---|
| files / lines | 132 / 36,333 | 542 / 52,067 |
| facts (per line) | 50,623 (1.39) | 64,582 (1.24) |
| declarations / ids | 17,371 / 17,001 | 22,849 / 22,849 |
| cross-space declaration merges | 270 | 0 |
| classes / interfaces | 52 / 623 | 298 / 203 |
| imports, of which external | 442, 9 | 4,631, 1,870 |
| calls resolved | 5,208 of 5,329 (97.7%) | 5,873 of 7,332 (80.1%) |
| call + instantiation closure | 6,414 of 6,553 (97.9%) | 6,793 of 8,257 (82.3%) |
| resolved calls landing outside the repo | 1,400 (26.9%) | 3,588 (61.1%) |
| resolved in-repo calls ending at a type, parameter or binding | 946 of 3,808 (24.8%) | 51 of 2,285 (2.2%) |
| heritage resolved | 667 of 667 | 144 of 149 |
| re-export edges / barrels | 263 / 20 | 174 / 5 |
| value imports with no evidence (`analyze2.ts`) | 1 of 152 | 0 of 1,908 |
| entities in a colliding `structureId` | 60.2% | 60.9% |
| entities in a colliding `contentId` | 17.5% | 0.4% |

What this says about earlier conclusions:

- **The invariants transfer, and they are not enough.** A corpus with a
  different shape (classes and decorators against interfaces and factory
  functions) reaches 0 violations after three fixes, none of them to the
  identity scheme. The other three defects passed both invariants untouched:
  a missing fact violates nothing. They were found only because a query had a
  known right answer.
- **The 82.3% is a dependency ceiling, not a limit of static analysis.** Of
  the 1,459 unresolved calls, 1,440 have a receiver the checker types as `any`:
  `this.prismaService.order.findMany()`, `this.logger.log()`, `z.object()`.
  Either the type comes from a package that is not on disk, or the binding is
  untyped (the corpus compiles with `noImplicitAny: false`). Splitting those
  two needs the dependencies installed, which was not done. Only 6 unresolved
  calls have a receiver with a real type.
- **In a service most calls leave the repository.** 61.1% of resolved calls
  end at an external entity, against 26.9% in Zod, where nearly all of those
  are the standard library. A fact base that stops at the repository boundary
  holds the minority of a service's call edges.
- **Dead-end edges are largely Zod's shape.** By the loose measure
  `questions.ts` Q6 uses, 24.8% of Zod's in-repo resolved calls end at
  something with no body and 2.2% of Ghostfolio's do. Zod dispatches through
  623 interfaces. NestJS injects concrete classes, so `this.orderService.x()`
  resolves to a method with a body. The per-bucket resolution work in ADR-0001
  ("Correctness beyond closure") would move one corpus and barely touch the
  other.
- **Structure hashes collide the same way; content hashes do not.** 60.9% of
  entities share a `structureId` here, 60.2% in Zod, so "a structure hash
  identifies a shape, not an entity" is not corpus-specific. `contentId`
  collisions fall from 17.5% to 0.4%, because Zod repeats the same named
  members across `v3`, `v4` and `mini` and a service does not.
- **Fact density holds.** 1.24 facts per line against 1.39.

### History: this corpus moves files

Zod's history has zero file moves, so nothing measured there could say what
path-based ids cost when a file is renamed. Ghostfolio's history is linear,
6,052 commits, 2,263 of which touch the service or its library. **70 of those
(3.1%) rename a file**: 242 file renames, 183 of them into another directory.

Two runs of `history.ts`, which now takes its corpus from the environment
(`ATLAS_SRC`, `ATLAS_TSCONFIG_REL`, `ATLAS_REF`, `ATLAS_ARCHIVE_PATHS`):

- **every rename commit** (70 pairs, a census of what git detects), to measure
  what a move does to each id scheme;
- **every 38th service-touching commit** (60 pairs), an unbiased sample of the
  change mix.

All 248 distinct historical commits extract with exit 0 and pass both invariants, and
the oracle join is 100.0% in both runs.

| oracle category, rename commits | entities | commits | `entityId` | `contentId` | `structureId` |
|---|---|---|---|---|---|
| move (same name and body, other file) | 1,382 | 44 | lost 100% | kept 81.3% | kept 100% |
| rename and move | 21 | 16 | lost 100% | lost 100% | kept 90.5% |
| rename in place | 7 | 4 | lost 100% | lost 100% | kept 85.7% |
| owner renamed | 129 | 12 | lost 100% | lost 100% | kept 100% |
| body edit | 892 | 54 | kept 100% | lost 100% | lost 97.9%, aliased 2.1% |
| removed | 4,829 | 59 | 1 id reappears | 2,255 reappear | 4,457 reappear |
| added | 4,883 | 61 | | | |

| oracle category, unbiased sample | entities | commits (of 60) |
|---|---|---|
| body edit | 677 | 56 |
| move | 19 | 4 |
| owner renamed | 20 | 10 |
| rename in place | 1 | 1 |
| added / removed | 609 / 293 | 46 / 37 |

What it says:

- **Moves are real here, and `entityId` loses every one.** 1,382 entities
  moved cleanly across 44 commits. Another 2,318 removed entities have a same
  name and type added in another file in the same commit; their bodies are
  under the oracle's 12-node floor or were edited during the move, so it cannot
  adjudicate them. The true count is between 1,382 and 3,700.
- **The loss is visible, never silent.** Not one moved entity's old id ends up
  naming something else, and of 4,829 removed entities exactly 1 has its id
  reappear (an `interface` and a `type` alias trading places under one name). This is
  the failure mode Decision 2 chose.
- **The change mix still favours a path-and-name id, by less.** The sample has
  677 body edits against 19 moves. Scaled to the 2,263 commits that is about
  25,500 body edits, against the 1,382 to 3,700 moves the census found: a
  body-sensitive id would lose identity 7 to 18 times as often as this one.
  On Zod the same ratio was about 400. The decision holds on a corpus that
  moves files; its margin there is one order of magnitude, not two and a half.
- **Decision 3 gets its first test.** `contentId` exists so that a matcher can
  re-link what a move breaks. It keeps 1,124 of the 1,382 oracle-confirmed
  moves with none aliased. The 258 it loses are members of a class renamed in
  the same commit (`TWRPortfolioCalculator.getSymbolMetrics` becoming
  `RoaiPortfolioCalculator.getSymbolMetrics`): the hash covers the qualified
  name. It also pairs 2,246 removed entities too small
  for the oracle (id unique in the parent, reappearing only on a newly added
  entity). Read the 81.3% with care: the oracle pairs moves on a body
  fingerprint of the same family, so this is agreement between two related
  hashes, not independent confirmation.
- **`structureId` survives every move and identifies nothing by doing so.**
  4,457 of 4,829 removed entities have their `structureId` turn up elsewhere
  in the child commit. The 60% collision rate again, seen through history.
- **Slot-keyed anonymous segments hold.** Positional owner drift is 23
  entities across 5 commits in the census and 3 across 3 in the sample. The
  other 123 owner renames are real ones.

Two defects in the tooling came out of this run rather than out of the corpus:

- **The symbol check raised a false alarm on 13 historical commits.** Extended
  that morning to declarations the resolver emits, it compared per-declaration
  symbols, and `String.split` is declared in two standard-library files that
  merge into one interface. It now asks for the symbol through the name node,
  which is the merged one. Re-introducing a known collision (disabling the
  `for`-header segment) still fails the run with 9 colliding ids.
- **The harness re-bound the whole program once per file.** `buildRecords`
  added a file, walked it, and added the next, and every walk asks the checker
  for symbols. At 540 files that was about 40 seconds a commit; adding all
  files first makes it about 3. Both runs were repeated on the fixed harness
  and reproduce.

### Not done

- Dependencies were not installed and the Prisma client was not generated, so
  the ceiling above is unmeasured from the other side.
- `questions.ts` Q1, Q3 and Q5 hardcode Zod entity ids and have no Ghostfolio
  counterpart.
- No runtime trace.
- The second corpus is not in CI: it needs a 90 MB clone, and its facts are
  not committed.

### Reproducing

```sh
cd prototype
git clone --bare --filter=blob:limit=1m https://github.com/ghostfolio/ghostfolio .history-cache/corpora/ghostfolio.git
mkdir -p .history-cache/corpora/ghostfolio
git -C .history-cache/corpora/ghostfolio.git archive fda19b6d239d8ece5872352772b0afb1d85e51d8 apps/api libs tsconfig.base.json \
  | tar -x -C .history-cache/corpora/ghostfolio
C=$PWD/.history-cache/corpora/ghostfolio
ATLAS_TARGET=$C ATLAS_TSCONFIG=$C/apps/api/tsconfig.app.json ATLAS_OUT=$C.facts.json npx tsx extract.ts
ATLAS_FACTS=$C.facts.json npx tsx questions.ts

# history: every rename commit, then every 38th service-touching commit
PIN=fda19b6d239d8ece5872352772b0afb1d85e51d8
export ATLAS_SCRATCH=$PWD/.history-cache/gf ATLAS_GITDIR=$C.git ATLAS_REF=$PIN \
  ATLAS_SRC=. ATLAS_TSCONFIG_REL=apps/api/tsconfig.app.json ATLAS_ARCHIVE_PATHS="apps/api libs tsconfig.base.json"
npx tsx history.ts --commits "$(git -C $C.git log --first-parent -M --diff-filter=R --format=%H $PIN -- apps/api/src libs/common/src | cut -c1-12 | paste -sd, -)"
npx tsx history.ts --commits "$(git -C $C.git rev-list --first-parent $PIN -- apps/api/src libs/common/src | awk 'NR%38==1' | cut -c1-12 | paste -sd, -)"
```

## Update (2026-11-15): the identity invariant could not see same-type collisions

"0 within-space collisions, enforced" was wrong. The check grouped each id's
declarations by their *set of entityTypes* and flagged a set of size 2 or more
within one declaration space. Two entities of the same type sharing an id give
a set of size 1, so they were never counted. Deduplication hid them further:
two colliding declarations with identical bodies collapse into one fact.

The check now also records the compiler symbol behind every declaration it
emits and fails when one `(id, entityType)` covers more than one symbol.
Overloads and get/set pairs share a symbol, so they stay one entity (50 such
ids). Run against the unchanged identity layer it found **14 colliding ids
covering 39 entities**, from two causes:

- **`for` headers.** `for (let i ...)` binds `i` on the statement, outside the
  body block that already had a segment, so two loops in one function shared
  `handleTupleResults.i`. A `for` / `for-in` / `for-of` header now contributes
  a segment (`@forstatement0`) to what it declares; the body is unchanged.
- **Overload signatures.** Each overload is its own node carrying the same
  name, so the anonymous-segment index restarted at 0 under each one and every
  `_function(params: {...})` overload yielded `_function.@typeliteral0.input`.
  The index now runs across all same-kind declarations of the anchor's symbol
  in the file.

After the fix: 17,370 declarations (was 17,350), 17,000 ids (was 16,975),
50,614 facts, 0 collisions under both checks, 270 cross-space merges. 165 ids
were retired and 190 introduced, 173 of them `for`-header bindings. Edge
closure (6,414 of 6,553, 97.9%), reference closure, `questions.ts` output and
the runtime join are all unchanged; `facts.runtime.json` re-resolves to the
same bytes.

**Full history, rerun on the fixed identity layer** (389 commits, 297 pairs,
with the bare `catch` blocks also removed from the extractor):

- Every one of the 389 historical commits extracts with exit 0 and passes both
  invariants, including the new symbol check. The removed catches were dead
  across the whole history, not only at `e516c3b`.
- The oracle join stays at 100.0%.

| | before | after |
|---|---|---|
| rename_owner, positional | 80 across 27 commits | 80 across 27 |
| rename_owner, real owner move | 154 across 13 | 154 across 13 |
| removed | 2,723 | 2,749 |
| added | 5,840 | 5,880 |
| unchanged | 2,859,980 obs. | 2,865,699 |
| body edit | 2,113 | 2,112 |
| `structureId` aliasing on body edit | 6.0% (127) | 6.0% (127) |
| `contentId` aliasing on body edit | 3.1% (66) | 3.1% (66) |
| `structureId` removed id reappears, events | 1,210 across 82 | 1,214 across 82 |
| unchanged obs. whose `structureId` / `contentId` is shared | 48.7% / 18.7% | 48.8% / 18.6% |

The `for`-header segment is positional, and it added no drift: both
`rename_owner` rows are unchanged. The 5,719 extra unchanged observations are
about 19 entities per pair. The likely source is entities that used to share
an id: the oracle marks a repeated key `dup` and skips it, and they now have
keys of their own. That attribution was not checked against the old cache,
which no longer exists. No conclusion in ADR-0001 moves.

## Update (2026-10-19c): every anonymous function is an entity

ADR-0001's first precondition for runtime ingestion read: give ids to functions
bound by property assignment, because only 34.4% of runtime edges (127 of 369
zod->zod) joined *exactly*. The rest fell back to an enclosing constructor.
Checked before building, by the syntactic position of every non-exact frame
endpoint (309):

| position of the function at the frame | endpoints |
|---|---|
| argument to `$constructor` (a schema's init callback) | 133 (43%) |
| right-hand side of `=` (`inst._zod.parse`, `_zod.run`, `_zod.check`) | 86 (28%) |
| argument to another call (`map`, `push`, `cached`, ...) | 46 |
| returned, or nested in another arrow | 37 |
| no function at the position | 7 |

Property assignment alone could have reached 180 exact edges (48.8%). Ids for
every anonymous function could reach 342 (92.7%). The other 27 touch module
top-level code and can never be exact. The precondition as written was too
narrow, so the second option was built.

**What changed.** An unbound arrow or function expression is declared as an
`anonymous-function`. Its id is the scope prefix its own locals already carry,
so it is unique by construction: 916 entities, with ids rising from 16,059 to
16,975, and still 0 within-space collisions and 270 cross-space. Static
attribution is deliberately unchanged:
- `callSite` skips anonymous functions, so calls inside one stay attributed to
  the nearest named entity. That entity is recorded on the declaration as
  `ownerId`, and the closure invariant covers it.
- `resolveEntity`'s walk-out also skips them. The first build moved 7
  `mapper(issue)` edges from the parameter `mapper` onto its default value
  `(issue) => issue.message`. That is wrong for a parameter whose value the
  caller supplies, and it is fixed.

The result is purely additive: 916 declarations plus 916 `contains`, and every
one of the 48,737 existing facts is byte-identical and in the same order.
`questions.ts` and `analyze.ts` output is byte-identical. The history harness is
byte-identical on the three worst-drift commits, rerun on a fresh cache with a
100.0% join. That holds structurally for all commits: `anonymous-function` is
not an oracle type, and `buildRecords` filters to the oracle types before
keying.

**Measured without re-tracing.** `trace.ts` gained `TRACE_RESOLVE=1`, which
re-derives ids and tiers from the frames `facts.runtime.json` already stores.
Sampling is nondeterministic, so this is the only repeatable way to measure an
identity change against runtime data. On the pre-change code it reproduces the
committed file byte-for-byte. That took one detail: the trace caches
resolutions by position, so a named frame at `file:1:0` inherits the module
result.

| zod->zod runtime edges | before | after |
|---|---|---|
| both endpoints exact | 127 (34.4%) | **342 (92.7%)** |
| caller tiers | exact 205, enclosing 142, line 2, module 20 | exact 347, line 2, module 20 |
| callee tiers | exact 291, enclosing 160, line 2, module 92, none 3 | exact 451, line 2, module 92, none 3 |

`trace-analyze.ts` compares runtime with static at static's granularity, so it
rolls an anonymous endpoint up to its `ownerId`. A rolled-up endpoint is an
attribution, so it does not count as exact in the downstream graphs. The first
attempt counted it, and the exact-only closures inflated to the 354-entity
`$constructor` hub. With that rule every downstream line is unchanged, and only
the headline and the tier tallies move. It adds one line computed on the
functions' own ids: wrapper `parse.fn` -> `_parse.fn` -> memoizer `wrapped` ->
`$ZodObjectJIT.@arrowfunction[$constructor]0.@arrowfunction[parse]0`, **3
hops, every one exact**. The earlier 3-hop path existed only by attribution to
`$ZodObjectJIT`.

**What it does not change.** Blast radius for the public `parse` is still 1.
`ZodType.parse` is a bodyless interface member and is never a frame, and its
callers are outside the corpus. Preconditions (2), deterministic capture with
call-site positions, and (3), the workload's code in the fact base, are
untouched. Runtime ingestion stays conditional. One of its three
preconditions is now met.

## Update (2026-10-19b): `zod/v3` is not an external package

`resolveImport` treated every bare specifier as external. That was recorded
as a tsconfig `paths` gap, but zod has no `paths`. Its benchmarks import
`zod/v3`, which resolves through the package's own `exports` map under the
`@zod/source` custom condition (`customConditions` in its tsconfig) to
`src/v3/index.ts`. Reading `compilerOptions.paths` would not have fixed it.
Bare specifiers now go to the compiler (`getModuleSpecifierSourceFile()`),
which honours `paths`, `exports` and conditions alike. Anything it resolves
outside the source root, or into node_modules, stays `external:`. Relative
imports keep their existing resolver.

The fact base changes by exactly six facts: the six `import { z } from
"zod/v3"` edges in `v3/benchmarks/` now name `v3/index.ts` instead of
`external:zod/v3`. Every other fact is identical, and the extractor's
invariants and closure are unchanged. Downstream:

- **analyze2.ts:** the flagged-import rate goes from 1 of 148 (0.7%) to 1 of
  154 (0.6%), because the six new value imports all have evidence once barrels
  are followed.
- **analyze.ts:** external package imports go from 15 to 9 (`benchmark` only).
- **questions.ts Q4:** "dead weight" rises from 14 of 188 to 20 of 194. Q4
  does not follow barrels transitively. `z` is a namespace re-exported by
  `v3/index.ts`, so its uses land in `v3/types.ts`, never in the barrel
  itself. That is the same artifact as Q4's existing `v4/classic/coerce.ts ->
  v4/core/index.ts [core]` sample, and Q4's verdict already says it needs all
  three evidence kinds together.

## Update (2026-10-19): positional drift was half the story, and it is fixed

The full-history run's headline about `entityId`, "263 of 269 owner-name
changes (98%) are positional drift, only 6 real", was a harness mislabel.
`history.ts` called a `rename_owner` positional whenever either name
*contained* an anonymous segment such as `@objectliteral0`, whether or not the
index moved. The worst commit cited for it is the counterexample. All 75
entities in `773a486` are `_zodTypeMethods.@objectliteral0.check` →
`ZodType.@objectliteral0.check`: the index did not move, the named owner did.
A change now counts as positional only if the two names are equal once every
anonymous segment's index is stripped.

Rescored from the same cache, every other line of output is byte-identical:

| rename_owner | entities | commits |
|---|---|---|
| positional drift (only an anonymous index moved) | **140 (52%)** | 38 |
| real owner move | **129 (48%)** | 9 |

111 of the 129 come from two Zod refactors. `3063993` ("move methods to the
prototype") moved every schema's method object out of its init callback into
`_zodTypeMethods`-style factories. `773a486` ("declare a trait's members on
`$constructor`") then moved them into `$constructor`'s members argument. A
path-based id cannot survive either move, and should not pretend to.

**The fix.** An anonymous segment now carries its *slot*: the property it is
assigned to, the function it is an argument of, `return`, or the statement
that owns a block. Its index counts only same-kind, same-slot rivals under the
nearest named ancestor, as in
`$ZodCheckLessThan.@arrowfunction[$constructor]0.@arrowfunction[check]0` and
`finalize.@block[if]7`. Before, the index counted every same-kind node under the
anchor. So when `6f04836` removed one callback per check, every
`inst._zod.check = (payload) => ...` after it was renumbered. At `e516c3b` the
extractor's invariants are unchanged:
- 0 within-space collisions
- 270 cross-space merges
- closure of 6,414 of 6,553 call edges and 9,229 of 9,286 reference edges
- 16,059 ids over 16,329 entities

4,815 of the 5,687 ids with an anonymous segment now carry a slot.
`facts.runtime.json` was rewritten to the new ids, not re-traced: `questions.ts`
output is byte-identical, and `trace-analyze.ts` differs only in id strings.

Full history, old segments against slot-keyed:

| | old | slot-keyed |
|---|---|---|
| rename_owner, positional | 140 across 38 commits | **80** across 27 |
| rename_owner, real owner move | 129 across 9 | 154 across 13 |
| removed | 3,266 | **2,723** |
| added | 6,381 | **5,840** |
| unchanged | 2,859,426 obs. | 2,859,980 |
| body edit | 2,070 | 2,113 |

The bigger effect is not in `rename_owner`. The drift figure was called a
lower bound because entities under 12 nodes, or edited in the same commit,
drift into removed-plus-added instead, and that is where most of it was.
Removed and added each fall by about 540 entities, which now count as
unchanged (+554) or as body edits (+43).

Owner moves rise by 25 because some changes that only looked like index shifts
were real moves. `6f04836` moved `_ZodString`'s methods out of `$constructor`'s
argument and into a `util.derived(inst, {...})` call.

The 80 that remain are same-slot rivals, mostly `case` and `if` blocks in the
locale files' `switch` statements (15 in `d3355f7`). The `shortcut:` on
`anonSegment` records that limit.

**The content-hash figures move with the oracle.** The oracle names entities
with the same `declName`, so it now matches entities it used to lose to drift,
and more edits are observed. `contentId` also hashes the qualified name.
ADR-0001's table carries the new values:

| measure over 297 pairs | `structureId` | `contentId` |
|---|---|---|
| aliasing on body edit, raw | 3.9% (81) → **6.0% (127)** | 1.5% (32) → **3.1% (66)** |
| ...where the old id was unique in the parent | 0.43% (9) → 0.80% (17) | 0% → 0% |
| removed id reappears, distinct events | 1,428 across 100 → 1,210 across 82 | 31 across 12 → 11 across 4 |
| strict transfers, clear (body ≥ 12 nodes) | 3 of 891 → 4 of 798 | 1 → 0 |
| unchanged observations whose id is shared | 48.7% → 48.7% | 20.1% → 18.7% |

The rise in aliasing is concentrated in `d3355f7`, the locale refactor, which
contributes 49 of the 127 and 32 of the 66 (one 32-entity `contentId`
cluster). Its entities used to sit in removed-plus-added, so their hashes were
never scored on an edit. No conclusion changes, and the case against content
hashes as identity gets slightly stronger.

## Update (2026-10-09c): runtime tracing spike

Question: does a runtime trace recover the edges static analysis cannot (the
`parse` wall in the section below)? Tool: `trace.ts` (V8 sampling profiler via
in-process `inspector`, tsx source maps back to `.ts`, `--no-opt --no-maglev` so
the optimizers do not inline frames away), `trace-analyze.ts` (comparison),
output `facts.runtime.json` (`calls` facts, confidence 0.95, reason `runtime`;
249 KB, 12 merged processes x 6000 workload iterations).

**The hops from the installed wrapper down to the implementation are
recovered. The join from the declared public method to the wrapper is not, and
the callers of the public method cannot be added by any trace.**

- `defineCached` getter -> `_zodTypeParseProps.parse`: captured in 12/12 runs.
  `installLazyProps -> _zodTypeParseProps` (the `props()` call static resolves
  to a parameter): 9/12, because it fires once per process and a sampler sees it
  by luck.
- The `_zod.run` hop is captured: wrapper `parse.fn` -> core `_parse.fn` ->
  memoizer `wrapped` -> `$ZodObjectJIT` / `$ZodNumber` / `$ZodUnion` (12/12 for
  the hot ones). Static has one resolved edge for that call, to the interface
  member `_$ZodTypeInternals.run`, never to an implementation.
- `ZodType.parse` (the interface member that static `.parse(` call sites
  resolve to) has no body and is never a frame. Forward reachability from it to
  any `$Zod*` implementation: 0 static, 0 with runtime. Nothing joins it to the
  wrapper. That needs the property key `"parse"` and call-site positions, which a
  sampling profiler does not record (its `line` is the function start).
- 548 runtime edges: 369 zod->zod, 179 rooted at the workload driver (outside
  the corpus). 366 of the 369 have both ends in declared ids (99.2%), but only
  127 (34.4%) join exactly: the rest are anonymous functions
  (`inst._zod.parse = ...` assignments have no entity, so they attribute to the
  enclosing constructor, `$ZodObjectJIT`) or module top level. Since
  2026-10-19c anonymous functions are entities and 342 (92.7%) join exactly. By distinct id
  pair, 92 of 354 joined pairs (26%) are in static facts; 262 are not, of which
  13 are self-loops, 15 involve a module, 234 are function->function and only
  80 of those have both ends exact.
- 161 of those 234 pairs also have a longer runtime chain A->X->B. Disabling
  Maglev did not change that ratio (about 64% either way), so these are mostly
  real direct calls plus enclosing-entity conflation, not inlining artifacts;
  the single clearly spurious one is `wrapper -> wrapped` (2 samples) next to
  the real chain `wrapper -> _parse.fn -> wrapped`.
- Transitive callers of `classic/parse.ts:parse`: **1 static, 1 with runtime
  edges** (2 counting the workload driver as a single caller). Its real callers
  are user and test code, outside the corpus by construction (Cause 3). The
  factory closure is also a join problem: the frame is `core/parse.ts:_parse.fn`,
  not `classic/parse.ts:parse`.
- Callers of an implementation behind `_zod.run` go from 0 to a 3-hop path up to
  the wrapper (`$ZodObjectJIT` <- `wrapped` <- `_parse.fn` <- `parse.fn`). A
  seed-scoped closure (any joined edge into the implementation, then exact-tier
  edges upward) gives 3 for `$ZodObjectJIT`, 2 for `$ZodString`, 1 for
  `$ZodNumber`. The unrestricted closure (354) is hub conflation through
  `$constructor.init` and is not a blast radius.
- Sampling recall: 58 of 548 edges were seen by exactly one of 12 runs, and the
  union was still growing at run 12 (543 -> 548). The workload touches 92 of
  3,652 static call pairs (2.5%).

## Update (2026-10-09b): why blast radius was shallow

The blast-radius query — transitive callers of a function, the use case this
project exists to serve — returned **1** transitive caller for `parse` in
`v4/classic/parse.ts` and **4** for `_parse`, against a fact base of 16,000+
declarations at 97% closure. Four parallel investigations, each given one
hypothesis and told not to assume it.

The answer is four distinct causes at three different layers. Two were defects
and are fixed; one is a corpus property; one is a genuine wall.

### Cause 1 (defect, fixed): calls in initializers were attributed to the module

```ts
export const parse = core._parse(ZodRealError);   // classic/parse.ts:13
```

`callSite()` walked up for a *callable* container. A `VariableDeclaration` is
not callable, so the call fell through to the module id. Nothing calls a
module, so every value-flow chain through a top-level initializer dead-ended
there — and **1,543 of 5,329 call facts (29%)** were attributed that way.

Fixed by falling back to the declaration whose initializer the node sits in.
Module-attributed calls: **1,543 → 192**.

### Cause 2 (defect, fixed): the query seeded on bare names

`analyze2.ts` seeded on `d.name === "parse"`, which matches only module-level
`parse` variables. `ZodType.parse` never matched. **90 of the 101 inbound call
facts in the parse family sat on entities the query never seeded**, and
`ZodType.parse` alone holds 53 of them. `analyze.ts` was worse: it also required
`entityType === "function"`, so only `core/parse.ts:_parse` survived and the
classic entry point was never reported at all.

The traversal itself was correct — an independent BFS matched it on all 56
entities, 0 mismatches. The bug was entirely in seed selection.

| entity | before | after |
|---|---|---|
| `ts:v3/types.ts:ZodType._parse` | never seeded | **38** |
| `ts:v3/types.ts:ZodType.safeParse` | never seeded | 12 |
| `ts:v3/types.ts:ZodType.parse` | never seeded | 8 |
| `ts:v4/core/parse.ts:_parse` | 4 | **14** |

### Cause 3 (corpus): the public API's callers are all in excluded tests

| pattern | included (132 files) | excluded (189 test files) |
|---|---|---|
| `.parse(` | 66 | **3,565** |
| `.safeParse(` | 12 | 1,174 |
| `._parse(` | 19 | 0 |

Of the 66 included `.parse(`, 51 are in `v3/benchmarks/` and 6 are
`JSON.parse`. **Non-test source under `v4/classic` contains zero
`schema.parse()` call sites.** The entire caller population of the public
method lives in the 88 test files the extractor excludes by design — which is
why the 53 `ZodType.parse` edges are all v3 benchmark call sites.

This is not a defect. It is a statement about what the corpus can demonstrate.

### Cause 4 (genuine wall): the public method is installed at runtime

`parse` is not a class method. The full chain for `z.string().parse("x")` is 15
hops; the relevant ones:

```ts
// classic/schemas.ts:176
_installLazyProps(inst, "parse", _zodTypeParseProps);

// core/util.ts — installLazyProps
const built = props();                      // calls through a PARAMETER
for (const key in built) {
  defineCached(proto, key, built[key]);     // property name is a runtime string
}
```

Two indirections, with different consequences:

- `props()` resolves to **`ts:v4/core/util.ts:installLazyProps.props`** — the
  parameter — at confidence 0.9. The edge is closed, the invariant passes, and
  it leads nowhere, because a parameter has no body. The real target
  `_zodTypeParseProps` is connected only by a `references` fact at the argument
  site.
- `defineCached(proto, key, …)` under `for (const key in built)` means
  `inst.parse` ← `built.parse` has **no syntactic form naming `parse` at all**.

And the final dispatch, `schema._zod.run(...)` at `core/parse.ts:25`, goes
through a **mutable per-instance data field**: 47 writes to `_zod.parse`, 8 to
`_zod.run`. A runtime probe confirmed `z.string()._zod.run === z.string()._zod.parse`.
The possible targets are every function ever stored into that field.

**This is thesis §5.1's dynamic-language wall, and for the public API it is
real.** `ts:v4/classic/parse.ts:parse` still returns 1 transitive caller after
both defects are fixed, and that 1 is correct: its only caller is the
`_zodTypeParseProps` wrapper, which nothing connects to `ZodType.parse`.
Static-only extraction cannot serve blast radius for Zod's public entry points.
Hops 2–12 are recoverable in principle with points-to analysis; the `_zod.run`
hop is not.

### What it was *not*: virtual dispatch over the type hierarchy

The initial suspicion was unmodelled method override. Measured and refuted:

- Override-aware traversal (ascending and descending the heritage hierarchy)
  adds **16 implementation nodes and zero new callers** for
  `ZodType._parse`, and nothing at all for `core/parse.ts:_parse`.
- Only **21 of 5,169 resolved call edges (0.41%)** target a member that has a
  same-named member on a related type. Virtual dispatch is a rounding error in
  this corpus.
- **Zod v4 declares no class inheritance among schema types.** `_parse` does
  not appear in v4's core or classic schemas at all (0 occurrences); the
  implementations are `inst._zod.parse` assignments. The 36 `_parse` overrides
  are all v3.
- Of the 666 `extends` facts, child entityType splits interface 334, class 43,
  **variable 289** — the last being the cross-space declaration merge surfacing
  in heritage data.

So Zod's type hierarchy and its runtime dispatch structure are **disjoint**.
The fact base models the former; the behaviour lives in the latter.

### A category the schema does not model

`props()` produces a resolved, closed, confidence-0.9 call edge that terminates
at a parameter — an entity with no body. Closure is satisfied; the edge is
useless. ADR-0001 says closure "proves endpoints exist, not that edges are
right"; this is the concrete instance, and it suggests a third invariant worth
considering: a call edge should terminate at an entity that can execute, or be
marked as higher-order indirection.

---

## Update (2026-10-09): identity, references, and version history

Three experiments. The headline: **content-addressed identity, which thesis.md
§4.4 calls the foundation of everything else, does not survive contact with
this corpus** — and the reason is not the one §4.4 anticipates.

### 1. Content addressing collides

Two content-addressed schemes were added alongside the existing path-and-name
`entityId`, as extra fields on declaration facts:

- `structureId` — hash of the AST structure only, with the entity's own name
  masked and the path excluded. The literal reading of §4.4.
- `contentId` — hash of (declared name + AST structure), path excluded.

| scheme | distinct ids | colliding ids | entities sharing an id | worst cluster |
|---|---|---|---|---|
| `entityId` | 9,497 | 710 (7.5%) | 1,520 (14.7%) | 4x |
| `contentId` | 9,792 | 818 (8.4%) | 3,542 (35.5%) | 62x |
| `structureId` | 8,035 | 1,042 (13.0%) | **5,523 (55.3%)** | **256x** |

The 256x cluster is one `structureId` shared by 256 parameters across 82 files
under 96 different names (`iss`, `ctx`, `result`). `structureId` also merges
`ZodInt`, `ZodFloat32`, `ZodFloat64` and `ZodInt32` — four distinct exported
types with identical bodies — into a single id.

Two caveats on that table, both pushing the same way:

- The 710 `entityId` collisions split 272 cross-declaration-space (genuine
  TypeScript merges, 247 of them the `interface X` + `const X` pattern) and
  438 within value space. **The 438 have since been fixed** by lexical scope
  qualification — see the section below — leaving 20. The table's `entityId`
  row predates that fix.
- The comparison is **biased in `entityId`'s favour**. Collision is measured
  against (file, name, entityType) as ground truth, which is close to what
  `entityId` encodes, so `entityId`'s own conflation is undercounted. 974
  entity keys carry more than one content id — overloads and merged
  declarations that `entityId` silently merges and the content schemes
  correctly separate.
- The content schemes' zero multi-type collisions come from **hashing the
  declaration kind**, not from content addressing as such. The same gain is
  available to a path-based id by splitting on declaration space.

Where content addressing holds up: exported classes and interfaces. Zero
`contentId` collisions on classes, 17 of 622 interfaces.

### 2. What zod's history actually does

A harness (`history.ts`) extracts fact bases across git history and classifies
entity-level change with an oracle independent of any id scheme — matching on a
normalized body fingerprint that excludes name and path. 389 commits extracted,
297 adjacent pairs scored, every src-touching commit on first-parent history.

The oracle's join to the declaration facts is now complete — 100% of entity
keys on every commit, where it read 99.4% when these numbers were first
published. The gap was a bug in the harness, not in the extractor: `history.ts`
kept its own hand-copy of `declName`, and that copy called
`SyntaxKind.DefaultKeyword` without importing `SyntaxKind`, so the
ReferenceError fell into its own `catch` and no `export default` was ever named
`default` there. Routing the harness through the shared identity layer recovers
those entities. The table below is restated on the fixed oracle, and the only
figure that moved is the `unchanged` count, 2,842,894 to 2,859,426: the 16,532
recovered observations plus 14 in `added` are the whole effect. Every change
category below — body edits, renames, owner renames, moves — holds to the
entity, and so does every figure in §4: aliasing on edit, removed-id
reappearance, strict transfers, and the shared-id percentages.

| Category | Entities | Commits containing it |
|---|---|---|
| unchanged | 2,859,426 obs. | 297 |
| **body edit** | **2,070** | **247** |
| rename | 51 | **5 independent events** |
| rename_owner | 269 | 43 — 140 positional drift (38 commits), 129 real owner moves (9); first published as "263 (98%) positional", a mislabel, see 2026-10-19 |
| move | **0** | 0 |
| rename + move | 0 | 0 |

**This is the measured result, and it reframes the question.** Zod has zero
clean unedited moves and 5 independent rename events — one mass commit
(`d3355f7`, `Nouns` to `FormatDictionary` across 47 locale files) plus four
genuine renames (`CompiledFastpass`→`CompiledFn`, `$IsValid`→`$Validate`,
`$IsValidAsync`→`$ValidateAsync`, `process`→`processSchema`). Body edits are the
overwhelming change mode: a scheme that breaks on body edits loses identity
roughly **400x** more often here than one that breaks on renames.

**The biggest surprise is about `entityId`, not the content hashes.** Its
dominant instability is not renames: of 269 owner-name changes, 140 (38
commits) are a positional anonymous-scope index shifting because a sibling was
inserted or removed earlier, as in `@arrowfunction2` becoming `@arrowfunction1`. The
other 129 (9 commits) are real owner moves. This was first published as "263
(98%) positional, only 6 real", which was a classifier mislabel; the 2026-10-19
update has the correction and the fix, which keys anonymous segments on their
syntactic slot. The figure is a lower bound, because sub-12-node entities with
the same drift land in removed-plus-added.

Note that git's own rename detection finds **zero file-level renames across all
298 src-touching commits**, which is why the oracle had to work at entity level.

### 3. Survival, and what is definitional in it

| scheme | unchanged | body edit | rename (n=1 event) |
|---|---|---|---|
| `entityId` | 100% | **100%** | **0%** |
| `structureId` | 100% | **0%** | **100%** |
| `contentId` | 100% | **0%** | **0%** |

**Most of this table is true by construction, not by measurement.** The oracle's
fingerprint and `structureId` are near-identical functions — both a depth-first
AST walk over syntax kinds plus identifier text, with the entity's own name
masked and the path excluded. The oracle *defines* a rename as "same
fingerprint, different name", so `structureId` surviving renames is a tautology,
as is its breaking on body edits. `entityId` is path+name and the oracle's first
stage pairs on path+name, so its 100% on unchanged and body-edit rows is also
definitional. Reported for completeness, not as evidence.

`contentId` is **strictly dominated**: it hashes the name, so renames break it,
and it hashes the body, so edits break it. It survives only moves, of which this
corpus has none.

### 4. The non-definitional result: content hashes assert false identity

The survival columns are tautological. These two are not.

**Full-run figures supersede the sample below, and are themselves restated
on slot-keyed ids in the 2026-10-19 update.** Over 297 pairs: aliasing on
body edit is 3.9% raw for `structureId` (0.43% where the old id was unique in
the parent) and 1.5% for `contentId` (0% unique) — the 6.5% below was a
24-pair artifact. Removed-id reappearance is 1,428 distinct events across 100
commits for `structureId`, 31 across 12 for `contentId`. Strict transfers:
891 for `structureId`, but 888 have bodies under 12 nodes and are
unadjudicable, leaving **3 clear cases**. And the number that matters most:
**48% of unchanged `structureId` observations carry an id that is shared by
another entity in the child** — it identifies a structure, not an entity.

**False continuity (24-pair sample, superseded).** In the rename commit, 95 of 153 removed entities have
their `structureId` still present in the child commit, attached to a
*different* entity. Counted as distinct events that is **49**, cluster sizes
`[47, 1, 1, 1, ...]`: one mass event — 47 locale copies of an identical helper,
deduplicated into `core/util.ts` — plus 48 independent singletons. The raw
percentage is inflated by that cluster, the same n=1-as-n=47 trap as the rename
count, so **48 independent events** is the honest figure. A consumer tracking
entities by content hash would conclude those entities still exist.

**Aliasing on edit.** Of 108 body edits in the 24-pair sample, **7 (6.5%) gave
the edited entity a `structureId` that collides with an unrelated entity**
(`contentId`: 6, 5.6%). So on a body edit a content hash does not merely lose
identity — in about one case in sixteen it silently reassigns that identity to
something else.

This is the 55% collision rate reappearing across versions — not evidence
independent of it, but the form in which the cost is actually paid. A lost id
is a visible failure: the consumer sees an entity disappear and can fall back.
A **wrongly reused id is silent**, and every downstream consumer inherits it.

### 5. Reference facts, and the fourth artifact in one heuristic

`references` facts were added for identifier occurrences not already covered by
`calls` or `instantiates`, reusing `idOfNode()` and `resolveEntity()` so
closure holds by construction. 9,284 facts, 9,213 closed; the integrity check
was verified to bite (disabling the type-parameter skip yields 1,817 violations
and exit 1).

**7,206 of 9,284 are type-position references** — the type graph is 3.7x the
value graph by reference count, in a library whose entire purpose is types.

Fact base 26,732 to 40,737 facts (+52%); `facts.json` 5.26 MB to 8.17 MB.
Emitting function-local references too would give 48,968 facts and 12.1 MB, so
they are skipped by default: 58% of all occurrences are locals that never leave
their function. Growth is linear in LOC (~1.2 facts per line, from ~0.9), so
thesis §5.4's "millions of facts for a large monorepo" still holds.

The accidental-dependency residue decomposed as follows, and the conclusion
recorded in the 2026-08-26 section below — that the residue was largely genuine
signal — **was wrong**:

| Part of the 113 | Count | What it was |
|---|---|---|
| Extractor bug | **86** | `mkImport` hardcoded `importType: "namespace"`, ignoring `isTypeOnly()`, and ignored the per-specifier `type` in `import { type X, Y }`. 94 such statements in the corpus. Two-line fix. |
| Genuinely needed reference facts | 15 | imports used as values, never called |
| Identity-layer gaps | 12 | 11 anonymous `export default` (no entity id) plus `out_of_scope` `Mocker` |
| **Genuinely unused imports** | **0** | |

Current rate: **12 of 148 (8.1%)**, from 27 of 148 (18.2%) on calls alone. The
old 113/240 reproduces only at `55f28bf`, and the stage row "exclude type-only
imports: 138/240" below was under-excluding.

That is the **fourth** artifact found in this single heuristic, after the
key-namespace mismatch, barrel indirection, and dropped module-level callers.
Each previous diagnosis — including the one in the 2026-08-26 section —
attributed the residue to something real about static analysis. None of them
were.

### 6. Lexical scope qualification

The 438 within-value-space collisions were diagnosed in ADR-0001 as
`ownerName()` returning null inside anonymous literals. Bucketing the
contributing declarations by naming mechanism showed otherwise:

| mechanism | declarations |
|---|---|
| parameter | 2,103 |
| object-literal property | 1,217 |
| function-local variable | 560 |
| literal member, no owner | 304 |
| named-owner member colliding with an unqualified twin | 294 |
| binding element | 93 |
| literal member, **wrong** owner | 61 |

The scheme had no notion of lexical scope. `ownerName()` consulted only classes
and interfaces, and only the nearest one — so object-literal members got a bare
name, nested type-literal members inherited the enclosing interface's name
(`interface Foo { x: { y: T } }` yielding `Foo.y`, colliding with a real
`Foo.y`), and parameters, bindings and locals were never qualified at all.
Anything below top level collided by name within its file.

Ids now carry a scope path. Three further fixes came out of chasing the
residual:

| step | within-space collisions |
|---|---|
| baseline | 438 |
| drop `ShorthandPropertyAssignment` as a declaration (`{ shape }` is a reference to an existing binding, not a new entity) | 318 |
| scope path from all enclosing named constructs | 163 |
| positional segment for unbound type and object literals (a return-type annotation otherwise shares the method's scope with its locals) | **20** |

20 of 15,822 ids (0.13%). Inspecting all 20 rather than assuming: the residual
is **not** a block-scope problem.

| cause | count |
|---|---|
| overload signature parameter vs implementation local | 14 |
| type-literal `PropertySignature` classified as value space | 2 |
| nested arrow functions sharing a positional segment | 4 |

`function tuple(items, params?): T;` is an overload signature — no body, so its
`params` is a type-level annotation, not a runtime binding — while the
implementation declares `const params`. Both land on `tuple.params`. The first
two causes are defects with clear fixes rather than a ceiling.

Anonymous default exports also get ids now: `export default function () {}` and
`export default {...}` previously had no name and so no entity. 80 entities
identified. This was expected to clear the 12 remaining flagged imports and did
not — they are used via `datetimeBenchmarks.suites`, a field read on a
non-namespace, which the reference pass excludes by design. A different schema
gap than the one predicted.

Closure is unchanged throughout (5,707/5,886 and 9,213/9,284, integrity OK),
because declaration emission and resolution both route through `idOfNode()`:
changing the id format moves both ends together. Declarations rose 12,840 to
16,547 as scope qualification separated entities previously merged by name.

The ambiguity check is now split by declaration space — 267 cross-space merges
reported as expected, 20 within-space as genuine — so it no longer counts
correct declaration merges as defects.

### Caveats

- One corpus, one language, one library. Zod is type-heavy and does not move
  files; a service codebase would almost certainly show moves.
- The rename direction rests on a single commit. The move direction has no data.
- Rename-or-move combined with a body edit is invisible to the oracle: it lands
  in removed-plus-added. Bounded at 383 removed entities, of which 58
  non-member candidates were hand-inspected; one clear case (`dfd8766`, ISO
  schemas moved with small edits).
- The heuristic remains module-granular: "0 unused imports" says nothing about
  unused specifiers inside a used module.

---

## Update (2026-08-26): referential integrity

**The 96.6% figure below measures the wrong thing.** It measures whether
`getDefinitions()` landed somewhere. It does not measure whether the endpoint
it landed on names an entity the fact base declares. Measuring that instead:

| Metric | Value |
|---|---|
| Call edges with both endpoints declared | 735 / 4,385 = **16.8%** |

Both numbers were true of the same fact base. Resolving an edge to an
identifier nothing declares is worse than leaving it unresolved: the edge
carries confidence 0.8–0.9 and is unusable. Three causes, all in the identity
layer:

| Cause | Edges affected |
|---|---|
| Caller ids synthesized as `anon_<line>` / `toplevel_<line>`, backed by no declaration | 3,025 |
| Dependency paths forced through the `ts:` namespace (`ts:../../../../node_modules/typescript/lib/lib.es5.d.ts:isArray`) | 1,303 |
| Declaration coverage stopped at top-level classes/interfaces/functions/type-aliases, so methods, constructors, accessors, nested functions, arrow-bound consts, callback parameters and object-literal members were never declared | 1,033 |
| Callee id built from a different file than its declaration | 135 |

These four sum to 5,496 against 3,650 non-closed edges, because the count is
per *endpoint*: an edge with a synthesized caller and an undeclared callee is
counted in two rows.

### What changed

`idOfNode()` is now the single source of entity ids; declaration emission and
call resolution both route through it, so an endpoint is closed by
construction rather than by two code paths agreeing on a string format.
Dependency entities live in an `external:<origin>:<name>` namespace and are
declared on first reference. Members are qualified by owner
(`ZodString._parse`), because a bare method name is not unique within a
module. Call sites with no callable ancestor are attributed to the module,
which is now a declared entity. `calls` facts carry file and line per
thesis.md §4.1 — deduplication had been silently collapsing repeat calls from
one named function to one callee, and the line-numbered synthesized caller ids
were accidentally masking it (944 call sites recovered).

`new X()` parses as a NewExpression, not a CallExpression, and was producing
no fact of any kind. Added as `instantiates`.

**The invariant is now asserted at the end of every extraction run, and the
run exits non-zero when it fails.** Verified by deliberately dropping method
declarations: 21 violations reported, exit 1. This is the first mechanically
checkable answer to decisions.md open tension #3.

| Metric | Before | After |
|---|---|---|
| Declarations | 2,363 | 10,279 |
| Call facts | 4,385 | 5,329 |
| Instantiation facts | 0 | 557 |
| Resolved calls | 4,236 | 5,169 |
| **Closed edges (calls + instantiations)** | **735 (16.8%)** | **5,707 (97.0%)** |
| Dangling endpoints | 3,650 | **0** |

The residual 3.0% are honestly unresolved at confidence 0.3 — dynamic dispatch
the extractor cannot see. That is the uncertainty thesis.md asks to be
modelled rather than hidden.

### The "accidental dependency" finding was an artifact

§3.2 below reports that all 295 import edges had zero call evidence, and
attributes it to the method-call resolution gap. The 2026-08-21 correction
kept it open as a separate real gap. Neither diagnosis was right. The
heuristic compared two key namespaces:

```
modImports  keyed by bare file path   "v3/types.ts"
modCalls    keyed by module id        "module:v3/types.ts"
```

Every lookup missed, so every import edge was flagged regardless of how well
calls resolved. A heuristic that reports 100% of its input is measuring
itself. Fixing that and four further defects:

| Fix | Rate |
|---|---|
| (baseline) | 345/345 = 100% |
| Normalise module id namespace | 227/330 |
| Exclude type-only imports — 24% of import facts, and `importType` has carried the distinction since the first run; nothing read it | 138/240 = 57.5% |
| Count `new X()` as usage evidence | 134/240 = 55.8% |
| Expand import targets through re-export closure (barrel indirection: the import names index.ts, the resolved call names core.ts) | 119/240 = 49.6% |
| Map module ids to themselves, recovering 1,603 module-attributed calls (30% of all call facts) that were dropped from every module-level analysis | **113/240 = 47.1%** |

report.md recommendation #5 ("add `imports_type` as a separate fact") asks for
extractor work that was never needed — the field already existed.

The remaining 113 are largely not false positives. They are imports used as
values rather than called: `defaultErrorMap` assigned into a config, benchmark
objects pushed into an array. The heuristic asks "is this import called?" and
reports the answer as "is this import used?" Answering the second needs
reference facts — every identifier occurrence resolved to its declaration —
which the fact base does not model. **That is a schema question for ADR-0001,
not more tuning.**

### A second integrity property, and it does not hold

Referential closure asks whether an endpoint is declared. It does not ask
whether an entity id names exactly one entity. Measuring that:

```
Ambiguous entity ids (one id, multiple entityTypes): 710 of 9,467 (7.5%)
  ts:v4/core/core.ts:output        -> type, property
  ts:v4/core/registries.ts:$output -> variable, type
  ts:v4/classic/in-out.ts:input    -> function, type
```

Two different causes are tangled here. TypeScript declaration merging — a
`const` and a `type` of the same name — is one entity in two halves, and
arguably should share an id. A type alias and a class property both named
`output` in one module are two entities that collide on one id, which is a
defect. `idOfNode()` cannot currently tell them apart.

This is reported by the extractor, not enforced. Which case the schema should
tolerate is precisely the symbol-identity question thesis.md §4.4 leaves open,
and it now has a number attached: **owner qualification fixed intra-file
collisions between class members; it did not fix collisions across
declaration spaces.**

Relatedly, `out_of_scope` has exactly one instance — `Mocker`, reached because
resolution escaped the `tests/` file filter. One instance, but it poses a real
scope-boundary question for ADR-0001: does the fact base model only what it
walked, or everything it can reach?

The 32 entities previously reported as entityType "unknown" were an
unaudited fallback in the extractor's own type classifier. They are 14
namespace re-exports (which the export map yields as SourceFile nodes), 10
TypeScript `namespace` declarations, and 8 object literals. The fallback now
names the syntax kind rather than discarding it.

### Also fixed

`getToken()` returns a SyntaxKind enum value, not a node, so the original
`h.getToken()?.getText?.() === "implements"` was permanently false — and
neither of the two booleans it computed was ever read. Every heritage clause
was emitted as `extends`, and heritage extraction ran only on exported
declarations. Now 663 extends + 1 implements. The bug was three real defects, but note the
evidence for the `implements` half is n=1: `ParseInputLazyPath` in
`v3/types.ts` is the only `implements` clause in this corpus.

`resolveImport` returned the raw specifier for bare package names, which the
caller ran through `rel()`, turning `zod/v3` into the import edge
`../../../../zod/v3`. It now returns null, making the `external:` fallback
that had always been there reachable.

---

## Correction (2026-08-21)

**§3.1 and §6's "FATAL" method-call finding was a bug in the extractor, not a limitation of static analysis.**

The original extractor (`extract.ts`) only resolved calls where `call.getExpression()` was a plain `Identifier`. Method calls (`obj.method()`) produce a `PropertyAccessExpression` instead, which hit no resolution branch at all — `calleeId` was never even attempted, not attempted-and-failed. The 0% method resolution rate reported below is an artifact of unwired code, not evidence that method dispatch is unresolvable without a custom type-based receiver resolver.

**The fix is 10 lines**, using the same ts-morph language-service call already used for identifiers, applied to the property-access name node instead:

```ts
} else if (Node.isPropertyAccessExpression(expr)) {
  const nameNode = expr.getNameNode();
  const defs = nameNode.getDefinitions();
  // ... same resolution as the identifier branch
}
```

Rerun against a fresh clone of Zod (main branch, 132 source files — the `v4` tag used originally no longer exists upstream, so file counts differ from the original run):

| Metric | Original report | Corrected |
|---|---|---|
| Total calls | 3,784 | 4,385 |
| Function calls resolved | 629 / 629 (99%) | 923 / 929 (99%) |
| **Method calls resolved** | **0 / 3,149 (0%)** | **3,313 / 3,456 (95.9%)** |
| **Overall call resolution** | **16.6%** | **96.6%** |

Blast-radius tracing — the exact use case §3.3 said was impossible — now works: `_parse` in `v4/core/parse.ts` resolves 8 transitive callers including `_decode`, `_encode`, and call sites in `classic/parse.ts` and `mini/schemas.ts`.

**What still stands from the original report:** the "accidental dependency" and "unused import" heuristics (§2.2/§5 in the analysis output) still flag hundreds of imports with no call evidence even at 96.6% call resolution — that's a separate, real gap (likely type-only imports and instantiation via `new`, not call-graph incompleteness) worth investigating on its own, not evidence against the fact-based approach.

**Revised bottom line:** the fact-based approach is not merely "sound but incomplete" — the corrected prototype answers the core blast-radius question this project exists to answer, using nothing but the TypeScript compiler's existing symbol resolution. No custom type checker, no `calls_method` schema split, no runtime tracing needed to hit >95% resolution on a real, method-heavy codebase. The schema distinction between resolved/unresolved calls (via `confidence`) is still useful, but was never blocking.

The rest of this document is preserved as originally written, for the record.

**Reading note.** The preserved body below was written against a 116-file run
of an extractor with known defects, and the corrections above reverse several
of its conclusions without editing them in place. Specifically, in the body:

- §3.1's "(FATAL)" heading and its 0% method resolution are an extractor bug,
  not a finding. §5's "3,149 (83%)" is likewise the bug's footprint.
- §6's "Atlas can analyze 100%" and §8's "the call graph doesn't, because 83%
  of calls are method dispatches" are both superseded. Measured closure is
  97.0% with zero dangling endpoints, and 179 edges remain honestly
  unresolved — not 0.
- §7 #7's "the symbol identity layer is working but fragile" understates it.
  710 of 9,467 ids (7.5%) are ambiguous, and identity is the project's
  highest-risk open assumption.
- §4.1's "only 32 of 2,161 declarations couldn't be classified" is not a
  classification rate. The 2,161 omitted whole declaration classes, and the 32
  were an unaudited fallback. Declarations are now 10,279.
- §4.3's and §6's "99% accuracy" measure how often `getDefinitions()` returned
  something, not whether it returned the right thing. Correctness has never
  been measured.
- §5's "import type semantics lost (~40%)" is wrong in both directions: the
  share is 24%, and the distinction was never lost — `importType` carried it
  from the first run and nothing read it.
- §5's "arrow function naming ~50% anonymous" and "external packages: all
  unresolvable" are both fixed. §2.1's hub counts and all body fact counts are
  from the 116-file run; the corpus is now 132 files.
- §3.2's "295 import edges" and the corrected baseline of 345 are never
  reconciled. 345 is the correct figure for this corpus.
- §4.2's "Variables (464) == functions (595)" is internally inconsistent as
  written.

---

- **Target**: colinhacks/zod v4, 116 source files (non-test), ~30k LOC TypeScript
- **Extractor**: 300-line ts-morph script emitting typed facts
- **Analysis**: Facts queried via Node.js scripts for architectural reasoning

---

## 1. What the Prototype Extracted

**9,095 unique facts** from 116 files in ~10 seconds.

| Fact Type | Count | Notes |
|---|---|---|
| `declaration` | 2,161 | functions (595), interfaces (598), variables (464), types (419), classes (51) |
| `contains` | 1,899 | module-entity containment pairs |
| `calls` | 3,784 | call expressions with confidence scores |
| `import` | 367 | named, default, and namespace imports |
| `reexport` | 235 | `export * from` and `export { x } from` edges |
| `extends` | 649 | class/interface heritage edges |

The fact model worked. Typed, provenance-tracked facts from ts-morph are efficient and queryable. The 300-line extractor is production-unfit but fully validates the approach.

---

## 2. What the Facts Could Answer

### 2.1 Architectural Boundaries (import coupling)

The import graph alone reveals the structural skeleton of the codebase.

**Dependency hubs** (highest fan-in):

```
v4/core/util.ts       imported by 60 modules
v4/core/errors.ts     imported by 59 modules
v4/core/checks.ts     imported by 55 modules
v4/core/index.ts      imported by 11 modules
v4/core/schemas.ts    imported by 10 modules
```

This aligns with the actual architecture: `util`, `errors`, and `checks` are the shared foundation layer that everything else depends on. The system correctly identified these without any human annotation.

**Highest fan-out** (modules importing many others):

```
v4/core/schemas.ts    imports 12 modules
v3/types.ts           imports 9 modules
v4/core/api.ts        imports 6 modules
```

`schemas.ts` and `api.ts` are the top-level integration points — they compose many lower modules. This pattern correctly suggests they are the most complex and change-sensitive files.

**Bidirectional imports**: 26 mutual import pairs. These are potential architecture violations — modules that import each other suggest a coupling that should be examined.

### 2.2 Layer Boundary Detection

The prototype detected the clear architectural layer: `v4/classic` depends on `v4/core` (13 import edges from classic → core, 0 in reverse). This is the intended architecture — `classic` is the v3-compatibility layer built on top of `v4/core` primitives.

### 2.3 Barrel File Detection

20 files are re-export hubs. 11 are pure barrels (no own declarations) — these files exist only to re-export from other modules. Atlas can automatically flag barrel files as architectural noise that inflates the import graph.

### 2.4 Pattern Detection

54 locale files export the same shape (a function returning `{ localeError }`). The prototype identified this as a template pattern: structurally identical files with different data. This is relevant for codebase understanding — a human reading the codebase should know that these 54 files are all variants of the same pattern, not 54 unique modules.

---

## 3. What the Facts Could NOT Answer

### 3.1 Method Call Resolution (FATAL)

**83% of all call expressions are object method calls** (`this._parse`, `util.stringifyPrimitive`, `Array.isArray`), and the prototype could not resolve any of them.

Breakdown:
- 629 simple function calls → 99% resolved
- 3,149 method calls → 0% resolved
- 6 other → mixed

This means the overall call graph resolution rate is 16.6%, not because the resolution algorithm is wrong, but because the codebase's dominant call pattern is OOP method dispatch, not top-level function calls. Even in a library that's relatively functional in style, the call graph is primarily a method graph.

**What this means for Atlas:** A "call graph" that only resolves top-level function calls is not a call graph — it's a skeleton. Without inter-procedural type analysis, interface resolution, and class hierarchy traversal, you cannot answer:

- "What is the blast radius of changing a method signature?"
- "Which callers pass through this pipeline?"
- "Which implementations of this interface exist?"

### 3.2 "Accidental" Dependency Detection

All 295 import edges had zero resolved call evidence — falsely flagging every import as potentially accidental. This is a direct consequence of the method call resolution gap: the imports ARE used, but the usage happens through method dispatch that the extractor can't see. False positives make this analysis useless.

### 3.3 Transitive Caller Analysis

Of 26 functions named `parse`/`safeParse`/`_parse`, only 3 had any resolved callers, and those callers were anonymous lambdas or arrow functions. The system could not trace the call chain from entry point to implementation, which is the core blast-radius use case.

---

## 4. Surprising Discoveries

### 4.1 The "Unknown" Declaration Rate Is Trivial

Only 32 of 2,161 declarations (1.5%) couldn't be classified. The standard TypeScript declaration kinds cover nearly everything.

### 4.2 Variable Declarations Are the Dominant Declaration Form

Variables (464) == functions (595) in count, because TypeScript code heavily uses `const x = (): Type => { ... }` arrow function style rather than `function x()` syntax. This has implications for entity naming — arrow functions assigned to variables are the idiom, and Atlas's entity model must treat them as first-class functions.

### 4.3 ts-morph's Symbol Resolution Is Excellent for Simple Cases

When the call target is an identifier, `getDefinitions()` resolves it correctly 99% of the time. The compiler API already does the hard work of cross-file name resolution. Atlas doesn't need to reimplement a type checker — it needs to integrate with the compiler's symbol table and extend it to object-property resolution.

### 4.4 Import Structure Alone Provides Useful Architectural Signal

Even without a call graph, the import graph correctly identified:
- Dependency hubs (`util`, `errors`, `checks`)
- Integration points (`schemas.ts`, `api.ts`)
- Architectural layers (`v4/classic` → `v4/core`)
- Pattern-repeated modules (54 locale files)

This means the "V1: static structural only" scope is viable. The import graph alone answers some architectural questions. But the call graph is needed for blast-radius and coupling analysis.

---

## 5. Complete Failure Catalog

| Failure | Count | Impact | Remedy |
|---|---|---|---|
| Method calls unresolved | 3,149 (83%) | Call graph is near-useless | Type-based receiver resolution |
| `import type` semantics lost | ~40% of imports | Type-only vs value imports conflated | Track import type separately |
| External packages | All unresolvable | Cross-repo analysis impossible | npm registry index or package.json parsing |
| Arrow function naming | ~50% of callers anonymous | Caller identity lost for arrow-heavy code | Variable binding association |
| Decorated entities | Not extracted | Angular/NestJS patterns invisible | Decorator AST extraction |
| Anonymous class instantiations | Not identified | Classes created via `new class { }` missed | Detect anonymous class expressions |
| Template literal types | Invisible | `z.infer<typeof schema>` not modeled | Generic instantiation tracing |
| Dynamic `import()` | Not extracted | Lazy-loaded modules invisible | Runtime trace data needed |
| `eval()` / code generation | Not extracted | Any generated code is invisible | Runtime trace data needed |

---

## 6. Technical Verdict

**Should Atlas continue in this direction?**

**Yes, with a critical amendment to the fact model.**

The fact-based approach is validated. Typed, provenance-tracked facts from the TypeScript compiler API are queryable, efficient, and answer real architectural questions. The import graph alone provides useful signal.

However, the **"call" fact type is wrong.** A single `calls` fact cannot capture the dominant call pattern in modern TypeScript — object method dispatch. The corrected fact model needs:

```
calls_function    — callerId calls calleeId (resolved, 99% accuracy)
calls_method      — callerId calls METHOD on RECEIVER of TYPE (unresolved without type info)
calls_constructor — callerId instantiates CLASS
```

This distinction is not an implementation detail — it's a fundamental schema decision. Without method call resolution, Atlas can analyze ~17% of the codebase's actual call structure. With it, Atlas can analyze 100%.

The path forward is clear: build a method call resolver that queries the TypeScript compiler's type checker for the receiver type, resolves the method to its declaration, and emits `calls_method` facts with full type information. This is not a V2 feature — it's a V1 requirement for the call graph to be useful.

---

## 7. Recommendations

1. **Continue the fact-based approach.** It works. Skip the universal graph model design.

2. **Add method call resolution immediately.** Without it, the call graph answers nothing. Use `ts-morph`'s `TypeChecker` for receiver type resolution — the infrastructure exists, it just needs wiring.

3. **Start with import-only analysis for V1.** Even the basic import graph correctly identifies dependency hubs, architecture layers, and pattern-repeated modules. This is useful output that could ship tomorrow.

4. **Treat barrel files as a first-class concern.** They inflate the import graph and create entity identity confusion. Atlas should detect them, collapse their edges, and trace through to the source declarations.

5. **Add `imports_type` as a separate fact from `imports_value`.** Type-level imports create architectural dependencies that are semantically different from runtime imports. Conflating them loses information.

6. **Accept that runtime data will be needed.** `this._parse()` will always be ambiguous in the presence of subclasses, mixins, and prototype manipulation. Only runtime profiling provides ground truth. Plan for a trace ingestion pipeline.

7. **The symbol identity layer is working but fragile.** Content-addressed or path-based IDs both have problems. The current approach (ts:filepath:name) is functional but breaks on renaming. This needs deeper design.

---

## 8. Bottom Line

The prototype demonstrated that fact extraction from TypeScript source code answers real architectural questions — but only partially. The import graph works. The call graph doesn't, because 83% of calls are method dispatches that require type information. This is not a fundamental flaw in Atlas — it's a missing fact type in the schema. Fix that, and the approach is sound.
