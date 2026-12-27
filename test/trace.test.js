import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { compareWithTsc, json, manifest, project, VERSIONS } from "./helper.js";

const names = (result) => result.causes.map((c) => c.name).sort();

const PKG = `
export interface Good { ok: number }
export type Message = Good | GoneMessage;
export function stream(): AsyncGenerator<Message, void>;
export function list(): Promise<GoneItem[]>;
export function listen(callback: (event: GoneEvent) => void): void;
export function configure(options: { retry: number; proxy: GoneProxy }): void;
export function good(): Good;
export function deliberate(): any;
export function make(): GoneFactory;
export declare const table: { row: GoneRow; count: number };
export declare const typed: typeof goneValue;
export declare class Client { get(): GoneReply; close(): void }
export type Pick2<T> = T extends { ok: infer R } ? R : never;
export declare const unused: NeverUsed;
export declare const part: Omit<GoneBase, "a"> | undefined;
export declare function same<T extends GoneLimit>(value: T): T;
`;

const APP = `import * as pkg from "pkg";
import type { Message } from "pkg";
for await (const m of pkg.stream()) { // lost
  m.nonsense.deeper(); // lost
}
const [first] = await pkg.list(); // lost
first!.nonsense(); // lost
pkg.listen((event) => { // lost
  event.nonsense(); // lost
});
pkg.configure({ retry: 1, proxy: { nonsense: true } }); // lost
pkg.configure({ retry: "x", // checked
  proxy: 5 }); // lost
const { row, // lost
  count } = pkg.table;
row.nonsense(); // lost
count.nonsense(); // checked
pkg.typed.nonsense(); // lost
new pkg.Client().get().nonsense(); // lost
new pkg.Client().nonsense(); // checked
pkg.make()().nonsense(); // lost
pkg.good().nonsense(); // checked
pkg.good().ok.nonsense(); // checked
pkg.deliberate().nonsense();
let later: Message; // lost
const wrong: string = pkg.good(); // checked
pkg.part!.nonsense.deeper(); // lost
pkg.same(5).nonsense(); // checked
`;

for (const ts of VERSIONS) {
  test(`finds every place that ${ts} does not check, and no other`, () => {
    const result = compareWithTsc(
      project({ "pkg/package.json": manifest("pkg"), "pkg/index.d.ts": PKG, "./app.ts": APP }, { ts }),
    );
    assert.deepEqual(names(result), [
      "GoneBase",
      "GoneEvent",
      "GoneFactory",
      "GoneItem",
      "GoneMessage",
      "GoneProxy",
      "GoneReply",
      "GoneRow",
      "goneValue",
    ]);
    assert.ok(result.causes.every((c) => c.fault === "package" && c.package === "pkg" && c.version === "1.2.3"));
    assert.equal(result.untraced, 2);
    assert.match(result.typescript, ts === "ts5" ? /^5\.9/ : /^6\.0/);
  });
}

test("names the missing type behind each place, with its line", () => {
  const { dir } = project({ "pkg/package.json": manifest("pkg"), "pkg/index.d.ts": PKG, "./app.ts": APP });
  const result = json(dir);
  const at = (line) =>
    result.losses
      .filter((l) => l.line === line)
      .flatMap((l) => l.causes.map((id) => `${result.causes[id].name}:${result.causes[id].line}`));
  assert.deepEqual(at(4), ["GoneMessage:3"]);
  assert.deepEqual(at(11), ["GoneProxy:7"]);
  assert.deepEqual(at(19), ["GoneReply:13"]);
});

test("a union with two missing types names both", () => {
  const { dir } = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": "export declare const x: { a: 1 } | GoneA | GoneB;",
    "./app.ts": 'import { x } from "pkg";\nx.nonsense();\n',
  });
  assert.deepEqual(names(json(dir)), ["GoneA", "GoneB"]);
});

for (const ts of VERSIONS) {
  test(`follows re-exports from files that ${ts} cannot find`, () => {
    const made = project(
      {
        "pkg/package.json": manifest("pkg"),
        // No file extension: fine for a bundler, not found with "module": "nodenext".
        "pkg/index.d.ts": `export { Box, type Shape as Form } from "./box"; export { default } from "./box"; export { middle } from "./middle.js"; export { fine } from "./fine.js";`,
        "pkg/box.d.ts":
          "export declare class Box { size: number } export interface Shape { a: 1 } export default function f(): Shape;",
        "pkg/middle.d.ts": `import { middle } from "./deep"; export { middle };`,
        "pkg/deep.d.ts": "export declare const middle: number;",
        "pkg/fine.d.ts": "export declare const fine: number;",
        "./app.ts": `import make, { Box, middle, fine, type Form } from "pkg";
const box = new Box(); // lost
box.nonsense(); // lost
const form: Form = 5; // lost
make().nonsense(); // lost
middle.nonsense(); // lost
fine.nonsense(); // checked
`,
      },
      { ts },
    );
    const result = compareWithTsc(made);
    assert.deepEqual(names(result), ["Box", "Shape", "default", "middle"]);
    const middle = result.causes.find((c) => c.name === "middle");
    assert.equal(middle.file, "node_modules/pkg/middle.d.ts", "blames the file where the trail ends");
    assert.equal(middle.from, "./deep");
    assert.ok(result.causes.every((c) => c.fault === "package"));
  });
}

test("a type computed from a missing value is traced too", () => {
  const made = project({
    "schema/package.json": manifest("schema"),
    "schema/index.d.ts": "export interface Schema<T> { out: T } export type infer<S extends Schema<any>> = S['out'];",
    "pkg/package.json": manifest("pkg", { dependencies: { schema: "1" } }),
    "pkg/index.d.ts": `import * as z from "schema";
export type User = z.infer<typeof goneSchema>;
export type Part = GoneTable["row"];
export declare const user: User; export declare const part: Part;`,
    "./app.ts": 'import { user, part } from "pkg";\nuser.nonsense(); // lost\npart.nonsense(); // lost\n',
  });
  assert.deepEqual(names(compareWithTsc(made)), ["GoneTable", "goneSchema"]);
});

test("traces through everyday code", () => {
  const made = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": `import { Base } from "./gone";
export declare class Child extends Base { own: number }
export declare function wrap<T>(value: T): GoneWrap<T>;
export declare const record: Record<string, GoneValue>;
export declare const pair: [GoneFirst, number];
export type Box<T = GoneDefault> = { value: T };
export declare const box: Box;`,
    "./app.ts": `import * as pkg from "pkg";
new pkg.Child().nonsense.deeper; // checked
pkg.wrap(1).nonsense.deeper; // lost
const waited = (await Promise.all([pkg.wrap(1)]))[0]; // lost
const spread = { ...pkg.pair[0], own: 1 }; // lost
spread.nonsense.deeper; // lost
const either = pkg.record.a ?? 5; // lost
either.nonsense.deeper; // lost
pkg.pair[1].nonsense; // checked
let value: pkg.Box["value"]; // lost
const wrong: number = pkg.box.value; // lost
`,
  });
  compareWithTsc(made);
});

test("packages behind links, as pnpm installs them", () => {
  const made = project({
    ".pnpm/pkg@1/node_modules/pkg/package.json": manifest("pkg", { dependencies: { dep: "1" } }),
    ".pnpm/pkg@1/node_modules/pkg/index.d.ts": `import { Found, Gone } from "dep"; export declare const found: Found; export declare const x: Gone;`,
    ".pnpm/pkg@1/node_modules/dep/package.json": manifest("dep"),
    ".pnpm/pkg@1/node_modules/dep/index.d.ts": "export interface Found { a: 1 }",
    "./app.ts": 'import { found, x } from "pkg";\nfound.nonsense(); // checked\nx.nonsense(); // lost\n',
  });
  symlinkSync(".pnpm/pkg@1/node_modules/pkg", path.join(made.dir, "node_modules/pkg"));
  const [cause] = compareWithTsc(made).causes;
  assert.deepEqual([cause.fault, cause.package], ["version", "pkg"]);
});

for (const ts of VERSIONS) {
  test(`looks inside containers, callbacks and helper types with ${ts}`, () => {
    const made = project(
      {
        "pkg/package.json": manifest("pkg"),
        "pkg/index.d.ts": `export interface Good { type: "p"; a: 1 }
export declare function list(): Promise<GoneItem[]>;
export declare function each(callback: (item: GoneArgument) => void): void;
export declare function ask(callback: () => GoneAnswer): void;
export declare const picked: Pick<GonePicked, "a">;
export type Message = Good | GoneMessage;
export type Part = Extract<Message, { type: "p" }>;
export type Same = NonNullable<Part>;
export declare function next(): Same;
export declare const map: Map<string, GoneEntry>;
export declare const hook: () => GoneHook;
export declare const fine: { list: Good[]; map: Map<string, Good> };
export declare function on(handlers?: { data?(item: GoneData): void; make?(): GoneMade; ok?(good: Good): void }): void;
export declare const make: () => GoneResult;
export declare const take: (item: GoneTaken) => void;`,
        "./app.ts": `import * as pkg from "pkg";
interface Mine { zzz: string }
const mine: Mine[] = await pkg.list(); // lost
mine[0]!.zzz.length;
pkg.each((item: Mine) => void item.zzz.length); // lost
const handler = (item: Mine) => void item.zzz;
pkg.each(handler); // lost
pkg.each(() => {});
pkg.ask(() => 5); // lost
pkg.picked.a.nonsense.deeper; // lost
pkg.next().nonsense.deeper; // lost
const entries: Map<string, Mine> = pkg.map; // lost
const [state, setState] = pkg.hook(); // lost
setState(state.nonsense); // lost
const later = state.nonsense; // lost
later.deeper; // lost
for (const one of later) one.nonsense; // lost
const waited = await later; // lost
waited.nonsense; // lost
const good: Mine[] = pkg.fine.list; // checked
const goodMap: Map<string, Mine> = pkg.fine.map; // checked
pkg.on({ data(item: Mine) { item.zzz.length } }); // lost
pkg.on({ make() { return 5; } }); // lost
const data = (item: Mine) => void item.zzz;
pkg.on({ data }); // lost
pkg.on({ ok(good: Mine) {} }); // checked
pkg.on({ data() {} });
({ data(item: Mine) { item.zzz.length } });
const made: () => Mine = pkg.make; // lost
const taken: (item: Mine) => void = pkg.take; // lost
const ignored: () => void = pkg.make;
`,
      },
      { ts },
    );
    const result = compareWithTsc(made);
    assert.deepEqual(names(result), [
      "GoneAnswer",
      "GoneArgument",
      "GoneData",
      "GoneEntry",
      "GoneHook",
      "GoneItem",
      "GoneMade",
      "GoneMessage",
      "GonePicked",
      "GoneResult",
      "GoneTaken",
    ]);
    assert.equal(result.untraced, 0);
  });

  test(`finds types that exist but are used wrongly with ${ts}`, () => {
    const made = project(
      {
        "dep/package.json": manifest("dep", { version: "2.0.0" }),
        "dep/index.d.ts": `export interface Options { kept: number; open: any }
export interface Plain { p: number }
export interface Two<A, B, C = B> { a: A; b: B; c: C }
export declare const value: { v: number };`,
        "pkg/package.json": manifest("pkg", { dependencies: { dep: "*" } }),
        "pkg/index.d.ts": `import { Options, Plain, Two, value } from "dep";
export declare const removed: Options["removed"];
export declare const either: Options["kept" | "removed"];
export declare const byNumber: Options[number];
export declare const byString: Options[string];
export declare const notGeneric: Plain<string>;
export declare const viaImport: import("dep").Plain<string>;
export declare const tooFew: Two<string>;
export declare const tooMany: Two<1, 2, 3, 4>;
export declare const notType: value;
export declare const bytes: Promise<Array<Plain<string>>>;
export declare const enough: Two<string, number>;
export declare const kept: Options["kept"];
export declare const deliberate: Options["open"];`,
        "./app.ts": `import * as pkg from "pkg";
pkg.removed.nonsense.deeper; // lost
pkg.either.nonsense.deeper; // lost
pkg.byNumber.nonsense.deeper; // lost
pkg.byString.nonsense.deeper; // lost
pkg.notGeneric.nonsense.deeper; // lost
pkg.viaImport.nonsense.deeper; // lost
pkg.tooFew.nonsense.deeper; // lost
pkg.tooMany.nonsense.deeper; // lost
pkg.notType.nonsense.deeper; // lost
(await pkg.bytes)[0]!.nonsense.deeper; // lost
pkg.enough.nonsense; // checked
pkg.kept.nonsense; // checked
pkg.deliberate.nonsense.deeper;
`,
      },
      { ts },
    );
    const result = compareWithTsc(made);
    assert.ok(result.causes.every((c) => c.fault === "version" && /dep 2\.0\.0/.test(c.why) && c.package === "pkg"));
  });
}

test("a deliberate any next to a missing type is not blamed on it", () => {
  const { dir } = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": `export type Open = any;
export declare const open: Open; export declare const openList: Promise<any[]>; export declare const record: Record<string, any>;
export declare function each(callback: (item: any) => void): void;
export declare const picked: Pick<Open, "a">; export declare const extracted: Extract<Open | string, { a: 1 }>;
export type Loose<A, B = A> = any; export declare const loose: Loose<string>; export declare const key: { a: any }["a"];
export declare const byNumber: any[][number]; export declare const byString: Record<string, any>[string];
export declare const both: { open: any; gone: Gone };`,
    "./app.ts": `import * as pkg from "pkg";
pkg.open.a.b; (await pkg.openList)[0].a.b; pkg.record.a.b; pkg.each((item: string) => item); pkg.picked.a.b;
(pkg.extracted as any).a; pkg.both.open.a.b; pkg.loose.a.b; pkg.key.a.b; pkg.byNumber.a.b; pkg.byString.a.b;
pkg.both.gone.a.b;
`,
  });
  assert.deepEqual(
    json(dir).losses.map((l) => `${l.line} ${l.text}`),
    ["4 pkg.both.gone"],
  );
});

test("a file that only passes a lost type on", () => {
  const made = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": "export declare const x: Gone; export type T = Gone; export declare const fine: number;",
    "./app.ts": `export { fine } from "pkg";
export { x } from "pkg"; // lost
export type { T } from "pkg"; // lost
`,
  });
  compareWithTsc(made);
});

test("a healthy package gives no report", () => {
  const made = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": `export type Json = string | number | { [k: string]: Json };
export declare function parse<T = unknown>(text: string): T;
export declare const loose: Record<string, any>;
export type Maybe<T> = T extends string ? any : T;
export declare const maybe: Maybe<"x">;
export * as self from "./index.js";`,
    "./app.ts":
      'import { parse, loose, maybe, self } from "pkg";\nloose.a.nonsense(); maybe.nonsense(); self.loose.b.c();\nparse("1").nonsense(); // checked\n',
  });
  const result = compareWithTsc(made);
  assert.equal(result.untraced, 0);
});

test("missing types that the author silenced are not counted, but still traced", () => {
  const { dir } = project({
    "pkg/package.json": manifest("pkg"),
    "pkg/index.d.ts": `// @ts-ignore
export type Quiet = import("nowhere").A;
// @ts-ignore
export declare const reached: import("nowhere").B;
export declare const loud: GoneLoud;`,
    "./app.ts": 'import { reached } from "pkg";\nreached.nonsense();\n',
  });
  const result = json(dir);
  assert.deepEqual(names(result), ["B"]);
  assert.equal(result.untraced, 1);
});

test("declaration files of the project itself are checked too", () => {
  const { dir } = project({
    "./own.d.ts": "export declare const own: GoneOwn;",
    "./app.ts": 'import { own } from "./own.js";\nown.nonsense();\n',
  });
  const [cause] = json(dir).causes;
  assert.equal(cause.package, "app");
  assert.equal(cause.fix, "correct this declaration file");
});
