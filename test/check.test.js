"use strict";

// voiceoverfit check: what passes, what fails, what only warns, the exit
// codes, and the report it writes.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { dir, run, take, ffmpeg, read } = require("./helpers");

test("a clean voice at the asked loudness passes, and a check that fails exits with 1 and still writes its report", () => {
  const file = take("check-clean.wav");
  const cleaned = path.join(dir, "check-cleaned");
  assert.equal(run(["clean", file, "--out", cleaned]).status, 0);
  const pass = run(["check", path.join(cleaned, "voice.wav"), "--lufs", "-16", "--out", path.join(dir, "check-pass")]);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /^PASS voice\.wav/);
  const r = read(path.join(dir, "check-pass", "check.json"));
  assert.equal(r.pass, true);
  assert.ok(Math.abs(r.audio.integrated + 16) <= 0.3);
  const fail = run(["check", file, "--lufs", "-14", "--out", path.join(dir, "check-fail")]);
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /^FAIL check-clean\.wav/);
  const md = fs.readFileSync(path.join(dir, "check-fail", "CHECK.md"), "utf8");
  assert.match(md, /^# check-clean\.wav: FAIL \(loudness\)/);
  assert.match(md, /voiceoverfit clean check-clean\.wav --lufs -14/);
  assert.ok(fs.existsSync(path.join(dir, "check-fail", "wave.png")));
});

test("clipping fails; hum, a long pause and one dead channel warn", () => {
  const clipped = take("check-clipped.wav", { peak: 2.5 });
  const c = run(["check", clipped, "--out", path.join(dir, "check-clipped")]);
  assert.equal(c.status, 1);
  const rc = read(path.join(dir, "check-clipped", "check.json"));
  assert.deepEqual(rc.failed.sort(), ["clipping", "true peak"]);
  assert.ok(rc.audio.clipping.places > 5);
  // Clipped, then turned down: flat tops under full scale.
  const lowered = path.join(dir, "check-lowered.wav");
  ffmpeg(["-i", clipped, "-af", "volume=-6dB", "-c:a", "pcm_f32le", lowered]);
  const l = run(["check", lowered, "--out", path.join(dir, "check-lowered")]);
  assert.equal(l.status, 1);
  assert.ok(read(path.join(dir, "check-lowered", "check.json")).failed.includes("clipping"));
  const humming = take("check-hum.wav", { seconds: 14, spans: [[0.5, 3], [6, 9], [9.6, 12]], hum: 0.01, stereo: "left" });
  const h = run(["check", humming, "--out", path.join(dir, "check-hum")]);
  assert.equal(h.status, 0, h.stdout);
  const rh = read(path.join(dir, "check-hum", "check.json"));
  assert.deepEqual(rh.warnings.sort(), ["channels", "hum", "longest pause"].sort());
  assert.equal(rh.audio.hum.base, 50);
  assert.ok(Math.abs(rh.audio.longestPause.at - 3) < 0.1, JSON.stringify(rh.audio.longestPause));
});

test("a silent track fails, and --json prints check.json", () => {
  const silent = path.join(dir, "check-silent.wav");
  ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "2", silent]);
  const r = run(["check", silent, "--json", "--out", path.join(dir, "check-silent")]);
  assert.equal(r.status, 1);
  const json = JSON.parse(r.stdout);
  assert.equal(json.pass, false);
  assert.ok(json.failed.includes("voice"));
});

test("a clipped recording turned down is found at 44.1 and 16 kHz too, read at its own rate", () => {
  for (const rate of [44100, 16000]) {
    const clipped = take(`check-clipped-${rate}.wav`, { peak: 2.5, rate, spans: [[0.5, 2.6], [3.3, 5.8]], seconds: 6 });
    const lowered = path.join(dir, `check-lowered-${rate}.wav`);
    ffmpeg(["-i", clipped, "-af", "volume=-6dB", "-c:a", "pcm_s16le", lowered]);
    const r = run(["check", lowered, "--out", path.join(dir, `check-lowered-${rate}`)]);
    assert.equal(r.status, 1, `${rate}: ${r.stdout}`);
    assert.ok(read(path.join(dir, `check-lowered-${rate}`, "check.json")).failed.includes("clipping"), String(rate));
  }
  // And a take that was never clipped is not.
  const plain = take("check-plain-44.wav", { rate: 44100 });
  run(["check", plain, "--out", path.join(dir, "check-plain-44")]);
  assert.equal(read(path.join(dir, "check-plain-44", "check.json")).audio.clipping.places, 0);
});

test("a fit's voice.wav is checked as a track on the video's timeline, and check has its own folder", () => {
  const voice = take("timeline-take.wav", { seconds: 8, spans: [[0.5, 1.9], [3.6, 5.0], [5.8, 7.2]] });
  const fit = path.join(dir, "check-fit");
  assert.equal(run([voice, "--cues", "0,6,12", "--length", "16", "--out", fit]).status, 0);
  const r = run(["check", path.join(fit, "voice.wav"), "--lufs", "-14"]);
  assert.equal(r.status, 1);
  const c = read(path.join(fit, "check-voice", "check.json"));
  assert.equal(c.checks.find((x) => x.key === "pause").status, "info");
  const md = fs.readFileSync(path.join(fit, "check-voice", "CHECK.md"), "utf8");
  assert.match(md, /on a video's timeline/);
  assert.match(md, /Run the fit again with `--lufs -14`, or `voiceoverfit clean voice\.wav --max-pause 0 --lufs -14`/);
  assert.doesNotMatch(md, /--max-pause 2/);
  // A plain track's pause advice names the file.
  const plain = take("check-pausing.wav", { seconds: 14, spans: [[0.5, 3], [6, 9], [9.6, 12]] });
  run(["check", plain, "--out", path.join(dir, "check-pausing")]);
  assert.match(fs.readFileSync(path.join(dir, "check-pausing", "CHECK.md"), "utf8"), /`voiceoverfit clean check-pausing\.wav --max-pause 2` shortens every pause/);
});

test("check says what clean would do with one live channel, and what it does with two that cancel", () => {
  const left = take("check-left.wav", { stereo: "left" });
  run(["check", left, "--out", path.join(dir, "check-left")]);
  const l = fs.readFileSync(path.join(dir, "check-left", "CHECK.md"), "utf8");
  assert.match(l, /Only the left channel carries the voice \(the right one is \d+ dB quieter\)\. \|/);
  assert.match(l, /`voiceoverfit clean check-left\.wav` would use the left channel alone\./);
  const inverted = take("check-inverted.wav", { stereo: "inverted" });
  run(["check", inverted, "--out", path.join(dir, "check-inverted")]);
  assert.match(fs.readFileSync(path.join(dir, "check-inverted", "CHECK.md"), "utf8"), /`voiceoverfit clean check-inverted\.wav` mixes the two with one turned over\./);
});
