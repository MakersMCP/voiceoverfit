"use strict";

// Loaded with node --require before the command line in the tests: says on
// stderr wherever the run hashes a file in its own work folder, one it has
// just written, with cues' wholeSumOf, which reads on the main thread, where
// cues' writtenSumOf reads it without holding that thread.

const path = require("node:path");
const cues = require(path.resolve(__dirname, "../../skills/voiceoverfit/scripts/lib/cues"));
const sync = cues.wholeSumOf;
cues.wholeSumOf = function (file) {
  if (/[\\/]\.voiceoverfit-\d+-[0-9a-f]{6}[\\/]|^\/proc\/self\/fd\/\d+\//.test(String(file))) process.stderr.write(`wholeSumOf read ${path.basename(String(file))} in the run's work folder\n`);
  return sync.apply(this, arguments);
};
