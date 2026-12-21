"use strict";

// The programs a run has started (ffmpeg, ffprobe, musicfit), so that a run
// that is stopped stops them too. A signal sent to node alone does not reach
// them, and one that writes a file would go on writing into a folder that
// is being removed. A program that starts programs of its own (with `tree`,
// as musicfit is, which runs ffmpeg) is stopped with all it started: each
// process below it, found with ps, or on Windows by taskkill. It stays in
// the process group the run is in, as a supervisor that stops the group, or
// keeps only its group alive, expects. ps and taskkill are started by the
// whole path found in PATH's absolute folders (program.js), never by their
// bare names, which the system looked up itself, in the folder the run was
// in too, where with "." or an empty entry on PATH, or on Windows, which
// looks there first, a program of that name put there ran in their place
// until 0.2.4.

const { spawnSync } = require("node:child_process");
const { findProgram, wholePath } = require("./program");

// The path the system looks a program up in where PATH is not set at all,
// as libuv's spawn and glibc's execvp do (_PATH_DEFPATH): a run with no
// PATH still starts /usr/bin/ffmpeg.
const DEFAULT_PATH = "/usr/bin:/bin";

// The environment a program is looked up in by its name: the run's own, its
// PATH the system's default path where it is not set at all.
const lookEnv = () => (process.env.PATH === undefined && process.platform !== "win32" ? { ...process.env, PATH: DEFAULT_PATH } : process.env);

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
  const ps = findProgram("ps", { env: lookEnv() });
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

function stopAll() {
  for (const [child, tree] of running) {
    try {
      // On Windows taskkill stops it with all below it; where none is found,
      // the program itself is stopped below.
      const taskkill = tree && child.pid && process.platform === "win32" ? findProgram("taskkill", { env: lookEnv() }) : null;
      if (taskkill) spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, env: programEnv() });
      else if (tree && child.pid && process.platform !== "win32") {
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

module.exports = { track, stopAll, descendants, lookEnv, programEnv, DEFAULT_PATH };
