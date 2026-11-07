"use strict";

// The programs a run has started (ffmpeg, ffprobe, musicfit), so that a run
// that is stopped stops them too. A signal sent to node alone does not reach
// them, and one that writes a file would go on writing into a folder that
// is being removed. A program that starts programs of its own (with `tree`,
// as musicfit is, which npx runs under a shell of its own) is stopped with
// all it started: each process below it, found with ps, or on Windows by
// taskkill. It stays in the process group the run is in, as a supervisor
// that stops the group, or keeps only its group alive, expects.

const { spawnSync } = require("node:child_process");

const running = new Map();

function track(child, { tree = false } = {}) {
  running.set(child, tree);
  const done = () => running.delete(child);
  child.once("exit", done);
  child.once("error", done);
  return child;
}

// Every process below `pid`, as ps lists them: its children, theirs, and so on.
function descendants(pid) {
  let listed = "";
  try {
    listed = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5000 }).stdout || "";
  } catch {
    return [];
  }
  const below = new Map();
  for (const line of listed.split("\n")) {
    const [p, parent] = line.trim().split(/\s+/).map(Number);
    if (!(p > 0) || !(parent >= 0)) continue;
    if (!below.has(parent)) below.set(parent, []);
    below.get(parent).push(p);
  }
  const all = [];
  const walk = (p) => {
    for (const c of below.get(p) || []) {
      if (all.includes(c)) continue;
      all.push(c);
      walk(c);
    }
  };
  walk(pid);
  return all;
}

function stopAll() {
  for (const [child, tree] of running) {
    try {
      if (tree && child.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else if (tree && child.pid) {
        // Listed before any is stopped: a process whose parent ends goes to
        // another parent, and would not be found below it after.
        const below = descendants(child.pid);
        child.kill("SIGKILL");
        for (const p of below) {
          try {
            process.kill(p, "SIGKILL");
          } catch {
            // Gone already.
          }
        }
      } else child.kill("SIGKILL");
    } catch {
      // Already gone; the child itself, at least, is stopped.
      try {
        child.kill("SIGKILL");
      } catch {
        // Gone.
      }
    }
  }
  running.clear();
}

module.exports = { track, stopAll, descendants };
