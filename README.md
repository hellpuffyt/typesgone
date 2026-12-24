# typesgone

A package's type file names a type that does not exist, TypeScript hides that error, and your code is no longer checked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/package-fault-dark.png">
  <img src="docs/images/package-fault-light.png" width="823" alt="app.ts uses tree.bodyy.push, a property that does not exist. tsc prints no errors. typesgone prints: app.ts:3:7 tree and app.ts:4:1 tree are any, because AST.Program comes from './ast', which TypeScript cannot find, in @handlebars/parser 2.2.4. The package is at fault. 2 places in your code lost type checking.">
</picture>

With `skipLibCheck: true`, a very common setting, TypeScript does not report errors inside packages. A type
that it cannot find becomes `any`, and so does everything built from it. typesgone lists the places in _your_
code that lost checking, the missing type behind each, and who has to fix it: the package or your project.

This happens in real packages. Examples from their own issue lists:
[claude-agent-sdk](https://github.com/anthropics/claude-agent-sdk-typescript/issues/363),
[Databricks AppKit](https://github.com/databricks/appkit/issues/739),
[@handlebars/parser](https://github.com/handlebars-lang/handlebars-parser/issues/40),
[supabase-js](https://github.com/supabase/supabase-js/issues/2974).

## Install

You need Node.js 22.13 or later, on macOS or Linux. The package is not on npm.

```sh
git clone https://github.com/hellpuffyt/typesgone.git
cd typesgone
npm ci --omit=dev --ignore-scripts
npm install --global .
```

## 60-second example

The project in the picture is in this repository, with the real package:

```sh
cd examples/package-fault
npm ci --ignore-scripts
npx tsc
typesgone
```

`tsc` prints nothing. typesgone prints what you see above. In your own project, install its dependencies
and run `typesgone` in the folder with `tsconfig.json`.

The fault is not always in the package. Here the package is fine, and the project does not load the types
that it needs:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/setup-fault-dark.png">
  <img src="docs/images/setup-fault-light.png" width="807" alt="app.ts uses photo.sizee, a property that does not exist. tsc prints no errors. typesgone prints: photo is any, because Blob is a browser type that Node.js has too, and this project does not load it. Your project lacks these types. Fix: add node to types, or add DOM to lib, in tsconfig.json.">
</picture>

| Option                 | Meaning                                                             |
| ---------------------- | ------------------------------------------------------------------- |
| `-p`, `--project PATH` | The `tsconfig.json` to use, or its folder.                          |
| `--json`               | One JSON object with every place. See [docs/json.md](docs/json.md). |

| Exit code | Meaning                                                                    |
| --------- | -------------------------------------------------------------------------- |
| 0         | No lost type was found.                                                    |
| 1         | At least one place in your code lost checking.                             |
| 2         | The question could not be answered: no usable `tsconfig.json`, or a crash. |

## How it works

1. It loads your project with TypeScript and finds every type name in a declaration file that leads nowhere.
2. In memory, it replaces each of them with a type that has a unique mark, and loads the project again.
3. What was `any` before and has a mark now is a place that lost checking. The mark says which missing type
   did it.

TypeScript's own inference does the tracing, so it works through generics, unions, callbacks, `await` and
re-exports. An `any` that somebody wrote on purpose never gets a mark. No file is changed.

To decide who is at fault, it looks at where the name should have come from: a file of the package, a
dependency in its `package.json`, Node.js, the browser or a newer JavaScript version.
[docs/verdicts.md](docs/verdicts.md) has the rules.

## What it does not do

- **It finds missing types, not wrong ones.** A type that exists but became looser in an upgrade is not
  reported, and neither is a deliberate `any`.
- **It can miss a place.** It shows where a missing type enters your code. What you compute from it later, or
  what a complicated conditional type makes of it, can be unchecked too without being listed.
- **"The package is at fault" is a judgement from its files.** With `"module": "nodenext"`, for example, a
  package written for bundlers only gets this verdict.
- **TypeScript 7 projects are analysed with TypeScript 6.** typesgone uses the older programming interface, which
  version 7 does not have. Projects with version 5 or 6 are analysed with their own copy. The two can differ in
  details. Tested with 5.0.4, 5.9.3 and 6.0.3; it also uses a few internal functions of TypeScript, so a new version can break it.
- **It sees `.ts`, `.tsx` and what else your `tsconfig.json` lists**, not code inside `.vue`, `.svelte` or
  `.astro` files. A `tsconfig.json` that only has `references` has to be checked one project at a time.
- **It loads your project twice**, so it needs more time and memory than `tsc`.
- **Windows is not tested.**

## Comparison with neighbours

Checked on 24 December 2026.

| Tool                                                                                   | What it does                                                                  | Difference                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [typescript-eslint](https://typescript-eslint.io/rules/no-unsafe-member-access/)       | Its `no-unsafe-*` rules report the use of "a type that could not be resolved" | If you use its type-checked rules, you already get a warning where you read such a value. They do not name the package or the missing type, and in our test they said nothing about unchecked values that you pass to a package. |
| `tsc --skipLibCheck false`                                                             | Prints every error in every package                                           | It does not say which errors touch your code. One package in our tests gave 28 errors, and two of them mattered.                                                                                                                 |
| [Are the types wrong?](https://github.com/arethetypeswrong/arethetypeswrong.github.io) | Checks how one package resolves, for its author                               | Looks at a package, not at your code.                                                                                                                                                                                            |
| [type-coverage](https://github.com/plantain-00/type-coverage)                          | Counts `any` in your code                                                     | In our test, version 2.31.3 with `--strict` did not count a type that was lost this way.                                                                                                                                         |

The [measurements](docs/ENGINEERING_JOURNAL.md#4-neighbours-run-on-the-same-file) are in the journal.

## Tests

```sh
npm ci --ignore-scripts
npm test
npm run faults
```

The tests ask the real `tsc`, versions 5.9, 6.0 and 7.1: each line that typesgone reports holds nonsense that
`tsc` accepts, and the same nonsense on a healthy type has to be rejected. `npm run faults` puts 21 deliberate
faults into the source, one at a time, and the tests have to fail for each. It takes several minutes.

## Licence

[MIT](LICENSE). It uses [TypeScript](https://github.com/microsoft/TypeScript) (Apache-2.0) and
[@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) (MIT).
