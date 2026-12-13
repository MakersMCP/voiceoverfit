"use strict";

// Loaded with node --require before the command line in the tests: the move
// of the new cues.json into the output folder fails, as a file held open by
// another program fails on Windows, and so does putting back the earlier
// VOICE.md, so the run has to keep its work folder. With FAIL_KEPT set, the
// rename of that folder to its kept name fails too.

const fs = require("node:fs");
const path = require("node:path");

const real = fs.renameSync;
fs.renameSync = function (from, to) {
  const busy = () => Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), { code: "EBUSY" });
  const intoRun = to.includes(".voiceoverfit-") || to.startsWith("/proc/self/fd/");
  if (path.basename(to) === "cues.json" && !intoRun) throw busy();
  if (from.includes(`${path.sep}.old${path.sep}`) && path.basename(from) === "VOICE.md") throw busy();
  if (process.env.FAIL_KEPT && path.basename(to).startsWith("voiceoverfit-kept-")) throw busy();
  return real.apply(this, arguments);
};
