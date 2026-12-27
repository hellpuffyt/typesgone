import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";

/**
 * @typedef {typeof import("typescript")} TS
 * @typedef {import("typescript").Node} Node
 * @typedef {import("typescript").Symbol} Symbol
 *
 * fault: "package" - the package names something that it does not bring with it
 *        "setup"   - the package needs types that this project does not have
 *        "version" - the name should come from another package, and the installed version has no such name
 * @typedef {"package" | "setup" | "version"} Fault
 * @typedef {{ name: string, from: string | null, package: string, version: string | null, file: string, line: number, fault: Fault, why: string, fix: string }} Cause
 */

const require = createRequire(import.meta.url);

/** Global names that well-known type packages add. Node and browser names are read from their type files. */
const OTHER_GLOBALS = new Map(
  Object.entries({
    React: "@types/react",
    JSX: "@types/react",
    Bun: "@types/bun",
    Deno: "@types/deno",
    jest: "@types/jest",
    chai: "@types/chai",
    Cypress: "cypress",
    chrome: "@types/chrome",
    google: "@types/google.maps",
    JQuery: "@types/jquery",
    GPUDevice: "@webgpu/types",
  }),
);

/** @type {Map<string, any>} */
const manifests = new Map();
/** The nearest package.json that has a name. @param {string} file */
function packageOf(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const at = path.join(dir, "package.json");
    if (!manifests.has(at)) {
      let json = null;
      try {
        json = JSON.parse(readFileSync(at, "utf8"));
      } catch {
        // Missing or broken: look one folder up.
      }
      manifests.set(at, typeof json?.name === "string" ? { ...json, dir } : null);
    }
    const found = manifests.get(at);
    if (found || dir === path.dirname(dir)) return found;
  }
}

/** Names that the type files of a folder declare for everybody. @param {TS} ts @param {string[]} files */
function globalNames(ts, files) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {readonly import("typescript").Statement[]} statements */
  const add = (statements) => {
    for (const s of statements) {
      if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
      } else if ("name" in s && s.name && ts.isIdentifier(/** @type {Node} */ (s.name))) {
        names.add(/** @type {import("typescript").Identifier} */ (s.name).text);
      }
    }
  };
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    if (!ts.isExternalModule(source)) add(source.statements);
    const visit = (/** @type {Node} */ node) => {
      if (ts.isModuleDeclaration(node) && node.body && ts.isModuleBlock(node.body)) {
        if (node.flags & ts.NodeFlags.GlobalAugmentation) add(node.body.statements);
        else node.body.statements.forEach(visit);
      }
    };
    source.statements.forEach(visit);
  }
  names.delete("global");
  return names;
}

/** @type {{ dom: Set<string>, es: Set<string>, node: Set<string> } | undefined} */
let environment;
/** Uses the bundled type files, so the answer does not depend on what the project has. @param {TS} ts */
function knownGlobals(ts) {
  if (environment) return environment;
  const lib = path.dirname(require.resolve("typescript"));
  const node = path.dirname(require.resolve("@types/node/package.json"));
  const files = (/** @type {string} */ dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => path.join(dir, f));
  environment = {
    dom: globalNames(
      ts,
      files(lib).filter((f) => /^lib\.(dom|webworker).*\.d\.ts$/.test(path.basename(f))),
    ),
    es: globalNames(
      ts,
      files(lib).filter((f) => /^lib\.(es|decorators).*\.d\.ts$/.test(path.basename(f))),
    ),
    node: globalNames(
      ts,
      files(node).filter((f) => f.endsWith(".d.ts") && !path.basename(f).startsWith("ts5.")),
    ),
  };
  return environment;
}

/**
 * The name can be any text from inside a package, and people copy this line into a shell.
 * @param {string} name
 */
const isPackageName = (name) => /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i.test(name);
const install = (/** @type {string} */ name) =>
  isPackageName(name) ? `npm install --save-dev ${name}` : "none: this is not a valid package name";
const typesFor = (/** @type {string} */ name) =>
  `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
const REPORT = "use another version of the package, and report it there";

/**
 * A type that exists but is used in a way that it does not allow. TypeScript turns this into any as well. It
 * happens when a package was written for another version of the package that the type comes from.
 * @param {TS} ts @param {import("typescript").TypeChecker} checker @param {Node} node
 * @returns {{ name: string, declaration: Node, why: string } | undefined}
 */
export function findMisuse(ts, checker, node) {
  if (ts.isIndexedAccessTypeNode(node)) {
    const object = checker.getTypeFromTypeNode(node.objectType);
    const index = checker.getTypeFromTypeNode(node.indexType);
    if (object.flags & ts.TypeFlags.Any || object.getStringIndexType()) return;
    const target = checker.getApparentType(object);
    const gone = (index.isUnion() ? index.types : [index]).find((key) =>
      key.isStringLiteral()
        ? !checker.getPropertyOfType(target, key.value)
        : key.flags & ts.TypeFlags.String || (key.flags & ts.TypeFlags.Number && !target.getNumberIndexType()),
    );
    const declaration = (object.aliasSymbol ?? object.symbol)?.declarations?.[0];
    if (!gone) return;
    return {
      name: node.getText(),
      declaration: declaration ?? node,
      why: gone.isStringLiteral()
        ? `asks for the property "${gone.value}", which is not there`
        : `asks for any ${checker.typeToString(gone)} as a key, which is not possible`,
    };
  }
  const name = ts.isTypeReferenceNode(node) ? node.typeName : ts.isImportTypeNode(node) ? node.qualifier : undefined;
  if (
    !name ||
    !(ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) ||
    (ts.isImportTypeNode(node) && node.isTypeOf)
  )
    return;
  let symbol = checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (!symbol?.declarations?.length) return;
  const declaration = symbol.declarations[0];
  if (!(symbol.flags & ts.SymbolFlags.Type))
    return { name: name.getText(), declaration, why: "is a value, not a type" };
  const lists = symbol.declarations.flatMap((d) =>
    ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d)
      ? [d.typeParameters ?? []]
      : [],
  );
  if (!lists.length) return;
  const most = Math.max(...lists.map((l) => l.length));
  // One declaration of a merged interface is enough to give a parameter its default.
  const least = Math.min(...lists.map((l) => l.filter((p) => !p.default).length));
  const given = node.typeArguments?.length ?? 0;
  if (given >= least && given <= most) return;
  const takes = most === 0 ? "none" : least === most ? `${most}` : `${least} to ${most}`;
  return {
    name: name.getText(),
    declaration,
    why: `is used with ${given || "no"} type argument${given === 1 ? "" : "s"}, but takes ${takes}`,
  };
}

/**
 * Where should this name have come from, and whose fault is it that it does not exist?
 * @param {TS} ts @param {import("typescript").Program} program @param {Node} node @param {string} dir
 * @returns {Cause}
 */
export function findOrigin(ts, program, node, dir) {
  const checker = program.getTypeChecker();
  /** @type {Node} */
  let place = node;
  /** @type {import("typescript").Expression | undefined} */
  let specifier;
  let name = "";
  /** The name in the import, if it is only a part of `name`. */
  let part = "";

  /** Walk through re-exports to the last file that still knows the name. @param {Symbol | undefined} symbol */
  const follow = (symbol) => {
    const next = /** @type {(s: Symbol) => Symbol | undefined} */ (
      /** @type {any} */ (checker).getImmediateAliasedSymbol
    );
    for (let steps = 0; symbol && symbol.flags & ts.SymbolFlags.Alias && steps < 100; steps++) {
      const declaration = symbol.declarations?.[0];
      if (!declaration) return;
      const from = moduleOf(ts, declaration);
      if (from) {
        place = declaration;
        specifier = from;
        name = importedName(ts, declaration) ?? name;
      } else if (
        ts.isImportEqualsDeclaration(declaration) &&
        !ts.isExternalModuleReference(declaration.moduleReference)
      ) {
        // `import A = B.C`: the trail goes on at `B`.
        const target = checker.getSymbolAtLocation(declaration.moduleReference);
        if (!target?.declarations?.length) {
          place = declaration;
          name = declaration.moduleReference.getText();
          return follow(
            checker.resolveName(
              firstOf(ts, declaration.moduleReference).getText(),
              declaration,
              ts.SymbolFlags.Alias | ts.SymbolFlags.Namespace,
              false,
            ),
          );
        }
      }
      symbol = next.call(checker, symbol);
    }
  };

  if (ts.isImportTypeNode(node)) {
    name = node.qualifier?.getText() ?? "";
    if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
      specifier = node.argument.literal;
  } else if (ts.isExportSpecifier(node)) {
    name = (node.propertyName ?? node.name).text;
    follow(checker.getSymbolAtLocation(node.name));
  } else {
    /** @type {Node} */
    let head = ts.isTypeReferenceNode(node) ? node.typeName : ts.isTypeQueryNode(node) ? node.exprName : node;
    name = head.getText();
    head = firstOf(ts, head);
    // For a name from `declare module "x";` only the lookup by name gives the import itself.
    const symbol =
      checker.resolveName(head.getText(), head, ts.SymbolFlags.Alias, false) ?? checker.getSymbolAtLocation(head);
    const whole = name;
    follow(symbol);
    if (head.getText() !== whole) {
      // `z.infer` says more than `z`.
      if (name !== whole) part = name;
      name = whole;
    }
  }

  const misuse = findMisuse(ts, checker, node);
  if (misuse) {
    place = node;
    name = misuse.name;
    specifier = undefined;
  }
  const source = place.getSourceFile();
  const owner = packageOf(source.fileName);
  /** @param {Fault} fault @param {string} why @param {string} fix @returns {Cause} */
  const cause = (fault, why, fix) => ({
    name,
    from: specifier && ts.isStringLiteral(specifier) ? specifier.text : null,
    package: owner?.name ?? "(no package.json)",
    version: typeof owner?.version === "string" ? owner.version : null,
    file: path.relative(process.cwd(), source.fileName),
    line: source.getLineAndCharacterOfPosition(place.getStart()).line + 1,
    fault,
    why,
    fix: fault === "package" && !source.fileName.includes("/node_modules/") ? "correct this declaration file" : fix,
  });

  /** A module or type package that this file asks for and does not get. @param {string} wanted @param {boolean} hasCode */
  const missingModule = (wanted, hasCode) => {
    if (isBuiltin(wanted))
      return cause("setup", "comes from Node.js, and this project has no Node.js types", nodeFix(dir));
    if (/^[./#]/.test(wanted))
      return cause(
        "package",
        `comes from '${wanted}', which TypeScript cannot find with this project's settings`,
        REPORT,
      );
    const parts = wanted.split("/");
    const other = parts.slice(0, wanted.startsWith("@") ? 2 : 1).join("/");
    if (other === owner?.name)
      return cause("package", `comes from '${wanted}', which the package does not offer`, REPORT);
    const lists = (/** @type {string} */ field) =>
      [other, typesFor(other)].some(
        (n) => typeof owner?.[field] === "object" && owner[field] && Object.hasOwn(owner[field], n),
      );
    if (hasCode) {
      if (lists("peerDependencies"))
        return cause("setup", `comes from '${other}', which has no types here`, install(typesFor(other)));
      return cause(
        "package",
        `comes from '${other}', which has no types, and the package does not bring them`,
        `check that ${typesFor(other)} exists and is the right package, then ${install(typesFor(other))}, and report it to the package`,
      );
    }
    if (lists("peerDependencies"))
      return cause("setup", `comes from '${other}', which the package expects you to install`, install(other));
    if (lists("dependencies") || lists("optionalDependencies"))
      return cause(
        "setup",
        `comes from '${wanted}', which is a dependency of the package but cannot be found`,
        "reinstall your dependencies",
      );
    return cause(
      "package",
      `comes from '${other}', which the package does not list as a dependency`,
      isPackageName(other)
        ? `check that ${other} is the right package, then ${install(other)}, and report it to the package`
        : install(other),
    );
  };

  if (misuse) {
    const provider = packageOf(misuse.declaration.getSourceFile().fileName);
    if (!provider || provider.dir === owner?.dir) return cause("package", misuse.why, REPORT);
    return cause(
      "version",
      `${misuse.why} in ${provider.name} ${provider.version}`,
      `use versions of ${provider.name} and ${owner?.name ?? "this file"} that fit together`,
    );
  }

  if (specifier && ts.isStringLiteral(specifier)) {
    const wanted = specifier.text;
    const target = checker.getSymbolAtLocation(specifier);
    if (target?.declarations?.length) {
      const declaration = target.declarations[0];
      if (ts.isModuleDeclaration(declaration) && !declaration.body) {
        return cause(
          "setup",
          `comes from '${wanted}', which is declared without types in ${path.relative(process.cwd(), declaration.getSourceFile().fileName)}`,
          "declare its types there",
        );
      }
      const provider = packageOf(declaration.getSourceFile().fileName);
      if (provider && provider.dir !== owner?.dir) {
        return cause(
          "version",
          `is not in ${provider.name} ${provider.version}, which is the installed version`,
          `install a version of ${provider.name} that has it`,
        );
      }
      return cause(
        "package",
        part ? `needs ${part}, which '${wanted}' does not export` : `is not exported by '${wanted}'`,
        REPORT,
      );
    }
    return missingModule(wanted, !!resolveModule(ts, program.getCompilerOptions(), specifier));
  }

  const head = name.split(".")[0];
  const { dom, es, node: nodeNames } = knownGlobals(ts);
  const scope = checker.resolveName(
    head,
    node,
    ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Value,
    false,
  );
  if (scope?.declarations?.length && head !== name) {
    const provider = packageOf(scope.declarations[0].getSourceFile().fileName);
    if (provider && provider.dir !== owner?.dir)
      return cause(
        "version",
        `is not in ${provider.name} ${provider.version}, which is the installed version`,
        `install a version of ${provider.name} that has it`,
      );
    return cause("package", "is not declared", REPORT);
  }
  if (es.has(head)) {
    return cause(
      "setup",
      "is part of a newer JavaScript version than this project loads",
      'use a newer ES version in "lib" or "target" in tsconfig.json',
    );
  }
  if (dom.has(head)) {
    const alsoNode = nodeNames.has(head);
    return cause(
      "setup",
      `is a browser type${alsoNode ? " that Node.js has too" : ""}, and this project does not load it`,
      `${alsoNode ? `${nodeFix(dir)}, or ` : ""}add "DOM" to "lib" in tsconfig.json`,
    );
  }
  if (nodeNames.has(head))
    return cause("setup", "is a Node.js type, and this project has no Node.js types", nodeFix(dir));
  const other = OTHER_GLOBALS.get(head);
  if (other) return cause("setup", `usually comes from ${other}, which this project does not load`, install(other));
  // `/// <reference types="x" />` that finds nothing: the name was probably in there.
  for (const reference of source.typeReferenceDirectives) {
    const { resolvedTypeReferenceDirective: found } = ts.resolveTypeReferenceDirective(
      reference.fileName,
      source.fileName,
      program.getCompilerOptions(),
      ts.sys,
    );
    if (!found?.resolvedFileName) return missingModule(reference.fileName, false);
  }
  return cause("package", "is not declared in the package or anywhere else", REPORT);
}

/** @param {TS} ts @param {import("typescript").CompilerOptions} options @param {import("typescript").StringLiteralLike} specifier */
export function resolveModule(ts, options, specifier) {
  const source = specifier.getSourceFile();
  const mode = ts.getModeForUsageLocation(source, specifier, options);
  return ts.resolveModuleName(specifier.text, source.fileName, options, ts.sys, undefined, undefined, mode)
    .resolvedModule;
}

/** @param {string} dir */
function nodeFix(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, "node_modules/@types/node/package.json")))
      return 'add "node" to "types" in tsconfig.json';
    if (at === path.dirname(at)) return install("@types/node");
  }
}

/** The `A` in `A.B.C`. @param {TS} ts @param {Node} name */
function firstOf(ts, name) {
  while (true) {
    if (ts.isQualifiedName(name)) name = name.left;
    else if (ts.isPropertyAccessExpression(name)) name = name.expression;
    else return name;
  }
}

/** @param {TS} ts @param {Node} declaration */
function moduleOf(ts, declaration) {
  for (let at = declaration; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return at.moduleSpecifier;
    if (ts.isImportEqualsDeclaration(at) && ts.isExternalModuleReference(at.moduleReference))
      return at.moduleReference.expression;
  }
}

/** @param {TS} ts @param {Node} declaration */
function importedName(ts, declaration) {
  if (ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration))
    return (declaration.propertyName ?? declaration.name).text;
  if (ts.isImportClause(declaration)) return "default";
}
