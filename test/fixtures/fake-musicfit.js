#!/usr/bin/env node
"use strict";

// Stands in for musicfit in the tests: takes the same arguments, holds
// --fps and --length to musicfit's bounds (1 to 240, and 1 to 3600 s),
// writes the same files and no others (a quiet 220 Hz tone as the "music",
// the voice over it, and the arguments it was given on FIT.md's second
// line), gives its version, and fails on purpose when FAKE_MUSICFIT_FAIL is
// set: with "usage", as musicfit does for a wrong argument, its error and
// then its usage. With FAKE_MUSICFIT_WAIT (milliseconds) it waits that long
// before the work. With --json it prints as musicfit 0.2.3 does: its cues
// on stdout once done and nothing on stderr as it works, its failure as
// {"ok": false, "error": ...} on stdout and on stderr, and a refusal of its
// arguments, which comes before it reads --json, on stderr alone.
// FAKE_MUSICFIT_SAY is printed on stderr first, as lines a track's name
// could bring, and FIT.md's third line says how the track came: its name,
// whether it is a link, how many names its file has, its mode and the
// SHA-256 of what it reads there. As another program could change the
// person's track once musicfit runs, FAKE_MUSICFIT_REWRITE names a file it
// writes over in place with an HLS playlist, and FAKE_MUSICFIT_RENAME one it
// puts a playlist in the place of, before it reads its track.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const args = process.argv.slice(2);
const json = args.includes("--json");
// Its version, as musicfit gives it: 0.2.0, which asks ffmpeg 4.4 for
// nothing it lacks and so runs on every ffmpeg here, unless
// FAKE_MUSICFIT_VERSION says another.
if (args.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_MUSICFIT_VERSION || "0.2.0"}\n`);
  process.exit(0);
}
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
// musicfit's own bounds, and its words for them.
const fps = flag("--fps") === undefined ? 30 : Number(flag("--fps"));
if (!(fps >= 1 && fps <= 240)) {
  process.stderr.write(`musicfit: --fps takes a frame rate such as 30, 29.97 or 30000/1001, not ${flag("--fps")}\n`);
  process.exit(2);
}
if (!(Number(flag("--length")) >= 1 && Number(flag("--length")) <= 3600)) {
  process.stderr.write(`musicfit: --length takes 1 to 3600 seconds, not ${flag("--length")}\n`);
  process.exit(2);
}
if (process.env.FAKE_MUSICFIT_SAY) process.stderr.write(`${process.env.FAKE_MUSICFIT_SAY}\n`);
if (process.env.FAKE_MUSICFIT_FAIL === "usage") {
  process.stderr.write("musicfit: --hit has to fall inside --length (0 to 11.9 s)\n\nUsage: musicfit <track> --length <time> [options]\n\n  --length <time>     how long the cut is\n  --hit <time>        where the drop lands\n");
  process.exit(2);
}
// With "full", as musicfit 0.2.3 says a full disk where it writes.
if (process.env.FAKE_MUSICFIT_FAIL) {
  const said = process.env.FAKE_MUSICFIT_FAIL === "full" ? `Cannot write to ${flag("--out")}: the disk is full` : "the track is too quiet to fit";
  if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: said })}\n`);
  process.stderr.write(`musicfit: ${said}\n`);
  process.exit(1);
}
if (!json) process.stderr.write("Reading the track\n");
const playlist = "#EXTM3U\n#EXTINF:1,\nother.wav\n";
if (process.env.FAKE_MUSICFIT_REWRITE) fs.writeFileSync(process.env.FAKE_MUSICFIT_REWRITE, playlist);
if (process.env.FAKE_MUSICFIT_RENAME) {
  fs.writeFileSync(`${process.env.FAKE_MUSICFIT_RENAME}.swap`, playlist);
  fs.renameSync(`${process.env.FAKE_MUSICFIT_RENAME}.swap`, process.env.FAKE_MUSICFIT_RENAME);
}
setTimeout(() => {
  const out = flag("--out");
  const length = Number(flag("--length"));
  const voice = flag("--voice");
  fs.mkdirSync(out, { recursive: true });
  const tone = ["-f", "lavfi", "-i", `sine=frequency=220:sample_rate=48000:duration=${length}`];
  let r = spawnSync("ffmpeg", ["-v", "error", "-y", ...tone, "-af", "volume=-30dB", "-ac", "2", "-c:a", "pcm_s24le", path.join(out, "fitted.wav")]);
  if (r.status !== 0) process.exit(1);
  r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", path.join(out, "fitted.wav"), "-i", voice, "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0:duration=first", "-ac", "2", "-c:a", "pcm_s24le", path.join(out, "mix.wav")]);
  if (r.status !== 0) process.exit(1);
  const cues = { musicfit: "fake", track: path.basename(args[0]), fps, frames: Math.round(length * fps), beats: [], bars: [], hits: [] };
  fs.writeFileSync(path.join(out, "cues.json"), JSON.stringify(cues));
  const came = fs.lstatSync(args[0]);
  const sha = require("node:crypto").createHash("sha256").update(fs.readFileSync(args[0])).digest("hex");
  fs.writeFileSync(path.join(out, "FIT.md"), `# fake fit\n${JSON.stringify(args)}\n${JSON.stringify({ name: path.basename(args[0]), link: came.isSymbolicLink(), names: came.nlink, mode: came.mode & 0o777, sha })}\n`);
  fs.writeFileSync(path.join(out, "seams.png"), Buffer.alloc(0));
  // Once its files are written, one left as what a musicfit should not
  // leave: FAKE_MUSICFIT_LINK ("name:target") a link to target in that
  // file's place, FAKE_MUSICFIT_FOLDER a folder, FAKE_MUSICFIT_BIG a file
  // of 65 MiB with nothing written in it.
  if (process.env.FAKE_MUSICFIT_LINK) {
    const [name, target] = process.env.FAKE_MUSICFIT_LINK.split(/:(.*)/s);
    fs.unlinkSync(path.join(out, name));
    fs.symlinkSync(target, path.join(out, name));
  }
  if (process.env.FAKE_MUSICFIT_FOLDER) {
    fs.unlinkSync(path.join(out, process.env.FAKE_MUSICFIT_FOLDER));
    fs.mkdirSync(path.join(out, process.env.FAKE_MUSICFIT_FOLDER));
  }
  if (process.env.FAKE_MUSICFIT_BIG) fs.truncateSync(path.join(out, process.env.FAKE_MUSICFIT_BIG), 65 * 2 ** 20);
  process.stdout.write(json ? `${JSON.stringify(cues, null, 2)}\n` : `Fitted the track to ${length} s\n`);
}, Number(process.env.FAKE_MUSICFIT_WAIT) || 0);
