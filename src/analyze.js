import path from "node:path";
import { findMisuse, findOrigin, resolveModule } from "./origin.js";
import { loadProject } from "./project.js";

/**
 * @typedef {import("typescript").Node} Node
 * @typedef {import("typescript").Type} Type
 * @typedef {import("typescript").Symbol} Symbol
 * @typedef {import("typescript").SourceFile} SourceFile
 * @typedef {import("typescript").TypeChecker} Checker
 * @typedef {import("./origin.js").Cause} Cause
 * @typedef {{ file: string, line: number, column: number, text: string, causes: number[] }} Loss
 */

const MARK = "__typesgone_";
/** How deep to look into types such as `Promise<Map<string, X[]>>`. */
const MAX_DEPTH = 4;

/**
 * How it works: every type reference that TypeScript cannot resolve in a declaration file is replaced, in
 * memory, by a type with a unique mark. Then the project is loaded again. What was unchecked before and carries
 * a mark now is a place where checking was lost, and the mark says which missing type did it. TypeScript's
 * own inference does the tracing.
 * @param {string} project
 */
export function analyze(project) {
  const { ts, projectVersion, dir, files, options, warnings } = loadProject(project);
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  /** @type {Map<string, SourceFile | undefined>} */
  const sources = new Map();
  /** @type {Map<string, string>} */
  const patches = new Map();
  host.getSourceFile = (file, languageOptions) => {
    const patch = patches.get(file);
    if (patch !== undefined) return ts.createSourceFile(file, patch, languageOptions, true);
    if (!sources.has(file)) sources.set(file, read(file, languageOptions));
    return sources.get(file);
  };

  const before = ts.createProgram(files, options, host);
  const checker = before.getTypeChecker();
  /** @type {Cause[]} */
  const causes = [];
  /** @type {Map<string, number>} */
  const known = new Map();
  /** Causes that nobody silenced with a ts-ignore comment. @type {Set<number>} */
  const open = new Set();
  /** @type {Set<string>} */
  const marks = new Set();

  const isAny = (/** @type {Type | undefined} */ type) => !!type && (type.flags & ts.TypeFlags.Any) !== 0;
  /** @param {Symbol | undefined} symbol */
  const resolve = (symbol) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  /** @param {Symbol | undefined} symbol */
  const exists = (symbol) => !!resolve(symbol)?.declarations?.length;
  /** Does this node name a type that TypeScript cannot find, or cannot use the way it is written? @param {Node} node */
  const isMissing = (node) => {
    if (!ts.isTypeNode(node) || !isAny(checker.getTypeFromTypeNode(node))) return false;
    if (ts.isImportTypeNode(node)) {
      const type = /** @type {Type & { intrinsicName?: string }} */ (checker.getTypeFromTypeNode(node));
      // A deliberate `any` has the intrinsic name "any".
      if (type.intrinsicName !== "any" && !(node.qualifier && exists(checker.getSymbolAtLocation(node.qualifier))))
        return true;
    }
    const name = ts.isTypeReferenceNode(node) ? node.typeName : ts.isTypeQueryNode(node) ? node.exprName : undefined;
    return (!!name && !exists(checker.getSymbolAtLocation(name))) || !!findMisuse(ts, checker, node);
  };
  /** Has the author put a ts-ignore comment above this line? @param {Node} node */
  const isSilenced = (node) => {
    const source = node.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    const start = (/** @type {number} */ at) => source.getPositionOfLineAndCharacter(at, 0);
    return line > 0 && /@ts-(ignore|expect-error)/.test(source.text.slice(start(line - 1), start(line)));
  };
  /** @param {Node} node */
  const causeOf = (node) => {
    const cause = findOrigin(ts, before, node, dir);
    const key = JSON.stringify([cause.package, cause.file, cause.name, cause.from]);
    let id = known.get(key);
    if (id === undefined) known.set(key, (id = causes.push(cause) - 1));
    if (!isSilenced(node)) open.add(id);
    return id;
  };
  /** @param {number[]} ids */
  const mark = (ids) => {
    const name = MARK + [...new Set(ids)].sort((a, b) => a - b).join("_");
    marks.add(name);
    return name;
  };
  /** In `A | Missing` the whole union is any, so the whole union has to carry the mark. @param {Node} node */
  const outermost = (node) => {
    while (
      node.parent &&
      ts.isTypeNode(node.parent) &&
      !ts.isExpressionWithTypeArguments(node.parent) &&
      isAny(checker.getTypeFromTypeNode(node.parent))
    ) {
      node = node.parent;
    }
    return node;
  };

  /** Type nodes that have to carry a mark, with their causes. @type {Map<Node, Set<number>>} */
  const damaged = new Map();
  /** Type aliases that are damaged as a whole. @type {Map<Symbol, Set<number>>} */
  const aliases = new Map();
  /** @param {Node} node @param {Iterable<number>} ids @returns {boolean} whether that was news */
  const damage = (node, ids) => {
    const all = damaged.get(node) ?? new Set();
    const size = all.size;
    for (const id of ids) all.add(id);
    damaged.set(node, all);
    if (ts.isTypeAliasDeclaration(node.parent) && node.parent.type === node) {
      const symbol = checker.getSymbolAtLocation(node.parent.name);
      if (symbol) aliases.set(symbol, all);
    }
    return all.size > size;
  };
  /** References to an alias inside a type that is any as well. @type {{ outer: Node, alias: Symbol }[]} */
  const nested = [];
  /** @type {Map<SourceFile, { edits: { start: number, end: number, text: string }[], extra: string }>} */
  const changes = new Map();

  for (const file of before.getSourceFiles()) {
    if (!file.isDeclarationFile || before.isSourceFileDefaultLibrary(file)) continue;
    /** @type {{ start: number, end: number, text: string }[]} */
    const edits = [];
    let extra = "";
    /** A local name that can be exported as a value and as a type. @param {Node} node */
    const local = (node) => {
      const type = mark([causeOf(node)]);
      const name = `_${type}_${node.pos}`;
      extra += `\ndeclare const ${name}: ${type};\ntype ${name}<A = any, B = any, C = any, D = any, E = any> = ${type};`;
      return name;
    };

    const visit = (/** @type {Node} */ node) => {
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
        const all = node.exportClause.elements;
        const gone = all.filter((e) => !exists(checker.getSymbolAtLocation(e.name)));
        if (gone.length) {
          const from = node.moduleSpecifier ? ` from ${node.moduleSpecifier.getText()}` : "";
          const kept = all
            .filter((e) => !gone.includes(e))
            .map((e) => e.getText())
            .join(", ");
          const replaced = gone.map((e) => `${local(e)} as ${e.name.getText()}`).join(", ");
          const text = `export ${node.isTypeOnly ? "type " : ""}{ ${kept} }${from}; export { ${replaced} };`;
          edits.push({ start: node.getStart(), end: node.end, text });
        }
        return;
      }
      if (
        ts.isExportAssignment(node) &&
        (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)) &&
        !exists(checker.getSymbolAtLocation(node.expression))
      ) {
        edits.push({ start: node.expression.getStart(), end: node.expression.end, text: local(node.expression) });
      }
      // `extends Missing` is left alone: TypeScript drops the base type, and using it is a visible error.
      if (isMissing(node)) {
        damage(outermost(node), [causeOf(node)]);
      } else if (ts.isTypeReferenceNode(node) && isAny(checker.getTypeFromTypeNode(node))) {
        const alias = resolve(checker.getSymbolAtLocation(node.typeName));
        const outer = outermost(node);
        if (alias && outer !== node) nested.push({ outer, alias });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    changes.set(file, { edits, extra });
  }

  // `Extract<Message, X>` is any if `Message` is, and TypeScript would drop the mark of `Message` in there.
  for (let news = true; news;) {
    news = false;
    for (const { outer, alias } of nested) if (damage(outer, aliases.get(alias) ?? [])) news = true;
  }
  for (const [node, ids] of damaged) {
    if (ids.size)
      changes.get(node.getSourceFile())?.edits.push({ start: node.getStart(), end: node.end, text: mark([...ids]) });
  }
  for (const [file, { edits, extra }] of changes) {
    if (!edits.length) continue;
    // One damaged type can sit inside another: the outer edit wins, and its mark must not be cut in two.
    edits.sort((a, b) => a.start - b.start || b.end - a.end);
    let text = "";
    let position = 0;
    for (const edit of edits) {
      if (edit.start < position) continue;
      text += file.text.slice(position, edit.start) + edit.text;
      position = edit.end;
    }
    patches.set(file.fileName, text + file.text.slice(position) + extra);
  }

  const ours = before
    .getSourceFiles()
    .filter(
      (f) =>
        !f.isDeclarationFile && !f.fileName.includes("/node_modules/") && !before.isSourceFileFromExternalLibrary(f),
    );
  /** Modules that the project's code asks for and TypeScript cannot find. @type {Set<string>} */
  const unresolvedImports = new Set();
  for (const file of ours) {
    const visit = (/** @type {Node} */ node) => {
      const module = moduleIn(ts, node);
      if (module && !checker.getSymbolAtLocation(module) && !resolveModule(ts, options, module) && !isSilenced(node))
        unresolvedImports.add(module.text);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  /** @type {Loss[]} */
  const losses = [];
  if (marks.size) {
    const markFile = path.join(dir, `${MARK}.d.ts`).replaceAll("\\", "/");
    // The mark survives calls, `await`, loops and helper types such as Pick, like the any that it stands for.
    const body = (/** @type {string} */ m) =>
      `interface ${m} { ${m}: never; [key: string]: ${m}; (...a: ${m}[]): ${m}; new (...a: ${m}[]): ${m}; ` +
      `[Symbol.iterator](): IterableIterator<${m}>; [Symbol.asyncIterator](): AsyncIterableIterator<${m}> }`;
    patches.set(markFile, [...marks].map(body).join("\n"));
    const program = ts.createProgram([...files, markFile], options, host);
    const after = program.getTypeChecker();

    /** What `Promise<X>`, `X[]`, `Map<K, X>` and other standard containers hold. @param {Checker} c @param {Type} type */
    const contents = (c, type) => {
      if (!(/** @type {import("typescript").ObjectType} */ (type).objectFlags & ts.ObjectFlags.Reference)) return [];
      const declared = type.symbol?.declarations?.[0]?.getSourceFile();
      const standard =
        declared && before.isSourceFileDefaultLibrary(before.getSourceFile(declared.fileName) ?? declared);
      if (!standard && !(/** @type {any} */ (c).isTupleType(type))) return [];
      return c.getTypeArguments(/** @type {import("typescript").TypeReference} */ (type));
    };
    /** Can you do anything with this value itself? `Omit<Missing, "a">` is `{ [x: string]: any }`. @param {Type} type */
    const isOpen = (type) => isAny(type) || isAny(checker.getNonNullableType(type).getStringIndexType());
    /** @param {Type | undefined} type @returns {boolean} */
    const isUnchecked = (type, depth = 0) => {
      if (!type || depth > MAX_DEPTH) return false;
      if (isOpen(type)) return true;
      if (type.isUnionOrIntersection()) return type.types.some((t) => isUnchecked(t, depth + 1));
      return contents(checker, type).some((t) => isUnchecked(t, depth + 1));
    };
    /** @param {Type | undefined} type @returns {number[]} */
    const marksOf = (type, depth = 0) => {
      if (!type || depth > MAX_DEPTH) return [];
      if (type.isUnionOrIntersection()) return type.types.flatMap((t) => marksOf(t, depth + 1));
      const own = type.getProperties().filter((p) => p.name.startsWith(MARK));
      if (own.length) return own.flatMap((p) => p.name.slice(MARK.length).split("_").map(Number));
      return [type.getStringIndexType(), ...contents(after, type)].flatMap((t) => marksOf(t, depth + 1));
    };
    /**
     * A function that goes where another function type is expected: what the two pass to each other.
     * @param {Checker} c @param {import("typescript").Expression | import("typescript").MethodDeclaration} node
     * @returns {Type[]}
     */
    const exchanged = (c, node) => {
      const [own] = c.getTypeAtLocation(node).getCallSignatures();
      if (!own) return [];
      const wanted = ts.isMethodDeclaration(node)
        ? /** @type {any} */ (c).getContextualTypeForObjectLiteralElement(node)
        : c.getContextualType(node);
      if (!wanted) return [];
      /** @param {import("typescript").Signature} s @param {number} count */
      const parameters = (s, count) => s.parameters.slice(0, count).map((p) => c.getTypeOfSymbolAtLocation(p, node));
      return (wanted.isUnion() ? wanted.types : [wanted]).flatMap((/** @type {Type} */ type) =>
        type.getCallSignatures().flatMap((s) => {
          const result = s.getReturnType();
          const types = [result, ...parameters(s, own.parameters.length)];
          // The body of a function that is written here is looked at by itself.
          if (ts.isFunctionLike(node)) return types;
          if (!(result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)))
            types.push(own.getReturnType());
          return [...types, ...parameters(own, s.parameters.length)];
        }),
      );
    };

    /** In `pair[1]` only the second type matters, and the result is looked at by itself. @param {Node} node */
    const isOpened = (node, parent = node.parent) =>
      ts.isPropertyAccessExpression(parent) ||
      (ts.isElementAccessExpression(parent) && parent.expression === node) ||
      ts.isAwaitExpression(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent);
    /** Does tsc reject a property in this chain already? Then nothing is silent. @param {Node} node @returns {boolean} */
    const isVisibleError = (node) => {
      if (ts.isPropertyAccessExpression(node)) {
        const object = checker.getApparentType(checker.getNonNullableType(checker.getTypeAtLocation(node.expression)));
        if (!isAny(object) && !object.getStringIndexType() && !checker.getPropertyOfType(object, node.name.text))
          return true;
      }
      return (
        ts.isLeftHandSideExpression(node) &&
        "expression" in node &&
        isVisibleError(/** @type {any} */ (node).expression)
      );
    };

    for (const file of ours) {
      /** @type {Set<string>} */
      const seen = new Set();
      /** @param {Node} node @param {(c: Checker) => (Type | undefined)[]} types */
      const compare = (node, types) => {
        if (!types(checker).some((t) => isUnchecked(t))) return;
        const ids = [...new Set(types(after).flatMap((t) => marksOf(t)))].sort((a, b) => a - b);
        const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
        const key = `${line}:${ids}`;
        if (!ids.length || seen.has(key)) return; // one report per line and cause
        seen.add(key);
        losses.push({
          file: path.relative(process.cwd(), file.fileName),
          line: line + 1,
          column: character + 1,
          text: node.getText(file),
          causes: ids,
        });
      };
      const visit = (/** @type {Node} */ node) => {
        if (ts.isImportDeclaration(node)) return;
        if (ts.isExportSpecifier(node)) {
          compare(node, (c) => {
            let symbol = c.getSymbolAtLocation(node.name);
            if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = c.getAliasedSymbol(symbol);
            return symbol ? [c.getDeclaredTypeOfSymbol(symbol), c.getTypeOfSymbolAtLocation(symbol, node)] : [];
          });
          return;
        }
        if (ts.isTypeReferenceNode(node)) {
          compare(node, (c) => [c.getTypeAtLocation(node)]);
          node.typeArguments?.forEach(visit);
          return;
        }
        if (
          (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
          ts.isIdentifier(node.name)
        ) {
          compare(node.name, (c) => [c.getTypeAtLocation(node.name)]);
        }
        // The innermost expression first: in `a.b.c` that is where the missing type comes in.
        if (ts.isPropertyAccessExpression(node)) visit(node.expression);
        else ts.forEachChild(node, visit);
        if (ts.isExpression(node)) {
          if (!isVisibleError(node) && (!isOpened(node) || isOpen(checker.getTypeAtLocation(node))))
            compare(node, (c) => [c.getTypeAtLocation(node)]);
          // A value that goes into a missing type is not checked either.
          compare(node, (c) => [c.getContextualType(node)]);
        }
        if (ts.isExpression(node) || (ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent)))
          compare(node, (c) => exchanged(c, node));
      };
      visit(file);
    }
  }

  // Keep only the causes that reach the project's code, numbered from 0.
  const used = [...new Set(losses.flatMap((l) => l.causes))].sort((a, b) => a - b);
  for (const loss of losses) loss.causes = loss.causes.map((id) => used.indexOf(id));
  return {
    losses,
    causes: used.map((id) => causes[id]),
    untraced: [...open].filter((id) => !used.includes(id)).length,
    unresolvedImports: [...unresolvedImports],
    files: ours.length,
    typescript: ts.version,
    projectTypescript: projectVersion,
    warnings,
  };
}

/**
 * The module that this node asks for by name. `import "x"` gives no types, so it does not count.
 * @param {import("./origin.js").TS} ts @param {Node} node
 */
function moduleIn(ts, node) {
  /** @type {Node | undefined} */
  let module;
  if (ts.isImportDeclaration(node) && node.importClause) module = node.moduleSpecifier;
  else if (ts.isExportDeclaration(node)) module = node.moduleSpecifier;
  else if (ts.isExternalModuleReference(node)) module = node.expression;
  else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    module = node.arguments[0];
  else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) module = node.argument.literal;
  return module && ts.isStringLiteralLike(module) ? module : undefined;
}
