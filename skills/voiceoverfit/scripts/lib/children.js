"use strict";

// The programs a run has started (ffmpeg, ffprobe, musicfit), so that a run
// that is stopped stops them too. A signal sent to node alone does not reach
// them, and one that writes a file would go on writing into a folder that
// is being removed. A program started in a process group of its own (with
// `tree`, as musicfit is, which npx runs under a shell of its own) is
// stopped with all it started: by its group, or on Windows by taskkill.

const { spawnSync } = require("node:child_process");

const running = new Map();

function track(child, { tree = false } = {}) {
  running.set(child, tree);
  const done = () => running.delete(child);
  child.once("exit", done);
  child.once("error", done);
  return child;
}

function stopAll() {
  for (const [child, tree] of running) {
    try {
      if (tree && child.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else if (tree && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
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

module.exports = { track, stopAll };
