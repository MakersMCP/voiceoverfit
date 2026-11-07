"use strict";

// The programs a run has started (ffmpeg, ffprobe, musicfit), so that a run
// that is stopped stops them too. A signal sent to node alone does not reach
// them, and one that writes a file would go on writing into a folder that
// is being removed.

const running = new Set();

function track(child) {
  running.add(child);
  const done = () => running.delete(child);
  child.once("exit", done);
  child.once("error", done);
  return child;
}

function stopAll() {
  for (const child of running) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }
  running.clear();
}

module.exports = { track, stopAll };
