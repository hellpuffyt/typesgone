import path from "node:path";
import { findOrigin, resolveModule } from "./origin.js";
import { loadProject } from "./project.js";

/**
 * @typedef {import("typescript").Node} Node
 * @typedef {import("typescript").Type} Type
 * @typedef {import("typescript").TypeChecker} Checker
 * @typedef {import("./origin.js").Cause} Cause
 * @typedef {{ file: string, line: number, column: number, text: string, causes: number[] }} Loss
 */

const MARK = "__typesgone_";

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
    /** @type {Map<string, import("typescript").SourceFile | undefined>} */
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
    /** `Omit<Missing, "a">` is not `any`, but it accepts every property: `{ [x: string]: any }`. */
    const isUnchecked = (/** @type {Type | undefined} */ type) =>
        isAny(type) || (!!type && isAny(checker.getNonNullableType(type).getStringIndexType()));
    /** @param {import("typescript").Symbol | undefined} symbol */
    const exists = (symbol) => {
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        return !!symbol?.declarations?.length;
    };
    /** Does this node name a type that TypeScript cannot find? @param {Node} node */
    const isMissing = (node) => {
        if (ts.isImportTypeNode(node)) {
            const type = /** @type {Type & { intrinsicName?: string }} */ (checker.getTypeFromTypeNode(node));
            // A deliberate `any` has the intrinsic name "any".
            return (
                isAny(type) &&
                type.intrinsicName !== "any" &&
                !(node.qualifier && exists(checker.getSymbolAtLocation(node.qualifier)))
            );
        }
        const name = ts.isTypeReferenceNode(node)
            ? node.typeName
            : ts.isTypeQueryNode(node)
              ? node.exprName
              : undefined;
        return (
            !!name &&
            isAny(checker.getTypeFromTypeNode(/** @type {import("typescript").TypeNode} */ (node))) &&
            !exists(checker.getSymbolAtLocation(name))
        );
    };
    /** @param {Node} node */
    const causeOf = (node) => {
        const cause = findOrigin(ts, before, node, dir);
        const key = JSON.stringify([cause.package, cause.file, cause.name, cause.from]);
        let id = known.get(key);
        if (id === undefined) known.set(key, (id = causes.push(cause) - 1));
        const source = node.getSourceFile();
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line;
        const above = line
            ? source.text.slice(
                  source.getPositionOfLineAndCharacter(line - 1, 0),
                  source.getPositionOfLineAndCharacter(line, 0),
              )
            : "";
        if (!/@ts-(ignore|expect-error)/.test(above)) open.add(id);
        return id;
    };
    /** @param {number[]} ids */
    const mark = (ids) => {
        const name = MARK + [...new Set(ids)].sort((a, b) => a - b).join("_");
        marks.add(name);
        return name;
    };

    for (const file of before.getSourceFiles()) {
        if (!file.isDeclarationFile || before.isSourceFileDefaultLibrary(file)) continue;
        /** @type {Map<Node, number[]>} */
        const damaged = new Map();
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
                ts.isIdentifier(node.expression) &&
                !exists(checker.getSymbolAtLocation(node.expression))
            ) {
                edits.push({
                    start: node.expression.getStart(),
                    end: node.expression.end,
                    text: local(node.expression),
                });
            }
            // `extends Missing` is left alone: TypeScript drops the base type, and using it is a visible error.
            if (isMissing(node)) {
                // In `A | Missing` the whole union is any, so the whole union has to carry the mark.
                let outer = node;
                while (
                    outer.parent &&
                    ts.isTypeNode(outer.parent) &&
                    !ts.isExpressionWithTypeArguments(outer.parent) &&
                    isAny(checker.getTypeFromTypeNode(outer.parent))
                ) {
                    outer = outer.parent;
                }
                damaged.set(outer, [...(damaged.get(outer) ?? []), causeOf(node)]);
            }
            ts.forEachChild(node, visit);
        };
        visit(file);
        for (const [node, ids] of damaged) edits.push({ start: node.getStart(), end: node.end, text: mark(ids) });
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
                !f.isDeclarationFile &&
                !f.fileName.includes("/node_modules/") &&
                !before.isSourceFileFromExternalLibrary(f),
        );
    const notFound = new Set(
        ours
            .flatMap((f) => f.statements)
            .flatMap((s) =>
                ts.isImportDeclaration(s) && s.importClause && ts.isStringLiteral(s.moduleSpecifier)
                    ? [s.moduleSpecifier]
                    : [],
            )
            .filter((s) => !checker.getSymbolAtLocation(s) && !resolveModule(ts, options, s))
            .map((s) => s.text),
    );
    if (notFound.size)
        warnings.push(
            `cannot find what your code imports, so nothing from there was checked: ${[...notFound].join(", ")}`,
        );

    /** @type {Loss[]} */
    const losses = [];
    if (marks.size) {
        const markFile = path.join(dir, `${MARK}.d.ts`).replaceAll("\\", "/");
        patches.set(
            markFile,
            [...marks]
                .map((m) => `interface ${m} { ${m}: never; (...a: ${m}[]): ${m}; new (...a: ${m}[]): ${m} }`)
                .join("\n"),
        );
        const after = ts.createProgram([...files, markFile], options, host).getTypeChecker();

        /** @param {Type | undefined} type @returns {number[]} */
        const marksOf = (type) => {
            if (!type) return [];
            if (type.isUnionOrIntersection()) return type.types.flatMap(marksOf);
            return type
                .getProperties()
                .filter((p) => p.name.startsWith(MARK))
                .flatMap((p) => p.name.slice(MARK.length).split("_").map(Number));
        };

        for (const file of ours) {
            /** @type {Set<string>} */
            const seen = new Set();
            /** @param {Node} node @param {(c: Checker) => Type | undefined} type */
            const compare = (node, type) => {
                if (!isUnchecked(type(checker))) return;
                const ids = [...new Set(marksOf(type(after)))].sort((a, b) => a - b);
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
                if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
                if (ts.isExpression(node) || ts.isTypeReferenceNode(node)) {
                    compare(node, (c) => c.getTypeAtLocation(node));
                    // A value that goes into a missing type is not checked either.
                    if (ts.isExpression(node)) compare(node, (c) => c.getContextualType(node));
                } else if (
                    (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
                    ts.isIdentifier(node.name)
                ) {
                    compare(node.name, (c) => c.getTypeAtLocation(node.name));
                }
                ts.forEachChild(node, visit);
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
        unreached: [...open].filter((id) => !used.includes(id)).length,
        files: ours.length,
        typescript: ts.version,
        projectTypescript: projectVersion,
        warnings,
    };
}
