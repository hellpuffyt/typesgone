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

`typescript@7.1.2` has no `createProgram`. The choice was between its new interface and TypeScript 6 as a
dependency. Version 6 was taken: one way of working for all projects. Cross-check with the real `tsc` 7.1.2 on the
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

For false alarms, one project imported 17 entry points of 16 popular packages (zod, hono, drizzle-orm, vite, react, rxjs and others)
without Node.js types: 359 missing names, none reached the code, no report. That file hardly used the
packages, so this is not a false-alarm rate.

## 6. What the deliberate faults found

The fault "skip the check that a place was `any` before" was not caught at first. The reason was a real gap:
`Omit<Missing, "a">` is not `any` but `{ [x: string]: any }`, which accepts every property as well. Such places are
now reported, and a test holds both sides.
