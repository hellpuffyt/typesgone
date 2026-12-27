# Changelog

## 0.1.0 (27 December 2026)

First version.

- Lists the places in a project where an unresolved package type removed type checking, and the type behind each:
  names that lead nowhere, wrong numbers of type arguments and removed properties.
- Says whether the package, the project's setup or a pair of versions is at fault.
- Works for projects with TypeScript 5, 6 and 7.
- `--json` for scripts. Exit codes 0, 1 and 2. Missing imports without a finding give 2.
