"use strict";

// Loaded with node --require before the command line in the tests: the move
// of the new cues.json into the output folder fails, as a file held open by
// another program fails on Windows, and so does putting back the earlier
// VOICE.md, so the run has to keep its work folder. With FAIL_KEPT set, the
// rename of that folder to its kept name fails too.

const fs = require("node:fs");
const path = require("node:path");

// A name through a folder the run holds by its descriptor, as Linux reaches
// it, by that folder's own name.
const named = (at) => String(at).replace(/^\/proc\/self\/fd\/\d+/, (held) => fs.readlinkSync(held));

const real = fs.renameSync;
fs.renameSync = function (from, to) {
  const busy = () => Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), { code: "EBUSY" });
  const intoRun = named(to).includes(".voiceoverfit-");
  if (path.basename(to) === "cues.json" && !intoRun) throw busy();
  if (from.includes(`${path.sep}.old${path.sep}`) && path.basename(from) === "VOICE.md") throw busy();
  if (process.env.FAIL_KEPT && path.basename(to).startsWith("voiceoverfit-kept-")) throw busy();
  return real.apply(this, arguments);
};
