import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.js";
import { UsageError } from "./project.js";
import { escape, report } from "./report.js";

const HELP = `Usage: typesgone [-p <tsconfig.json or folder>] [--json]

Finds package types that silently became any in your code, and the missing type behind each.

  -p, --project   the tsconfig.json to use, or its folder (default: the current folder)
      --json      print one JSON object
      --version   print the version
  -h, --help      print this help

Exit code: 0 nothing found, 1 something found, 2 the question could not be answered.
`;

/** @param {string[]} args */
export function main(args) {
    const values = options(args);
    if (values.help) {
        process.stdout.write(HELP);
        return 0;
    }
    if (values.version) {
        const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
        process.stdout.write(`${version}\n`);
        return 0;
    }
    const result = analyze(values.project ?? ".");
    // JSON.stringify leaves some control and direction characters as they are.
    process.stdout.write(values.json ? `${escape(JSON.stringify(result))}\n` : report(result));
    for (const warning of result.warnings) process.stderr.write(`typesgone: warning: ${escape(warning)}\n`);
    return result.losses.length ? 1 : 0;
}

/** @param {string[]} args */
function options(args) {
    try {
        return parseArgs({
            args,
            options: {
                project: { type: "string", short: "p" },
                json: { type: "boolean" },
                version: { type: "boolean" },
                help: { type: "boolean", short: "h" },
            },
        }).values;
    } catch (error) {
        throw new UsageError(`${/** @type {Error} */ (error).message}\nTry: typesgone --help`);
    }
}
