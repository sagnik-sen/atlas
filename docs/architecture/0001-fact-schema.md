# ADR-0001: The Fact Schema

**Status:** Proposed
**Date:** 2026-10-09
**Supersedes:** The retired "ADR-0001: Graph Model Definition" milestone
**Superseded by:** None

## Context

`docs/thesis.md` establishes that Atlas's representation is a typed,
provenance-tracked fact base, and that a graph is one query lens over it rather
than the source of truth. It leaves the schema itself undefined. This ADR
defines it.

It is written against measurement, not design intuition. Every number comes
from the throwaway extractor in `prototype/`, run over the Zod library at
commit `e516c3b` (132 non-test source files, ~30k LOC TypeScript). See
`prototype/report.md`.

### What has been established

**Referential closure is the property that matters, and it is not the same as
resolution.** Resolution asks whether the compiler's symbol lookup returned
something. Closure asks whether the thing it returned names an entity the fact
base declares. The same fact base measured 96.6% on the first and **16.8%** on
the second. Resolving an edge to an identifier nothing declares is worse than
leaving it unresolved, because the edge carries confidence 0.8–0.9 and is
unusable. Closure is now 97.9% of call and instantiation edges (6,414 of
6,553) and 9,266 of 9,286 reference edges, with zero dangling endpoints. On a
second corpus (Ghostfolio, a NestJS service, 2026-11-16) it is 82.3% (6,793 of
8,257), also with zero dangling endpoints; the gap is calls on values typed
from dependencies that were not installed, not failed resolution.

**Four separate "findings" about static analysis were extractor defects.** Each
was recorded as evidence about Atlas's approach; each was a bug:

| Reported as | Actually |
|---|---|
| "83% of calls are method dispatch and none resolve" (marked FATAL) | method calls hit no resolution branch at all |
| "all 295 import edges have zero call evidence" | the heuristic compared `v3/types.ts` against `module:v3/types.ts` |
| "84 unknown entities, 2120 unresolved calls" | hardcoded string literals formatted to look computed |
| "the residue is imports used as values" (113 edges) | 86 were `importType` misclassifying `import type * as` |

Separately, the accidental-dependency heuristic produced four defects of its
own in sequence — key-namespace mismatch, barrel indirection, dropped
module-level callers, `importType` misclassification — and every diagnosis
along the way attributed the residue to something real about static analysis.
None of them were. This is the central argument of this ADR: **a fact base's
consumers cannot tell a real limitation from a bug in the extractor**, and
three rounds of analysis by different authors failed to.

**Content-addressed identity does not work as primary identity here.**
thesis.md §4.4 calls it the foundation of everything else and the project's
highest-risk assumption. Tested: a structure-only hash puts **55.3% of
entities** in a colliding id, with one id covering 256 parameters across 82
files; it merges four distinct exported types with identical bodies.

The failure mode is how that cost is paid, and the full-history run (297 pairs,
389 commits) sharpens it considerably from the earlier 24-pair sample:

| measure over 297 pairs | `structureId` | `contentId` |
|---|---|---|
| aliasing on body edit, raw | 6.0% (127) | 3.1% (66) |
| ...where the old id was unique in the parent | 0.80% (17) | 0% (0) |
| removed id reappears, as distinct events | 1,214 across 82 commits | 11 across 4 |
| strict transfers (old id unique, new holder) | 798, but 794 have bodies under 12 nodes and cannot be adjudicated; **4** clear | 0 |
| unchanged observations whose id is *shared* in the child | **48%** | 19% |

Restated 2026-10-19 on slot-keyed anonymous segments (Decision 2), which let
the oracle match entities it previously lost to positional drift; the values
measured before that are in `prototype/report.md`. The earlier "6.5% silent
aliasing" was a small-sample artifact; at full scale it is 6.0%, 49 of those
127 in one locale refactor (`d3355f7`), and most of it is an old id that was
already shared rather than an identity handed over. **The decisive row is the last one**: for half of all
unchanged observations a surviving `structureId` does not pin a single entity.
It identifies a *structure*, not an identity — the 60% collision rate
reappearing across history rather than a separate defect. A lost id is a
visible failure the consumer can fall back from. A wrongly reused id is silent,
and every downstream consumer inherits it.

§4.4's two claims cannot both hold. It says the hash is "stable across
refactoring (same hash = same entity)" and that it "captures definition
changes". A body edit therefore mints a new id, so the stability is only the
stability of an entity that has not changed.

**The change mix decides the trade.** Over all 297 adjacent commit pairs
(full run, not a sample): **2,112 body edits across 247 commits, 5 independent
rename events, zero clean moves.** A body-sensitive id loses identity roughly
400x more often on this corpus than a rename-sensitive one.

On a second corpus that does move files (Ghostfolio, 2026-11-16) the ratio is
7 to 18: about 25,500 body edits, extrapolated from a 60-pair sample, against
1,382 to 3,700 entities moved across the 70 commits that rename a file. Every
moved entity loses its `entityId`, and none of those ids is taken over by
another entity.

## Decision

**1. The fact base is a set of typed facts with closed endpoints.** Every fact
is a tagged record carrying `confidence`, a source location, and provenance.
Entity-referencing fields hold entity ids, never names or paths.

**2. Entity identity stays path-and-name based, and is scoped by declaration
space.** Ids keep the form `ts:<file>:<Owner.name>`, with `external:<origin>:<name>`
for dependency entities and `module:<file>` for modules. This is a deliberate
choice of the scheme that fails *visibly* on the corpus's rare change mode over
one that fails *silently* on its dominant one.

The 710 ambiguous ids need **two different fixes**, and measuring them changed
this decision. Split by TypeScript declaration space:

| | Count | Share |
|---|---|---|
| Cross-space (type vs value vs namespace) | 272 | 38% |
| **Within value space** | **438** | **62%** |

Declaration-space qualification resolves at most the 272. The 438 were not an
"anonymous literal owner" gap, as an earlier draft of this ADR claimed before
measuring. Bucketing the contributing declarations:

| mechanism | declarations |
|---|---|
| parameter | 2,103 |
| object-literal property | 1,217 |
| function-local variable | 560 |
| literal member, no owner | 304 |
| named-owner member colliding with an unqualified twin | 294 |
| binding element | 93 |
| literal member, **wrong** owner | 61 |

The id scheme had **no notion of lexical scope**. `ownerName()` consulted only
classes and interfaces, and only the nearest one, so object-literal members got
a bare name, members of a nested type literal inherited the enclosing
interface's name (`interface Foo { x: { y: T } }` → `Foo.y`, colliding with a
real `Foo.y`), and parameters, bindings and locals were never qualified. Any
non-top-level declaration collided by name within its file.

**Decided and implemented:**

- **Within one space:** ids carry a lexical scope path. Every enclosing
  construct that introduces a scope contributes a segment; the class/interface
  case is one segment type among many. Unbound type and object literals get a
  positional segment, since a return-type annotation otherwise shares the
  method's scope with its locals. `ShorthandPropertyAssignment` is not a
  declaration — `{ shape }` is a reference to an existing binding. Result:
  **438 → 20 collisions** (0.13% of 15,822 ids). Inspecting all 20: they are
  not a block-scope problem, as first assumed. 14 are **overload signatures** —
  `function tuple(items, params?): T;` declares a type-level parameter `params`
  and the implementation declares `const params`, and both land on
  `tuple.params`. An overload signature has no body, so its parameters are not
  runtime bindings and should not be entities. 2 (`DIRTY.value`, `OK.value`)
  are a space-classifier defect: a `PropertySignature` in a type literal is
  type space, but the classifier maps every `property` to value space. The rest
  are nested arrow functions sharing a positional segment.
  All 20 are since fixed (`3bbe171`): parameters of bodyless signatures are not
  entities, signature members are type space (`type-method`,
  `type-property`), an anonymous function is indexed under its nearest *named*
  ancestor rather than its immediate parent, and nested blocks and catch
  clauses get a segment. **Within-space collisions are 0 of 16,059 ids** as that check
  counted them. It could not see two entities of the *same* entityType sharing
  an id; 14 such ids existed until 2026-11-15 (`for`-header bindings and
  anonymous segments under overload signatures), now fixed and checked by
  compiler symbol. See report.md "Update (2026-11-15)".
- **Cross-space (267, now 270):** genuine TypeScript declaration merges — 247 are the
  `interface X` + `const X` pattern this corpus uses pervasively. **One
  TypeScript symbol is one entity**, so these keep one id and carry multiple
  declaration facts.
- **Anonymous `export default` gets an id.** 80 entities previously had no
  name and therefore no identity.
- **Anonymous scopes are keyed on their syntactic slot.** An unbound arrow,
  function expression, object or type literal, nested block or catch clause
  contributes a segment made of its kind, its slot — the property it is
  assigned to, the function it is an argument of, `return`, or the statement
  that owns a block — and an index among same-kind, same-slot nodes under the
  nearest named ancestor: `@arrowfunction[check]0`,
  `@objectliteral[$constructor]0`, `@block[if]7`. Indexing among *all*
  same-kind nodes made the id shift whenever an earlier sibling was inserted
  or removed, which was half of all owner-qualified name changes in Zod's
  history. The slot is content-derived, so passing an object to a different
  function changes its id; that is an owner move, and losing the id is right.
- **Every anonymous function is an entity.** An unbound arrow or function
  expression (a callback, an IIFE, `inst._zod.parse = (payload, ctx) => ...`)
  is declared with type `anonymous-function`. Its id is the scope prefix its
  own parameters and locals already carry,
  `$ZodObjectJIT.@arrowfunction[$constructor]0.@arrowfunction[parse]0`, so it
  is unique by construction, and 916 of them were added with no new collision.
  Static attribution does not move:
  - Calls inside an anonymous function stay attributed to the nearest *named*
    entity. Nothing calls an anonymous function by name, so attributing to it
    would dead-end transitive-caller chains.
  - Resolution never walks out onto one: `mapper(issue)` still names the
    parameter `mapper`, not its default value.
  - The function's declaration carries that named entity as `ownerId`, under
    the closure invariant.

  Every pre-existing fact is byte-identical. This is what lets a runtime frame
  join exactly (see "Runtime method installation" below).

**3. Content hashes are facts about an entity, not its identity.** `contentId`
and `structureId` remain as fields on declaration facts, for cross-version
rename and move detection, gated on a minimum body size. They are inputs to a
matcher, never keys.

**4. Every extraction run asserts its own invariants and fails the run.** Two
are defined now:
- *Closure*: every edge endpoint names a declared entity or is explicitly
  unresolved with confidence ≤ 0.3. Enforced; exits non-zero.
- *Unambiguous identity*: one entity id names one entity, where merged
  declarations of a single TypeScript symbol count as one entity. The check is
  split by declaration space accordingly: 270 cross-space merges are reported
  as expected, and a within-space collision is a violation. Enforced since
  `3bbe171`; exits non-zero. Since 2026-11-15 it also fails when one
  `(id, entityType)` covers more than one compiler symbol, which the
  space split alone missed. At 0 under both.

Given the four artifacts above, this is not a quality-of-implementation detail.
It is the schema's primary defence.

**5. Uncertainty is graded, and "unresolved" is a first-class outcome.** An
edge the extractor cannot resolve is emitted at confidence 0.3 with its reason,
not dropped. 179 call edges and 71 reference edges are currently in this state.

**6. Scope is what was walked, plus what it reaches, marked.** Entities reached
by resolution but outside the walked file set are declared with
`entityType: "out_of_scope"`. Dependency entities are declared as `external`.
Closure is never achieved by silently inventing an endpoint.

**7. Edge kinds are distinguished by how the language distinguishes them.**
`calls` (CallExpression), `instantiates` (NewExpression), `references`
(identifier occurrence), `extends` / `implements` (separate heritage clauses),
`import` / `reexport`, `contains`. Merging any two of these has already cost a
wrong conclusion: heritage was emitted as `extends` wholesale, and `new X()`
emitted nothing at all.

**8. References are per-occurrence; rollups are a lens concern.** File and line
are the provenance. Collapsing occurrences at extraction time destroys it.
Function-local references are excluded by default: they are 58% of all
occurrences and never leave their function.

## Alternatives Considered

| Alternative | Pros | Cons | Why rejected |
|---|---|---|---|
| Content-addressed ids (thesis §4.4) | Survives rename and move; no path coupling | 60.1% of entities in a colliding id (worse as identity gets finer: 55.3% before scope qualification); half of unchanged observations carry an id shared with another entity; 6.0% aliasing on body edits; breaks on every body edit, the dominant change mode | Fails silently on the common case to survive the rare one |
| Hybrid: content hash primary, path as tiebreak | Keeps rename survival | Collision resolution needs the path, so the id is path-coupled anyway, with a hash's opacity added | Pays the cost of both, keeps the benefit of neither |
| Compiler-assigned symbol ids (SCIP-style monikers) | Standard, tool-interoperable | Requires a resolved program; thesis §2.4 rejects a build requirement | Revisit if the build requirement is relaxed |
| Graph node/edge model (original vision) | Familiar; direct traversal | No uncertainty model; flattens temporal and intentional facts | Already rejected by thesis §3 |
| Defer the schema until lenses exist | Avoids premature commitment | The four artifacts above all came from an unspecified schema | The schema is what makes the lenses checkable |

## Consequences

**Easier.** Closure and unambiguous identity are mechanically checkable, so the
class of defect that produced four false findings now fails the build. Lenses
can assume every endpoint resolves. Content hashes are available for refactor
detection without being load-bearing.

**Harder.** Ids remain unstable under rename and move — accepted, and the cost
is visible rather than silent. Scope qualification is a breaking change to
every member and parameter id — most of the fact base — and makes ids longer
and path-shaped (`ZodObject._getCached.@typeliteral0.shape`).

**And the real instability is not what this ADR said it was, twice.**
Measured over full history, 269 entities changed their owner-qualified name
across 43 commits, against 5 rename events. This ADR first reported 263 (98%)
of them as positional drift and only 6 as real. That was a harness mislabel:
any name *containing* an `@kindN` segment was counted as drift, whether or not
the index moved. Split properly, **140 (38 commits) were positional drift and
129 (9 commits) were real owner moves**. 111 of the moves are two Zod
refactors, `3063993` and `773a486`, that moved its method objects from one
owner to another. A path-based id cannot survive that, and should not
pretend to.

The positional half was a weakness of the disambiguator introduced with scope
qualification, not of path-based identity, and it is now fixed: anonymous
segments are keyed on their syntactic slot (Decision 2). Positional owner
renames fall from 140 to 80. The larger effect is the drift that had been
hiding in removed-plus-added, which is why the first figure was called a lower
bound: removed and added each fall by about 540 entities. The 80 that remain
are same-slot rivals (mostly `case` and `if` blocks in the locale files), and
the `shortcut:` on `anonSegment` records them.

Per-occurrence references grow the fact base ~52%.

**Unresolved, and deliberately out of scope.**
- **Runtime method installation is not modelled, and for some corpora that is
  decisive.** Zod installs its public `parse` with
  `_installLazyProps(inst, "parse", _zodTypeParseProps)`, then
  `for (const key in built) defineCached(proto, key, built[key])`, then
  dispatches through the mutable field `schema._zod.run`. No syntactic
  construct names `parse` along that path, so no fact can link the declared
  method to its implementation. Blast radius for Zod's public entry points is
  therefore unanswerable from static facts alone — not because of a defect, but
  because the information is not in the source text. See
  `prototype/report.md`'s 2026-10-09b section. This is the first measured
  instance of thesis §5.1's dynamic-language wall actually blocking the
  project's headline use case.

  **A runtime-tracing spike then tested whether traces close it, and the answer
  is "partly, and not the part that was asked".** A V8 sampling profiler with
  frames source-mapped back to entity ids captured 548 edges, of which 80 are
  genuinely new function-to-function pairs. It *does* recover the dispatch
  chain static analysis cannot see: `installLazyProps → _zodTypeParseProps`
  (which static resolves to a parameter) in 9 of 12 runs, the `defineCached`
  getter → the wrapper in 12 of 12, and the whole `_zod.run` dispatch into
  `$ZodObjectJIT`/`$ZodString`/`$ZodNumber` in 12 of 12. Callers of an
  implementation behind `_zod.run` go from 0 to a 3-hop path, and since
  anonymous functions became entities, every hop of it is exact on the
  functions' own ids, ending at `$ZodObjectJIT`'s `[parse]` arrow.

  But blast radius for the public `parse` stays **1**, for two reasons neither
  of which a better tracer fixes: `ZodType.parse` is a bodyless interface
  member, so it is never a stack frame and nothing joins it to the wrapper
  without call-site positions and the property key; and its real callers are
  user and test code that is not in the fact base at all. **Runtime ingestion
  is therefore conditional, not simply V2.** Three things must come first:
  (1) the identity layer must give ids to the functions frames land on;
  (2) capture must be deterministic and carry call-site positions, which a
  sampler does not; (3) the traced workload's code must itself be in the fact
  base.

  (1) is now met. As first written it named functions bound by property
  assignment, but those were only 28% of the non-exact frame endpoints;
  `$constructor` init callbacks were 43% and other callbacks most of the rest.
  With every anonymous function an entity, 342 of 369 runtime edges (92.7%)
  join exactly, against 127 (34.4%) before. The other 27 touch module
  top-level code and can never be exact. (2) and (3) were untouched then.

  (2) is met as of 2026-11-16: `trace-exact.ts` rewrites the corpus so every
  call site and function entry reports itself. Two runs are byte-identical,
  all 488 corpus edges have both ends declared, and each edge carries the
  file, line and column of its call. Because static `calls` facts are unique
  on (file, line, callee name), the site joins a runtime edge to the static
  fact for the same call, and 104 of 469 such edges replace a bodyless or
  aliased static target with the function that ran. (3) is half met: the
  workload's call sites are resolved with the same identity layer, which links
  `ZodType.parse` to `_zodTypeParseProps...parse.fn` and reaches 120 entities
  from it, so "what happens when a user calls `parse`" is answered for the
  traced workload. Its functions are still not entities, so who calls `parse`
  is not, and that half of the verdict stands. The trace covers 7.2% of static
  call sites: it is evidence for what ran, never for what cannot.
- **Field reads stay unmodelled, now on evidence.** This ADR previously
  attributed the 12 remaining flagged imports to missing field-read edges.
  Measured, that was wrong twice over: only 8 of the 12 were field reads, and
  none was caused by the read — the receiver was already emitted as a
  `references` fact and came back unresolved because `getDeclarationNode()`
  returns undefined for an anonymous `export default`. Fixing that resolution
  takes the rate to **1 of 148 (0.7%)** with no field-read edges at all, and the
  survivor is the `out_of_scope` containment gap. It is 1 of 154 (0.6%) now that
  the six `zod/v3` self-imports resolve into the repo rather than to `external:`.

  Field reads were built and measured on a branch: +14% facts and +18% bytes
  (or +2% excluding function-local receivers) for **zero** marginal benefit on
  this metric. 83% of resolved field reads point at a `type-property`, so the
  real value, if any, is field-level impact queries ("who reads
  `ParsePayload.issues`") rather than import hygiene — untested. The deferral
  stands, and the `nonlocal` variant as `references` with `ctx: "field"` is the
  shape to adopt if a lens needs it.
- **Query substrate → ADR-0002.** thesis §7.3 calls Datalog the
  highest-reward decision in the project. This ADR deliberately does not decide
  it: the fact base is defined independently of what queries it. Written
  2026-12-13: [ADR-0002](0002-query-substrate.md) adopts Datalog as the
  *specification* of the lens layer and defers the engine behind measured
  triggers, on the grounds that the six existing queries run in 0.23 s and the
  cost being paid is the correctness of hand-written traversal, not its speed.
- **Cross-language identity.** The `ts:` prefix is a TypeScript scheme.
  decisions.md open tension #2 is untouched.
- **Correctness beyond closure, and it is not marginal.** Closure proves
  endpoints exist, not that edges are usable. Measured with a per-id body test
  (a class, or any declaration with a non-null body, or a variable/property
  initialised with a function): **653 of 5,707 resolved edges (11.4%), or 15.9%
  of the 4,113 in-repo resolved edges, terminate at an entity that cannot
  execute.** A resolved edge is only ever confidence 0.8 or 0.9, so every one of
  them is high-confidence by construction — confidence carries no signal here.

  True magnitude is a range, 653 to 1,048: another 395 edges end at an id
  merging a `function` with a `type-method`, and the facts cannot say whether
  TypeScript bound the call to the signature or the implementation.

  By bucket, because the fixes differ:

  | bucket | edges | what would resolve it |
  |---|---|---|
  | signature (interface or abstract member) | 279 | class-hierarchy resolution over existing `extends`/`implements` facts |
  | value-bound (alias variable or property) | 153 | one-hop alias following |
  | factory-const (`const ZodX = core.$constructor(...)`) | 101 | linking the `$constructor` init arrow to the constant |
  | higher-order (parameter) | 120 | points-to analysis |

  Note the motivating case — `props()` resolving to a parameter — is the
  **smallest** bucket at 2.1% of resolved edges, and only 4 of its 120 edges
  are strictly recoverable from existing facts. A points-to pass is not
  justified. An earlier figure of 18.2% recorded here was an over-count: it
  blacklisted entityTypes rather than testing for a body, so it counted
  function-valued properties such as `"~standard": (self) => ...` as
  non-executable, and counted externals, which may well execute.

  Not adopted as a third invariant: a fail-on-nonzero check would fire
  permanently while the right response per bucket is still undecided. Reported
  as a diagnostic instead (`questions.ts` Q6). No oracle for edge correctness
  exists.

  **Computed on every run since 2026-12-13.** The body test now runs inside
  the extractor, where the AST is, and prints `Edge targets that cannot
  execute`. It reproduces the branch measurement: **652 of 4,154 in-repo
  transfers, 15.7%**, against 653 of 4,113 (15.9%) before. The buckets
  reproduce too — signature 280 against 279, value-bound plus factory-const 254
  against 254, higher-order 118 against 120.

  **652 is the low end of the range above, not a replacement for it.** The
  extractor treats one executable declaration under an id as enough, which
  decides every `function` + `type-method` merge in favour of executable. That
  is precisely the 395 edges this document says the facts cannot settle, so the
  range is now 652 to 1,047 and the implementation reports its floor.

  Quote the in-repo ratio rather than `11.4% of 5,707 resolved edges`. That
  denominator was calls and instantiations only — heritage joined the closure
  metric later, which is why the figure today is 6,414 of 6,553 rather than of
  5,886 — but it counted **1,593 external targets** the numerator excluded. An
  external `.d.ts` declaration has no body by construction, so the test cannot
  tell a real dependency function from a type-only one, and it belongs in
  neither half. Heritage is excluded here too: terminating at an interface is
  what `extends` is *for*.

  Q6 stays the loose bound, because `facts.json` carries no body information
  and a lens over it cannot do better. The two differ in population as well as
  in precision — Q6 counts calls, the extractor counts calls and
  instantiations — so the gap is not a subtraction. Per edge: **644 of Q6's 946
  land on two ids**, both `$constructor` declaration merges in
  `v4/core/core.ts`, and both have a body and run. `$constructor.init` is 395
  of them, declared `function` + `type-method`; `$constructor` is 249, declared
  `function` + `interface`. Two declarations in one file produce 68% of what an
  entityType blacklist gets wrong, which is the argument for keeping the
  precise test where the AST is rather than adding a flag to the fact base.
- **Incrementality.** thesis §4.2 claims it "falls out naturally". There is no
  incremental run, and the fact that any schema change invalidates every cached
  fact base suggests it will not fall out of anything by itself.

## Validation

Until 2026-11-16 the evidence was one corpus, one language, one library — and
a type-heavy one that never moves files. This section said a service codebase
would likely show moves, that Decision 2 was the one most exposed to that, and
that it should be revisited against a corpus that has them rather than
defended.

It has been, against Ghostfolio's NestJS service and its history
(`prototype/report.md`, 2026-11-16):

- **Decision 2 holds, on a smaller margin.** 70 of 2,263 service-touching
  commits rename a file and 1,382 to 3,700 entities move. Body edits still
  outnumber moves 7 to 18 times, against roughly 400 on Zod. The loss is the
  visible kind the decision chose: every moved entity's id vanishes and none is
  reused.
- **Decision 3 was exercised for the first time.** `contentId` re-links 1,124
  of the 1,382 oracle-confirmed moves with no aliasing, and pairs another
  2,246 entities too small for the oracle. The oracle matches on a related
  fingerprint, so this is agreement, not independent proof.
- **Decision 4 is necessary and not sufficient.** The invariants caught three
  defects on first contact with the new corpus. Three more (a barrel form with
  no `reexport` fact, a skipped decorator reference, a mis-resolved directory
  import) violated nothing, because a missing fact has no endpoint to dangle.
  A query with a known right answer found them. The symbol check also raised a
  false alarm on merged standard-library interfaces and was corrected.
- **Decision 6 needed a rule for monorepos.** A root narrower than the
  repository flattened a sibling package into `external:unknown`. The root is
  the repository; the program is what the tsconfig pulls in.

Still untested: any language but TypeScript; and a repository restructured
wholesale, where moves could outnumber edits for a stretch of history.

A corpus with its dependencies installed was tested on 2026-12-11, and it
found two defects that no corpus without them could expose. Static and
instance members of one class shared an id, which was a gap in the scheme
itself and is fixed. An external entity that a bundler emits into several
entry files was counted as several entities, which was a gap in the check and
is fixed. It also settled what the 82.3% call closure on that corpus meant:
1,422 of its 1,464 dead ends, 97.1%, were packages absent from disk, so that
figure measured the corpus's install state rather than any limit of the
extractor. External ids still depend on the install state, as the `importEid`
shortcut records.
