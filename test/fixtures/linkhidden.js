"use strict";

// Loaded with node --require before the command line in the tests: right
// after the run makes its hidden folder, renames it away and puts a link to
// LINK_TO under its name, as another user who may change the folder it
// stands in could, so a test sees the run refuse to open a folder through
// the link.

const fs = require("node:fs");
const path = require("node:path");

const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
const mkdirSync = fs.mkdirSync;
let done = false;
fs.mkdirSync = function (at) {
  const made = mkdirSync.apply(this, arguments);
  if (!done && own.test(path.basename(String(at)))) {
    done = true;
    fs.renameSync(String(at), `${String(at)}.moved`);
    fs.symlinkSync(process.env.LINK_TO, String(at));
  }
  return made;
};
