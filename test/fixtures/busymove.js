"use strict";

// Loaded with node --require before the command line in the tests: the run
// takes this machine for Windows, and a rename of the work folder or of a
// new clean.json into the output folder is refused three times, as Windows
// refuses one while a virus scanner reads a file that was just written,
// then goes through.

Object.defineProperty(process, "platform", { value: "win32" });

const fs = require("node:fs");
const path = require("node:path");

const real = fs.renameSync;
const refused = new Map();
fs.renameSync = function (from, to) {
  const held = (path.basename(from).startsWith(".voiceoverfit-") && !to.includes(".voiceoverfit-")) || (path.basename(to) === "clean.json" && !to.includes(".voiceoverfit-"));
  const key = `${from}>${to}`;
  if (held && (refused.get(key) || 0) < 3) {
    refused.set(key, (refused.get(key) || 0) + 1);
    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: path.basename(to) === "clean.json" ? "EBUSY" : "EPERM" });
  }
  return real.apply(this, arguments);
};
