# JSON output

`typesgone --json` prints one line with one object. The exit code is the same as without `--json`.

| Field                             | Meaning                                                                                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `losses[]`                        | Places in your code, one for each line and set of causes                                                                                                          |
| `losses[].file`, `line`, `column` | The file relative to the current folder; line and column start at 1                                                                                               |
| `losses[].text`                   | The code at that place                                                                                                                                            |
| `losses[].causes[]`               | Positions in `causes`, starting at 0                                                                                                                              |
| `causes[]`                        | The missing types that reach your code                                                                                                                            |
| `causes[].name`                   | The name that leads nowhere                                                                                                                                       |
| `causes[].from`                   | The module in its import, or `null` for a name without an import                                                                                                  |
| `causes[].package`, `version`     | The package that uses the name                                                                                                                                    |
| `causes[].file`, `line`           | Where it does                                                                                                                                                     |
| `causes[].fault`                  | `package`, `setup` or `version`. See [verdicts.md](verdicts.md)                                                                                                   |
| `causes[].why`, `fix`             | Text for people. It can change in any version                                                                                                                     |
| `untraced`                        | Unresolved types in packages that were not traced to your code, without those that the author silenced with `@ts-ignore`. It does not mean that they are harmless |
| `unresolvedImports[]`             | Modules that your code imports and TypeScript cannot find. If there are any and `losses` is empty, the exit code is 2                                             |
| `files`                           | How many of your files were checked                                                                                                                               |
| `typescript`, `projectTypescript` | The version used for the analysis, and the one in your project or `null`                                                                                          |
| `warnings[]`                      | Problems that can make the answer incomplete. They also go to standard error                                                                                      |

Control characters and characters that change the text direction are written as `\uXXXX`. After parsing you
have the original text, so be careful if you print it.
