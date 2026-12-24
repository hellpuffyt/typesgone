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
    ["findings exit with 0", "src/cli.js", "result.losses.length ? 1 : 0", "0", "cli"],
    ["the report is not escaped", "src/report.js", "lines.map(escape)", "lines", "cli"],
    ["the JSON is not escaped", "src/cli.js", "escape(JSON.stringify(result))", "JSON.stringify(result)", "cli"],
    ["error messages are not escaped", "bin/typesgone.js", "${safe}", "${message}", "cli"],
    ["config errors are ignored", "src/project.js", "if (fatal)", "if (false)", "cli"],
    ["missing imports are not mentioned", "src/analyze.js", "if (notFound.size)", "if (false)", "cli"],
    ["every any is reported as lost", "src/analyze.js", "if (!ids.length || ", "if (", "trace"],
    ["typed code is reported as lost", "src/analyze.js", "if (!isUnchecked(type(checker))) return;", "", "trace"],
    [
        "mapped types are forgotten",
        "src/analyze.js",
        "if (!isUnchecked(type(checker)))",
        "if (!isAny(type(checker)))",
        "trace",
    ],
    ["only the missing member of a union is marked", "src/analyze.js", "outer = outer.parent;", "break;", "trace"],
    [
        "values that go into a missing type are forgotten",
        "src/analyze.js",
        "compare(node, (c) => c.getContextualType(node))",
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
    ["silenced types are counted", "src/analyze.js", "if (!/@ts-(ignore|expect-error)/.test(above)) ", "", "trace"],
    ["Node.js globals are blamed on the package", "src/origin.js", "if (nodeNames.has(head))", "if (false)", "origin"],
    ["Node.js modules are blamed on the package", "src/origin.js", "if (isBuiltin(wanted))", "if (false)", "origin"],
    ["browser types are blamed on the package", "src/origin.js", "if (dom.has(head))", "if (false)", "origin"],
    ["every unknown name is blamed on the project", "src/origin.js", "if (nodeNames.has(head))", "if (true)", "origin"],
    ["peer dependencies are ignored", "src/origin.js", '"peerDependencies"', '"nothing"', "origin"],
];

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
    const only = process.argv[2];
    for (const test of ["cli", "origin", "trace"]) {
        if (only && only !== test) continue;
        if (!passes(test)) throw new Error(`${test}.test.js fails without a fault`);
        for (const [title, file, original, fault, by] of FAULTS) {
            if (by !== test) continue;
            const target = path.join(copy, file);
            const text = readFileSync(target, "utf8");
            if (!text.includes(original)) throw new Error(`not in ${file}: ${original}`);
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
