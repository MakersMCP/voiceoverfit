"use strict";

// Loaded with node --require before the command line in a test: as the run
// makes its copy of the music for musicfit, a new file named music in
// musicfit's own folder, the track SWAP_MUSIC names is written over with an
// HLS playlist first, as another program could put one in the place of the
// track the run told.

const fs = require("node:fs");

const real = fs.promises.open;
fs.promises.open = function (file, flags, ...rest) {
  if (process.env.SWAP_MUSIC && typeof flags === "number" && flags & fs.constants.O_EXCL && /[\\/]voiceoverfit-music-[^\\/]+[\\/]music(\.|$)/.test(String(file))) {
    fs.writeFileSync(process.env.SWAP_MUSIC, "#EXTM3U\n#EXTINF:1,\nother.wav\n");
  }
  return real.call(this, file, flags, ...rest);
};
