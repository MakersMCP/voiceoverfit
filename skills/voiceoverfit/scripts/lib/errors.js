"use strict";

// A wrong argument found only once the files are read or the folder is
// looked at, such as --length next to a video or an --out folder that holds
// another tool's report. The command line exits with 2 for it, as it does
// for a wrong argument found before any work.

const fs = require("node:fs");
const path = require("node:path");

class ArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArgumentError";
    this.exitCode = 2;
  }
}

// A file read whole as text (the cues, a words file, a script) that is far
// larger than any of its kind, `most` bytes, is refused before it is read:
// a video given there by mistake would be held in memory twice over first,
// and one past 512 MB would end the run with V8's own words. `what` says
// what the flag takes, and `kind` names a file of that kind.
function refuseLarge(file, { most, kind, what }) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    // Not there, or a folder: the read says so.
    return;
  }
  if (size > most) throw new ArgumentError(`${path.basename(file)} is ${Math.round(size / 1048576)} MB, far more than ${kind} holds; ${what}`);
}

module.exports = { ArgumentError, refuseLarge };
