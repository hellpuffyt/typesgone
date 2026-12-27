# Engineering journal

Decisions, rejected approaches and evidence for version 0.1.0, 24 December 2026.

## 1. Is there room for this tool?

Searched on GitHub (repositories and issues), npm and the web, with separate words such as `skipLibCheck`,
`type-coverage`, `dts check`, `typescript any unresolved`. Nothing found joins the errors hidden inside packages to
the places in the user's code. One repository named `skiplibcheck` is an explanation, not a tool. Its author
describes the same fault: a type "may slip into your code base" as `any`. typescript-eslint is the nearest
neighbour, see section 4. No package was named `typesgone` on npm.

## 2. Two questions before any tool code

**Can a lost type be traced to the user's code?** Following declarations by hand would mean rebuilding inference.
Instead, a throwaway script replaced each unresolved type with a uniquely marked one, in memory, and compared the
types of all expressions before and after. On claude-agent-sdk 0.3.198 it traced `message` in
`for await (const message of query(...))` through an async generator to exactly the two undeclared names that
[issue 363](https://github.com/anthropics/claude-agent-sdk-typescript/issues/363) gives. With 0.3.358 it found nothing.

**Can "the package is broken" be told from "the project lacks types"?** Both versions were checked without Node.js
types, with a use of `a.uuid`, whose type comes from Node's `crypto`. The two undeclared names got the verdict
`package`, `UUID` got `setup`, in the same report. With Node.js types, `UUID` was gone and the rest stayed.

## 3. TypeScript 7

`typescript@7.1.2` has no `createProgram`. It has a new interface (`typescript/sync` and others), which was not
examined. TypeScript 6 as a dependency gives one way of working for all projects, so that was taken. Cross-check with the real `tsc` 7.1.2 on the
broken package: it reports 28 missing names with `skipLibCheck` off; typesgone finds 2 that reach the code and 26
that do not.

## 4. Neighbours, run on the same file

The file, with claude-agent-sdk 0.3.198 and TypeScript 5.9.3:

```ts
for await (const message of query({ prompt: "hi" })) {
  console.log(message.thisFieldDoesNotExist.atAll());
}
```

- typescript-eslint 8.77.0, `recommendedTypeChecked`: `Unsafe member access .thisFieldDoesNotExist on a type that
cannot be resolved` and `Unsafe call of a type that could not be resolved`. Right place, no cause.
- type-coverage 2.31.3, `--detail --strict`: did not list `message`. It listed one `null!` in the test file.

## 5. Published packages

| Package                     | What typesgone says                                                | Compared with                                         |
| --------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------- |
| claude-agent-sdk 0.3.198    | two undeclared names in `SDKMessage`, `package`                    | issue 363, same names                                 |
| claude-agent-sdk 0.3.358    | nothing                                                            | `tsc` rejects the same line                           |
| @databricks/appkit 0.96.0   | `index_d_exports` is not exported by `./workspace-client/index.js` | issue 739, same export                                |
| @handlebars/parser 2.2.4    | `./ast` is not found, `package`                                    | issue 40, same file                                   |
| supabase-js 2.121.0, no DOM | `Blob`, `setup`                                                    | issue 2974; with Node.js types `tsc` rejects the line |
| @cfpb/design-system-react   | nothing                                                            | `tsc` itself reports the import, so nothing is silent |

For false alarms, one file of about 60 lines used 16 popular packages in earnest (zod, valibot, hono, drizzle-orm,
supabase-js, query-core, vite, react, commander, fastify, kysely, ioredis, undici, octokit, openai, rxjs), with
TypeScript 5.9.3, browser and Node.js types. Result: nothing lost, and `tsc` had no errors. typesgone took 11 s, `tsc` 3 s.
One file is not a false-alarm rate.

Then the browser and Node.js types were removed, and nonsense was put into five of the places in question:

| Code                                         | typesgone | typescript-eslint | `tsc` after the types are back |
| -------------------------------------------- | --------- | ----------------- | ------------------------------ |
| `c.json({ a: 1 }).nonsense.deeper` (hono)    | reported  | reported          | error                          |
| `new Redis().get({ nonsense: true })`        | reported  | silent            | error                          |
| `request({ nonsense: true })` (undici)       | reported  | silent            | error                          |
| `new Agent({ connect: { nonsense: true } })` | reported  | silent            | error                          |
| `new Redis().expire("a", ...)`, first value  | reported  | silent            | not probed                     |

The check was repeated with the current version, after the changes in section 7: the healthy file still gives
nothing lost, and 33 unresolved types that were not traced. Without browser and Node.js types there are 7 places.
The new one is the result of `parseBody()` of hono, `Record<string, string | File>`: `tsc` accepts nonsense on its
values without the types and rejects it with them.

## 6. What the deliberate faults found

The fault "skip the check that a place was `any` before" was not caught at first. The reason was a real gap:
`Omit<Missing, "a">` is not `any` but `{ [x: string]: any }`, which accepts every property as well. Such places are
now reported, and a test holds both sides.

The runner itself was wrong once: a later change of the report made one of its patterns outdated, and only the run
from a fresh clone showed it. It now checks all patterns before it starts.

Later, "defaults of type parameters are forgotten" was not caught. Such a mistake would blame a deliberate
`type Loose<A, B = A> = any` on the package. A test holds this now.

## 7. What an independent review found

A review of the first version found three serious gaps. All three are fixed, and the examples are tests now.

- **Types that exist, used wrongly.** `Buffer<ArrayBuffer>` with @types/node 20, or `Uint8Array<ArrayBuffer>` with
  TypeScript 5.6, also becomes `any`, and the tool knew only names that lead nowhere. The review found this with
  current versions of sharp, @msgpack/msgpack, @noble/hashes and uint8array-extras. The verdict for these is `version`.
- **Damage inside arrays, callbacks and helper types.** The tool did not see it, and yet the summary said that the
  type "does not reach your code". It now looks inside, and the summary says only what was not traced.
- **Exit code 0 when dependencies are not installed.** A test had fixed this wrong result in place. It is 2 now.

Smaller ones: an install command was printed for any text that a package used as a module name, and TypeScript 4 was
analysed without a warning. 22 of the new tests fail with the old source.

Some gaps stay, and the README lists them. We ran one file with such places through typescript-eslint 8.77.0,
`recommendedTypeChecked`:

| Code, with a type `Missing` from the package             | typesgone | typescript-eslint |
| -------------------------------------------------------- | --------- | ----------------- |
| `const x: Mine = pkg.objectWithOneMissingProperty`       | silent    | silent            |
| `class A implements pkg.Face`, its method gets a Missing | silent    | silent            |
| `const x: pkg.Box<Mine> = pkg.boxOfMissing`              | silent    | reported          |
| `pkg.missing * 2`                                        | reported  | silent            |
| `const x = pkg.objectWithOneMissingProperty.a.zzz`       | reported  | reported          |

A second review found three more false "fine" answers, all with exit code 0. They are fixed and tested:

- a callback written as a method, as in `on({ data(message: Mine) {} })`
- a function from the package that you assign to a function type of your own
- `Options[string]` and `Options[number]` on a type without such an index

The same review ran 37 healthy packages in two dense files, and the source of `ky` (31 files): no false alarm. We
repeated these three runs after the fixes with the same result.

## 8. Test runs

macOS 27.0.1 (arm64), Node.js 24.19.0, from a fresh clone, `npm test`:

```text
ℹ tests 76
ℹ pass 76
ℹ fail 0
```

Linux (Debian container, arm64), Node.js 22.24.0, `npm test`:

```text
# tests 76
# pass 76
# fail 0
```

`npm run faults` on macOS: 47 of 47 caught. The trace and verdict tests also passed once with TypeScript 5.0.4 in
place of 5.9.3, with the target lowered to `es2022`, which is the newest that 5.0 knows.

Not run: x64 machines, Windows, Yarn Plug'n'Play, and the workflow on GitHub. Coverage was not measured.
