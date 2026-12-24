import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TSC = { ts5: "ts5/bin/tsc", ts6: "typescript/bin/tsc", ts7: "ts7/lib/tsc.js" };
const FOLDER = { ts5: "ts5", ts6: "typescript", ts7: "ts7" };
export const VERSIONS = /** @type {const} */ (["ts5", "ts6", "ts7"]);

const base = realpathSync(mkdtempSync(path.join(tmpdir(), "typesgone-test-")));
after(() => rmSync(base, { recursive: true, force: true }));
let number = 0;

/** Writes a project. A key such as "pkg/index.d.ts" without "./" is a file in node_modules. */
export function project(files, { ts = "ts6", options = {} } = {}) {
    const dir = path.join(base, `p${number++}`);
    const put = (name, text) => {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), typeof text === "string" ? text : JSON.stringify(text));
    };
    put("package.json", { name: "app", type: "module" });
    put("tsconfig.json", {
        compilerOptions: {
            strict: true,
            skipLibCheck: true,
            module: "nodenext",
            target: "es2023",
            lib: ["es2023"],
            types: [],
            noEmit: true,
            ...options,
        },
        include: ["*.ts"],
    });
    for (const [name, text] of Object.entries(files)) put(name.startsWith("./") ? name : `node_modules/${name}`, text);
    mkdirSync(path.join(dir, "node_modules"), { recursive: true });
    if (ts) symlinkSync(path.join(ROOT, "node_modules", FOLDER[ts]), path.join(dir, "node_modules/typescript"));
    return { dir, ts };
}

export function manifest(name, more = {}) {
    return { name, version: "1.2.3", type: "module", types: "./index.d.ts", ...more };
}

export function run(dir, ...args) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(ROOT, "bin/typesgone.js"), ...args], {
        cwd: dir,
        encoding: "utf8",
    });
    return { status, stdout, stderr };
}

export function json(dir, ...args) {
    const result = run(dir, "--json", ...args);
    assert.ok(result.stdout, result.stderr);
    return { ...JSON.parse(result.stdout), status: result.status, stderr: result.stderr };
}

/** The lines of app.ts that the project's real tsc rejects. */
export function rejectedLines({ dir, ts }) {
    const { stdout, error } = spawnSync(
        process.execPath,
        [path.join(ROOT, "node_modules", TSC[ts]), "-p", ".", "--pretty", "false"],
        { cwd: dir, encoding: "utf8" },
    );
    assert.ifError(error);
    return [...stdout.matchAll(/^app\.ts\((\d+),/gm)].map((m) => Number(m[1]));
}

const lines = (dir, marker) =>
    readFileSync(path.join(dir, "app.ts"), "utf8")
        .split("\n")
        .flatMap((text, i) => (text.includes(marker) ? [i + 1] : []));

/**
 * Every line of app.ts with "// lost" holds nonsense. The real tsc has to accept it, which proves that checking
 * is lost there, and typesgone has to report it. A line with "// checked" holds the same kind of nonsense:
 * tsc has to reject it, and typesgone has to stay silent.
 */
export function compareWithTsc(made) {
    const lost = lines(made.dir, "// lost");
    const checked = lines(made.dir, "// checked");
    assert.deepEqual([...new Set(rejectedLines(made))], checked, "the fixture is wrong: tsc rejects other lines");
    const result = json(made.dir);
    assert.deepEqual([...new Set(result.losses.map((l) => l.line))], lost);
    assert.equal(result.status, lost.length ? 1 : 0);
    return result;
}
