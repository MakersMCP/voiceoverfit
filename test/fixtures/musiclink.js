"use strict";

// Loaded with node --require before the command line in the tests: as the
// run makes music/ in its own folder to take musicfit's files back into,
// puts a link to MUSIC_LINK_TO where the copy of cues.json goes, so a test
// sees the copy refused rather than written through the link.

const fs = require("node:fs");
const path = require("node:path");

const mkdirSync = fs.mkdirSync;
let done = false;
fs.mkdirSync = function (at) {
  const made = mkdirSync.apply(this, arguments);
  const name = String(at);
  if (!done && path.basename(name) === "music" && (name.startsWith("/proc/self/fd/") || name.includes(".voiceoverfit-"))) {
    done = true;
    fs.symlinkSync(process.env.MUSIC_LINK_TO, path.join(name, "cues.json"));
  }
  return made;
};
