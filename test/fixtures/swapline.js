"use strict";

// Loaded with node --require before the command line in the tests: around
// every ffprobe or ffmpeg the run starts that reads SWAP_TO, by its name or
// through a descriptor it inherits, and whose arguments hold SWAP_WHEN,
// renames SWAP_FROM over SWAP_TO, keeping SWAP_TO aside, and puts both back
// once that program ends, as another user who can write a shared folder
// might swap a link in and out while the run works: each look the run takes
// by the name between two reads finds the file it told, and each read the
// link. Each swap adds a line to SWAP_MARK.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const spawn = cp.spawn;
const to = process.env.SWAP_TO;
const from = process.env.SWAP_FROM;
const kept = `${to}.kept`;
// SWAP_TO as a name and as its descriptor's link reads back, which has
// every link of the folders above it followed.
const names = new Set([to, path.join(fs.realpathSync(path.dirname(to)), path.basename(to))]);

// The files a program's arguments name: by a name, or by a descriptor it
// inherits (/proc/self/fd/N), read back to its file here.
function reads(args, stdio) {
  return args.map((a) => {
    const m = /^\/proc\/self\/fd\/(\d+)$/.exec(String(a));
    if (!m) return path.resolve(String(a));
    try {
      return fs.readlinkSync(`/proc/self/fd/${stdio[Number(m[1])]}`);
    } catch {
      return null;
    }
  });
}

let inside = 0;
cp.spawn = function (program, args, options) {
  const when = process.env.SWAP_WHEN;
  const ff = /^ff(mpeg|probe)$/.test(path.basename(String(program))) && Array.isArray(args) && !args.includes("-version") && !args.includes("-h");
  if (!ff || (when && !args.includes(when)) || !reads(args, (options && options.stdio) || []).some((f) => names.has(f))) return spawn.apply(this, arguments);
  if (inside++ === 0) {
    fs.renameSync(to, kept);
    fs.renameSync(from, to);
    fs.appendFileSync(process.env.SWAP_MARK, "swapped\n");
  }
  const child = spawn.apply(this, arguments);
  let ended = false;
  const back = () => {
    if (ended) return;
    ended = true;
    if (--inside === 0) {
      fs.renameSync(to, from);
      fs.renameSync(kept, to);
    }
  };
  child.once("exit", back);
  child.once("error", back);
  return child;
};
