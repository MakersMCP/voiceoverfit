"use strict";

// The command line: the options, the dry run, exit codes, the version in
// every manifest, and the errors that come before any work.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parse } = require("../skills/voiceoverfit/scripts/voiceoverfit");
const { dir, run, take, ffmpeg } = require("./helpers");

test("the skill folder carries its own version, the same as the package's and every plugin manifest's", () => {
  const version = require("../skills/voiceoverfit/scripts/lib/version");
  assert.equal(version, require("../package.json").version);
  assert.equal(version, require("../package-lock.json").version);
  assert.equal(version, require("../package-lock.json").packages[""].version);
  assert.equal(version, require("../.claude-plugin/marketplace.json").plugins[0].version);
  assert.equal(version, require("../.codex-plugin/plugin.json").version);
  assert.equal(version, require("../plugin.json").version);
  assert.equal(run(["-v"]).stdout.trim(), version);
});

test("the Agent Plugins manifest keeps to its closed schema", () => {
  const manifest = require("../plugin.json");
  const allowed = new Set(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"]);
  for (const key of Object.keys(manifest)) assert.ok(allowed.has(key), `plugin.json has ${key}`);
  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.match(manifest.name, /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
});

test("the help explains all three commands and wrong arguments exit with 2", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: voiceoverfit <voice> --cues <cues>/);
  assert.match(help.stdout, /voiceoverfit clean <voice>/);
  assert.match(help.stdout, /voiceoverfit check <voice>/);
  const cases = [
    [[], /Give the voice/],
    [["take.wav"], /Give --cues/],
    [["take.wav", "--cues", "0,5,3"], /go back in time/],
    [["take.wav", "--cues", "0,4", "--lufs", "-4"], /--lufs takes -40 to -5/],
    [["take.wav", "--cues", "0,4", "--max-speed", "1.3"], /--max-speed takes 1 to 1.25/],
    [["take.wav", "--cues", "0,4", "--hit", "3"], /give the music with --music/],
    [["take.wav", "--cues", "0,4", "--skip", "reverb"], /--skip takes any of/],
    [["take.wav", "--cues", "0,4", "--video-sound", "keep"], /--video-sound takes duck or drop/],
    [["take.wav", "--cues", "0,4", "--wat"], /Unknown option: --wat/],
    [["clean"], /Give one recording/],
    [["clean", "a.wav", "--cues", "0"], /--cues is not an option of voiceoverfit clean/],
    [["clean", "a.wav", "--max-pause", "11"], /--max-pause takes 0 to 10/],
    [["check", "a.wav", "--script", "s.md"], /--script is not an option of voiceoverfit check/],
    [["take.wav", "--cues"], /--cues needs a value/],
  ];
  for (const [args, message] of cases) {
    const r = run(args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, message, args.join(" "));
  }
});

test("times in seconds, frames and minutes, and options in both spellings", () => {
  const o = parse(["a.wav", "b.wav", "--cues=0,90f,1:05", "--fps", "30000/1001", "--lead", "0", "--gap=2", "--duck", "-12", "--music", "m.mp3", "--hit", "20", "--length", "1:10"]);
  assert.deepEqual(o.inputs, ["a.wav", "b.wav"]);
  assert.ok(Math.abs(o.fps - 29.97) < 0.001);
  assert.equal(o.lead, 0);
  assert.equal(o.gap, 2);
  assert.equal(o.duck, 12);
  assert.equal(o.hit, 20);
  assert.equal(o.length, 70);
  assert.equal(o.videoSound, "drop");
  assert.equal(parse(["a.wav", "--cues", "0"]).videoSound, "duck");
  assert.equal(parse(["a.wav", "--cues", "0"]).lufs, -16);
  assert.equal(parse(["check", "a.wav"]).lufs, undefined);
  assert.deepEqual(parse(["clean", "a.wav", "--skip", "Hum,deess"]).skip, ["hum", "deess"]);
  // makersmcp passes the musicfit it has with every call, music or not.
  assert.equal(parse(["a.wav", "--cues", "0", "--musicfit", "/opt/musicfit/scripts/musicfit.js"]).musicfit, "/opt/musicfit/scripts/musicfit.js");
});

test("a dry run reads nothing, takes every number at its bounds, and lists what is missing", () => {
  const bounds = [
    ["--lufs", "-40"], ["--lufs", "-5"], ["--lead", "0"], ["--lead", "2"], ["--gap", "0"], ["--gap", "2"],
    ["--max-speed", "1"], ["--max-speed", "1.25"], ["--duck", "0"], ["--duck", "40"], ["--fps", "1"], ["--fps", "240"],
  ];
  for (const extra of bounds) {
    const r = run(["no-voice.wav", "--cues", path.join(dir, "no-cues"), ...extra, "--dry-run"]);
    assert.equal(r.status, 0, `${extra.join(" ")}: ${r.stderr}`);
  }
  for (const extra of [["--max-pause", "0"], ["--max-pause", "10"], ["--lufs", "-40"], ["--max-speed", "1.25"]]) assert.equal(run(["clean", "no.wav", ...extra, "--dry-run"]).status, 0, extra.join(" "));
  for (const extra of [["--lufs", "-5"], ["--max-pause", "10"]]) assert.equal(run(["check", "no.wav", ...extra, "--dry-run"]).status, 0, extra.join(" "));
  const json = run(["no-voice.wav", "--cues", "steps.json", "--video", "demo.mp4", "--dry-run", "--json"]);
  const d = JSON.parse(json.stdout);
  assert.equal(d.dryRun, true);
  assert.deepEqual(d.missing, ["no-voice.wav", "steps.json", "demo.mp4"]);
  assert.match(d.out, /voiceoverfit-demo$/);
  assert.ok(!fs.existsSync(path.join(dir, "voiceoverfit-demo")));
  assert.equal(run(["no-voice.wav", "--cues", "0,4", "--lufs", "-41", "--dry-run"]).status, 2);
});

test("without ffmpeg it says how to get it", () => {
  const file = take("plain.wav");
  const r = run(["clean", file], { env: { ...process.env, FFMPEG_PATH: "/nonexistent/ffmpeg" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs (ffmpeg|ffprobe)/);
});

test("a file that is not sound, a video with no sound and a missing file get a clear error", () => {
  const text = path.join(dir, "notes.txt");
  fs.writeFileSync(text, "not a recording\n");
  const a = run(["clean", text]);
  assert.equal(a.status, 1);
  assert.match(a.stderr, /Cannot read notes\.txt|has no sound/);
  const film = path.join(dir, "silent-film.mp4");
  ffmpeg(["-f", "lavfi", "-i", "color=c=black:s=64x64:d=1", "-c:v", "mpeg4", film]);
  const b = run(["check", film]);
  assert.equal(b.status, 1);
  assert.match(b.stderr, /silent-film\.mp4 has no sound/);
  const c = run(["nobody.wav", "--cues", "0,2"]);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /Cannot read nobody\.wav: no such file/);
});

test("a folder that cannot be written is told before any work, and a failed run leaves no folder behind", () => {
  const file = take("plain2.wav");
  const blocked = run(["clean", file, "--out", path.join(file, "out")]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Cannot write to .*: a file is in the way/);
  assert.doesNotMatch(blocked.stderr, /Reading/);
  // Three lines for two cues fails after the take is read; nothing is left.
  const out = path.join(dir, "never", "made");
  const failed = run([file, "--cues", "0,4", "--script", "One.\nTwo.\nThree.", "--out", out]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /3 lines in the script, and --cues has 2 cues/);
  assert.ok(!fs.existsSync(path.join(dir, "never")));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith(".voiceoverfit-")), []);
});

test("an input is never overwritten by an output", () => {
  const folder = path.join(dir, "same");
  fs.mkdirSync(folder, { recursive: true });
  const file = take(path.join("same", "voice.wav"));
  const r = run(["clean", file, "--out", folder]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is a file this run writes/);
});
