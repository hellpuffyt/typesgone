import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** @typedef {typeof import("typescript")} TS */

const require = createRequire(import.meta.url);

export class UsageError extends Error {
  name = "UsageError";
}

/**
 * The project's own TypeScript gives the same answers as its tsc. TypeScript 7 has no createProgram,
 * so there (and without a local TypeScript) the bundled version 6 is used.
 * @param {string} dir
 * @returns {{ ts: TS, bundled: boolean, projectVersion: string | null }}
 */
function loadTypeScript(dir) {
  const local = createRequire(path.join(dir, "noop.js"));
  let projectVersion = null;
  try {
    projectVersion = String(JSON.parse(readFileSync(local.resolve("typescript/package.json"), "utf8")).version);
  } catch {
    // No TypeScript in the project.
  }
  if (/^[0-4]\./.test(projectVersion ?? ""))
    throw new UsageError(`this project has TypeScript ${projectVersion}. typesgone needs version 5 or later`);
  const bundled = !/^[56]\./.test(projectVersion ?? "");
  return { ts: bundled ? require("typescript") : local("typescript"), bundled, projectVersion };
}

/** @param {string} project */
export function loadProject(project) {
  let config = path.resolve(project);
  if (existsSync(config) && statSync(config).isDirectory()) config = path.join(config, "tsconfig.json");
  if (!existsSync(config)) throw new UsageError(`no such file: ${config}`);
  // Packages are found under their real path, so everything has to be.
  config = realpathSync(config);
  const dir = path.dirname(config);
  const { ts, bundled, projectVersion } = loadTypeScript(dir);

  const text = (/** @type {import("typescript").Diagnostic} */ d) =>
    ts.flattenDiagnosticMessageText(d.messageText, " ");
  const { config: json, error } = ts.readConfigFile(config, ts.sys.readFile);
  if (error) throw new UsageError(`${config}: ${text(error)}`);
  const parsed = ts.parseJsonConfigFileContent(json, ts.sys, dir, { noEmit: true }, config);
  if (!parsed.fileNames.length && parsed.projectReferences?.length) {
    const first = path.relative(process.cwd(), parsed.projectReferences[0].path);
    throw new UsageError(
      `${config} only points to other projects. Check them one by one, for example: typesgone -p ${first}`,
    );
  }
  // The bundled version may not know an option of a newer TypeScript. That alone is no reason to stop.
  const unknownOption = (/** @type {import("typescript").Diagnostic} */ d) =>
    bundled && [5023, 5025, 6046].includes(d.code);
  const fatal = parsed.errors.find((d) => !unknownOption(d));
  if (fatal) throw new UsageError(`${config}: ${text(fatal)}`);
  return {
    ts,
    projectVersion,
    dir,
    files: parsed.fileNames,
    options: parsed.options,
    warnings: parsed.errors.map(text),
  };
}
