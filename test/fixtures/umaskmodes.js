"use strict";

// Loaded with node --require before the command line in the tests: runs the
// kit under the umask UMASK (in octal), and with MODES_TO, as the run makes
// its hidden folder's .work, writes the modes of that folder and of .work
// there as JSON, so a test reads them at that moment, not by watching.

const fs = require("node:fs");
const path = require("node:path");

if (process.env.UMASK) process.umask(parseInt(process.env.UMASK, 8));
const mkdirSync = fs.mkdirSync;
let done = false;
fs.mkdirSync = function (at) {
  const made = mkdirSync.apply(this, arguments);
  if (!done && process.env.MODES_TO && path.basename(String(at)) === ".work") {
    done = true;
    const work = path.dirname(String(at));
    fs.writeFileSync(process.env.MODES_TO, JSON.stringify({ work: fs.statSync(work).mode, temp: fs.statSync(String(at)).mode }));
  }
  return made;
};
