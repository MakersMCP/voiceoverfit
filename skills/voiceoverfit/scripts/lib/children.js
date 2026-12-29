"use strict";

// The programs a run has started (ffmpeg, ffprobe, musicfit), so that a run
// that is stopped stops them too. A signal sent to node alone does not reach
// them, and one that writes a file would go on writing into a folder that
// is being removed. A program that starts programs of its own (with `tree`,
// as musicfit is, which runs ffmpeg) is stopped with all it started: each
// process below it, found with ps. It stays in the process group the run is
// in, as a supervisor that stops the group, or keeps only its group alive,
// expects. On Windows taskkill stops any program with all below it, as the
// ffmpeg.exe that Chocolatey puts on PATH starts the real one, which went on
// writing without it until 0.3.2. ps and taskkill are started by the
// whole path found in PATH's absolute folders (program.js), never by their
// bare names, which the system looked up itself, in the folder the run was
// in too, where with "." or an empty entry on PATH, or on Windows, which
// looks there first, a program of that name put there ran in their place
// until 0.2.4.

const { spawnSync } = require("node:child_process");
const { findProgram, wholePath } = require("./program");

// The environment every program a run starts is given, ffmpeg, ffprobe, ps,
// taskkill and musicfit: the run's own, with PATH's absolute folders alone
// on its PATH (program.js wholePath), so a program that starts another by
// its bare name, as a wrapper script does, is led to none in the folder it
// starts in by PATH either. Windows looks in that folder first whatever PATH
// holds, for the programs a wrapper starts there.
const programEnv = () => wholePath(process.env);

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
  const ps = findProgram("ps");
  if (!ps) return [];
  let listed = "";
  try {
    listed = spawnSync(ps, ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5000, env: programEnv() }).stdout || "";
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

// Ends a program at once, on Windows with all it started. taskkill finds those
// by the one that started them, so it comes first; where there is none, or it
// does not do it, the program itself is ended.
function kill(child) {
  const taskkill = process.platform === "win32" && child.pid && child.exitCode == null && child.signalCode == null && findProgram("taskkill");
  if (!taskkill || spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000, env: programEnv() }).status !== 0) child.kill("SIGKILL");
}

function stopAll() {
  for (const [child, tree] of running) {
    try {
      if (tree && child.pid && process.platform !== "win32") {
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
      } else kill(child);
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

module.exports = { track, kill, stopAll, descendants, programEnv };
