"use strict";

// Loaded with node --require before the command line in the tests: as the
// run writes its mark in musicfit's own folder, puts a file where the run's
// copy of voice.wav goes, so a test sees that copy refused in its words.

const fs = require("node:fs");
const path = require("node:path");

// A path by the name of the folder it lies in, where the run gives it by a
// descriptor it holds that folder by.
const named = (file) => String(file).replace(/^\/proc\/self\/fd\/\d+(?=\/)/, (at) => fs.readlinkSync(at));
const writeFileSync = fs.writeFileSync;
fs.writeFileSync = function (file) {
  const at = path.dirname(named(file));
  if (path.basename(String(file)) === ".voiceoverfit" && /^voiceoverfit-music-/.test(path.basename(at))) writeFileSync(path.join(at, "voice.wav"), "in the way\n");
  return writeFileSync.apply(this, arguments);
};
