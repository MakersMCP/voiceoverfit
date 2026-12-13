"use strict";

// Loaded with node --require before the command line in the tests: right
// before the run makes its hidden folder its own (mode 0700), writes a file
// into it, as another user could while mkdir's mode let them, so a test
// sees the run stop rather than use the folder.

const fs = require("node:fs");
const path = require("node:path");

const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
let done = false;
const plant = (at) => {
  if (done || !own.test(path.basename(at))) return;
  done = true;
  fs.writeFileSync(path.join(at, "planted.txt"), "put in before the run made the folder its own\n");
};
const fchmodSync = fs.fchmodSync;
fs.fchmodSync = function (fd, mode) {
  if (mode === 0o700) {
    try {
      plant(fs.readlinkSync(`/proc/self/fd/${fd}`));
    } catch {
      // Not a folder this machine names so.
    }
  }
  return fchmodSync.apply(this, arguments);
};
const chmodSync = fs.chmodSync;
fs.chmodSync = function (at, mode) {
  if (mode === 0o700) plant(String(at));
  return chmodSync.apply(this, arguments);
};
