import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { json, manifest, project, ROOT, run } from "./helper.js";

const APP = 'import { x } from "pkg";\nx.nonsense();\n';
const BROKEN = {
  "pkg/package.json": manifest("pkg"),
  "pkg/index.d.ts": "export declare const x: Gone;",
  "./app.ts": APP,
};

test("the report says where, why and what to do", () => {
  const { status, stdout, stderr } = run(project(BROKEN).dir);
  assert.equal(stderr, "");
  assert.equal(status, 1);
  assert.equal(
    stdout,
    `app.ts:2:1  x
  any, because
  - Gone is not declared in the package or anywhere else
    in pkg 1.2.3, node_modules/pkg/index.d.ts:1
    the package is at fault
    fix: use another version of the package, and report it there

1 place in your code lost type checking.
Checked 1 file with TypeScript 6.0.3.
`,
  );
});

test("a long list is cut in the report and complete in the JSON", () => {
  const { dir } = project({ ...BROKEN, "./app.ts": `import { x } from "pkg";\n${"x.nonsense();\n".repeat(13)}` });
  assert.match(run(dir).stdout, /\.\.\. and 3 more/);
  assert.equal(json(dir).losses.length, 13);
});

test("paths are relative to the folder you are in", () => {
  const { dir } = project(BROKEN);
  const result = json(path.dirname(dir), "-p", path.basename(dir));
  assert.equal(result.losses[0].file, path.join(path.basename(dir), "app.ts"));
});

test("control characters from packages and code never reach the terminal", () => {
  const evil = "\u001b[2J\u009b31m\u202e\u2028";
  const { dir } = project({
    "pkg/package.json": manifest(`pkg${evil}`, { version: `1${evil}\r\n` }),
    "pkg/index.d.ts": `export declare const x: import("./${evil.slice(0, -1)}").A;`,
    "./app.ts": `import { x } from "pkg";\n(x /* ${evil} */).nonsense();\n`,
  });
  for (const args of [[], ["--json"]]) {
    const { status, stdout, stderr } = run(dir, ...args);
    assert.equal(status, 1, stderr);
    assert.ok(stdout.includes("\\u001b[2J") && stdout.includes("\\u202e"));
    assert.doesNotMatch(stdout + stderr, /[^\n\P{C}]|[\u2028\u2029]/u);
  }
  const bad = run(dir, "-p", `no${evil}`);
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /[^\n\P{C}]|[\u2028\u2029]/u);
});

const unanswerable = {
  "no tsconfig.json": [{}, ["-p", "nowhere"], /no such file/],
  "a broken tsconfig.json": [{ "./tsconfig.json": "{ nope" }, [], /tsconfig\.json/],
  "no source files": [{ "./tsconfig.json": '{"include":["none/*.ts"]}' }, [], /No inputs/],
  "a base config that is missing": [
    { "./tsconfig.json": '{"extends":"./gone.json","files":["app.ts"]}' },
    [],
    /gone\.json/,
  ],
  "a config that only has references": [
    { "./tsconfig.json": '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}' },
    [],
    /typesgone -p tsconfig\.app\.json/,
  ],
  "an unknown option": [{}, ["--nope"], /--help/],
};
for (const [title, [files, args, message]] of Object.entries(unanswerable)) {
  test(`${title}: exit code 2 and one clear message`, () => {
    const { status, stdout, stderr } = run(project({ ...BROKEN, ...files }).dir, ...args);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /\n {4}at /);
  });
}

test("a crash never uses the exit code for a finding", () => {
  const copy = mkdtempSync(path.join(tmpdir(), "typesgone-crash-"));
  try {
    for (const part of ["bin", "src", "package.json"])
      cpSync(path.join(ROOT, part), path.join(copy, part), { recursive: true });
    const start = () =>
      spawnSync(process.execPath, [path.join(copy, "bin/typesgone.js")], {
        cwd: project(BROKEN, { ts: null }).dir,
        encoding: "utf8",
      });
    // The dependencies are not installed.
    assert.equal(start().status, 2);
    symlinkSync(path.join(ROOT, "node_modules"), path.join(copy, "node_modules"));
    assert.equal(start().status, 1);
    // An error while analysing, then a file that does not even parse.
    writeFileSync(
      path.join(copy, "src/report.js"),
      'export const escape = String; export function report() { throw new TypeError("boom"); }',
    );
    assert.equal(start().status, 2);
    writeFileSync(path.join(copy, "src/report.js"), "syntax error");
    assert.equal(start().status, 2);
  } finally {
    rmSync(copy, { recursive: true });
  }
});

test("works without a TypeScript in the project", () => {
  const result = json(project(BROKEN, { ts: null }).dir);
  assert.equal(result.status, 1);
  assert.equal(result.projectTypescript, null);
});

test("an option that only a newer TypeScript knows is a warning", () => {
  const result = json(project(BROKEN, { ts: "ts7", options: { optionFromTheFuture: true } }).dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /warning.*optionFromTheFuture/);
});

const importForms = {
  import: 'import { a } from "not-there";\na();\n',
  "export from": 'export { a } from "not-there";\n',
  "export * from": 'export * from "not-there";\n',
  "import = require": 'import a = require("not-there");\na();\n',
  "await import": 'const a = await import("not-there");\na.b();\n',
  "import type": 'let a: import("not-there").A;\n',
};
for (const [title, app] of Object.entries(importForms)) {
  test(`no answer when a module is not found: ${title}`, () => {
    const { status, stdout } = run(project({ "./app.ts": app }).dir);
    assert.equal(status, 2);
    assert.match(stdout, /^No answer: imports are missing\.\n.*cannot find: not-there\n/);
    assert.doesNotMatch(stdout, /No lost type/);
  });
}

test("a finding counts even if another import is missing", () => {
  const { dir } = project({
    ...BROKEN,
    "./app.ts": `import "./style.css"; import "not-there-a";\nimport b from "not-there-b";\n${APP}`,
  });
  const result = json(dir);
  assert.equal(result.status, 1);
  assert.deepEqual(result.unresolvedImports, ["not-there-b"]);
  assert.match(
    run(dir).stdout,
    /1 place in your code lost.*\nYour code imports what TypeScript cannot find: not-there-b/,
  );
});

test("an import that the author silenced is no reason to give no answer", () => {
  const { dir } = project({ "./app.ts": '// @ts-ignore\nconst a = await import("not-there");\nexport { a };\n' });
  assert.equal(run(dir).status, 0);
});

test("never says that an unresolved type is harmless", () => {
  const { dir } = project({ ...BROKEN, "./app.ts": 'import * as pkg from "pkg";\nexport const type = typeof pkg;\n' });
  const { status, stdout } = run(dir);
  assert.equal(status, 0);
  assert.equal(
    stdout,
    "No lost type was found.\nChecked 1 file with TypeScript 6.0.3.\n1 other unresolved type in packages was not traced to your code.\n",
  );
});

test("a TypeScript before version 5 gets no answer", () => {
  const old = { "typescript/package.json": { name: "typescript", version: "4.9.5" } };
  const { status, stderr } = run(project({ ...BROKEN, ...old }, { ts: null }).dir);
  assert.equal(status, 2);
  assert.match(stderr, /TypeScript 4\.9\.5.*needs version 5/);
});

test("a clean result is green only if every type was traced", () => {
  const colour = (/** @type {Record<string, any>} */ files) =>
    spawnSync(process.execPath, [path.join(ROOT, "bin/typesgone.js")], {
      cwd: project(files).dir,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: undefined, FORCE_COLOR: "1" },
    }).stdout;
  const app = { "./app.ts": 'import * as pkg from "pkg";\nexport const type = typeof pkg;\n' };
  assert.match(colour({ "./app.ts": "export {};" }), /^\u001b\[32mNo lost type was found/);
  assert.match(colour({ ...BROKEN, ...app }), /^\u001b\[33mNo lost type was found/);
});

test("reports in colour only when asked to by the terminal", () => {
  const { dir } = project(BROKEN);
  const forced = spawnSync(process.execPath, [path.join(ROOT, "bin/typesgone.js")], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: undefined, FORCE_COLOR: "1" },
  });
  assert.match(forced.stdout, /\u001b\[33m    the package is at fault/);
  assert.doesNotMatch(run(dir).stdout, /\u001b/);
});

test("--help and --version", () => {
  assert.match(run(ROOT, "--help").stdout, /^Usage: typesgone/);
  assert.equal(run(ROOT, "--version").stdout, "0.1.0\n");
});
