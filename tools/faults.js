// Puts one deliberate fault at a time into a copy of the source. The tests have to fail for each of them.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** [what goes wrong, file, original, fault, test file] */
const FAULTS = [
  ["a crash exits with 1", "bin/typesgone.js", "process.exit(2)", "process.exit(1)", "cli"],
  [
    "crashes are not caught",
    "bin/typesgone.js",
    'process.on("uncaughtException", fail);\nprocess.on("unhandledRejection", fail);',
    "",
    "cli",
  ],
  ["findings exit with 0", "src/cli.js", "if (result.losses.length) return 1;", "", "cli"],
  ["the report is not escaped", "src/report.js", "color(escape(line), untraced)", "color(line, untraced)", "cli"],
  ["the JSON is not escaped", "src/cli.js", "escape(JSON.stringify(result))", "JSON.stringify(result)", "cli"],
  ["error messages are not escaped", "bin/typesgone.js", "${safe}", "${message}", "cli"],
  ["config errors are ignored", "src/project.js", "if (fatal)", "if (false)", "cli"],
  ["every any is reported as lost", "src/analyze.js", "if (!ids.length || ", "if (", "trace"],
  [
    "typed code is reported as lost",
    "src/analyze.js",
    "if (!types(checker).some((t) => isUnchecked(t))) return;",
    "",
    "trace",
  ],
  [
    "mapped types are forgotten",
    "src/analyze.js",
    "const isOpen = (type) => isAny(type) ||",
    "const isOpen = (type) => isAny(type); void",
    "trace",
  ],
  ["only the missing member of a union is marked", "src/analyze.js", "node = node.parent;", "break;", "trace"],
  [
    "values that go into a missing type are forgotten",
    "src/analyze.js",
    "compare(node, (c) => [c.getContextualType(node)]);",
    "void 0",
    "trace",
  ],
  ["broken re-exports are forgotten", "src/analyze.js", "if (gone.length)", "if (false)", "trace"],
  [
    "re-exports are blamed on the first file",
    "src/origin.js",
    "symbol = next.call(checker, symbol);",
    "symbol = undefined;",
    "trace",
  ],
  ["silenced types are counted", "src/analyze.js", "if (!isSilenced(node)) open", "open", "trace"],
  ["Node.js globals are blamed on the package", "src/origin.js", "if (nodeNames.has(head))", "if (false)", "origin"],
  ["Node.js modules are blamed on the package", "src/origin.js", "if (isBuiltin(wanted))", "if (false)", "origin"],
  ["browser types are blamed on the package", "src/origin.js", "if (dom.has(head))", "if (false)", "origin"],
  ["every unknown name is blamed on the project", "src/origin.js", "if (nodeNames.has(head))", "if (true)", "origin"],
  ["peer dependencies are ignored", "src/origin.js", '"peerDependencies"', '"nothing"', "origin"],
  ["wrongly used types are forgotten", "src/analyze.js", " || !!findMisuse(ts, checker, node)", "", "trace"],
  [
    "defaults of type parameters are forgotten",
    "src/origin.js",
    "l.filter((p) => !p.default).length",
    "l.length",
    "trace",
  ],
  ["containers are not opened", "src/analyze.js", "return c.getTypeArguments(", "return [].concat(", "trace"],
  ["a container is blamed for its healthy part", "src/analyze.js", "!isOpened(node) || ", "true || ", "trace"],
  ["errors that tsc shows are reported", "src/analyze.js", "!isVisibleError(node) && ", "", "trace"],
  ["callbacks are forgotten", "src/analyze.js", "compare(node, (c) => exchanged(c, node));", "", "trace"],
  [
    "parameters that a callback ignores are reported",
    "src/analyze.js",
    "parameters(s, own.parameters.length)",
    "parameters(s, 99)",
    "trace",
  ],
  ["helper types lose the mark", "src/analyze.js", "[key: string]: ${m}; ", "", "trace"],
  ["loops lose the mark", "src/analyze.js", "[Symbol.iterator](): IterableIterator<${m}>; ", "", "trace"],
  [
    "damage does not pass through an alias",
    "src/analyze.js",
    "if (damage(outer, aliases.get(alias) ?? [])) news = true;",
    "",
    "trace",
  ],
  [
    "passed-on types are forgotten",
    "src/analyze.js",
    "if (ts.isExportSpecifier(node)) {",
    "if (ts.isExportSpecifier(node)) {\n return;",
    "trace",
  ],
  [
    "misuse is always the package's fault",
    "src/origin.js",
    'if (!provider || provider.dir === owner?.dir) return cause("package", misuse.why',
    'return cause("package", misuse.why',
    "origin",
  ],
  [
    "import aliases are blamed on the package",
    "src/origin.js",
    "ts.isImportEqualsDeclaration(declaration) &&",
    "false &&",
    "origin",
  ],
  ["any text becomes an install command", "src/origin.js", "isPackageName(name) ?", "true ?", "origin"],
  ["missing imports give exit code 0", "src/cli.js", "result.unresolvedImports.length ? 2 : 0", "0", "cli"],
  [
    "only plain imports are looked at",
    "src/analyze.js",
    "else if (ts.isExportDeclaration(node)) module",
    "else if (!ts.isImportDeclaration(node)) return;\n  else if (ts.isExportDeclaration(node)) module",
    "cli",
  ],
  [
    "missing imports look like a clean result",
    "src/report.js",
    "unresolvedImports.length ? NO_ANSWER : CLEAN",
    "CLEAN",
    "cli",
  ],
  ["silenced imports stop the answer", "src/analyze.js", " && !isSilenced(node))", ")", "cli"],
  ["TypeScript 4 is accepted", "src/project.js", "/^[0-4]\\./", "/^x/", "cli"],
  [
    "callbacks written as methods are forgotten",
    "src/analyze.js",
    "|| (ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent))",
    "",
    "trace",
  ],
  [
    "functions that a package hands out are forgotten",
    "src/analyze.js",
    "types.push(own.getReturnType())",
    "void 0",
    "trace",
  ],
  [
    "results that nobody uses are reported",
    "src/analyze.js",
    "if (!(result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)))",
    "",
    "trace",
  ],
  [
    "lost parameters of a function from a package are forgotten",
    "src/analyze.js",
    "[...types, ...parameters(own, s.parameters.length)]",
    "types",
    "trace",
  ],
  ["string as a key is forgotten", "src/origin.js", "key.flags & ts.TypeFlags.String ||", "", "trace"],
  [
    "number as a key is forgotten",
    "src/origin.js",
    "(key.flags & ts.TypeFlags.Number && !target.getNumberIndexType())",
    "false",
    "trace",
  ],
  ["valid number keys are misuse", "src/origin.js", " && !target.getNumberIndexType()", "", "trace"],
  ["a clean result is green with untraced types", "src/report.js", 'untraced ? "yellow" : "green"', '"green"', "cli"],
];

for (const [, file, original] of FAULTS) {
  if (!readFileSync(path.join(root, file), "utf8").includes(original)) throw new Error(`not in ${file}: ${original}`);
}

const copy = mkdtempSync(path.join(tmpdir(), "typesgone-faults-"));
/** @param {string} test */
const passes = (test) =>
  spawnSync(process.execPath, ["--test", `test/${test}.test.js`], {
    cwd: copy,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  }).status === 0;

let missed = 0;
try {
  for (const part of ["bin", "src", "test", "package.json"])
    cpSync(path.join(root, part), path.join(copy, part), { recursive: true });
  symlinkSync(path.join(root, "node_modules"), path.join(copy, "node_modules"));
  // All of them, or for example `trace 1/5` for the first fifth of the faults for test/trace.test.js.
  const [only, slice = "1/1"] = process.argv.slice(2);
  const [part, parts] = slice.split("/").map(Number);
  for (const test of ["cli", "origin", "trace"]) {
    if (only && only !== test) continue;
    if (!passes(test)) throw new Error(`${test}.test.js fails without a fault`);
    for (const [index, [title, file, original, fault]] of FAULTS.filter(([, , , , by]) => by === test).entries()) {
      if (index % parts !== part - 1) continue;
      const target = path.join(copy, file);
      const text = readFileSync(target, "utf8");
      writeFileSync(
        target,
        text.replaceAll(original, () => fault),
      );
      const caught = !passes(test);
      writeFileSync(target, text);
      if (!caught) missed++;
      console.log(`${caught ? "caught" : "MISSED"}  ${title}`);
    }
  }
} finally {
  rmSync(copy, { recursive: true });
}
process.exitCode = missed ? 1 : 0;
