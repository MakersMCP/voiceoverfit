"use strict";

// The music goes through musicfit: it fits the original track to the
// video's length and ducks it under voice.wav (musicfit --voice), so the
// ducking stays in one place and the track is fitted once. The musicfit run
// is the one given (a command, or the path of its scripts/musicfit.js),
// else VOICEOVERFIT_MUSICFIT, else musicfit on PATH, else npx musicfit@latest.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const children = require("./children");

function onPath(name) {
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

// The commands to try, in order.
function commands(given = "") {
  const raw = String(given || process.env.VOICEOVERFIT_MUSICFIT || "").trim();
  if (raw) {
    if (/\.(c?js|mjs)$/i.test(raw)) {
      if (!fs.existsSync(raw)) throw new Error(`--musicfit ${raw}: no such file`);
      return [[process.execPath, path.resolve(raw)]];
    }
    return [raw.split(" ").filter(Boolean)];
  }
  const installed = onPath(process.platform === "win32" ? "musicfit.cmd" : "musicfit");
  if (installed) return [[installed]];
  return [[process.platform === "win32" ? "npx.cmd" : "npx", "-y", "musicfit@latest"]];
}

const HOW = "Install musicfit (npm install -g musicfit), or point VOICEOVERFIT_MUSICFIT (or --musicfit) at its scripts/musicfit.js.";

function describe(cmd) {
  return cmd.map((p) => (p === process.execPath ? "node" : p)).join(" ");
}

// Runs musicfit on the track with the voice; resolves the folder it wrote.
async function runMusicfit(track, { voice, length, lufs, fps, duck, hit, dir, command, log = () => {} }) {
  const [cmd] = commands(command);
  const args = [path.resolve(track), "--length", length.toFixed(3), "--voice", voice, "--lufs", String(lufs), "--fps", String(fps), "--duck", String(duck), "--out", dir];
  if (hit !== undefined && hit !== null) args.push("--hit", hit.toFixed(3));
  log(`Fitting the music with ${describe(cmd)}`);
  await new Promise((resolve, reject) => {
    let child;
    try {
      child = children.track(spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"] }));
    } catch (err) {
      reject(new Error(`musicfit could not be started (${err.message}). ${HOW}`));
      return;
    }
    let said = "";
    child.stdout.on("data", (d) => (said = (said + d).slice(-4000)));
    child.stderr.on("data", (d) => {
      said = (said + d).slice(-4000);
      for (const line of String(d).split("\n")) if (line.trim()) log(`  musicfit: ${line.trim()}`);
    });
    child.on("error", (err) => reject(new Error(`musicfit could not be started (${err.code === "ENOENT" ? `${cmd[0]} was not found` : err.message}). ${HOW}`)));
    child.on("close", (code) => {
      if (code === 0 && fs.existsSync(path.join(dir, "mix.wav"))) return resolve();
      const npm = /^npm (?:error|ERR!) .+/m.exec(said);
      if (npm) return reject(new Error(`musicfit could not be fetched (${npm[0].trim()}). ${HOW}`));
      const why = said.trim().split("\n").filter(Boolean).filter((l) => /musicfit:/.test(l)).pop() || said.trim().split("\n").filter(Boolean).pop() || `exit ${code}`;
      reject(new Error(`musicfit failed: ${why.replace(/^musicfit:\s*/, "")}`));
    });
  });
  let cues = null;
  try {
    cues = JSON.parse(fs.readFileSync(path.join(dir, "cues.json"), "utf8"));
  } catch {
    // An older musicfit; the files are what matter.
  }
  return { dir, cues, command: describe(cmd) };
}

module.exports = { runMusicfit, commands, describe };
