"use strict";

// Loaded with node --require before the command line in the tests: as the
// run makes musicfit's own folder, puts a file where the run's copy of
// voice.wav goes, so a test sees that copy refused in its words.

const fs = require("node:fs");
const path = require("node:path");

const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = function () {
  const at = mkdtempSync.apply(this, arguments);
  if (/^voiceoverfit-music-/.test(path.basename(at))) fs.writeFileSync(path.join(at, "voice.wav"), "in the way\n");
  return at;
};
