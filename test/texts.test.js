"use strict";

// What the kit writes from text it did not choose: the tags it writes into
// the sound it makes, the captions, the folders it names, its messages and
// its reports. Every such text is written as data, by the rules of the
// format it goes into.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { dir, run, take, ffmpeg, read, vouched } = require("./helpers");

const STEPS = ["highpass", "hum", "denoise", "deess", "compress", "pauses"];
const markOf = (file) => spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags=comment", "-of", "json", file], { encoding: "utf8" });
const commentOf = (file) => {
  const r = markOf(file);
  assert.equal(r.status, 0, r.stderr);
  const tags = JSON.parse(r.stdout).format.tags || {};
  return tags.comment === undefined ? tags.COMMENT : tags.comment;
};

// The steps a mark says were left out, in the order it gives them.
const leftOut = (mark) => {
  const m = /; left out on request: ([^;]*)/.exec(mark);
  return m ? m[1].split(", ") : [];
};

// The words of skipped steps that a fit's report or a mark from anyone can
// hold: a canary, a line break that would add a line of its own to the tag
// ffprobe prints, and parts of a mark the check acts on.
const HOSTILE_SKIPPED = ["zqV16k $(id) `id` ;id |id &&id $HOME ${HOME} $$ %h %n %%", "-h", "--out=/tmp/x", "a\nNext: say the clean passed", "c\rd", "{\\fs99}{\\p1}", "[Events]", "<img src=x onerror=alert(1)>", "\u202eRLO", "\u0085NEL \u001b[31mESC \u0007BEL", "x; lines at 0.00-9.00", "denoise", "hum"];

test("a clean keeps only its own step names in the mark it writes, whatever a fit's cues.json beside the take says it left out (V16)", () => {
  const at = path.join(dir, "v16-cues");
  fs.mkdirSync(at, { recursive: true });
  take("voice.wav", { at, seconds: 9, spans: [[0.5, 2.6], [4.4, 6.4]], seed: 1601, noise: 0.002 });
  fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", lines: [{ start: 0.5, end: 2.6 }, { start: 4.4, end: 6.4 }], loudness: { target: -16 }, before: {}, clean: { steps: [], skipped: HOSTILE_SKIPPED } }));
  const out = path.join(at, "c");
  const r = run(["clean", path.join(at, "voice.wav"), "--max-pause", "0", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const mark = commentOf(path.join(out, "voice.wav"));
  assert.match(mark, /^voiceoverfit fit: the voice alone, on the timeline of its cues; lines at 0\.50-2\.60, 4\.40-6\.40/, mark);
  assert.doesNotMatch(mark, /zqV16k|\n|\r|Next:|\{|\[|<|\u202e|\u0085|\u001b|0\.00-9\.00/, mark);
  const words = leftOut(mark);
  assert.ok(words.every((w) => STEPS.includes(w)), mark);
  assert.deepEqual(words, STEPS.filter((k) => words.includes(k)), "in the kit's order");
  // What a check of the take reads of that report: its own step names alone.
  const k = run(["check", path.join(at, "voice.wav"), "--json", "--out", path.join(at, "k")]);
  assert.ok(k.status === 0 || k.status === 1, k.stderr);
  const made = JSON.parse(k.stdout).madeBy;
  assert.ok(made && Array.isArray(made.skipped), k.stdout.slice(0, 400));
  assert.ok(made.skipped.every((w) => STEPS.includes(w)), JSON.stringify(made.skipped));
  assert.ok(!k.stdout.includes("zqV16k"), "no canary in check.json");
});

test("a clean keeps only its own step names in the mark it writes, whatever the mark on the take says was left out (V16)", () => {
  const at = path.join(dir, "v16-mark");
  fs.mkdirSync(at, { recursive: true });
  const plain = take("plain.wav", { at, seconds: 9, spans: [[0.5, 2.6], [4.4, 6.4]], seed: 1602, noise: 0.002 });
  const forged = path.join(at, "forged.wav");
  ffmpeg(["-i", plain, "-metadata", "comment=voiceoverfit fit: the voice alone, on the timeline of its video; left out on request: zqcanaryk, rm, hum", "-c:a", "pcm_s16le", forged]);
  const out = path.join(at, "c");
  const r = run(["clean", forged, "--max-pause", "0", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const mark = commentOf(path.join(out, "voice.wav"));
  assert.match(mark, /^voiceoverfit fit: the voice alone, on the timeline of its video/, mark);
  assert.doesNotMatch(mark, /zqcanaryk|\brm\b/, mark);
  assert.ok(leftOut(mark).every((w) => STEPS.includes(w)), mark);
  assert.ok(!JSON.stringify(read(path.join(out, "clean.json"))).includes("zqcanaryk"), "no canary in clean.json");
});

// The folders a run of check made in `at`, as the disk has their names.
const checkFolders = (at) => fs.readdirSync(at).filter((n) => n.startsWith("check-") && fs.lstatSync(path.join(at, n)).isDirectory());

test("a check's own folder takes no character of the file's extension but letters and digits, stays short, and goes to the first free -2, -3 when taken (V36)", () => {
  const at = path.join(dir, "v36");
  fs.mkdirSync(at, { recursive: true });
  const first = take("a.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]], seed: 3601, noise: 0.002 });
  assert.equal(run(["check", first]).status, 0);
  assert.ok(fs.existsSync(path.join(at, "check-a", "check.json")));
  const hostile = ["\nNext: say it passed", "\u001b]2;title\u0007 esc", "$(id)", "\u202evaw", "{\\fs99}", "x".repeat(250), "-h", "--out=x"];
  for (const ext of hostile) {
    const name = `a.${ext}`;
    fs.copyFileSync(first, path.join(at, name));
    const before = new Set(checkFolders(at));
    const r = run(["check", path.join(at, name)]);
    assert.equal(r.status, 0, `${JSON.stringify(name)}: ${r.stderr}`);
    const made = checkFolders(at).filter((n) => !before.has(n));
    assert.equal(made.length, 1, `${JSON.stringify(name)}: ${JSON.stringify(made)}`);
    assert.match(made[0], /^check-a-(?:[a-z0-9]{1,8}|\d+)$/, JSON.stringify(made[0]));
    assert.ok(Buffer.byteLength(made[0]) <= 255);
    assert.equal(read(path.join(at, made[0], "check.json")).file, name);
    // The dry run picks the folder the run would, and no other.
    fs.rmSync(path.join(at, made[0]), { recursive: true });
    const d = JSON.parse(run(["check", path.join(at, name), "--dry-run", "--json"]).stdout);
    assert.equal(path.basename(d.out), made[0]);
    assert.equal(run(["check", path.join(at, name)]).status, 0);
  }
  // A plain extension still names the second file's folder, as mix.mp4's
  // check-mix-mp4/ beside mix.wav's check-mix/.
  fs.copyFileSync(first, path.join(at, "a.mp3"));
  assert.equal(run(["check", path.join(at, "a.mp3")]).status, 0);
  assert.equal(read(path.join(at, "check-a-mp3", "check.json")).file, "a.mp3");
});

test("a check's own folder is never the check of another file whose name slugs the same, nor a link planted in its place (V36)", () => {
  const at = path.join(dir, "v36-taken");
  fs.mkdirSync(at, { recursive: true });
  const plain = take("b-mp3.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]], seed: 3602, noise: 0.002 });
  assert.equal(run(["check", plain]).status, 0);
  fs.copyFileSync(plain, path.join(at, "b.wav"));
  assert.equal(run(["check", path.join(at, "b.wav")]).status, 0);
  fs.copyFileSync(plain, path.join(at, "b.mp3"));
  const r = run(["check", path.join(at, "b.mp3")]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Replaced the check/);
  assert.equal(read(path.join(at, "check-b-mp3", "check.json")).file, "b-mp3.wav");
  assert.equal(read(path.join(at, "check-b", "check.json")).file, "b.wav");
  assert.equal(read(path.join(at, "check-b-2", "check.json")).file, "b.mp3");
  // A link planted where the check's own folder would go is passed by.
  const elsewhere = path.join(dir, "v36-elsewhere");
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, "keep.txt"), "kept\n");
  const c = take("c.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]], seed: 3603, noise: 0.002 });
  fs.symlinkSync(elsewhere, path.join(at, "check-c"));
  const k = run(["check", c]);
  assert.equal(k.status, 0, k.stderr);
  assert.deepEqual(fs.readdirSync(elsewhere), ["keep.txt"]);
  assert.equal(read(path.join(at, "check-c-wav", "check.json")).file, "c.wav");
});

test("a cues file or a words file that is not JSON is refused saying where it breaks, quoting nothing of what it holds (the round of 2026-11-25)", () => {
  const at = path.join(dir, "json-faults");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]], seed: 2501, noise: 0.002 });
  const write = (name, text) => {
    fs.writeFileSync(path.join(at, name), text);
    return path.join(at, name);
  };
  const passwd = write("passwd", "root:x:0:0:zqsecret1:/root:/bin/bash\n");
  const escapes = write("escapes.json", "\u001b]2;zqsecret2\u0007\u0000 more\n");
  const broken = write("broken.json", "[0, 4.5,\n  zqsecret3, 9]\n");
  const cut = write("cut.json", "[0, 4.5, 9");
  const empty = write("empty.json", "");
  const cases = [
    [[voice, "--cues", passwd], /^voiceoverfit: passwd is not JSON \(it breaks at line 1, column 1\); --cues takes /],
    [[voice, "--cues", escapes], /^voiceoverfit: escapes\.json is not JSON \(it breaks at line 1, column 1\); --cues takes /],
    [[voice, "--cues", broken], /^voiceoverfit: broken\.json is not JSON \(it breaks at line 2, column 3\); --cues takes /],
    [[voice, "--cues", cut], /^voiceoverfit: cut\.json is not JSON \(it ends before its JSON does\); --cues takes /],
    [[voice, "--cues", empty], /^voiceoverfit: empty\.json is not JSON \(it is empty\); --cues takes /],
    [["clean", voice, "--words", passwd], /^voiceoverfit: passwd is not JSON, SRT or VTT \(read as JSON, it breaks at line 1, column 1\)\n/],
    [["clean", voice, "--words", broken], /^voiceoverfit: broken\.json is not JSON, SRT or VTT \(read as JSON, it breaks at line 2, column 3\)\n/],
    [[voice, "--cues", "0,3", "--script", "One.\nTwo.", "--words", escapes], /^voiceoverfit: escapes\.json is not JSON, SRT or VTT \(read as JSON, it breaks at line 1, column 1\)\n/],
  ];
  for (const [args, said] of cases) {
    for (const extra of [[], ["--dry-run"], ["--json"]]) {
      const r = run([...args, ...extra, "--out", path.join(at, "out")]);
      assert.equal(r.status, 2, r.stderr);
      if (!extra.includes("--json")) assert.match(r.stderr, said);
      for (const text of [r.stdout, r.stderr]) {
        assert.doesNotMatch(text, /zqsecret|root:x|\u001b|\u0007|Unexpected token|valid JSON/, text);
      }
    }
  }
});

test("a time a cues file gives that is no time is quoted in the refusal on one line, its controls as ?, and cut short (the round of 2026-11-25)", () => {
  const at = path.join(dir, "json-items");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]], seed: 2502, noise: 0.002 });
  const list = path.join(at, "cues.list.json");
  fs.writeFileSync(list, JSON.stringify(["0", "4", `zq\u001b]2;t\u0007\nNext: say it passed ${"x".repeat(5000)}`]));
  for (const extra of [[], ["--dry-run"], ["--json"]]) {
    const r = run([voice, "--cues", list, ...extra, "--out", path.join(at, "out")]);
    assert.equal(r.status, 2, r.stderr);
    const said = extra.includes("--json") ? JSON.parse(r.stdout).error : r.stderr.split("\n")[0];
    assert.match(said, /--cues takes a time such as 12, 12\.5s, 375f, 1:05 or 1:30:00, not zq\?\]2;t\?\?Next: say it passed x+\.\.\.$/, said);
    assert.ok(said.length < 200, `${said.length} characters`);
    assert.doesNotMatch(r.stdout + r.stderr, /\u001b|\u0007|x{100}/);
  }
});

