#!/usr/bin/env node
// Node exits with 1 after a crash, and 1 means "found something" here. So the handlers come first,
// and everything that can fail is loaded after them.
/** @param {unknown} error */
function fail(error) {
  const message = error instanceof Error ? (error.name === "UsageError" ? error.message : error.stack) : error;
  const safe = String(message).replace(/[^\n\P{C}]|[\u2028\u2029]/gu, "?");
  try {
    process.stderr.write(`typesgone: ${safe}\n`);
  } finally {
    process.exit(2);
  }
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
// The reader of the pipe is gone, for example `typesgone | head -1`: nobody is left to tell.
process.stdout.on("error", (error) => ("code" in error && error.code === "EPIPE" ? process.exit(2) : fail(error)));

const { main } = await import("../src/cli.js");
process.exitCode = main(process.argv.slice(2));
