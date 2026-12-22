"use strict";

// Loaded with node --require before the command line in a test: as the run
// makes its copy of the music for musicfit, a new file named music in
// musicfit's own folder, the track SWAP_MUSIC names is written over with an
// HLS playlist first, as another program could put one in the place of the
// track the run told. With SWAP_QUIET, one of the track's own size, its time
// put back after, as a program that keeps a file's time leaves it.

const fs = require("node:fs");

// A path by the name of the folder it lies in, where the run gives it by a
// descriptor it holds that folder by.
const named = (file) => String(file).replace(/^\/proc\/self\/fd\/\d+(?=\/)/, (at) => fs.readlinkSync(at));
const real = fs.promises.open;
fs.promises.open = function (file, flags, ...rest) {
  if (process.env.SWAP_MUSIC && typeof flags === "number" && flags & fs.constants.O_EXCL && /[\\/]voiceoverfit-music-[^\\/]+[\\/]music(\.|$)/.test(named(file))) {
    const was = fs.statSync(process.env.SWAP_MUSIC);
    const list = "#EXTM3U\n#EXTINF:1,\nother.wav\n";
    fs.writeFileSync(process.env.SWAP_MUSIC, process.env.SWAP_QUIET ? list.padEnd(was.size, "\n") : list);
    if (process.env.SWAP_QUIET) fs.utimesSync(process.env.SWAP_MUSIC, was.atime, was.mtime);
  }
  return real.call(this, file, flags, ...rest);
};
