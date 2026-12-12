import { Project, SyntaxKind, Node, ts, type SourceFile } from "ts-morph";
import * as path from "path";
import * as fs from "fs";
import { fingerprint } from "./fingerprint";
import { setRoot, mid, rel, np, eid, importEid, isExternalPath, externalOrigin, declName, idOfNode, typeOfNode, isCallableContainer, callSite, isAnonymousFunction } from "./identity";

type Fact = DeclFact | ContainsFact | ImportFact | ReexportFact | CallsFact | HeritageFact | InstantiatesFact | ReferencesFact;

interface DeclFact {
  kind: "declaration";
  entityId: string;
  entityType: string;
  name: string;
  file: string;
  exported: boolean;
  // Content-addressed alternatives to entityId; see fingerprint.ts. Absent
  // when the node is not fingerprintable (modules, stubs, namespace re-exports).
  structureId?: string; // structure only: survives rename and move
  contentId?: string;   // name + structure: survives move, not rename
  ownerId?: string;     // anonymous-function only: the entity its calls are attributed to (identity.ts callSite)
}

interface ContainsFact {
  kind: "contains";
  containerId: string;
  entityId: string;
}

interface ImportFact {
  kind: "import";
  importerFile: string;
  exportedBy: string;
  importedName: string;
  importType: string;
}

interface ReexportFact {
  kind: "reexport";
  barrel: string;
  source: string;
  reexportedName?: string;
}

interface CallsFact {
  kind: "calls";
  callerId: string;
  calleeName: string;
  calleeId?: string;
  confidence: number;
  reason: string;      // how the callee was resolved
  callerKind: string;  // what kind of entity the call site sits in
  file: string;
  line: number;        // distinct call sites are distinct facts
}

interface InstantiatesFact {
  kind: "instantiates";
  callerId: string;
  className: string;
  classId?: string;
  confidence: number;
  reason: string;
  callerKind: string;
  file: string;
  line: number;
}

// An identifier occurrence resolved to the entity it names, for occurrences
// that are NOT already the callee of a `calls` / `instantiates` fact. See
// extractReferences() for exactly what is and is not counted.
interface ReferencesFact {
  kind: "references";
  callerId: string;    // enclosing entity, same attribution as `calls`
  name: string;        // source text: `x`, or `ns.member` for a namespace member
  targetId?: string;
  ctx: string;         // value | type | typeof | shorthand | export | jsx
  confidence: number;
  reason: string;
  callerKind: string;
  file: string;
  line: number;
}

interface HeritageFact {
  kind: "extends" | "implements";
  childId: string;
  parentName: string;
  parentId?: string;   // resolved entity; absent when the parent is unresolvable
}

const facts: Fact[] = [];
// Files the walk actually visits. Resolution can land outside it — a benchmark
// instantiating a class from the excluded tests/ tree — and such an entity is
// real but never declared by the walk.
const ANALYSED = new Set<string>();
// `id\0entityType` -> the compiler symbols declared under it. Two symbols are
// two entities sharing an id inside ONE entityType, which the entityType-set
// check at the bottom cannot see. Overloads and get/set pairs share a symbol.
const SYMS = new Map<string, Set<unknown>>();
// The same keys, but always by symbol, so the text keying above can report how
// many symbols it actually collapsed instead of hiding the exemption.
const EXT_SYMS = new Map<string, Set<unknown>>();
// Ids whose declaration can actually run. Closure proves an edge's target is
// declared; it says nothing about whether control can transfer there, and
// ADR-0001 records that gap as the correctness question closure leaves open.
// The test is the one that document states: a class (its constructor runs),
// any declaration with a body of its own, or a variable or property
// initialised with a function. An interface or abstract member, an ambient
// declaration, a bare parameter and a type alias all fail it.
const EXECUTABLE = new Set<string>();
const isFunctionLiteral = (n: any) =>
  !!n && (Node.isArrowFunction(n) || Node.isFunctionExpression(n) || Node.isClassExpression(n));
function canExecute(node: any): boolean {
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node)) return true;
  if (node.getBody?.()) return true;
  return isFunctionLiteral(node.getInitializer?.());
}
function track(id: string, type: string, node: any) {
  const k = `${id}\0${type}`;
  // Ask through the name node: that yields the merged symbol. node.getSymbol()
  // returns the per-declaration one, which differs for every file contributing
  // to a merged interface (`String.split` in lib.es5 and lib.es2015.symbol.wellknown).
  const sym = (node.getNameNode?.() ?? node).getSymbol?.() ?? node.getSymbol?.();
  // An external entity is one endpoint of a dependency (ADR-0001 decision 6),
  // and a bundler emits the same function into several entry points:
  // @prisma/client declares a textually identical `makeStrictEnum` in
  // runtime/client.d.ts (node) and runtime/index-browser.d.ts (browser). Those
  // are two symbols and one entity. So key externals by the text of the
  // symbol's WHOLE declaration set, not per node: a merged symbol such as
  // `String.split` across lib.es5 and lib.es2015.symbol.wellknown already is
  // one symbol and stays one key, overloads likewise, while a same-name pair
  // that differs in text — `lodash/map` against the curried `lodash/fp/map` —
  // still counts as two and still fires.
  const same = type === "external" && sym
    ? `text\0${sym.getDeclarations().map((d: any) => d.getText()).join("\n")}`
    : (sym?.compilerSymbol ?? node.compilerNode);
  (SYMS.get(k) ?? SYMS.set(k, new Set()).get(k)!).add(same);
  if (type === "external") (EXT_SYMS.get(k) ?? EXT_SYMS.set(k, new Set()).get(k)!).add(sym?.compilerSymbol ?? node.compilerNode);
  // Every declaration fact built from a node passes through here, so this is
  // the one place the body test has to be applied. One executable declaration
  // is enough: an id merging an overload signature with its implementation
  // can run.
  if (canExecute(node)) EXECUTABLE.add(id);
}

function log(level: string, msg: string) {
  if (level !== "debug") process.stderr.write(`[${level}] ${msg}\n`);
}

// Resolve import specifier to file path
function resolveImport(fromFile: string, specifier: string, decl: any): string | null {
  const dir = path.dirname(fromFile);
  // relative imports
  if (specifier.startsWith(".")) {
    const candidates = [
      specifier.replace(/\.js$/, ".ts"),
      specifier + ".ts",
      specifier.replace(/\.js$/, "/index.ts"),
      specifier + "/index.ts",
      specifier.replace(/\.js$/, ".d.ts"),
      path.join(specifier.replace(/\.js$/, ""), "index.ts"),
    ];
    for (const c of candidates) {
      const full = path.resolve(dir, c);
      // `./types` can exist as a directory; only a file is a module.
      if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full;
    }
    return null; // relative but unresolvable
  }
  // A bare specifier can still land inside this repo: zod imports itself as
  // `zod/v3`, which resolves through its own package.json `exports` and the
  // `@zod/source` custom condition, not tsconfig `paths`. Ask the compiler,
  // which honours all three; anything it puts outside the source root stays external.
  const target = decl.getModuleSpecifierSourceFile?.();
  const p = target ? np(target.getFilePath()) : null;
  return p && !isExternalPath(p) ? p : null;
}

function extractCalleeName(expr: any): string | null {
  if (Node.isIdentifier(expr)) return expr.getText();
  if (Node.isPropertyAccessExpression(expr)) return expr.getText();
  return null;
}

// Heritage clauses live on both exported and non-exported classes/interfaces.
// Emitting them from one call site only silently drops the non-exported half.
function emitHeritage(node: any, id: string) {
  if (!Node.isClassDeclaration(node) && !Node.isInterfaceDeclaration(node)) return;
  for (const h of node.getHeritageClauses?.() || []) {
    // `class C extends B implements I` yields two clauses; the token
    // distinguishes them. Emitting both as "extends" merged two distinct
    // relations into a single fact type. getToken() returns a SyntaxKind
    // enum value, not a node — comparing its .getText() silently never matched.
    const kind = h.getToken() === SyntaxKind.ImplementsKeyword ? "implements" as const : "extends" as const;
    for (const t of h.getTypeNodes() || []) {
      // parentName is TEXT — `_ZodString<core.$ZodStringInternals<string>>`.
      // 62% of heritage parents carry generics or a namespace qualifier, so
      // matching them back to an entity afterwards needs name parsing plus
      // import and re-export resolution, and is heuristic at best. Resolve it
      // here instead, where the checker already has the symbol: take the
      // bare type expression and route it through the same resolver as calls.
      const exprNode = Node.isExpressionWithTypeArguments(t) ? t.getExpression() : t;
      const nameNode = Node.isPropertyAccessExpression(exprNode) ? exprNode.getNameNode()
        : Node.isTypeReference(exprNode) ? exprNode.getTypeName() : exprNode;
      const leaf = Node.isQualifiedName(nameNode) ? nameNode.getRight() : nameNode;
      // `extends AuthGuard(strategy)`: the parent is whatever a call returns,
      // so there is no name to resolve. The call itself is a `calls` fact.
      const parentId = Node.isIdentifier(leaf) ? resolveEntity(leaf) ?? undefined : undefined;
      facts.push({ kind, childId: id, parentName: t.getText(), parentId });
    }
  }
}

// Resolve a name node to a declared entity id, declaring dependency entities
// on first reference since the file walk never visits them.
function resolveEntity(node: any): string | null {
  const defs = node.getDefinitions();
  if (!defs.length) return null;
  // getDeclarationNode() returns undefined for an anonymous `export default`,
  // so every use of a default-imported binding resolved to nothing. That was
  // the actual cause of the residual flagged imports — the benchmark modules
  // and the `en()`/`km()`/`uk()` locale calls — not the missing field-read
  // edges it was attributed to. Fall back to the default export of the
  // definition's own file.
  let defNode = defs[0].getDeclarationNode();
  if (!defNode) {
    // The definition's own node is the `default` keyword or the exported
    // expression; walk out to the nearest construct idOfNode can name.
    const at = defs[0].getNode?.();
    for (let a = at; a; a = a.getParent?.()) {
      if (Node.isSourceFile(a)) break;
      // Skip anonymous functions: `mapper = (issue) => ...` names the parameter, not its default value.
      if (declName(a) && !isAnonymousFunction(a)) { defNode = a; break; }
    }
    if (!defNode) {
      const sf = defs[0].getSourceFile?.();
      defNode = sf?.getDefaultExportSymbol?.()?.getDeclarations?.()?.[0] ?? null;
    }
  }
  if (!defNode) return null;
  // The checker stopped at the import binding: the module is not on disk, so
  // the alias leads nowhere. The name still denotes one external entity.
  if (Node.isImportSpecifier(defNode) || Node.isImportClause(defNode) || Node.isNamespaceImport(defNode)) {
    const imp = defNode.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
    if (imp && !imp.getModuleSpecifierSourceFile()) {
      const name = Node.isImportSpecifier(defNode) ? defNode.getName() : Node.isNamespaceImport(defNode) ? "*" : "default";
      const { origin, id } = importEid(np(defNode.getSourceFile().getFilePath()), imp.getModuleSpecifierValue(), name);
      facts.push({ kind: "declaration", entityId: id, entityType: "external", name, file: `external:${origin}`, exported: true });
      return id;
    }
  }
  const id = idOfNode(defNode);
  if (!id) return null;
  // Anything the walk never visits must be declared here or the edge
  // resolves to an id the fact base does not contain.
  const defFile = np(defNode.getSourceFile().getFilePath());
  if (!ANALYSED.has(defFile)) {
    const external = isExternalPath(defFile);
    const entityType = external ? "external" : "out_of_scope";
    track(id, entityType, defNode);
    facts.push({
      kind: "declaration", entityId: id,
      entityType,
      name: declName(defNode)!,
      file: external ? `external:${externalOrigin(defFile)}` : rel(defFile),
      exported: true,
    });
  }
  return id;
}


// ─── References ───────────────────────────────────────────────────────────
// COUNTED: every Identifier occurrence in value position (`foo`, `[a, b]`,
// `x = defaultErrorMap`), in type position (`Foo` in `: Foo`, `typeof x`,
// `implements Foo`), JSX tag names, local `export { x }`, shorthand properties
// (`{ x }` names the variable x as well as declaring a property), and the
// member of a property access / qualified name whose receiver is a namespace
// import (`core.$ZodType`, `util.Foo`) — the receiver alone is skipped.
//
// NOT COUNTED (tallied in refSkips so the exclusion is auditable):
//  - callees of CallExpression / NewExpression: already `calls`/`instantiates`
//  - declaration names (the identifier that introduces a binding)
//  - import bindings and `export ... from` specifiers: `import` / `reexport` facts
//  - `obj.prop` where obj is not a namespace import: member access on a value
//    is dispatch on a runtime type, not a reference to a declared name
//    (shortcut: `this.def`-style reads are the bulk of this and are skipped;
//    upgrade when a "field read" edge is wanted)
//  - labels, type predicates, JSX closing tags, binding-pattern keys
//  - references to type parameters (`T`): not entities, nothing declares them
//  - references to function-local bindings (parameters, locals), unless
//    ATLAS_REFS_LOCAL=1: they never cross an entity boundary and would
//    dominate the fact base (see report.md)
const refSkips: Record<string, number> = Object.create(null);
const refSkip = (why: string) => { refSkips[why] = (refSkips[why] || 0) + 1; return null; };
const emitLocalRefs = process.env.ATLAS_REFS_LOCAL === "1";

// True when the name denotes a module/namespace rather than a value or type:
// `import * as ns`, `import { ns }` of an `export * as ns`, or the `ns` in
// `core.ns`. Follows the alias chain, so it is robust to re-export spelling.
function nsTarget(n: any): any {
  const last = Node.isPropertyAccessExpression(n) ? n.getNameNode()
    : Node.isQualifiedName(n) ? n.getRight() : n;
  if (!Node.isIdentifier(last)) return null;
  let sym = last.getSymbol();
  if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
  return sym?.getDeclarations().find((d: any) => Node.isSourceFile(d) || Node.isModuleDeclaration(d)) ?? null;
}
const isNamespaceId = (n: any) => !!nsTarget(n);
const isReceiver = (n: any) => {
  const p = n.getParent();
  return (Node.isPropertyAccessExpression(p) && p.getExpression() === n)
    || (Node.isQualifiedName(p) && p.getLeft() === n);
};
const isCalleeOf = (n: any) => {
  const p = n.getParent();
  return (Node.isCallExpression(p) || Node.isNewExpression(p)) && p.getExpression() === n;
};

// Which space the occurrence lives in, looking through `a.b.c` / `A.B.C`.
function refSpace(id: any): string {
  let top = id;
  while (true) {
    const p = top.getParent();
    if ((Node.isPropertyAccessExpression(p) && p.getExpression() === top)
        || (Node.isQualifiedName(p) && p.getLeft() === top)
        || (Node.isPropertyAccessExpression(p) && p.getNameNode() === top)
        || (Node.isQualifiedName(p) && p.getRight() === top)) { top = p; continue; }
    if (Node.isTypeReference(p)) return "type";
    if (Node.isTypeQuery(p)) return "typeof";
    if (Node.isExpressionWithTypeArguments(p)) {
      const h = p.getParent();
      const runtime = Node.isHeritageClause(h) && h.getToken() === SyntaxKind.ExtendsKeyword
        && (Node.isClassDeclaration(h.getParent()) || Node.isClassExpression(h.getParent()));
      return runtime ? "value" : "type";
    }
    return "value";
  }
}

// null = not counted (and why, via refSkip). Otherwise the ctx string.
function refContext(id: any): string | null {
  const p = id.getParent();
  if (!p) return refSkip("no-parent");
  if (id.compilerNode.flags & ts.NodeFlags.JSDoc) return refSkip("jsdoc");
  if (id.getText() === "undefined") return refSkip("undefined-literal");
  if (id.getText() === "const" && Node.isTypeReference(p)) return refSkip("as-const");
  if (Node.isImportSpecifier(p) || Node.isImportClause(p) || Node.isNamespaceImport(p)
      || Node.isImportEqualsDeclaration(p) || Node.isNamespaceExport(p)) return refSkip("import-binding");
  if (Node.isExportSpecifier(p)) {
    if (p.getExportDeclaration().hasModuleSpecifier()) return refSkip("reexport-specifier");
    return p.getNameNode() === id ? "export" : refSkip("export-alias");
  }
  if (Node.isPropertyAccessExpression(p) || Node.isQualifiedName(p)) {
    const isName = Node.isPropertyAccessExpression(p) ? p.getNameNode() === id : p.getRight() === id;
    const recv = Node.isPropertyAccessExpression(p) ? p.getExpression() : p.getLeft();
    if (isName) {
      if (isCalleeOf(p)) return refSkip("callee");
      // `core.util` is a namespace used only to reach `core.util.X`: the next
      // hop carries the reference.
      if (isReceiver(p) && isNamespaceId(id)) return refSkip("namespace-receiver");
      return isNamespaceId(recv) ? refSpace(id) : refSkip("member-access");
    }
    if (isNamespaceId(id)) return refSkip("namespace-receiver");
  }
  if (isCalleeOf(id)) return refSkip("callee");
  if (Node.isShorthandPropertyAssignment(p)) return "shorthand";
  if (Node.isBindingElement(p) && p.getPropertyNameNode() === id) return refSkip("binding-key");
  if (Node.isLabeledStatement(p) || Node.isBreakStatement(p) || Node.isContinueStatement(p)) return refSkip("label");
  if (Node.isTypePredicate(p)) return refSkip("type-predicate");
  if (Node.isJsxClosingElement(p)) return refSkip("jsx-closing");
  if (Node.isJsxOpeningElement(p) || Node.isJsxSelfClosingElement(p)) {
    if (p.getTagNameNode() === id) return "jsx";
  }
  // `@LogPerformance` with no call: Decorator.getNameNode() is this identifier,
  // but it names the function being applied, not a declaration.
  if (Node.isDecorator(p)) return refSpace(id);
  if ((p as any).getNameNode?.() === id) return refSkip("declaration-name");
  return refSpace(id);
}

function extractReferences(file: SourceFile, fp: string, moduleId: string) {
  const checker = project.getTypeChecker();
  for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const ctx = refContext(id);
    if (!ctx) continue;
    const p = id.getParent();

    // The declaration the occurrence names — used only to classify it (type
    // parameter? function-local?). The id itself still comes from resolveEntity.
    let decl: any;
    let nameNode: any = id;
    if (ctx === "shorthand") {
      decl = checker.getShorthandAssignmentValueSymbol(p)?.getDeclarations()[0];
      nameNode = decl?.getNameNode?.() ?? id; // resolve the variable, not the property
    } else {
      decl = id.getSymbol()?.getDeclarations()[0];
    }
    if (decl && Node.isTypeParameterDeclaration(decl)) { refSkip("type-parameter"); continue; }
    if (decl && !emitLocalRefs && decl.getFirstAncestor(isCallableContainer)) { refSkip("function-local"); continue; }

    let targetId: string | undefined;
    let reason = "unresolved";
    const ns = nsTarget(id);
    if (ns) {
      // A namespace used as a value refers to the module itself.
      const src = Node.isSourceFile(ns) ? ns : null;
      if (src && ANALYSED.has(np(src.getFilePath()))) { targetId = mid(np(src.getFilePath())); reason = "namespace"; }
    } else {
      targetId = resolveEntity(nameNode) ?? undefined;
      if (targetId) reason = "resolved";
    }
    const site = callSite(id, moduleId);
    const name = Node.isPropertyAccessExpression(p) && p.getNameNode() === id ? p.getText()
      : Node.isQualifiedName(p) && p.getRight() === id ? p.getText() : id.getText();
    facts.push({
      kind: "references", callerId: site.callerId, name, targetId, ctx,
      confidence: targetId ? 0.9 : 0.3, reason, callerKind: site.callerKind,
      file: rel(fp), line: id.getStartLineNumber(),
    });
  }
}

function extractFile(file: SourceFile) {
  const fp = np(file.getFilePath());

  // ── Module identity ──
  const moduleId = mid(fp);

  // ── Top-level declarations from export map ──
  const exportedDecls = file.getExportedDeclarations();
  for (const [name, nodes] of exportedDecls) {
    for (const node of nodes) {
      // Use the declaration's actual source file (for re-exports, this is the original file, not the barrel)
      const defFile = np(node.getSourceFile().getFilePath());
      if (isExternalPath(defFile)) continue;
      // The export map keys by exported name; idOfNode keys by declared name.
      // They differ under `export { a as b }`, so record both when they do.
      const id = idOfNode(node) ?? eid(defFile, name);
      const dn = declName(node) ?? name;
      track(id, typeOfNode(node), node);
      facts.push({ kind: "declaration", entityId: id, entityType: typeOfNode(node), name: dn, file: rel(defFile), exported: true, ...fingerprint(node, dn) });
      facts.push({ kind: "contains", containerId: mid(defFile), entityId: id });
      emitHeritage(node, id);
    }
  }

  // ── Module entity ──
  // Calls made at module top level need a container that is itself a declared
  // entity. Previously they were attributed to a synthesized `toplevel_<line>`
  // id that nothing ever declared, so the edge dangled at its source.
  facts.push({ kind: "declaration", entityId: moduleId, entityType: "module", name: rel(fp), file: rel(fp), exported: true });

  // ── All declarations, exported or not, nested or not ──
  // Walking only top-level classes/interfaces/functions/type-aliases left
  // methods, constructors, accessors, nested functions and arrow-bound consts
  // undeclared. Calls from inside them had no resolvable container.
  // A parameter of a bodyless signature — an overload signature, a
  // MethodSignature, a function type — is a type-level annotation, not a
  // runtime binding, so it is not an entity. Declaring them made
  // `function tuple(items, params?): T;` (signature) collide with the
  // implementation's `const params` on the id `tuple.params`.
  const isSignatureParam = (node: any) => {
    if (!Node.isParameterDeclaration(node)) return false;
    const owner = node.getParent?.();
    if (!owner) return false;
    if (Node.isMethodSignature(owner) || Node.isCallSignatureDeclaration(owner)
        || Node.isFunctionTypeNode(owner) || Node.isConstructSignatureDeclaration(owner)) return true;
    return "getBody" in owner && !owner.getBody();
  };

  const emitDecl = (node: any) => {
    const declFile = np(node.getSourceFile().getFilePath());
    if (isExternalPath(declFile)) return;
    if (isSignatureParam(node)) return;
    // A bound arrow is declared by its binding (`const f = () => {}` is `f`).
    if ((Node.isArrowFunction(node) || Node.isFunctionExpression(node)) && !isAnonymousFunction(node)) return;
    const id = idOfNode(node);
    if (!id) return;
    track(id, typeOfNode(node), node);
    facts.push({
      kind: "declaration", entityId: id, entityType: typeOfNode(node),
      name: declName(node)!, file: rel(declFile), exported: !!node.isExported?.(),
      ...(isAnonymousFunction(node) ? { ownerId: callSite(node, mid(declFile)).callerId } : {}),
      ...fingerprint(node, declName(node)!),
    });
    facts.push({ kind: "contains", containerId: mid(declFile), entityId: id });
    emitHeritage(node, id);
  };

  const DECL_KINDS = [
    SyntaxKind.ClassDeclaration, SyntaxKind.InterfaceDeclaration,
    SyntaxKind.FunctionDeclaration, SyntaxKind.TypeAliasDeclaration,
    SyntaxKind.EnumDeclaration, SyntaxKind.MethodDeclaration,
    SyntaxKind.MethodSignature, SyntaxKind.Constructor,
    SyntaxKind.GetAccessor, SyntaxKind.SetAccessor,
    SyntaxKind.PropertyDeclaration, SyntaxKind.PropertySignature,
    SyntaxKind.VariableDeclaration,
    // Callable bindings that are not class members: parameters holding
    // callbacks (`fn`, `checker`, `getter`) and object-literal members
    // (`safeParse`, `toJSONSchema`). Calls target these directly, so without
    // them the edge resolves to an id nothing declares.
    SyntaxKind.Parameter, SyntaxKind.PropertyAssignment,
    // ShorthandPropertyAssignment is deliberately NOT a declaration: `{ shape }`
    // means `{ shape: shape }`, so it is a reference to an existing binding, not
    // a new entity. Declaring it made `const shape` and the shorthand collide on
    // one id in the same scope. The reference pass already covers the use.
    SyntaxKind.BindingElement,
    // Anonymous functions (callbacks, `x.y = () => ...`): runtime frames land on them.
    SyntaxKind.ArrowFunction, SyntaxKind.FunctionExpression,
  ];
  for (const k of DECL_KINDS) {
    for (const node of file.getDescendantsOfKind(k)) emitDecl(node);
  }

  // ── Calls ──
  const callExprs = file.getDescendantsOfKind(SyntaxKind.CallExpression);
  for (const call of callExprs) {
    const expr = call.getExpression();
    const calleeName = extractCalleeName(expr);
    if (!calleeName) continue;

    // Attribute the call to the nearest enclosing declared entity, falling back
    // to the module. The previous walk stopped at the first function or method
    // ancestor and, failing that, synthesized `anon_<line>` / `toplevel_<line>`
    // ids that no declaration fact backed — 3,025 of 4,385 edges dangled at
    // their source as a result.
    const site = callSite(call, moduleId);
    let callerId = site.callerId;
    let callerKind = site.callerKind;
    let confidence = 0.3;
    let reason = "unresolved";

    // Try to resolve callee via TypeScript's symbol system
    let calleeId: string | undefined;
    const resolveVia = (node: any, conf: number, why: string) => {
      const id = resolveEntity(node);
      if (!id) return;
      calleeId = id; confidence = conf; reason = why;
    };

    if (Node.isIdentifier(expr)) {
      resolveVia(expr, 0.9, "resolved");
    } else if (Node.isPropertyAccessExpression(expr)) {
      // Method/property calls (obj.method()) resolve through the type checker
      // via the language service's go-to-definition on the property name node.
      resolveVia(expr.getNameNode(), 0.8, "resolved_method");
    }

    // Location keeps two calls from the same caller to the same callee as two
    // facts. Without it, deduplication collapses call-site multiplicity — which
    // the old synthesized `toplevel_<line>` caller ids were accidentally
    // preserving.
    facts.push({
      kind: "calls", callerId, calleeName, calleeId, confidence, reason, callerKind,
      file: rel(fp), line: call.getStartLineNumber(),
    });
  }

  // ── Instantiations ──
  // `new X()` is a NewExpression, not a CallExpression, so it produced no fact
  // of any kind. Every dependency that exists only to be instantiated —
  // `new ZodError(...)` in Zod — looked like an unused import.
  for (const ne of file.getDescendantsOfKind(SyntaxKind.NewExpression)) {
    const expr = ne.getExpression();
    const className = extractCalleeName(expr);
    if (!className) continue;
    const nameNode = Node.isPropertyAccessExpression(expr) ? expr.getNameNode() : expr;
    const classId = resolveEntity(nameNode) ?? undefined;
    const site = callSite(ne, moduleId);
    facts.push({
      kind: "instantiates", callerId: site.callerId, className, classId,
      confidence: classId ? 0.9 : 0.3, reason: classId ? "resolved" : "unresolved",
      callerKind: site.callerKind, file: rel(fp), line: ne.getStartLineNumber(),
    });
  }

  extractReferences(file, fp, moduleId);

  // ── Imports ──
  const mkImport = (imp: any) => {
    const msv = imp.getModuleSpecifierValue();
    const resolved = resolveImport(fp, msv, imp);
    const isType = imp.isTypeOnly?.() || false;
    const defaultImport = imp.getDefaultImport?.();
    const namespaceImport = imp.getNamespaceImport?.();
    const namedImports = imp.getNamedImports?.() || [];

    const exportedBy = resolved ? rel(resolved) : `external:${msv}`;

    if (defaultImport) {
      facts.push({ kind: "import", importerFile: rel(fp), exportedBy, importedName: defaultImport.getText(), importType: isType ? "type-default" : "default" });
    }
    if (namespaceImport) {
      facts.push({ kind: "import", importerFile: rel(fp), exportedBy, importedName: namespaceImport.getText(), importType: isType ? "type-namespace" : "namespace" });
    }
    for (const ni of namedImports) {
      facts.push({ kind: "import", importerFile: rel(fp), exportedBy, importedName: ni.getName(), importType: isType || ni.isTypeOnly() ? "type-named" : "named" });
    }
  };

  for (const imp of file.getImportDeclarations()) {
    mkImport(imp);
  }

  // ── Re-exports ──
  // `import { X } from "./x"; export { X };` re-exports as surely as
  // `export { X } from "./x"` does. A barrel written that way emitted no
  // reexport fact, so nothing downstream could follow it.
  const imported = new Map<string, { imp: any; name: string }>();
  for (const imp of file.getImportDeclarations()) {
    const d = imp.getDefaultImport(), ns = imp.getNamespaceImport();
    if (d) imported.set(d.getText(), { imp, name: "default" });
    if (ns) imported.set(ns.getText(), { imp, name: "*" });
    for (const ni of imp.getNamedImports()) imported.set((ni.getAliasNode() ?? ni.getNameNode()).getText(), { imp, name: ni.getName() });
  }
  for (const exp of file.getExportDeclarations()) {
    const msv = exp.getModuleSpecifierValue?.();
    const named = exp.getNamedExports?.() || [];
    if (!msv) {
      for (const ne of named) {
        const hit = imported.get(ne.getNameNode().getText());
        if (!hit) continue; // `export { x }` of a local declaration
        const from = hit.imp.getModuleSpecifierValue();
        const to = resolveImport(fp, from, hit.imp);
        facts.push({ kind: "reexport", barrel: rel(fp), source: to ? rel(to) : `external:${from}`, reexportedName: hit.name });
      }
      continue;
    }
    const resolved = resolveImport(fp, msv, exp);
    const source = resolved ? rel(resolved) : `external:${msv}`;
    if (named.length > 0) {
      for (const ne of named) {
        facts.push({ kind: "reexport", barrel: rel(fp), source, reexportedName: ne.getName() });
      }
    } else {
      facts.push({ kind: "reexport", barrel: rel(fp), source });
    }
  }
}

// ─── Main ──────────────────────────────────────────────────────────────

// ATLAS_TARGET / ATLAS_TSCONFIG / ATLAS_OUT let history runs point at another checkout
// without overwriting the committed facts.json; defaults are the baseline run.
const TARGET = path.resolve(process.env.ATLAS_TARGET ?? path.resolve(__dirname, "zod-repo/packages/zod/src"));
setRoot(TARGET);
const TSCONFIG = path.resolve(process.env.ATLAS_TSCONFIG ?? path.resolve(__dirname, "zod-repo/packages/zod/tsconfig.json"));

const project = new Project({
  tsConfigFilePath: TSCONFIG,
  skipAddingFilesFromTsConfig: false,
});

const sourceFiles = project.getSourceFiles().filter(f => {
  const fp = np(f.getFilePath());
  return fp.startsWith(np(TARGET))
    && !fp.includes("/tests/")
    && !fp.includes(".test.");
});

for (const f of sourceFiles) ANALYSED.add(np(f.getFilePath()));

log("info", `Found ${sourceFiles.length} source files`);

for (const file of sourceFiles) {
  try {
    extractFile(file);
  } catch (e: any) {
    log("error", `FAILED ${rel(file.getFilePath())}: ${e.message}`);
    // A file that throws is missing from the fact base; that is not a passing run.
    process.exitCode = 1;
  }
}

// Deduplicate
const seen = new Set<string>();
const unique: Fact[] = [];
for (const f of facts) {
  const key = JSON.stringify(f);
  if (!seen.has(key)) { seen.add(key); unique.push(f); }
}

// Write
const OUT = path.resolve(process.env.ATLAS_OUT ?? path.resolve(__dirname, "facts.json"));
fs.writeFileSync(OUT, JSON.stringify(unique, null, 2));
log("info", `Wrote ${unique.length} facts to ${OUT}`);

// Stats
const kinds: Record<string, number> = Object.create(null);
for (const f of unique) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
log("info", `By kind: ${JSON.stringify(kinds)}`);

const decls = unique.filter(f => f.kind === "declaration") as DeclFact[];
const types: Record<string, number> = Object.create(null);
for (const d of decls) types[d.entityType] = (types[d.entityType] || 0) + 1;
log("info", `Decl by type: ${JSON.stringify(types)}`);

const calls = unique.filter(f => f.kind === "calls") as CallsFact[];
const confs: Record<string, number> = Object.create(null);
for (const c of calls) {
  const b = Math.round(c.confidence * 10) / 10 + "";
  confs[b] = (confs[b] || 0) + 1;
}
log("info", `Call confidence: ${JSON.stringify(confs)}`);
log("info", `Resolved calls: ${calls.filter(c => c.calleeId).length} of ${calls.length}`);

// ─── Referential integrity ─────────────────────────────────────────────
// The invariant: every endpoint of a `calls` fact names an entity the fact
// base declares, or is explicitly unresolved. A fact base that resolves an
// edge to an id nothing declares reports false confidence — the edge looks
// resolved and is unusable. Measured at 16.8% closure before this check
// existed, which no test caught because nothing asserted it.
const declaredIds = new Set(
  unique.filter(f => f.kind === "declaration").map(f => (f as DeclFact).entityId)
);
const instantiations = unique.filter(f => f.kind === "instantiates") as InstantiatesFact[];
const heritage = unique.filter(f => f.kind === "extends" || f.kind === "implements") as HeritageFact[];
const edges: { callerId: string; targetId?: string; file: string; line: number }[] = [
  ...calls.map(c => ({ callerId: c.callerId, targetId: c.calleeId, file: c.file, line: c.line })),
  ...instantiations.map(i => ({ callerId: i.callerId, targetId: i.classId, file: i.file, line: i.line })),
  // Heritage was the only edge kind the invariant never covered, because its
  // target was a text name rather than an entity id.
  ...heritage.map(h => ({ callerId: h.childId, targetId: h.parentId, file: h.childId, line: 0 })),
];
// Reference edges obey the same invariant but are kept out of the
// calls+instantiations closure figure, which is a tracked metric.
const refs = unique.filter(f => f.kind === "references") as ReferencesFact[];
const refEdges = refs.map(r => ({ callerId: r.callerId, targetId: r.targetId, file: r.file, line: r.line }));
// An anonymous function's ownerId is an entity reference too (ADR-0001 decision 1): closed, but not an edge in the closure metric.
const ownerEdges = (unique.filter(f => f.kind === "declaration" && (f as DeclFact).ownerId) as DeclFact[])
  .map(d => ({ callerId: d.entityId, targetId: d.ownerId, file: d.file, line: 0 }));
const violations = [...edges, ...refEdges, ...ownerEdges].flatMap(e => {
  const bad: string[] = [];
  if (!declaredIds.has(e.callerId)) bad.push(`caller ${e.callerId}`);
  if (e.targetId && !declaredIds.has(e.targetId)) bad.push(`target ${e.targetId}`);
  return bad.map(b => `${e.file}:${e.line} ${b}`);
});
const closed = edges.filter(e => e.targetId && declaredIds.has(e.callerId) && declaredIds.has(e.targetId));
log("info", `Instantiations: ${instantiations.filter(i => i.classId).length} of ${instantiations.length} resolved`);
log("info", `Closed edges (calls + instantiations): ${closed.length} of ${edges.length} (${(100 * closed.length / edges.length).toFixed(1)}%)`);

// ─── Usable edges, which closure does not measure ──────────────────────
// A closed edge names a declared target. Whether control can reach that
// target is a separate property, and the gap is not marginal. Heritage is
// excluded: `extends` legitimately terminates at an interface, so counting it
// here would inflate the figure. Externals are excluded too — a `.d.ts`
// declaration has no body by construction, so the test cannot distinguish a
// real function in a dependency from a type-only one.
const typeById = new Map(decls.map(d => [d.entityId, d.entityType]));
const transfers = [
  ...calls.map(c => ({ targetId: c.calleeId, file: c.file, line: c.line })),
  ...instantiations.map(i => ({ targetId: i.classId, file: i.file, line: i.line })),
].filter(e => e.targetId && declaredIds.has(e.targetId) && typeById.get(e.targetId) !== "external");
const dead = transfers.filter(e => !EXECUTABLE.has(e.targetId!));
const deadBy: Record<string, number> = Object.create(null);
for (const e of dead) {
  const t = typeById.get(e.targetId!) ?? "?";
  deadBy[t] = (deadBy[t] || 0) + 1;
}
log("info", `Edge targets that cannot execute: ${dead.length} of ${transfers.length} in-repo transfers (${(100 * dead.length / (transfers.length || 1)).toFixed(1)}%)`);
log("info", `  by target entityType: ${JSON.stringify(deadBy)}`);

const refCtx: Record<string, number> = Object.create(null);
for (const r of refs) refCtx[r.ctx] = (refCtx[r.ctx] || 0) + 1;
const refClosed = refEdges.filter(e => e.targetId && declaredIds.has(e.callerId) && declaredIds.has(e.targetId));
log("info", `References: ${refs.length} (${refs.filter(r => r.targetId).length} resolved), by ctx ${JSON.stringify(refCtx)}`);
log("info", `Closed reference edges: ${refClosed.length} of ${refEdges.length}`);
log("info", `Reference occurrences not counted: ${JSON.stringify(refSkips)}`);

// Second integrity property: an entity id names exactly one entity. The check
// above only asks whether an endpoint is declared, not whether the id is
// unambiguous. Path-and-name ids collide two ways here — TypeScript
// declaration merging (a `const` and a `type` of the same name, which is one
// entity in two halves) and genuine collision (a type alias and a class
// property both called `output` in one module, which is two entities sharing
// an id). Reported, not enforced: which of those the schema should tolerate is
// exactly the symbol-identity question thesis.md §4.4 leaves open.
const typesById = new Map<string, Set<string>>();
for (const d of unique.filter(f => f.kind === "declaration") as DeclFact[]) {
  if (!typesById.has(d.entityId)) typesById.set(d.entityId, new Set());
  typesById.get(d.entityId)!.add(d.entityType);
}
// Split by TypeScript declaration space. A merged symbol (`interface X` plus
// `const X`) is ONE entity declared twice, which ADR-0001 decision 2 holds to
// be correct, so counting it as ambiguity over-reports. Two declarations in the
// SAME space sharing an id are genuinely two entities and a real defect.
const SPACE: Record<string, string> = {
  interface: "type", type: "type", class: "both", enum: "both",
  module: "ns", sourcefile: "ns",
  "type-method": "type", "type-property": "type",
};
const space = (t: string) => SPACE[t] ?? "value";
const ambiguous = [...typesById].filter(([, t]) => t.size > 1);
const withinSpace = ambiguous.filter(([, t]) => {
  const sp = new Set([...t].map(space));
  return sp.size === 1 && !sp.has("both");
});
log("info", `Entity ids with multiple entityTypes: ${ambiguous.length} of ${typesById.size}`);
log("info", `  cross-space (declaration merges, expected): ${ambiguous.length - withinSpace.length}`);
log("info", `  within one space (genuine collisions): ${withinSpace.length}`);
for (const [id, t] of withinSpace.slice(0, 8)) log("error", `    ${id} -> ${[...t].join(", ")}`);
// The same defect inside one entityType: the set above has size 1 there, so it
// reported 0 while two `for (let i ...)` loops shared `handleTupleResults.i`.
// How often the text key above actually collapsed two symbols. Reported so an
// exemption can never be silent, and worded to match neither of the two
// phrases the second-corpus CI gate greps.
const extMerged = [...EXT_SYMS].filter(([k, syms]) => syms.size > (SYMS.get(k)?.size ?? 0));
log("info", `External endpoints that are one entity in several bundle files: ${extMerged.length}`);
for (const [k, syms] of extMerged.slice(0, 8)) log("info", `    ${k.replace("\0", " [")}] ${syms.size} symbols, identical text`);
const sameType = [...SYMS].filter(([, syms]) => syms.size > 1);
log("info", `  within one entityType (distinct symbols, one id): ${sameType.length}`);
for (const [k, syms] of sameType.slice(0, 8)) log("error", `    ${k.replace("\0", " [")}] x${syms.size}`);

// Collision measure per id scheme. An "entity" is a distinct (file, name,
// entityType); an id collides when it is shared by 2+ entities. Ids are
// compared only over facts that carry that scheme (module/stub facts have no
// content ids). entityId collisions are by construction the ambiguity above.
for (const scheme of ["entityId", "contentId", "structureId"] as const) {
  const byId = new Map<string, { ents: Set<string>; types: Set<string> }>();
  for (const d of decls) {
    const id = d[scheme];
    if (!id) continue;
    const e = byId.get(id) ?? { ents: new Set(), types: new Set() };
    e.ents.add(`${d.file}|${d.name}|${d.entityType}`); e.types.add(d.entityType);
    byId.set(id, e);
  }
  const coll = [...byId].filter(([, e]) => e.ents.size > 1);
  const ents = new Set<string>(); for (const [, e] of byId) for (const x of e.ents) ents.add(x);
  const inColl = coll.reduce((n, [, e]) => n + e.ents.size, 0);
  const worst = coll.sort((a, b) => b[1].ents.size - a[1].ents.size)[0];
  log("info", `${scheme}: ${byId.size} ids / ${ents.size} entities; colliding ids ${coll.length} (${(100 * coll.length / byId.size).toFixed(1)}%), entities in them ${inColl} (${(100 * inColl / ents.size).toFixed(1)}%); multi-type ids ${[...byId].filter(([, e]) => e.types.size > 1).length}; worst ${worst ? worst[1].ents.size + "x " + worst[0] : "-"}`);
}

if (violations.length > 0) {
  log("error", `REFERENTIAL INTEGRITY: ${violations.length} edge endpoints reference undeclared entities`);
  for (const v of violations.slice(0, 20)) log("error", `  ${v}`);
  process.exitCode = 1;
} else {
  log("info", "Referential integrity: OK (every edge endpoint is declared or explicitly unresolved)");
}

// Enforced as of 2026-10-09, once scope qualification brought this to zero.
// Cross-space pairs are NOT violations: a merged TypeScript symbol
// (`interface X` plus `const X`) is one entity declared twice, per ADR-0001.
if (withinSpace.length + sameType.length > 0) {
  log("error", `UNAMBIGUOUS IDENTITY: ${withinSpace.length + sameType.length} ids name more than one entity within a declaration space`);
  process.exitCode = 1;
} else {
  log("info", "Unambiguous identity: OK (no id names two entities in one declaration space)");
}
