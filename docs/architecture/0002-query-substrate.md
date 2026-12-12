# ADR-0002: The Query Substrate

**Status:** Proposed
**Date:** 2026-12-13
**Supersedes:** None
**Superseded by:** None

## Context

`docs/thesis.md` §7.3 calls adopting Datalog "the right computational substrate
for program analysis" and the highest-reward decision in the project. ADR-0001
deliberately left the slot empty — the fact base is defined independently of
what queries it — and `docs/decisions.md` records the question as needing
debate. This ADR is that debate, written against the queries that now exist
rather than against the thesis.

### What queries actually exist

`prototype/questions.ts` asks six questions of the fact base; `analyze.ts` and
`analyze2.ts` compute the aggregates. That is roughly 940 lines of TypeScript
over 50,623 facts. Characterised by what each one needs:

| | question | needs |
|---|---|---|
| Q1 | blast radius of a signature change | transitive closure over `calls` ∪ `instantiates`; group-by module |
| Q2 | load-bearing modules | fan-in count; set difference (a barrel that declares nothing of its own) |
| Q3 | what implements this interface | transitive closure over `extends` ∪ `implements` |
| Q4 | dead-weight imports | three-way union of evidence, **transitive closure over `reexport`, and negation over the result** |
| Q5 | what runs on `.parse()` | existence join across two fact bases (static and runtime) |
| Q6 | edges that look trustworthy and lead nowhere | one join, `calls` against `declaration` |

Two things in that table decide this ADR.

**Q4 needs recursion and negation together.** "No call, instantiation or
reference evidence lands in any module reachable through this barrel" is a
negation over a transitive closure — stratified negation, the construct
hand-written traversal code gets subtly wrong. Its history in this project is
exactly that: the heuristic flagged 100% of its input (345 of 345), then 113 of
240, and the 113 decomposed into four separate artifacts, none of which was the
thing it claimed to measure.

**Q6 is a limit no substrate removes.** The precise body test needs the AST;
`facts.json` records no body information, so no query language over it can
answer the question, and as of 2026-12-13 the extractor computes the figure
itself. A query substrate does not subsume the schema: anything a lens cannot
derive has to be materialised at extraction time. That is a constraint on this
decision, not an argument for or against it.

### What the measurements say about pressure

| | measured |
|---|---|
| facts, Zod corpus | 50,623 (13.7 MB JSON) |
| `JSON.parse` of the whole fact base | 34 ms |
| all six questions, end to end | 0.23 s |
| resident heap | 49 MB |
| facts per source file | 384 |

There is **no performance pressure at this corpus size**, and an ADR that
claimed otherwise would be inventing a problem. At 384 facts per source file, a
10,000-file repository is about 3.8 M facts and on the order of a gigabyte of
JSON, which is where parse-everything-into-maps stops being viable. That is the
threshold, and it is not today.

The cost that *is* being paid today is correctness of the query code, not its
speed. `questions.ts` builds three reverse indexes and two memoised closures by
hand, with this comment above them:

> the published analysis scripts were quadratic and one of them stopped
> terminating as the fact base grew

Index selection and termination are precisely what a Datalog engine provides by
construction, and this project has already paid for not having one.

## Decision

**Adopt Datalog as the specification of the lens layer. Do not adopt a Datalog
engine yet.**

Concretely:

1. Every lens query is written as Datalog rules in its own documentation, and
   the TypeScript that executes it is treated as an implementation of those
   rules. The rules are the contract; the code is one evaluator.
2. The existing TypeScript evaluator stays. It is 0.23 s and 49 MB on the
   corpus the project measures against.
3. An engine is adopted when one of the triggers below fires, and not before.

The two rules that carry the argument, written out so the claim "these are
expressible" is checkable rather than asserted:

```prolog
% Q1: transitive callers.
reaches(X, Y) :- calls(X, Y).
reaches(X, Y) :- instantiates(X, Y).
reaches(X, Z) :- reaches(X, Y), reaches(Y, Z).
blast_radius(Seed, Caller) :- reaches(Caller, Seed).

% Q4: an import with no evidence behind the barrel it was written against.
% The reflexive case is every module, not only barrels: a module is behind
% itself, so a non-barrel import is satisfied by evidence in the module it
% names. Restricting it to `reexport(B, _)` derives nothing for a leaf module
% and flags almost every value import — which is the version of this heuristic
% that reported 345 of 345.
behind(M, M)  :- module(M).
behind(B, S2) :- reexport(B, S1), behind(S1, S2).
evidence(File, Mod) :- calls(C, T),        in_module(C, File), in_module(T, Mod).
evidence(File, Mod) :- instantiates(C, T), in_module(C, File), in_module(T, Mod).
evidence(File, Mod) :- references(C, T),   in_module(C, File), in_module(T, Mod).
dead_import(File, B) :- import(File, B), value_import(File, B),
                        not some_evidence(File, B).
some_evidence(File, B) :- behind(B, M), evidence(File, M).
```

Both rules omit filters the implementation carries and this ADR is not arguing
about: the external and type-only import exclusions, and the barrel's own
pass-through pair. They are conjuncts, not a change of shape.

`dead_import` depends on `not some_evidence`, which depends on the recursive
`behind`. The negation is stratified — `some_evidence` is fully derived before
`dead_import` is evaluated — which is the property the hand-written version has
to maintain by inspection and an engine maintains by its evaluation order.

### Triggers for adopting an engine

Any one of these, measured and recorded:

- A fact base over ~2 M facts, or a corpus where `JSON.parse` of it exceeds a
  second. (Zod: 50,623 and 34 ms. Ghostfolio with dependencies installed:
  114,058.)
- A lens whose rules are mutually recursive across more than two relations,
  where hand-written evaluation order stops being reviewable.
- A second consumer of the fact base — an editor integration, a second
  language's extractor — that would otherwise reimplement the traversals.
- Incremental re-extraction becoming real work. ADR-0001 records that no
  incremental run exists and that any schema change invalidates every cached
  fact base, so this is not close.

## Alternatives Considered

| Alternative | Pros | Cons | Why rejected |
|---|---|---|---|
| **Soufflé now** | Mature, compiles to parallel C++, the standard choice in program analysis; stratified negation by construction | Batch only, no incrementality; a C++ toolchain in the build; facts must be exported to TSV and results read back, so the 34 ms parse becomes two serialisation hops | No performance problem to solve, and it would add a compile step to a prototype whose whole value is being cheap to re-run |
| **DDlog now** | Incremental by construction, which is the property thesis §4.2 claims falls out naturally | The code lives under the `vmware-archive` organisation, and the project's own statement is that it is in maintenance mode while its authors work on a successor. A third-party index put its last push at July 2023; the GitHub archive flag was not confirmed directly, so treat the date as indicative | Building the substrate on an engine whose own authors have moved on is a worse position than hand-written TypeScript |
| **An embedded JS Datalog** (`datascript`-style, or a few hundred lines of semi-naive evaluation) | No new toolchain; keeps the fact base in process; gives stratification and termination | Another engine to own and debug; nothing in the measurements needs it yet | Deferred, and it is the most likely answer when a trigger fires — the rules above are the specification it would evaluate |
| **SQL over SQLite** | Ubiquitous, indexed, incremental enough for append; recursive CTEs exist | Recursive CTEs are awkward for mutual recursion and worse for negation over a closure; the schema is relational already, so this is a storage choice masquerading as a query choice | Not rejected as storage. Rejected as the *query model*: it answers Q1 and Q3 well and Q4 badly |
| **Keep hand-written TypeScript with no specification** | Zero work | The Q4 history is what this produces: four successive heuristics, each attributing its residue to something real about static analysis, none of them correct | Rejected. This is the status quo and it is the thing that failed |

## Consequences

**Easier.** Each lens gets a reviewable contract, and a wrong answer becomes a
question about the rules rather than about 200 lines of traversal. Adopting an
engine later becomes a port with a test oracle — the TypeScript evaluator's
output — rather than a rewrite against prose.

**Harder.** Every lens now carries two artefacts, the rules and the evaluator,
and they can drift. The mitigation is that the rules live next to the code that
implements them, not in this ADR; this ADR holds only the two that justify the
decision.

**New constraint.** A lens that cannot be expressed as rules over the fact base
is evidence about the *schema*, not about the query layer, and belongs in an
ADR-0001 revision. Q6 is the first instance.

**Blocks nothing.** The fact base and the extractor are unchanged by this
decision, which is what ADR-0001 meant by defining the facts independently of
what queries them.

**Open.** Which engine, if a trigger fires. The table above ranks an embedded
evaluator first on the evidence available in December 2026, and that ranking
should be re-made against the engines that exist at the time rather than
inherited from this document.
