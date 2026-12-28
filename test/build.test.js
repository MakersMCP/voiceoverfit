"use strict";

// What build() refuses from a call's values alone, before any look at the
// disk, and that it stays pure. makersmcp and MakersMCP-Api judge a call
// with the installed kit's own readObject() and build() before a hosted job
// counts, loading this script's exports, never running it as the program,
// in their own process and in a worker thread, so a check that sat only in
// the dry run or in a fit's plan let a job be counted and then refused at
// once. Each check build() took from them stays there too, for a call made
// without build(), and what needs a file stays there alone.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { Worker } = require("node:worker_threads");
const { dir, CLI, run, runParams, paramsOf, take, ffmpeg, FAKE_PACKAGE } = require("./helpers");
const { LENGTHS, REFUSALS, EXPONENTS, BOUNDS, MISTYPED } = require("./cases");
const { readArgv, readObject, build, dryRun } = require("../skills/voiceoverfit/scripts/voiceoverfit");
const { fitVoice } = require("../skills/voiceoverfit/scripts/lib/voice-fit");
const { ArgumentError } = require("../skills/voiceoverfit/scripts/lib/errors");
const { cut } = require("../skills/voiceoverfit/scripts/lib/params");
const version = require("../skills/voiceoverfit/scripts/lib/version");

// The dry run's words for a --length beside a video given (planDry).
const beside = (name) => `voice.wav is as long as ${name} when a video is given or named by the cues file; leave out --length`;

// The command line a call's object stands for: the command, the voice
// files, then each option as its flag and its value as text, a switch as
// its flag alone.
function argvOf(object) {
  const { command, voice, ...options } = object;
  const words = [...(command ? [command] : []), ...(voice === undefined ? [] : [].concat(voice))];
  for (const [name, value] of Object.entries(options)) words.push(...(value === true ? [`--${name}`] : [`--${name}`, String(value)]));
  return words;
}

// The command line takes a script as a file alone: its text with a line
// break goes only in the parameters.
const flagsTake = (object) => !/\n/.test(String(object.script === undefined ? "" : object.script));

// Holds that build() refuses the call in these words, as an ArgumentError,
// through the parameters' object and the flags it stands for.
function refuses(object, words) {
  assert.throws(() => build(readObject(object)), { name: "ArgumentError", message: words }, `the parameters ${JSON.stringify(object).slice(0, 300)}`);
  if (flagsTake(object)) assert.throws(() => build(readArgv(argvOf(object))), { name: "ArgumentError", message: words }, `the flags ${argvOf(object).join(" ").slice(0, 300)}`);
}

// Holds that build() takes the call, through both readers.
function takes(object) {
  assert.doesNotThrow(() => build(readObject(object)), `the parameters ${JSON.stringify(object).slice(0, 300)}`);
  if (flagsTake(object)) assert.doesNotThrow(() => build(readArgv(argvOf(object))), `the flags ${argvOf(object).join(" ").slice(0, 300)}`);
}

const NINES = "9".repeat(320);
const AS_TIME = "takes a time such as 12, 12.5s, 375f, 1:05 or 1:30:00, not";

// What build() took from a fit's plan, each call with its words.
const MOVED = [
  // A cue at or past the end of the timeline --length makes.
  [{ voice: "take.wav", cues: "0,10,20", length: 15 }, "Cue 3 starts at 20 s, past the end of the timeline (15 s)"],
  [{ voice: "take.wav", cues: "0, 10, 15", length: "0:15" }, "Cue 3 starts at 15 s, past the end of the timeline (15 s)"],
  [{ voice: "take.wav", cues: "0, 160f", length: "150f" }, "Cue 2 starts at 5.33 s, past the end of the timeline (5 s)"],
  [{ voice: "take.wav", cues: "0, 160f", length: "150f", fps: 25 }, "Cue 2 starts at 6.4 s, past the end of the timeline (6 s)"],
  // Times in frames, counted at 30 where the cues are typed as times and
  // no video is given, as the plan counts them then.
  [{ voice: "take.wav", cues: "0,4", length: "20f" }, "--length takes 1 second to 30 minutes, not 20f (0.67 s at 30 fps)"],
  [{ voice: "take.wav", cues: "0,4", length: " 54001F " }, "--length takes 1 second to 30 minutes, not 54001F (1800.03 s at 30 fps)"],
  [{ voice: "take.wav", cues: "0, 60000f" }, "Cue 2 is at 2000 s; voiceoverfit places voice on up to 1800 s (30 minutes) of video"],
  [{ voice: "take.wav", cues: "10, 90f" }, "--cues: the cues go back in time at cue 2 (3 s after 10 s)"],
  [{ voice: "take.wav", cues: "90f, 2" }, "--cues: the cues go back in time at cue 2 (2 s after 3 s)"],
  [{ voice: "take.wav", cues: "0,4", music: "music.wav", length: "300f", hit: "290f" }, "--hit lands at 9.67 s and has to leave at least half a second before the end (10 s)"],
  [{ voice: "take.wav", cues: "0,4", music: "music.wav", length: 10, hit: "290f" }, "--hit lands at 9.67 s and has to leave at least half a second before the end (10 s)"],
  [{ voice: "take.wav", cues: "0,4", music: "music.wav", length: "300f", hit: 9.6 }, "--hit lands at 9.6 s and has to leave at least half a second before the end (10 s)"],
  // A number of frames too large to be a number, which it is at any rate,
  // beside a video or a cues file whose rate frames count at too.
  [{ voice: "take.wav", cues: `0, ${NINES}f`, video: "film.mp4" }, `--cues ${AS_TIME} ${"9".repeat(40)}...`],
  [{ voice: "take.wav", cues: "0,4", video: "film.mp4", music: "music.wav", hit: `${NINES}f` }, `--hit ${AS_TIME} ${"9".repeat(40)}...`],
  [{ voice: "take.wav", cues: "steps.json", length: `${NINES}f` }, `--length ${AS_TIME} ${"9".repeat(40)}...`],
  // A script given as text, against the cues typed as times.
  [{ voice: "take.wav", cues: "steps.json", script: "# The demo\n\n<!-- the take of Monday -->\n" }, "--script has no lines to say"],
  [{ voice: "take.wav", cues: "0,4", script: "One.\nTwo.\nThree." }, "3 lines in the script, and --cues has 2 cues. Put the lines that go on one cue on one line, or give as many cues as lines"],
  [{ voice: "take.wav", cues: "0,4,8", script: "One.\nTwo." }, "2 lines in the script, and --cues has 3 cues. Start a script line with [n] to put it on cue n, or give as many lines as cues"],
  [{ voice: "take.wav", cues: "0,4,8", video: "film.mp4", script: "One.\nTwo." }, "2 lines in the script, and --cues has 3 cues. Start a script line with [n] to put it on cue n, or give as many lines as cues"],
  [{ voice: "take.wav", cues: "0, 90f, 200f", video: "film.mp4", script: "One.\nTwo." }, "2 lines in the script, and --cues has 3 cues. Start a script line with [n] to put it on cue n, or give as many lines as cues"],
  [{ voice: "take.wav", cues: "0,4", script: "[3] One.\nTwo." }, "Line 1 of the script goes with cue 3, and --cues has no cue 3"],
  [{ voice: "take.wav", cues: "0,4", script: "[1] One.\n[1] Two." }, "Lines 1 and 2 of the script both go with cue 1; put them on one line"],
  [{ voice: "take.wav", cues: "0, 90f, 200f", video: "film.mp4", script: "[1] One.\n[1] Two." }, "Lines 1 and 2 of the script both go with cue 1; put them on one line"],
  [{ voice: "take.wav", cues: "0,4", script: "[2] One.\n[1] Two." }, "Line 2 of the script goes with cue 1, which comes before cue 2 of the line above it"],
  // Of two times in frames, or two in seconds, the order is known at any
  // rate, a video's too.
  [{ voice: "take.wav", cues: "0, 90f, 200f", video: "film.mp4", script: "[3] One.\n[2] Two." }, "Line 2 of the script goes with cue 2, which comes before cue 3 of the line above it"],
  [{ voice: "take.wav", cues: "0, 90f, 4", video: "film.mp4", script: "[3] One.\n[1] Two." }, "Line 2 of the script goes with cue 1, which comes before cue 3 of the line above it"],
  // With voice files given one by one too, as their count goes with the
  // script's lines.
  [{ voice: ["a.wav", "b.wav"], cues: "0,4,8", script: "One.\nTwo." }, "2 lines in the script, and --cues has 3 cues. Start a script line with [n] to put it on cue n, or give as many lines as cues"],
];

// What only a file tells, which build() takes and the dry run and the plan
// tell once that file is read: a video the cues file names, times in
// frames at a video's rate or a cues file's, a JSON list of seconds (a file
// of that name may be there), a script in a file, a folder of line files
// (one voice that may be one), --words with no script, which a folder of
// line files refuses in other words, and voice files given one by one,
// counted against the cues and the lines once each is looked at, as clean
// or check given with --cues, a voice then, is told first, where no file
// has that name, that clean and check take no --cues.
const WAITS = [
  { voice: "take.wav", cues: "steps.json", length: 5 },
  { voice: "take.wav", cues: "film.timeline.json", length: "150f" },
  { voice: "take.wav", cues: "10, 90f", video: "film.mp4" },
  { voice: "take.wav", cues: "0, 60000f", video: "film.mp4" },
  { voice: "take.wav", cues: "0,4", video: "film.mp4", music: "music.wav", hit: "290f" },
  { voice: "take.wav", cues: "2, 90f", video: "film.mp4", script: "[2] One.\n[1] Two." },
  { voice: "take.wav", cues: "[0, 10, 20]", length: 15 },
  { voice: "take.wav", cues: "0,4", script: "script.md" },
  { voice: "lines", cues: "0,4" },
  { voice: "lines", cues: "0,4", script: "One.\nTwo." },
  { voice: "take.wav", cues: "0,4", words: "words.json" },
  { voice: "take.wav", cues: "0, 120f", length: "150f" },
  { voice: ["a.wav", "b.wav", "c.wav"], cues: "0,4" },
  { voice: ["a.wav", "b.wav", "c.wav"], cues: "0,4", script: "One.\nTwo." },
  { voice: ["a.wav", "b.wav", "c.wav"], cues: "0,4", script: "[1] One.\n[2] Two." },
  { voice: ["clean", "a.wav"], cues: "0" },
];

// Calls build() refused before for one of its own checks, which come first:
// each is refused as it was.
const ORDER = [
  [{ voice: "take.wav", cues: "0,4", video: "film.mp4", length: "0.5" }, "--length takes 1 second to 30 minutes, not 0.5"],
  [{ voice: "take.wav", cues: "0,4", video: "film.mp4", length: 5, lead: 3 }, "--lead takes 0 to 2 seconds, not 3"],
  [{ voice: "take.wav", cues: "0,5,3", script: "One.\nTwo.\nThree.\nFour." }, "--cues go back in time at 3"],
  [{ voice: "take.wav", cues: "0,7200", length: 30 }, "--cues reach 7200 s; voiceoverfit places voice on up to 1800 s (30 minutes) of video"],
  [{ voice: "take.wav", cues: "0,4", length: 10, music: "music.wav", hit: 9.6 }, "--hit has to leave at least half a second before --length"],
  [{ voice: "take.wav", cues: "0,4", fps: 25, length: "20f" }, "--length takes 1 second to 30 minutes, not 20f"],
  [{ voice: ["a.wav", "b.wav", "c.wav"], cues: "0,4", words: "w.json" }, "--words splits one take; with one file per line there is nothing to split"],
];

test("build refuses a --length beside a --video given, in the dry run's words, as an ArgumentError with exit code 2, through the parameters and the flags: the video named by the last part of the path given, the length in any form, with --fps too", () => {
  for (const [video, name] of [["film.mp4", "film.mp4"], ["/abs/clips/film.mp4", "film.mp4"], ["clips/the demo.mov", "the demo.mov"], ["../up/one.mkv", "one.mkv"]]) {
    for (const length of [5, "5", "1:05", "150f", " 20 "]) refuses({ voice: "take.wav", cues: "0,4", video, length }, beside(name));
    refuses({ voice: "take.wav", cues: "steps.json", video, length: "150f", fps: 25 }, beside(name));
    refuses({ voice: ["01.wav", "02.wav"], cues: "0,4", video, length: 30, script: "One.\nTwo." }, beside(name));
  }
  let caught = null;
  try {
    build(readObject({ voice: "take.wav", cues: "0,4", video: "film.mp4", length: 5 }));
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof ArgumentError, String(caught));
  assert.equal(caught.exitCode, 2);
});

test("a --length beside a --video given is refused before any look at the disk: on the command line with the usage after it, through --params - and as JSON, and through --params-once, whose file is left as it was, with no file of the call there and no folder made; a dry run so too", () => {
  const call = { voice: path.join(dir, "beside-none.wav"), cues: "0,4", video: path.join(dir, "beside-none.mp4"), length: 5, out: path.join(dir, "beside-out") };
  const said = beside("beside-none.mp4");
  for (const extra of [{}, { "dry-run": true }]) {
    const flags = run(argvOf({ ...call, ...extra }));
    assert.equal(flags.status, 2, flags.stderr);
    assert.ok(flags.stderr.startsWith(`voiceoverfit: ${said}\n\nUsage: voiceoverfit <voice>`), flags.stderr.slice(0, 300));
    const stdin = runParams({ ...call, ...extra, json: true });
    assert.equal(stdin.status, 2, stdin.stderr);
    assert.equal(stdin.stderr, `voiceoverfit: ${said}\n`);
    assert.equal(stdin.stdout, `${JSON.stringify({ ok: false, error: said })}\n`);
    const job = path.join(dir, "beside-job.json");
    fs.writeFileSync(job, JSON.stringify({ ...call, ...extra }));
    const once = spawnSync(process.execPath, [CLI, "--params-once", job], { cwd: dir, encoding: "utf8", timeout: 300000 });
    assert.equal(once.status, 2, once.stderr);
    assert.equal(once.stderr, `voiceoverfit: ${said}, and ${cut(job)} was left as it was\n`);
    assert.ok(fs.existsSync(job));
    fs.unlinkSync(job);
  }
  assert.ok(!fs.existsSync(call.out));
});

test("build refuses what a fit's plan refuses from the values alone, in its words, as an ArgumentError: a cue at or past the end of the timeline --length makes, times in frames counted at 30 where the cues are typed as times and no video is given, a number of frames too large to be one at any rate, and a script given as text with no lines or with lines that do not go on the cues", () => {
  for (const [object, words] of MOVED) refuses(object, words);
});

// The five calls makersmcp 0.2.9's judge listed as voiceoverfit's to fail
// (EXPECTED_TO_FAIL, then in its tests/kits.test.mjs, from makersmcp 0.2.11
// on tests/kits.mjs): voiceoverfit 0.2.3's dry run refused them and its
// build() took them. Each is given as those tests give it, with the cues they
// give a fit_voice call that names none, 0, and the words 0.2.3's dry run
// gave it.
const JUDGED = [
  [{ length: "30", video: "tiny.mp4" }, beside("tiny.mp4")],
  [{ length: "0f" }, "--length takes 1 second to 30 minutes, not 0f (0 s at 30 fps)"],
  [{ length: "54001f" }, "--length takes 1 second to 30 minutes, not 54001f (1800.03 s at 30 fps)"],
  [{ hit: "886f", music: "music.wav", length: "30" }, "--hit lands at 29.53 s and has to leave at least half a second before the end (30 s)"],
  [{ cues: "0,54001f" }, "Cue 2 is at 1800.03 s; voiceoverfit places voice on up to 1800 s (30 minutes) of video"],
];

for (const [more, words] of JUDGED) {
  test(`makersmcp 0.2.9's judge listed ${JSON.stringify(more)}${more.cues === undefined ? ", beside cues of 0," : ""} as a call voiceoverfit's build took and its dry run refused: build refuses it now, in the words 0.2.3's dry run gave it, "${words}"`, () => {
    refuses({ voice: "take.wav", cues: "0", ...more }, words);
  });
}

test("beside a video given or a cues file, whose rate a time in frames counts at, the frames of those five calls wait for that file: build takes them, and the dry run and the fit judge them once it is read", () => {
  for (const object of [
    { voice: "take.wav", cues: "0", video: "tiny.mp4", music: "music.wav", hit: "886f" },
    { voice: "take.wav", cues: "0,54001f", video: "tiny.mp4" },
    { voice: "take.wav", cues: "film.timeline.json", length: "54001f" },
    { voice: "take.wav", cues: "steps.json", music: "music.wav", length: "30", hit: "886f" },
  ])
    takes(object);
  // But a length of no frames, which is none at any rate.
  for (const length of ["0f", "0.0F"]) refuses({ voice: "take.wav", cues: "steps.json", length }, `--length takes 1 second to 30 minutes, not ${length}`);
});

test("build takes what only a file tells, which the dry run and the fit's plan tell once it is read, and refuses as it did a call it refused for a check of its own, which comes first", () => {
  for (const object of WAITS) takes(object);
  for (const [object, words] of ORDER) {
    assert.throws(() => build(readObject(object)), { message: words }, JSON.stringify(object));
    if (flagsTake(object)) assert.throws(() => build(readArgv(argvOf(object))), { message: words }, argvOf(object).join(" "));
  }
});

// The options a call's object gives, as build() makes them, with members a
// call made without build() gives beside them, as build() would have kept
// them: a time in frames as written, trimmed, a number as a number.
function without(object, more) {
  const options = build(readObject(object));
  for (const [name, value] of Object.entries(more)) options[name] = typeof value === "string" && !/f$/i.test(value.trim()) && name !== "script" ? Number(value) : typeof value === "string" ? value.trim() : value;
  if (more.script !== undefined) {
    options.script = more.script;
    options.scriptText = true;
  }
  return options;
}

// A fit's plan for the options, as main() hands them to fitVoice().
const plan = (o) => fitVoice(o.inputs, { cues: o.cues, script: o.script, scriptText: o.scriptText, video: o.video, music: o.music, hit: o.hit, length: o.length, lead: o.lead, gap: o.gap, maxSpeed: o.maxSpeed, lufs: o.lufs, duck: o.duck, videoSound: o.videoSound, words: o.words, fps: o.fps, clean: !o.noClean, skip: o.skip, out: o.out, log() {} });

test("the dry run's and the fit's plan's own refusals hold for a call made without build(), as an older makersmcp makes none: each check build() took, in the same words, but for the plan's own words for a --length beside a video given, which give its length; voice files given one by one that do not go with the cues, which build() takes; and a video the cues file names is refused so through the command line, its dry run and its run", async () => {
  const at = path.join(dir, "plan-own");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { at });
  const lines = ["a.wav", "b.wav", "c.wav"].map((name) => {
    fs.copyFileSync(voice, path.join(at, name));
    return path.join(at, name);
  });
  const music = path.join(at, "music.wav");
  fs.copyFileSync(voice, music);
  const film = path.join(at, "short.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
  const out = path.join(at, "out");
  const cases = [
    [{ voice, cues: "0,2", video: film }, { length: 5 }, beside("short.mp4"), "voice.wav is as long as short.mp4 (3 s) when a video is given or named by the cues file; leave out --length"],
    [{ voice, cues: "0,10,20" }, { length: 15 }, "Cue 3 starts at 20 s, past the end of the timeline (15 s)"],
    [{ voice, cues: "0,4" }, { length: "20f" }, "--length takes 1 second to 30 minutes, not 20f (0.67 s at 30 fps)"],
    [{ voice, cues: "0,4", music }, { length: "300f", hit: "290f" }, "--hit lands at 9.67 s and has to leave at least half a second before the end (10 s)"],
    [{ voice, cues: "0,4" }, { script: "One.\nTwo.\nThree." }, "3 lines in the script, and --cues has 2 cues. Put the lines that go on one cue on one line, or give as many cues as lines"],
    [{ voice, cues: "0,4" }, { script: "[2] One.\n[1] Two." }, "Line 2 of the script goes with cue 1, which comes before cue 2 of the line above it"],
    [{ voice, cues: "0,4" }, { inputs: lines }, "3 voice files (a.wav, b.wav and c.wav), and --cues has 2 cues. Give one file per cue"],
  ];
  // The plan runs the musicfit a fit with music would run: the tests' own.
  const was = process.env.VOICEOVERFIT_MUSICFIT;
  process.env.VOICEOVERFIT_MUSICFIT = FAKE_PACKAGE;
  try {
    for (const [object, more, dry, own = dry] of cases) {
      const o = { ...without({ ...object, out }, more), dryRun: true };
      await assert.rejects(dryRun(o), { name: "ArgumentError", message: dry }, `the dry run of ${JSON.stringify(more)}`);
      await assert.rejects(plan(o), { name: "ArgumentError", message: own }, `the plan of ${JSON.stringify(more)}`);
      // Through the command line, build() says it first, in the dry run's
      // words; voice files given one by one it leaves to the plan, which
      // looks at each first.
      const { inputs, ...given } = more;
      if (inputs) assert.doesNotThrow(() => build(readObject({ ...object, ...given, voice: inputs })));
      else assert.throws(() => build(readObject({ ...object, ...given })), { name: "ArgumentError", message: dry });
    }
  } finally {
    if (was === undefined) delete process.env.VOICEOVERFIT_MUSICFIT;
    else process.env.VOICEOVERFIT_MUSICFIT = was;
  }
  assert.ok(!fs.existsSync(out));
  // A video easyscreenshotkit's steps.json names next to it: build() takes
  // the call, and the dry run and the run refuse it once the video is read.
  const site = path.join(at, "easyscreenshotkit-demo-named.test");
  fs.mkdirSync(site, { recursive: true });
  fs.copyFileSync(film, path.join(site, "named.mp4"));
  const steps = path.join(site, "steps.json");
  fs.writeFileSync(steps, JSON.stringify({ kind: "demo", video: { file: "named.mp4", fps: 25, duration: 3 }, steps: [{ n: 1, start: 0, note: "One." }, { n: 2, start: 1.5, note: "Two." }] }));
  assert.doesNotThrow(() => build(readObject({ voice, cues: steps, length: 5 })));
  for (const [extra, said] of [[["--dry-run"], beside("named.mp4")], [[], "voice.wav is as long as named.mp4 (3 s) when a video is given or named by the cues file; leave out --length"]]) {
    const r = run([voice, "--cues", steps, "--length", "5", "--out", out, ...extra]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `voiceoverfit: ${said}\n`);
  }
  assert.ok(!fs.existsSync(out));
});

// Every call of the corpus the purity and the worker's tests judge: the
// command line's cases, each as the flags and as the parameters, the calls
// above, every command taken with each of its options, and the parameters'
// own refusals.
function corpus() {
  const calls = [];
  const both = (args) => calls.push({ argv: args }, { object: paramsOf(args) });
  for (const [args] of [...REFUSALS, ...LENGTHS, ...EXPONENTS]) both(args);
  for (const [cues] of MISTYPED) both(["take.wav", "--cues", cues, "--dry-run"]);
  for (const [kind, list] of Object.entries(BOUNDS)) for (const [flag, value] of list) both([...(kind === "fit" ? ["no-voice.wav", "--cues", "no-cues.json"] : [kind, "take.wav"]), flag, value]);
  for (const [object] of [...MOVED, ...ORDER]) calls.push({ object });
  for (const [more] of JUDGED) calls.push({ object: { voice: "take.wav", cues: "0", ...more } });
  for (const object of WAITS) calls.push({ object });
  for (const object of [
    { voice: "take.wav", cues: "0,4.5,9", video: "film.mp4", music: "music.wav", hit: "6", lead: 0.1, gap: 0.2, "max-speed": 1.2, duck: -12, "video-sound": "Keep", fps: "30000/1001", lufs: -14, skip: ["denoise", "deess"], "no-clean": true, json: true, "dry-run": true, out: "fit" },
    { voice: ["01.wav", "02.wav"], cues: "0, 1:05, 120f", script: "[1] One.\n[2] Two.", length: "1:30", fps: 24 },
    { voice: "take.wav", cues: "steps.json", words: "words.json", script: "One.\nTwo." },
    { command: "clean", voice: "take.wav", lufs: -20, "max-pause": 0, length: "1:30:00", "max-speed": 1.25, words: "words.json", skip: "pauses", out: "clean" },
    { command: "clean", voice: "film.mp4", "max-pause": 0.6, words: "words.json", cut: ["1:05-1:12", { from: 130, to: "2:13.5" }], keep: [{ from: 140 }] },
    { command: "clean", voice: "film.mp4", cut: [{ from: 1, until: 2 }] },
    { command: "check", voice: "voice.wav", lufs: -16, "max-pause": 0.15, out: "check" },
    { help: true },
    { version: true },
    { voice: "take.wav", cues: "0,4", wat: 1 },
    { voice: "take.wav", cues: "0,4", out: "a\0b" },
    { voice: "take.wav", cues: [0, 4] },
    { voice: "take.wav", cues: "0,4", video: "v".repeat(4097) },
    { command: "clean", voice: "take.wav", length: "20f" },
  ])
    calls.push({ object });
  for (const args of [["--help"], ["-v"], ["--", "-1.wav", "--cues", "0,4"], ["take.wav", "--cues=0,4", "--json"], ["take.wav", "--cues", "0,4", "--script", "One.\nTwo."]]) calls.push({ argv: args });
  return calls;
}

// Each call's outcome here, as the fixture and the worker write it: the
// options build() made, or the words of its refusal and the error's name.
function outcome({ object, argv }) {
  try {
    return { taken: JSON.parse(JSON.stringify(build(argv ? readArgv(argv) : readObject(object)))) };
  } catch (err) {
    return { refused: String(err.message), name: err.name };
  }
}

// test/fixtures/pure.js is the purity fixture the MakersMCP kits share, the
// same file in each, as musicfit's branch for 0.3.1 has it at cbf6992, where
// its own tests are. voiceoverfit's own, which it replaces, watched no
// reading of the user's id, and passed a load that read it.
test("build stays pure: voiceoverfit.js loaded in a process of its own, not as the program, does no act and changes nothing, the user's id, the environment, the clock and the disk not read, no listener, handle, timer or global added, and readObject() and build() over a corpus of calls, through both readers, do none either, with each way out of the values stubbed to throw, and end each call as they do here; run as the program, it answers --version", () => {
  const calls = corpus();
  const file = path.join(dir, "pure-corpus.json");
  fs.writeFileSync(file, JSON.stringify(calls));
  const r = spawnSync(process.execPath, [path.join(__dirname, "fixtures", "pure.js"), CLI, file], { encoding: "utf8", timeout: 120000, maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  const report = JSON.parse(r.stdout);
  assert.equal(report.loadError, undefined);
  for (const name of ["readArgv", "readObject", "build"]) assert.ok(report.exports.includes(name), name);
  assert.deepEqual(report.load, { acts: [], noted: [], changed: [] });
  const { outcomes, ...did } = report.build;
  assert.deepEqual(did, { acts: [], noted: [], changed: [] });
  assert.deepEqual(
    outcomes.map((o) => (o.taken === undefined ? o : { taken: JSON.parse(o.taken) })),
    calls.map(outcome).map(({ name, ...o }) => o),
  );
  // The corpus holds calls taken and refused, and every check build() took
  // from the plan is refused there in the plan's words.
  const refused = outcomes.filter((o) => o.refused !== undefined).length;
  assert.ok(refused > 60 && outcomes.length - refused > 30, `${refused} refused of ${outcomes.length}`);
  // Required by another program, main() never runs; run as the program, it
  // does.
  const required = spawnSync(process.execPath, ["-e", `require(${JSON.stringify(CLI)}); process.on("exit", (code) => { if (code !== 0 || process.exitCode !== undefined) process.stdout.write("exit " + code + " " + process.exitCode); });`], { encoding: "utf8", timeout: 60000 });
  assert.deepEqual([required.status, required.stdout, required.stderr], [0, "", ""]);
  const asked = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf8", timeout: 60000 });
  assert.deepEqual([asked.status, asked.stdout], [0, `${version}\n`]);
});

// makersmcp's judge (src/judge-worker.ts at its 0.2.9 candidate): the kit's
// main script required in a worker thread, never as main, with an empty
// environment and these resource limits, and its build(readObject()) run on
// each call's parameters given as JSON text; it posts the outcomes back.
const JUDGE = `"use strict";
const { createRequire } = require("node:module");
const { parentPort, workerData } = require("node:worker_threads");
const { script, lines } = workerData;
const kit = createRequire(script)(script);
const outcomes = lines.map((line) => {
  const started = process.hrtime.bigint();
  try {
    const taken = JSON.parse(JSON.stringify(kit.build(kit.readObject(JSON.parse(line)))));
    return { taken, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  } catch (err) {
    return { refused: String(err && err.message), name: err && err.name, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  }
});
parentPort.postMessage({ outcomes, env: Object.keys(process.env).length });
`;
const LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, codeRangeSizeMb: 64, stackSizeMb: 4 };

function judged(objects) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(JUDGE, { eval: true, workerData: { script: CLI, lines: objects.map((o) => JSON.stringify(o)) }, env: {}, resourceLimits: LIMITS, stdout: true, stderr: true });
    let written = "";
    worker.stdout.on("data", (d) => (written += d));
    worker.stderr.on("data", (d) => (written += d));
    worker.once("message", (message) => {
      worker.terminate().then(() => resolve({ ...message, written }), reject);
    });
    worker.once("error", reject);
  });
}

test("readObject() and build() judge each call inside a worker thread as makersmcp's judge runs them, the script required there with an empty environment and makersmcp's resource limits, as they do here, and write nothing; a fit of 1 MiB of cues typed as times and a script of as many lines is taken there", async (t) => {
  const objects = corpus().filter((c) => c.object !== undefined).map((c) => c.object);
  const { outcomes, env, written } = await judged(objects);
  assert.equal(env, 0);
  assert.equal(written, "");
  assert.deepEqual(
    outcomes.map(({ ms, ...o }) => o),
    objects.map((object) => outcome({ object })),
  );
  // Near the bounds build() holds a call to: cues given as text to 1 MiB,
  // and a script of a line for each cue. Its time there is a diagnostic,
  // as makersmcp gives a judgement 2 s of the clock.
  const cues = [];
  for (let bytes = 0, n = 0; bytes < 1048576 - 16; n++) {
    cues.push((n / 100).toFixed(2));
    bytes += cues[n].length + 1;
  }
  const near = { voice: "take.wav", cues: cues.join(","), script: cues.map((_, i) => `Line ${i + 1}.`).join("\n") };
  const big = await judged([near]);
  assert.ok(big.outcomes[0].taken, JSON.stringify(big.outcomes[0]).slice(0, 300));
  t.diagnostic(`${cues.length} cues and a script of ${Buffer.byteLength(near.script)} bytes judged in ${big.outcomes[0].ms.toFixed(0)} ms in the worker`);
});
