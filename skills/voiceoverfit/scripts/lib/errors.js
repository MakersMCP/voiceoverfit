"use strict";

// A wrong argument found only once the files are read or the folder is
// looked at, such as --length next to a video or an --out folder that holds
// another tool's report. The command line exits with 2 for it, as it does
// for a wrong argument found before any work.

class ArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArgumentError";
    this.exitCode = 2;
  }
}

module.exports = { ArgumentError };
