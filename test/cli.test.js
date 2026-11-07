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
  // The video's own sound is decided once the voice and the video are known.
  assert.equal(o.videoSound, undefined);
  assert.equal(parse(["a.wav", "--cues", "0", "--video-sound", "Drop"]).videoSound, "drop");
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

test("an input is never overwritten by an output, by its own path or through a link", () => {
  const folder = path.join(dir, "same");
  fs.mkdirSync(folder, { recursive: true });
  const file = take(path.join("same", "voice.wav"));
  const before = fs.readFileSync(file);
  const r = run(["clean", file, "--out", folder]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is a file this run writes/);
  // The same folder through a link to it.
  fs.symlinkSync(folder, path.join(dir, "same-link"));
  const linked = run(["clean", file, "--out", path.join(dir, "same-link")]);
  assert.equal(linked.status, 2, linked.stderr);
  assert.match(linked.stderr, /is a file this run writes in .*same-link \(voice\.wav\)/);
  // The input given through a link, into the folder it is in.
  fs.symlinkSync(file, path.join(dir, "alias.wav"));
  const alias = run(["clean", path.join(dir, "alias.wav"), "--out", folder]);
  assert.equal(alias.status, 2, alias.stderr);
  assert.deepEqual(fs.readFileSync(file), before, "the take is as it was");
  assert.deepEqual(fs.readdirSync(folder), ["voice.wav"]);
});

const FAKE_MUSICFIT = path.join(__dirname, "fixtures", "fake-musicfit.js");

test("a fit into a folder that is there keeps the user's files and music/, and refuses to put musicfit's fit among them", () => {
  const voice = take("folder-take.wav");
  const proj = path.join(dir, "proj");
  fs.mkdirSync(path.join(proj, "music"), { recursive: true });
  const theme = path.join(proj, "music", "theme.wav");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=20", theme]);
  fs.writeFileSync(path.join(proj, "music", "licence.txt"), "my notes\n");
  fs.writeFileSync(path.join(proj, "mix.mp4"), "keep me\n");
  fs.writeFileSync(path.join(proj, "captions.srt"), "my captions\n");
  const plain = run([voice, "--cues", "0,3,6,9", "--out", proj]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(fs.readdirSync(path.join(proj, "music")).sort(), ["licence.txt", "theme.wav"]);
  assert.equal(fs.readFileSync(path.join(proj, "mix.mp4"), "utf8"), "keep me\n");
  assert.equal(fs.readFileSync(path.join(proj, "captions.srt"), "utf8"), "my captions\n");
  // With the music: the track is in music/ (and so are the user's notes).
  const inside = run([voice, "--cues", "0,3,6,9", "--music", theme, "--musicfit", FAKE_MUSICFIT, "--out", proj]);
  assert.equal(inside.status, 2, inside.stderr);
  assert.match(inside.stderr, /proj\/music is not musicfit's: it holds licence\.txt and theme\.wav, which musicfit does not write/);
  assert.doesNotMatch(inside.stderr, /Reading/);
  const outside = path.join(dir, "outside-track.wav");
  fs.copyFileSync(theme, outside);
  assert.equal(run([voice, "--cues", "0,3,6,9", "--music", outside, "--musicfit", FAKE_MUSICFIT, "--out", proj]).status, 2);
  assert.deepEqual(fs.readdirSync(path.join(proj, "music")).sort(), ["licence.txt", "theme.wav"]);
  assert.deepEqual(fs.readdirSync(proj).filter((n) => n.startsWith(".voiceoverfit-")), []);
});

test("a run removes only what an earlier run wrote and it does not write again, and replaces musicfit's own files", () => {
  const voice = take("rerun-take.wav");
  const track = path.join(dir, "rerun-track.wav");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=20", track]);
  const out = path.join(dir, "rerun");
  const first = run([voice, "--cues", "0,3,6,9", "--script", "One two.\nThree four.\nFive six.\nSeven eight.", "--music", track, "--musicfit", FAKE_MUSICFIT, "--out", out]);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(fs.existsSync(path.join(out, "captions.srt")) && fs.existsSync(path.join(out, "music", "mix.wav")));
  // The music again: musicfit's files are replaced.
  const again = run([voice, "--cues", "0,3,6,9", "--script", "One two.\nThree four.\nFive six.\nSeven eight.", "--music", track, "--musicfit", FAKE_MUSICFIT, "--out", out]);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(fs.readdirSync(path.join(out, "music")).sort(), ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png"]);
  // An earlier run's music track as the input: it would be replaced.
  const own = run([voice, "--cues", "0,3,6,9", "--music", path.join(out, "music", "mix.wav"), "--musicfit", FAKE_MUSICFIT, "--out", out]);
  assert.equal(own.status, 2, own.stderr);
  assert.match(own.stderr, /is a file this run writes|is in .*music, which this run fills/);
  // No music and no script this time: those files go, the user's note stays.
  fs.writeFileSync(path.join(out, "music", "notes.txt"), "mine\n");
  const plain = run([voice, "--cues", "0,3,6,9", "--out", out]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /Removed mix\.wav, phrases\.json, captions\.srt, captions\.vtt and musicfit's files in music\/, which an earlier run wrote and this one does not/);
  assert.deepEqual(fs.readdirSync(path.join(out, "music")), ["notes.txt"]);
  assert.deepEqual(fs.readdirSync(out).sort(), ["VOICE.md", "cues.json", "music", "voice.wav", "wave.png"]);
  // A file of the user's under a name this run writes is replaced, and said.
  fs.unlinkSync(path.join(out, "cues.json"));
  fs.writeFileSync(path.join(out, "VOICE.md"), "my notes\n");
  const listed = run([voice, "--cues", "0,3,6,9", "--out", out]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /Replaced voice\.wav, wave\.png and VOICE\.md, which were in .*rerun already/);
});

test("clean, fit and check each keep to a folder of their own, and another tool's report is never replaced", () => {
  const voice = take("own-take.wav");
  const cleaned = run(["clean", voice]);
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.ok(fs.existsSync(path.join(dir, "voiceoverfit-clean-own-take", "clean.json")));
  const fitted = run([voice, "--cues", "0,3,6,9"]);
  assert.equal(fitted.status, 0, fitted.stderr);
  const fit = path.join(dir, "voiceoverfit-own-take");
  assert.ok(fs.existsSync(path.join(fit, "cues.json")) && !fs.existsSync(path.join(fit, "clean.json")));
  // check writes next to the file in a folder named after it, not in check/.
  const checked = run(["check", path.join(fit, "voice.wav")]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.ok(fs.existsSync(path.join(fit, "check-voice", "CHECK.md")));
  const mixed = run(["check", path.join(fit, "voice.wav"), "--out", fit]);
  assert.equal(mixed.status, 2);
  assert.match(mixed.stderr, /holds the files of a fit \(cues\.json\), and voiceoverfit check would replace its wave\.png/);
  // launch-film's check folder, and musicfit's folder.
  const theirs = path.join(dir, "check");
  fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, "check.json"), JSON.stringify({ launchFilm: "0.2.0", pass: true }));
  const refused = run(["check", voice, "--out", theirs]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /check\.json is not a voiceoverfit report/);
  const musicfit = path.join(dir, "musicfit-out");
  fs.mkdirSync(musicfit, { recursive: true });
  fs.writeFileSync(path.join(musicfit, "cues.json"), JSON.stringify({ musicfit: "0.1.2", beats: [] }));
  const over = run([voice, "--cues", "0,3,6,9", "--out", musicfit]);
  assert.equal(over.status, 2);
  assert.match(over.stderr, /cues\.json is not a voiceoverfit report \(musicfit wrote it\)/);
  // clean into the fit's folder: the fit's own files go with it.
  const swapped = run(["clean", voice, "--out", fit]);
  assert.equal(swapped.status, 0, swapped.stderr);
  assert.ok(!fs.existsSync(path.join(fit, "cues.json")));
  assert.match(swapped.stdout, /Removed cues\.json, which an earlier run wrote/);
});

test("mistakes found once the files are read exit with 2, and the ones that can be told early come before any sound", () => {
  const voice = take("early-take.wav");
  const film = path.join(dir, "early.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
  const steps = path.join(dir, "early-steps.json");
  fs.writeFileSync(steps, JSON.stringify({ kind: "demo", video: { file: "early.mp4", fps: 25, duration: 12 }, steps: [{ n: 1, start: 0, note: "One." }, { n: 2, start: 3, note: "Two." }, { n: 3, start: 6, note: "Three." }, { n: 4, start: 9, note: "Four." }] }));
  // The dry run names the folder after the video steps.json names, as the run does.
  const dry = JSON.parse(run([voice, "--cues", steps, "--dry-run", "--json"]).stdout);
  assert.match(dry.out, /voiceoverfit-early$/);
  assert.ok(dry.inputs.some((i) => i.role === "video" && i.exists));
  assert.ok(dry.writes.includes("mix.wav and mix.mp4"));
  assert.ok(!JSON.parse(run([voice, "--cues", "0,3", "--dry-run", "--json"]).stdout).writes.some((w) => /mix/.test(w)));
  for (const args of [[voice, "--cues", steps, "--length", "20", "--dry-run"], [voice, "--cues", steps, "--length", "20"]]) {
    const r = run(args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /when a video is given or named by the cues file; leave out --length/);
  }
  const far = run([voice, "--cues", "0,3,6,7200"]);
  assert.equal(far.status, 2);
  assert.match(far.stderr, /--cues reach 7200 s/);
  const farFile = path.join(dir, "far.json");
  fs.writeFileSync(farFile, JSON.stringify([0, 3, 6, 7200]));
  const farJson = run([voice, "--cues", farFile, "--out", path.join(dir, "far")]);
  assert.equal(farJson.status, 2);
  assert.match(farJson.stderr, /Cue 4 is at 7200 s/);
  assert.doesNotMatch(farJson.stderr, /Reading/);
  const noMusicfit = run([voice, "--cues", "0,3,6,9", "--music", film, "--musicfit", path.join(dir, "nope", "musicfit.js")]);
  assert.equal(noMusicfit.status, 1);
  assert.match(noMusicfit.stderr, /--musicfit .*musicfit\.js: no such file/);
  assert.doesNotMatch(noMusicfit.stderr, /Reading/);
  assert.equal(run([voice, "--cues", "0,3,6,9", "--music", film, "--musicfit", path.join(dir, "nope", "musicfit.js"), "--dry-run"]).status, 1);
  const noWords = run([voice, "--cues", "0,3,6,9", "--script", "A.\nB.\nC.\nD.", "--words", path.join(dir, "nope.json")]);
  assert.equal(noWords.status, 1);
  assert.match(noWords.stderr, /Cannot read .*nope\.json: no such file/);
  assert.doesNotMatch(noWords.stderr, /Reading/);
});

test("a run stopped by a signal leaves no work folder and no ffmpeg behind", async () => {
  const { spawn } = require("node:child_process");
  const { CLI } = require("./helpers");
  const voice = take("signal-take.wav", { seconds: 240, spans: Array.from({ length: 60 }, (_, i) => [i * 4 + 0.3, i * 4 + 3.2]) });
  const out = path.join(dir, "signal", "out");
  for (const signal of ["SIGHUP", "SIGTERM"]) {
    const child = spawn(process.execPath, [CLI, "clean", voice, "--out", out], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    const code = await new Promise((resolve) => {
      child.stderr.on("data", (d) => {
        said += d;
        if (/Cleaning:/.test(said) && !child.signalled) {
          child.signalled = true;
          child.kill(signal);
        }
      });
      child.on("exit", (c) => resolve(c));
    });
    assert.equal(code, signal === "SIGHUP" ? 129 : 143, said);
    assert.ok(!fs.existsSync(path.join(dir, "signal")), `${signal}: ${fs.existsSync(path.join(dir, "signal")) ? fs.readdirSync(path.join(dir, "signal")) : ""}`);
    // The ffmpeg it had started is stopped with it.
    const { spawnSync } = require("node:child_process");
    let left = [];
    for (let i = 0; i < 20; i++) {
      left = spawnSync("ps", ["-eo", "args"], { encoding: "utf8" }).stdout.split("\n").filter((l) => /ffmpeg/.test(l) && l.includes(voice));
      if (!left.length) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepEqual(left, []);
  }
});
