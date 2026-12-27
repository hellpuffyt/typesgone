# Who is at fault

"This package names a type that does not exist" and "this project does not load the types that the package
needs" look the same to TypeScript. typesgone follows the name to the last file that still knows it, and
then uses the first rule that fits.

If the type exists but is used in a way that it does not allow, the name does not matter. This is the case for a
wrong number of type arguments (`Uint8Array<ArrayBuffer>` with TypeScript 5.6), for a property that is not there
(`Options["removed"]`, or `Options[string]` without such an index) and for a value used as a type:

| The type is from | Verdict                                               |
| ---------------- | ----------------------------------------------------- |
| another package  | `version`: the installed versions do not fit together |
| the same package | `package`                                             |

If the name comes from an import:

| It comes from                                                             | Verdict                                               |
| ------------------------------------------------------------------------- | ----------------------------------------------------- |
| a module that exists, in the same package, but has no such name           | `package`                                             |
| a module that exists, in another package, but has no such name            | `version`: the installed versions do not fit together |
| a module that your project declares without types (`declare module "x";`) | `setup`                                               |
| Node.js, for example `node:fs`                                            | `setup`: install or load `@types/node`                |
| a file of the package, or the package itself, that is not found           | `package`                                             |
| a peer dependency                                                         | `setup`: install it, or its types                     |
| a listed dependency that is not installed                                 | `setup`: your installation is incomplete              |
| a dependency that has code but no types                                   | `package`: it should bring the types with it          |
| anything else                                                             | `package`: it uses something that it does not list    |

If the name has no import:

| It is                                                                     | Verdict                 |
| ------------------------------------------------------------------------- | ----------------------- |
| a name in a namespace that exists elsewhere, for example a new `NodeJS.X` | `version`               |
| part of JavaScript or of the browser (TypeScript's own `lib` files)       | `setup`: change `lib`   |
| a Node.js global (`@types/node`)                                          | `setup`: `@types/node`  |
| a well-known global such as `React`, `JSX`, `Bun` or `jest`               | `setup`                 |
| in a file with `/// <reference types="x" />`, and `x` is not found        | as for an import of `x` |
| anything else                                                             | `package`               |

The lists of browser, JavaScript and Node.js names come from the versions of TypeScript and `@types/node` that
typesgone brings with it. The well-known globals are a short list in
[src/origin.js](../src/origin.js), so a global from a less known package can be blamed on the wrong side.

An install command is only suggested for a valid package name. If the package does not list the name, check first
that the package on npm is the right one: the name can belong to somebody else.

A type that reaches your code is reported with every verdict: in all three cases your code is not checked.
