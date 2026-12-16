#!/usr/bin/env node
"use strict";

// Stands in for musicfit in the tests: takes its call as musicfit 0.3.0
// takes one from voiceoverfit, --params - alone on its command line and one
// JSON object on its stdin, its numbers as JSON numbers, and refuses any
// other command line, with exit code 2; holds fps and length to musicfit's
// bounds (1 to 240, and 1 to 3600 s), as musicfit refuses a value of its
// parameters; writes the same files and no others (a quiet 220 Hz tone as
// the "music", the voice over it, and on FIT.md's second line the command
// line it was given and the call it read), notes its process number in the
// file FAKE_MUSICFIT_PIDS names, gives its version, and fails on
// purpose when FAKE_MUSICFIT_FAIL is set: with "refuse", as musicfit 0.3.0
// refuses a value of its parameters, and with "text", as it refuses the
// text of its parameters before it reads json, on stderr alone. With
// FAKE_MUSICFIT_WAIT (milliseconds) it waits that long before the work.
// With json it prints as musicfit 0.3.0 does: its cues on stdout once done
// and nothing on stderr as it works, its failure and its refusal of a value
// as {"ok": false, "error": ...} on stdout and on stderr, exit code 1 for a
// failure and 2 for a refusal. FAKE_MUSICFIT_SAY is printed on stderr
// first, as lines a track's name could bring, and FIT.md's third line says
// how the track came: its name, whether it is a link, how many names its
// file has, its mode and the SHA-256 of what it reads there. As another
// program could change the person's track once musicfit runs,
// FAKE_MUSICFIT_REWRITE names a file it writes over in place with an HLS
// playlist, and FAKE_MUSICFIT_RENAME one it puts a playlist in the place
// of, before it reads its track.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const argv = process.argv.slice(2);
// Its version, as musicfit gives it: 0.2.0, which asks ffmpeg 4.4 for
// nothing it lacks and so runs on every ffmpeg here, unless
// FAKE_MUSICFIT_VERSION says another.
if (argv.length === 1 && argv[0] === "--version") {
  process.stdout.write(`${process.env.FAKE_MUSICFIT_VERSION || "0.2.0"}\n`);
  process.exit(0);
}
if (!(argv.length === 2 && argv[0] === "--params" && argv[1] === "-")) {
  process.stderr.write(`musicfit: the tests' stand-in takes its call with --params - alone, not ${JSON.stringify(argv)}\n`);
  process.exit(2);
}
if (process.env.FAKE_MUSICFIT_FAIL === "text") {
  process.stderr.write("musicfit: What --params - read on stdin is not JSON (it ends inside a string)\n");
  process.exit(2);
}
const call = JSON.parse(fs.readFileSync(0, "utf8"));
const json = call.json === true;
// Its process number, noted in the file FAKE_MUSICFIT_PIDS names, so a test
// tells the stand-in a run started, whose command line names nothing of
// the run's.
if (process.env.FAKE_MUSICFIT_PIDS) fs.appendFileSync(process.env.FAKE_MUSICFIT_PIDS, `${process.pid}\n`);
// A refusal as musicfit 0.3.0 makes one once it has read json: on stdout
// as JSON too, and one line on stderr, exit code 2.
const refuse = (said) => {
  if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: said })}\n`);
  process.stderr.write(`musicfit: ${said}\n`);
  process.exit(2);
};
// Every number of voiceoverfit's call is a JSON number, which musicfit
// takes as that number, where it reads text as a person writes it.
for (const name of ["length", "voice", "lufs", "fps", "duck", "out", "hit"]) {
  const number = !["voice", "out"].includes(name);
  if (Object.hasOwn(call, name) && typeof call[name] !== (number ? "number" : "string")) refuse(`the tests' stand-in takes ${name} as a ${number ? "JSON number" : "text"}, not ${JSON.stringify(call[name])}`);
}
// musicfit's own bounds, and its words for them.
const fps = call.fps === undefined ? 30 : call.fps;
if (!(typeof fps === "number" && fps >= 1 && fps <= 240)) refuse(`--fps takes a frame rate such as 30, 29.97 or 30000/1001, not ${fps}`);
if (!(typeof call.length === "number" && call.length >= 1 && call.length <= 3600)) refuse("--length takes 1 second to an hour");
if (process.env.FAKE_MUSICFIT_SAY) process.stderr.write(`${process.env.FAKE_MUSICFIT_SAY}\n`);
if (process.env.FAKE_MUSICFIT_FAIL === "refuse") refuse(`--hit has to fall inside --length (0 to ${call.length} s)`);
// With "full", as musicfit says a full disk where it writes.
if (process.env.FAKE_MUSICFIT_FAIL) {
  const said = process.env.FAKE_MUSICFIT_FAIL === "full" ? `Cannot write to ${call.out}: the disk is full` : "the track is too quiet to fit";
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
  const { out, length, voice, track } = call;
  fs.mkdirSync(out, { recursive: true });
  const tone = ["-f", "lavfi", "-i", `sine=frequency=220:sample_rate=48000:duration=${length}`];
  let r = spawnSync("ffmpeg", ["-v", "error", "-y", ...tone, "-af", "volume=-30dB", "-ac", "2", "-c:a", "pcm_s24le", path.join(out, "fitted.wav")]);
  if (r.status !== 0) process.exit(1);
  r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", path.join(out, "fitted.wav"), "-i", voice, "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0:duration=first", "-ac", "2", "-c:a", "pcm_s24le", path.join(out, "mix.wav")]);
  if (r.status !== 0) process.exit(1);
  const cues = { musicfit: "fake", track: path.basename(track), fps, frames: Math.round(length * fps), beats: [], bars: [], hits: [] };
  fs.writeFileSync(path.join(out, "cues.json"), JSON.stringify(cues));
  const came = fs.lstatSync(track);
  const sha = require("node:crypto").createHash("sha256").update(fs.readFileSync(track)).digest("hex");
  fs.writeFileSync(path.join(out, "FIT.md"), `# fake fit\n${JSON.stringify({ argv, call })}\n${JSON.stringify({ name: path.basename(track), link: came.isSymbolicLink(), names: came.nlink, mode: came.mode & 0o777, sha })}\n`);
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
