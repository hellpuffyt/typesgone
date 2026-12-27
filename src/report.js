import { styleText } from "node:util";

const LIMIT = 10;
const CLEAN = "No lost type was found.";
const NO_ANSWER = "No answer: imports are missing.";

/**
 * Names, messages and source text come from other people's packages. Without this, a control character in
 * one of them could move the cursor, change colours or hide text in the terminal.
 * @param {string} text
 */
export function escape(text) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (c) =>
    [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
  );
}

const FAULT = {
  package: "the package is at fault",
  setup: "your project lacks these types",
  version: "two packages do not fit together",
};

/** @param {ReturnType<typeof import("./analyze.js").analyze>} result */
export function report(result) {
  const { losses, causes, untraced, unresolvedImports, files, typescript, projectTypescript } = result;
  const other = projectTypescript && projectTypescript !== typescript ? ` (your project has ${projectTypescript})` : "";
  const checked = `Checked ${count(files, "file")} with TypeScript ${typescript}${other}.`;
  const rest = untraced
    ? `${count(untraced, "other unresolved type")} in packages ${untraced === 1 ? "was" : "were"} not traced to your code.`
    : "";
  /** @type {string[]} */
  const lines = [];

  /** @type {Map<string, typeof losses>} */
  const groups = new Map();
  for (const loss of losses) groups.set(loss.causes.join(), [...(groups.get(loss.causes.join()) ?? []), loss]);
  for (const group of groups.values()) {
    const places = group.slice(0, LIMIT).map((l) => `${l.file}:${l.line}:${l.column}`);
    const width = Math.max(...places.map((p) => p.length));
    group.slice(0, LIMIT).forEach((l, i) => lines.push(`${places[i].padEnd(width)}  ${short(l.text)}`));
    if (group.length > LIMIT) lines.push(`... and ${group.length - LIMIT} more (all of them: --json)`);
    lines.push("  any, because");
    for (const c of group[0].causes.map((id) => causes[id])) {
      lines.push(`  - ${c.name || c.from} ${c.why}`);
      lines.push(`    in ${c.package}${c.version ? ` ${c.version}` : ""}, ${c.file}:${c.line}`);
      lines.push(`    ${FAULT[c.fault]}`, `    fix: ${c.fix}`);
    }
    lines.push("");
  }
  if (losses.length) lines.push(`${count(losses.length, "place")} in your code lost type checking.`);
  else lines.push(unresolvedImports.length ? NO_ANSWER : CLEAN);
  if (unresolvedImports.length) {
    lines.push(`Your code imports what TypeScript cannot find: ${unresolvedImports.join(", ")}`);
    lines.push(
      "Nothing from there was checked. Install the dependencies, and build the packages of a monorepo, first.",
    );
  }
  lines.push(checked, ...(rest ? [rest] : []));
  return `${lines.map((line) => color(escape(line), untraced)).join("\n")}\n`;
}

/** Colours only a real terminal, and respects NO_COLOR. Runs after `escape`. @param {string} line @param {number} untraced */
function color(line, untraced) {
  const paint = (/** @type {"red" | "yellow" | "green"} */ name, /** @type {string} */ text) =>
    styleText(name, text, { stream: process.stdout });
  if (/^\d+ places? in your code lost/.test(line)) return paint("red", line);
  if (line === NO_ANSWER) return paint("red", line);
  if (line === CLEAN) return paint(untraced ? "yellow" : "green", line);
  return Object.values(FAULT).includes(line.trim()) ? paint("yellow", line) : line;
}

/** @param {number} n @param {string} what */
const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** @param {string} text */
function short(text) {
  const line = text.replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
