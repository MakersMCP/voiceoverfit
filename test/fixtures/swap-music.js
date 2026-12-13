"use strict";

// Loaded with node --require before the command line in a test: as the run
// hands the music over to musicfit with a hard link, the track SWAP_MUSIC
// names is written over with an HLS playlist first, as another program
// could put one in the place of the track the run told.

const fs = require("node:fs");
const path = require("node:path");

const real = fs.linkSync;
fs.linkSync = function (from) {
  if (process.env.SWAP_MUSIC && path.resolve(String(from)) === fs.realpathSync(process.env.SWAP_MUSIC)) {
    fs.writeFileSync(process.env.SWAP_MUSIC, "#EXTM3U\n#EXTINF:1,\nother.wav\n");
  }
  return real.apply(this, arguments);
};
