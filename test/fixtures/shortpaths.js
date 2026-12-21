"use strict";

// Loaded with node --require in the tests: the system as macOS is, whose
// longest path is 1023 bytes, where Linux's is 4095. Each of fs's calls the
// kit looks at a path or makes one by fails for a longer one as macOS has it
// fail, with ENAMETOOLONG, before any folder in it is looked at.

const fs = require("node:fs");

const MOST = 1023;
for (const name of ["lstatSync", "statSync", "mkdirSync", "mkdtempSync", "renameSync", "openSync", "accessSync", "writeFileSync", "readFileSync"]) {
  const own = fs[name];
  fs[name] = function (...args) {
    const far = args.slice(0, name === "renameSync" ? 2 : 1).find((arg) => typeof arg === "string" && Buffer.byteLength(arg) > MOST);
    if (far !== undefined) throw Object.assign(new Error(`ENAMETOOLONG: name too long, ${name.replace("Sync", "")} '${far}'`), { code: "ENAMETOOLONG", errno: -63, syscall: name.replace("Sync", ""), path: far });
    return own.apply(this, args);
  };
}
