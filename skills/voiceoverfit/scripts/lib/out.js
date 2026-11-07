"use strict";

// The output folder. A run writes into a hidden folder next to it and moves
// its files in only once everything is made, so a run that fails, or is
// stopped, leaves the folder as it was. Only the names a run of that kind
// writes are replaced; anything else in the folder stays.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function slug(file) {
  const base = path.basename(String(file).replace(/[\\/]+$/, "")).replace(/\.[^.]+$/, "");
  // Letters of any script are kept; what a folder name cannot hold is not.
  const cleaned = base
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return cleaned || "voice";
}

// Whether the folder can be made and written, checked before any work: the
// nearest folder that exists has to be one, and writable.
function writable(dir) {
  let at = path.resolve(dir);
  while (!fs.existsSync(at)) at = path.dirname(at);
  try {
    if (!fs.statSync(at).isDirectory()) throw Object.assign(new Error(`${at} is a file`), { code: "ENOTDIR" });
    fs.accessSync(at, fs.constants.W_OK);
  } catch (err) {
    const why = { EACCES: "permission denied", EPERM: "permission denied", EROFS: "the disk is read-only", ENOTDIR: "a file is in the way" }[err.code] || err.message;
    throw new Error(`Cannot write to ${dir}: ${why}`);
  }
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error(`Cannot write to ${dir}: a file is in the way`);
}

// A file given to read must not be one the run writes over.
function guardInputs(dir, names, inputs) {
  const target = path.resolve(dir);
  for (const input of inputs.filter(Boolean)) {
    const full = path.resolve(input);
    for (const name of names) {
      if (full === path.join(target, name)) throw new Error(`${input} is a file this run writes in ${dir}. Copy it elsewhere first, or pick another folder with --out.`);
    }
  }
}

const live = new Set();
let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  const stop = (signal, code) => {
    for (const s of live) s.abort();
    process.exit(code);
  };
  process.once("SIGINT", () => stop("SIGINT", 130));
  process.once("SIGTERM", () => stop("SIGTERM", 143));
}

// stage(dir, names): a hidden folder to write in, then finish() to move the
// files into `dir`, or abort() to leave no trace.
function stage(dir, names) {
  const target = path.resolve(dir);
  const parent = path.dirname(target);
  const made = [];
  let at = parent;
  while (!fs.existsSync(at)) {
    made.unshift(at);
    at = path.dirname(at);
  }
  fs.mkdirSync(parent, { recursive: true });
  // Inside the folder when it is there already, so only it has to be
  // writable; next to it when the run makes it.
  const home = fs.existsSync(target) ? target : parent;
  const work = path.join(home, `.voiceoverfit-${process.pid}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(work);
  const temp = path.join(work, ".work");
  fs.mkdirSync(temp);
  const state = {
    dir: target,
    work,
    temp,
    file: (name) => path.join(work, name),
    tempFile: (name) => path.join(temp, name),
    finish() {
      fs.rmSync(temp, { recursive: true, force: true });
      if (!fs.existsSync(target)) fs.renameSync(work, target);
      else {
        for (const name of names) {
          const from = path.join(work, name);
          const to = path.join(target, name);
          if (fs.existsSync(from)) {
            if (fs.existsSync(to) && fs.statSync(to).isDirectory()) fs.rmSync(to, { recursive: true, force: true });
            fs.renameSync(from, to);
          } else if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true });
        }
        fs.rmSync(work, { recursive: true, force: true });
      }
      live.delete(state);
    },
    abort() {
      fs.rmSync(work, { recursive: true, force: true });
      // Folders made for this run alone go too, when nothing else is in them.
      for (const folder of [...made].reverse()) {
        try {
          fs.rmdirSync(folder);
        } catch {
          break;
        }
      }
      live.delete(state);
    },
  };
  live.add(state);
  hook();
  return state;
}

module.exports = { slug, writable, guardInputs, stage };
