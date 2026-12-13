"use strict";

// Loaded with node --require before the command line in the tests: the run
// takes this machine for Windows, and every removal of its work folder
// (BUSY_RM=work) or of the .work folder in it (BUSY_RM=temp) is refused, as
// Windows refuses one while a virus scanner or a sync client still holds a
// file in it.

require("./win32");

const fs = require("node:fs");
const path = require("node:path");

for (const method of ["rmSync", "rmdirSync"]) {
  const real = fs[method];
  fs[method] = function (at) {
    const name = path.basename(String(at));
    const held = process.env.BUSY_RM === "temp" ? name === ".work" : name.startsWith(".voiceoverfit-");
    if (held) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${at}'`), { code: "EBUSY" });
    return real.apply(this, arguments);
  };
}
