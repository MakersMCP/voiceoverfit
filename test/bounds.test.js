"use strict";

// How long a path or a name a run takes or makes may be. Linux takes no path
// of 4096 bytes, as PATH_MAX counts its end. Every path the kit takes is
// held to that before any work, and its --out, the folder it takes without
// one and, for a fit with music, the system's temp folder to less, so the
// longest path a run makes in it or beside it stays within 4095 bytes. A
// name in a path is its disk's to bound, 255 bytes on ext4 and 255 letters
// as UTF-16 counts them on NTFS, so its form alone refuses one of more than
// 255 letters, which neither takes, and the disk is asked about the rest. A
// value past a bound is refused as the parameters are taken where its form
// tells it, with a --params-once file left, else before any work, in the dry
// run too, and never as the system's ENAMETOOLONG, a wrong cause, or a dry
// run that says fine for a run that then fails. So is a run started in a
// folder the system does not give the path of.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { dir, CLI, take, ffmpeg } = require("./helpers");
const { readObject, build } = require("../skills/voiceoverfit/scripts/voiceoverfit");
const out = require("../skills/voiceoverfit/scripts/lib/out");
const { cut } = require("../skills/voiceoverfit/scripts/lib/params");

const bytes = (text) => Buffer.byteLength(text);
const MUSICFIT = path.join(__dirname, "..", "node_modules", "musicfit");
let made = 0;

// A path of exactly `n` bytes in a folder of the test's own: folders of up
// to 200 bytes of `unit` (a letter of 1, 2 or 4 bytes), each made where
// `make` asks, then a last name of `last` bytes, of the unit and padding.
function pathOf(n, { unit = "d", last = 40, make = true } = {}) {
  const root = path.join(dir, `p${made++}`);
  const fill = (size) => unit.repeat(Math.floor(size / bytes(unit))) + "x".repeat(size % bytes(unit));
  let folder = root;
  let left = n - bytes(root) - 1 - last;
  while (left > 0) {
    const size = Math.min(200, left - 1 > 0 ? left - 1 : left);
    if (left - (size + 1) < 0) break;
    folder = path.join(folder, fill(size));
    left -= size + 1;
  }
  const file = path.join(folder, fill(last + left));
  assert.equal(bytes(file), n, file.slice(-80));
  if (make) fs.mkdirSync(folder, { recursive: true });
  return file;
}

// A folder of exactly `n` bytes, made, of folders of up to 200 bytes.
function folderOf(n) {
  let folder = path.join(dir, `f${made++}`);
  let left = n - bytes(folder);
  while (left > 0) {
    const size = left - 1 > 201 ? 200 : left - 1;
    folder = path.join(folder, "d".repeat(size));
    left -= size + 1;
  }
  fs.mkdirSync(folder, { recursive: true });
  assert.equal(bytes(folder), n);
  return folder;
}

// What a run with the parameters `object` does, through --params - and
// through --params-once, from `cwd`, and whether the file stayed.
function runs(object, { cwd = dir, env = process.env } = {}) {
  const stdin = spawnSync(process.execPath, [CLI, "--params", "-"], { input: JSON.stringify(object), encoding: "utf8", cwd, env, timeout: 300000 });
  const job = path.join(dir, `job-${made++}.json`);
  fs.writeFileSync(job, JSON.stringify(object));
  const once = spawnSync(process.execPath, [CLI, "--params-once", job], { encoding: "utf8", cwd, env, timeout: 300000 });
  return { stdin, once, job, left: fs.existsSync(job) };
}

const voice = take("bounds-take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.5]] });
// What --script and --cues take beside a file, as a refusal of a value that
// can name none begins.
const SCRIPT_TAKES = "--script takes a file's path or the script's text, which has a line break in it, and";
const CUES_TAKE = "--cues takes a file's path or the cues as text, and";

test("build refuses a path of 4096 bytes, past what the system takes, and takes one of 4095, for the voice, --video, --music, --words, --script and --cues, of plain letters, é and emoji, through the parameters and the flags", () => {
  for (const unit of ["d", "é", "😀"]) {
    const at = (n) => pathOf(n, { unit, make: false });
    const p4095 = at(4095);
    const p4096 = at(4096);
    const base = { voice: "take.wav", cues: "0,4" };
    assert.doesNotThrow(() => build(readObject({ ...base, voice: p4095 })));
    assert.throws(() => build(readObject({ ...base, voice: p4096 })), { message: `A voice file's name is 4096 bytes, longer than any file's path: ${cut(p4096)}` });
    for (const key of ["video", "music", "words"]) {
      assert.doesNotThrow(() => build(readObject({ ...base, [key]: p4095 })), key);
      assert.throws(() => build(readObject({ ...base, [key]: p4096 })), { message: `--${key} takes a path, and was given 4096 bytes, longer than any file's path: ${cut(p4096)}` }, key);
    }
    assert.doesNotThrow(() => build(readObject({ ...base, script: p4095 })));
    assert.throws(() => build(readObject({ ...base, script: p4096 })), { message: `${SCRIPT_TAKES} was given a name of 4096 bytes, longer than any file's path: ${cut(p4096)}` });
    assert.doesNotThrow(() => build(readObject({ ...base, cues: p4095 })));
    assert.throws(() => build(readObject({ ...base, cues: p4096 })), { message: `${CUES_TAKE} was given a name of 4096 bytes, longer than any file's path: ${cut(p4096)}` });
  }
});

test("build refuses a path that holds a name of 256 characters, which neither ext4 nor NTFS takes, and takes one of 255, however many bytes, of plain letters, é, Japanese letters and emoji, which are two characters each, for each path it takes, --out among them, one named like an address too, where 0.2.4 took it; an address given for a file, which often has a longer part, is told to be one", () => {
  for (const [n255, n256] of [["d".repeat(255), "d".repeat(256)], ["é".repeat(255), "é".repeat(256)], ["音".repeat(255), "音".repeat(256)], [`${"😀".repeat(127)}x`, "😀".repeat(128)]]) {
    assert.deepEqual([n255.length, n256.length], [255, 256]);
    const base = { voice: "take.wav", cues: "0,4" };
    const ok = (more) => assert.doesNotThrow(() => build(readObject({ ...base, ...more })), JSON.stringify(Object.keys(more)));
    const HOLDS = { "--script": `${SCRIPT_TAKES} was given`, "--cues": `${CUES_TAKE} was given` };
    const no = (more, label) => assert.throws(() => build(readObject({ ...base, ...more })), { message: `${HOLDS[label] || `${label} holds`} a name of 256 characters, longer than any ${label === "--out" ? "folder" : "file"}'s name (255): ${cut(n256)}` });
    ok({ voice: `/x/${n255}` });
    no({ voice: `/x/${n256}/take.wav` }, "A voice file's path");
    for (const key of ["video", "music", "words", "script", "cues"]) {
      ok({ [key]: `/x/${n255}` });
      no({ [key]: `/x/${n256}` }, `--${key}`);
    }
    for (const at of ["/x", "https://files.example.com"]) {
      ok({ out: `${at}/${n255}` });
      no({ out: `${at}/${n256}/out` }, "--out");
    }
  }
  // A signed address, as a store gives one for a file.
  const address = `https://files.example.com/take.wav?signature=${"d".repeat(400)}`;
  const said = `voiceoverfit: Cannot read ${address}: voiceoverfit reads files, not addresses, so download it first`;
  for (const more of [{ voice: address }, { video: address }, { music: address }, { words: address }, { script: address }, { cues: address }]) {
    const { stdin } = runs({ voice, cues: "0,3", ...more });
    assert.equal(stdin.status, 2, stdin.stderr);
    assert.equal(stdin.stderr, `${said}\n`);
  }
});

test("a value longer than any file's name that is no file's path is told by what is wrong with it: cues typed as times by the one mistyped in them, however long the list, and a script given as text on one line by the line break it needs, and on the command line, which takes a script as a file alone, as a file's path", () => {
  const list = (n) => [...Array.from({ length: n }, (_, i) => i * 3), "2:75", 9000].join(",");
  for (const cues of [list(5), list(100), list(1200)]) {
    for (const args of [["--params", "-"], [voice, "--cues", cues]]) {
      const r = spawnSync(process.execPath, [CLI, ...args], { input: JSON.stringify({ voice, cues }), encoding: "utf8", cwd: dir });
      assert.equal(r.status, 2, r.stderr.slice(0, 300));
      assert.equal(r.stderr.split("\n")[0], "voiceoverfit: --cues takes a time such as 12, 12.5s, 375f, 1:05 or 1:30:00, not 2:75");
    }
  }
  const line = "One long line of words that names no file. ".repeat(9).trim();
  assert.throws(() => build(readObject({ voice, cues: "0,3", script: line })), { message: `${SCRIPT_TAKES} was given a name of ${line.length} characters, longer than any file's name (255): ${cut(line)}` });
  assert.throws(() => build(readObject({ voice, cues: line })), { message: `${CUES_TAKE} was given a name of ${line.length} characters, longer than any file's name (255): ${cut(line)}` });
  const typed = spawnSync(process.execPath, [CLI, voice, "--cues", "0,3", "--script", line], { encoding: "utf8", cwd: dir });
  assert.equal(typed.stderr.split("\n")[0], `voiceoverfit: --script takes a file's path on the command line, and was given a name of ${line.length} characters, longer than any file's name (255): ${cut(line)}`);
});

test("a file given from a deep folder whose whole path is past 4095 bytes is refused before any work, in a run and a dry run, in words that say so, one through a link that leads nowhere, as to a disk that is not mounted, among them, where the voice, the video, the music and the words were said not to be there and a script and cues failed in the system's words", () => {
  const start = folderOf(4050);
  const name = `${"n".repeat(46)}.wav`;
  // Made from inside the folder, as its whole path the system takes not.
  const inside = (code) => assert.equal(spawnSync(process.execPath, ["-e", code], { cwd: start, encoding: "utf8" }).status, 0);
  inside(`require("fs").copyFileSync(${JSON.stringify(voice)}, ${JSON.stringify(name)})`);
  const link = path.join(start, "link");
  fs.symlinkSync("nowhere", link);
  for (const [file, size] of [[name, 4101], [`link/${name}`, 4106]]) {
    const said = `voiceoverfit: Cannot read ${file}: it is ${size} bytes as a whole path, longer than the system takes`;
    for (const more of [{ voice: file }, { video: file }, { music: file }, { words: file, script: "One.\nTwo." }, { script: file }, { cues: file }]) {
      for (const extra of [{}, { "dry-run": true }]) {
        const { stdin } = runs({ voice, cues: "0,3", out: path.join(dir, "deep-out"), ...more, ...extra }, { cwd: start });
        assert.deepEqual([stdin.status, stdin.stderr], [2, `${said}\n`], JSON.stringify(more));
      }
    }
  }
  assert.ok(!fs.existsSync(path.join(dir, "deep-out")));
  inside(`require("fs").unlinkSync(${JSON.stringify(name)})`);
  fs.unlinkSync(link);
});

test("where the system takes shorter paths, as macOS takes one of 1023 bytes, it is asked: an output folder and a fit with --music's temp folder that leave no room for the paths a run makes there, and a file's path past it, are refused before any work, in the dry run too, in words that say so, and a folder that leaves it is taken", { skip: !fs.existsSync(MUSICFIT) && "needs the musicfit installed with voiceoverfit" }, () => {
  const as = (args, env = process.env) => spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "shortpaths.js"), CLI, ...args], { encoding: "utf8", cwd: dir, env, timeout: 300000 });
  const music = take("short-music.wav", { seconds: 10, spans: [[0, 10]], seed: 5 });
  const [fits, far] = [pathOf(965, { make: false }), pathOf(966, { make: false })];
  const [t929, t930] = [folderOf(929), folderOf(930)];
  // The second's last name is of 200 bytes, which its disk takes: the path
  // is what the system does not, where 0.2.4 blamed that name. Of the two
  // after them, which are not there, one goes through a link that leads
  // nowhere and one is past the bound in bytes and under it in letters.
  const files = [pathOf(1024), pathOf(1024, { last: 200 })];
  for (const file of files) fs.copyFileSync(voice, file);
  const nowhere = path.join(dir, "leads-nowhere");
  fs.symlinkSync(path.join(dir, "nowhere"), nowhere);
  files.push(path.join(nowhere, ...Array(4).fill("d".repeat(200)), "d".repeat(1023 - bytes(nowhere) - 4 * 201)), pathOf(1200, { unit: "é", make: false }));
  assert.deepEqual([bytes(files[2]), bytes(files[3]), files[3].length < 1000], [1024, 1200, true]);
  const outs = (folder) => [voice, "--cues", "0,3", "--out", folder];
  const temps = (tmp) => [[voice, "--cues", "0,3", "--length", "6", "--music", music, "--out", path.join(dir, "short-temp")], { ...process.env, TMPDIR: tmp, VOICEOVERFIT_MUSICFIT: MUSICFIT }];
  for (const extra of [["--dry-run"], []]) {
    const refused = (r, said) => assert.deepEqual([r.status, r.stderr.split("\n")[0]], [2, `voiceoverfit: ${said}`]);
    refused(as([...outs(far), ...extra]), `The folder this run would write in, ${cut(far)}, is 966 bytes as a whole path, and a run writes files in it, and beside it, whose paths are up to 58 bytes longer, past what the system takes: give --out a folder with a shorter path`);
    const [args, env] = temps(t930);
    refused(as([...args, ...extra], env), `A fit with --music works in a folder of musicfit's own in the system's temp folder, ${cut(t930)}, which is 930 bytes, and it makes paths there up to 94 bytes longer, past what the system takes: set TMPDIR to a folder with a shorter path`);
    for (const file of files) refused(as(["check", file, "--out", path.join(dir, "short-file"), ...extra]), `Cannot read ${cut(file)}: it is ${bytes(file)} bytes as a whole path, longer than the system takes`);
    const past = pathOf(1024, { last: 200, make: false });
    refused(as([...outs(past), ...extra]), `Cannot write to ${cut(past)}: it is 1024 bytes as a whole path, longer than the system takes`);
    assert.ok(!fs.existsSync(far) && !fs.existsSync(path.join(dir, "short-temp")) && !fs.existsSync(path.join(dir, "short-file")));
    // At the bound a run does its work.
    const taken = as([...outs(fits), ...extra]);
    assert.equal(taken.status, 0, taken.stderr.slice(-300));
    const [goes, given] = temps(t929);
    const fit = as([...goes, ...extra], given);
    assert.equal(fit.status, 0, fit.stderr.slice(-300));
    if (!extra.length) assert.ok(fs.existsSync(path.join(fits, "VOICE.md")) && fs.existsSync(path.join(dir, "short-temp", "music", "FIT.md")));
  }
});

// Whether the disk the tests' folder is on takes a name of 256 bytes and
// fewer than 255 letters, as NTFS does and ext4 does not.
const takes256 = (() => {
  try {
    fs.lstatSync(path.join(dir, "é".repeat(128)), { throwIfNoEntry: false });
    return true;
  } catch {
    return false;
  }
})();

test("a voice of 4095 bytes, and one of a name of 255 bytes of é and of emoji, is read; one of 4096 bytes is refused as the parameters are taken, in a run and a dry run, with a --params-once file left, where the run said the file was not there", () => {
  const p4095 = pathOf(4095, { unit: "é", last: 30 });
  fs.copyFileSync(voice, p4095);
  const name255 = path.join(dir, `${"😀".repeat(62)}xxx.wav`);
  assert.equal(bytes(path.basename(name255)), 255);
  fs.copyFileSync(voice, name255);
  for (const file of [p4095, name255]) {
    const { stdin } = runs({ command: "check", voice: file, out: path.join(dir, `read-${made++}`) });
    assert.equal(stdin.status, 0, stdin.stderr.slice(-300));
  }
  const p4096 = `${p4095}x`;
  const said = `A voice file's name is 4096 bytes, longer than any file's path: ${cut(p4096)}`;
  for (const extra of [{}, { "dry-run": true }]) {
    const { stdin, once, job, left } = runs({ command: "check", voice: p4096, out: path.join(dir, "never-made"), ...extra });
    assert.equal(stdin.status, 2, stdin.stderr);
    assert.equal(stdin.stderr, `voiceoverfit: ${said}\n`);
    assert.equal(once.status, 2, once.stderr);
    assert.equal(once.stderr, `voiceoverfit: ${said}, and ${cut(job)} was left as it was\n`);
    assert.ok(left);
  }
  assert.ok(!fs.existsSync(path.join(dir, "never-made")));
});

test("a name the disk takes not, 256 bytes in 192 letters or fewer on this one, is refused before any work, in a run and a dry run, in words that say so, for each file a run is given and for each folder it would make, where a voice of it was said not to be there, --cues of it failed in the system's words, and an --out of it was said fine by the dry run and failed once the work was done", { skip: takes256 && "this disk takes names of 256 bytes" }, () => {
  for (const name of ["é".repeat(128), "😀".repeat(64), `${"音".repeat(85)}x`]) {
    assert.equal(bytes(name), 256);
    const words = "it holds a name of 256 bytes, longer than its disk takes";
    const file = path.join(dir, name);
    const cases = [{ voice: file }, { voice: [voice, file] }, { video: file }, { music: file }, { words: file }, { script: file }, { cues: file }].map((more) => [more, `Cannot read ${cut(file)}: ${words}`]);
    // Under a folder that is there, and under one still to be made, which a
    // look at the whole path would stop at.
    const made1 = path.join(dir, "not-yet", name, "out");
    cases.push([{ out: file }, `Cannot write to ${cut(file)}: ${words}`], [{ out: made1 }, `Cannot write to ${cut(made1)}: ${words}`]);
    for (const [more, said] of cases) {
      for (const extra of [{}, { "dry-run": true }]) {
        const { stdin, once, job } = runs({ voice, cues: "0,3", ...more, ...extra });
        assert.equal(stdin.status, 2, stdin.stderr);
        assert.equal(stdin.stderr, `voiceoverfit: ${said}\n`);
        assert.equal(once.stderr, `voiceoverfit: ${said}, and ${cut(job)} was removed\n`);
      }
    }
  }
  assert.ok(!fs.existsSync(path.join(dir, "not-yet")));
});

test("on Windows an output folder with a name still to be made that Windows takes none of, as one with a ? or a line break, is refused before any work, in a run and a dry run, in words that say so, where the dry run said it was fine and the run failed once its work was done; what stands in the path already, as a drive's colon, is no such name", () => {
  // Windows says of such a name only that nothing is there, as this system does.
  const as = (out, ...extra) => spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "win32.js"), CLI, voice, "--cues", "0,3", "--out", out, ...extra], { encoding: "utf8", cwd: dir, timeout: 300000 });
  for (const [name, sign] of [["take?1", "a ?"], ["a:b", "a :"], ["two\nlines", "a control character"]]) {
    for (const folder of [path.join(dir, name), path.join(dir, "not-made", name, "out")]) {
      for (const extra of [[], ["--dry-run"]]) {
        const r = as(folder, ...extra);
        assert.deepEqual([r.status, r.stderr], [2, `voiceoverfit: Cannot write to ${cut(folder).replace("\n", "?")}: it holds a name with ${sign} in it, which Windows takes in no name: give the run another folder with --out\n`]);
      }
    }
  }
  const drive = process.platform === "win32" ? dir : path.join(dir, "C:");
  fs.mkdirSync(drive, { recursive: true });
  const fine = as(path.join(drive, "not-made", "out"), "--dry-run");
  assert.equal(fine.status, 0, fine.stderr);
  assert.ok(!fs.existsSync(path.join(dir, "not-made")));
  // A voice of such a name is one that is not there.
  const none = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "win32.js"), CLI, "not?there.wav", "--cues", "0", "--out", path.join(dir, "asked")], { encoding: "utf8", cwd: dir });
  assert.deepEqual([none.status, none.stderr], [2, "voiceoverfit: Cannot read not?there.wav: no such file\n"]);
});

// musicfit's start there ended in Node.js's words, after the voice was placed.
test("on Windows a fit with --music whose temp folder is so far down that no program starts in a folder of it is refused before any work, in words that name TEMP and how long it may be", () => {
  const deep = path.join(dir, ...Array.from({ length: Math.ceil((232 - dir.length) / 50) }, (_, i) => String(i).repeat(49)));
  fs.mkdirSync(deep, { recursive: true });
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "win32.js"), CLI, voice, "--cues", "0,3", "--music", voice, "--length", "8", "--dry-run", "--out", path.join(dir, "deep-temp")], { encoding: "utf8", cwd: dir, env: { ...process.env, TMPDIR: deep, TEMP: deep, TMP: deep, VOICEOVERFIT_MUSICFIT: MUSICFIT } });
  assert.equal(r.status, 2, r.stderr);
  const said = /which is (\d+) characters, and Windows starts no program in a folder so far down: set TEMP to a folder whose path is at most (\d+) characters\n$/.exec(r.stderr);
  assert.ok(said && Number(said[1]) === path.resolve(deep).length && Number(said[2]) > 220 && Number(said[2]) < 235, r.stderr);
});

test("a file of such a name under a folder that is not there is said not to be there, as that folder can be a disk's that is not mounted and that takes the name, in a run and a dry run", { skip: takes256 && "this disk takes names of 256 bytes" }, () => {
  const file = path.join(dir, "not-mounted", `${"音".repeat(99)}.wav`);
  const [run, dry] = [{}, { "dry-run": true }].map((extra) => runs({ command: "check", voice: file, out: path.join(dir, "not-mounted-out"), ...extra }).stdin);
  assert.deepEqual([run.status, run.stderr], [2, `voiceoverfit: Cannot read ${file}: no such file\n`]);
  assert.ok(!/longer than/.test(dry.stdout + dry.stderr) && /not there/.test(dry.stdout), dry.stdout + dry.stderr);
  assert.ok(!fs.existsSync(path.join(dir, "not-mounted-out")));
});

// NTFS takes 255 letters a name, on Linux too, so a name can be of 765
// bytes there: a YouTube title has up to 100 letters, 300 bytes in Japanese.
test("on an NTFS disk by ntfs-3g a run from a folder named with 99 Japanese letters, 297 bytes, works, with an --out and without one, and so does a voice of a name of 255 letters; a name of 256 letters is refused by its form", { skip: ["mkntfs", "ntfs-3g", "fusermount"].some((tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status !== 0) && "needs mkntfs, ntfs-3g and fusermount" }, (t) => {
  const image = path.join(dir, "names.img");
  const mount = path.join(dir, "names-ntfs");
  fs.mkdirSync(mount);
  fs.closeSync(fs.openSync(image, "w"));
  fs.truncateSync(image, 48 * 1048576);
  const formatted = spawnSync("mkntfs", ["-F", "-f", "-Q", image], { encoding: "utf8" });
  assert.equal(formatted.status, 0, formatted.stderr);
  const mounted = spawnSync("ntfs-3g", ["-o", `uid=${process.getuid()},gid=${process.getgid()}`, image, mount], { encoding: "utf8" });
  if (mounted.status !== 0) {
    t.skip(`ntfs-3g could not mount the image here: ${mounted.stderr.trim()}`);
    return;
  }
  try {
    const start = path.join(mount, "音".repeat(99));
    fs.mkdirSync(start);
    const long = `${"音".repeat(251)}.wav`;
    for (const name of ["take.wav", long]) fs.copyFileSync(voice, path.join(start, name));
    for (const [args, wrote] of [[["check", "take.wav"], "check-take"], [["take.wav", "--cues", "0,3"], "voiceoverfit-take"], [["take.wav", "--cues", "0,3", "--out", `new/${"音".repeat(100)}`], `new/${"音".repeat(100)}`], [["check", long, "--out", "of-the-long"], "of-the-long"]]) {
      for (const extra of [["--dry-run"], []]) {
        const r = spawnSync(process.execPath, [CLI, ...args, ...extra], { encoding: "utf8", cwd: start, timeout: 300000 });
        assert.equal(r.status, 0, `${args[0]} ${extra}: ${r.stderr.slice(-300)}`);
      }
      assert.ok(fs.readdirSync(path.join(start, wrote)).length > 0, wrote);
    }
    const past = spawnSync(process.execPath, [CLI, "check", "take.wav", "--out", "音".repeat(256)], { encoding: "utf8", cwd: start });
    assert.equal(past.status, 2);
    assert.ok(past.stderr.startsWith(`voiceoverfit: --out holds a name of 256 characters, longer than any folder's name (255): ${cut("音".repeat(256))}\n`), past.stderr);
  } finally {
    const off = spawnSync("fusermount", ["-u", mount], { encoding: "utf8" });
    // Unmounted, or the test fails saying so, as a mount left would hold
    // the tests' folder.
    assert.equal(off.status, 0, `the NTFS image is still mounted at ${mount}: ${off.stderr.trim()}`);
  }
});

test("an --out of 4037 bytes, the bound that leaves the 58 bytes a run adds in it and beside it, takes a run whose every file has a path the system opens; one of 4038 is refused as the parameters are taken, in a run and a dry run, with a --params-once file left, where the dry run said fine and the run failed with ENAMETOOLONG once its work was done", () => {
  assert.deepEqual([out.PATH_MOST, out.OUT_ROOM, out.OUT_MOST], [4095, 58, 4037]);
  const at = pathOf(4037, { unit: "é", last: 20 });
  const r = spawnSync(process.execPath, [CLI, "check", voice, "--out", at], { encoding: "utf8", cwd: dir, timeout: 300000 });
  assert.equal(r.status, 0, r.stderr.slice(-300));
  const files = fs.readdirSync(at).map((name) => path.join(at, name));
  assert.deepEqual(fs.readdirSync(at).sort(), ["CHECK.md", "check.json", "wave.png"]);
  for (const file of files) fs.closeSync(fs.openSync(file, "r"));
  for (const unit of ["d", "😀"]) {
    const far = pathOf(4038, { unit, last: 20, make: false });
    const said = `--out is 4038 bytes, and a run writes files in that folder, and beside it, whose paths are up to 58 bytes longer, past the 4095 bytes a path may have: give a folder whose path is at most 4037 bytes`;
    for (const extra of [{}, { "dry-run": true }]) {
      const { stdin, once, job, left } = runs({ command: "check", voice, out: far, ...extra });
      assert.equal(stdin.stderr, `voiceoverfit: ${said}\n`);
      assert.equal(stdin.status, 2);
      assert.equal(once.stderr, `voiceoverfit: ${said}, and ${cut(job)} was left as it was\n`);
      assert.ok(left);
    }
    assert.ok(!fs.existsSync(far));
  }
});

test("an --out given from the folder the run starts in, and the folder a run takes without --out, a fit's, a clean's or a check's beside its track, are held to that bound once made whole, before any work, in the dry run too, where a run under a long folder failed once its work was done", () => {
  // Every folder a run of these takes is past 4037 bytes from here: a
  // check's beside its track, check-v, the shortest.
  const start = folderOf(4032);
  fs.copyFileSync(voice, path.join(start, "v.wav"));
  const words = (whole) => `The folder this run would write in, ${cut(whole)}, is ${bytes(whole)} bytes as a whole path, and a run writes files in it, and beside it, whose paths are up to 58 bytes longer, past the 4095 bytes a path may have: give --out a folder whose whole path is at most 4037 bytes`;
  for (const [args, folder] of [
    [["v.wav", "--cues", "0,3", "--out", "a-relative-folder-of-forty-bytes-xxxxxx"], path.join(start, "a-relative-folder-of-forty-bytes-xxxxxx")],
    [["v.wav", "--cues", "0,3"], path.join(start, "voiceoverfit-v")],
    [["clean", "v.wav"], path.join(start, "voiceoverfit-clean-v")],
    [["check", path.join(start, "v.wav")], path.join(start, "check-v")],
  ]) {
    for (const extra of [[], ["--dry-run"]]) {
      const r = spawnSync(process.execPath, [CLI, ...args, ...extra], { encoding: "utf8", cwd: start, timeout: 300000 });
      assert.equal(r.status, 2, `${args.join(" ")} ${extra.join(" ")}: ${r.stderr.slice(-200)}`);
      assert.equal(r.stderr, `voiceoverfit: ${words(folder)}\n`);
    }
  }
  assert.deepEqual(fs.readdirSync(start), ["v.wav"]);
  // A check's folder beside a track of 4094 bytes is one of 4096, which the
  // system does not look at: told so too, not in the system's words.
  const far = path.join(folderOf(4049), `${"v".repeat(40)}.wav`);
  fs.copyFileSync(voice, far);
  const beside = path.join(path.dirname(far), `check-${"v".repeat(40)}`);
  assert.deepEqual([bytes(far), bytes(beside)], [4094, 4096]);
  for (const extra of [[], ["--dry-run"]]) {
    const r = spawnSync(process.execPath, [CLI, "check", far, ...extra], { encoding: "utf8", cwd: dir, timeout: 300000 });
    assert.equal(r.status, 2, r.stderr.slice(-200));
    assert.equal(r.stderr, `voiceoverfit: ${words(beside)}\n`);
  }
});

test("a folder of line files whose line file's path passes 4095 bytes is refused before any work in words that say so, where it was read as no file at all", () => {
  const folder = folderOf(3998);
  const name = `${"l".repeat(120)}.wav`;
  // Made from inside the folder, as its whole path the system takes not.
  const r0 = spawnSync(process.execPath, ["-e", `require("fs").copyFileSync(${JSON.stringify(voice)}, ${JSON.stringify(name)})`], { cwd: folder, encoding: "utf8" });
  assert.equal(r0.status, 0, r0.stderr);
  const whole = path.join(folder, name);
  for (const extra of [[], ["--dry-run"]]) {
    const r = spawnSync(process.execPath, [CLI, folder, "--cues", "0", "--out", path.join(dir, "lines-far"), ...extra], { encoding: "utf8", cwd: dir, timeout: 300000 });
    assert.equal(r.status, 2, r.stderr.slice(-300));
    assert.equal(r.stderr, `voiceoverfit: ${folder} holds ${name}, whose path is ${bytes(whole)} bytes, past the 4095 bytes a path may have: move the folder of line files to a shorter path\n`);
  }
  assert.ok(!fs.existsSync(path.join(dir, "lines-far")));
  // Removed from inside its folder too, as the tests' folder goes by whole
  // paths once they have run.
  const r1 = spawnSync(process.execPath, ["-e", `require("fs").unlinkSync(${JSON.stringify(name)})`], { cwd: folder, encoding: "utf8" });
  assert.equal(r1.status, 0, r1.stderr);
});

test("a fit with --music works with a temp folder of 4001 bytes, the bound that leaves the 94 bytes it and musicfit add there, and refuses one of 4002 before any work, in the dry run too, where musicfit's folder came out of reach once the voice was placed", { skip: !fs.existsSync(MUSICFIT) && "needs the musicfit installed with voiceoverfit" }, () => {
  const music = take("bounds-music.wav", { seconds: 10, spans: [[0, 10]], seed: 5 });
  const t4001 = folderOf(4001);
  const ok = spawnSync(process.execPath, [CLI, voice, "--cues", "0,3", "--length", "6", "--music", music, "--out", path.join(dir, "music-4001")], { encoding: "utf8", cwd: dir, env: { ...process.env, TMPDIR: t4001, VOICEOVERFIT_MUSICFIT: MUSICFIT }, timeout: 300000 });
  assert.equal(ok.status, 0, ok.stderr.slice(-400));
  assert.ok(fs.existsSync(path.join(dir, "music-4001", "music", "FIT.md")));
  assert.deepEqual(fs.readdirSync(t4001), []);
  const t4002 = folderOf(4002);
  for (const extra of [[], ["--dry-run"]]) {
    const r = spawnSync(process.execPath, [CLI, voice, "--cues", "0,3", "--length", "6", "--music", music, "--out", path.join(dir, "music-4002"), ...extra], { encoding: "utf8", cwd: dir, env: { ...process.env, TMPDIR: t4002, VOICEOVERFIT_MUSICFIT: MUSICFIT }, timeout: 300000 });
    assert.equal(r.status, 2, r.stderr.slice(-300));
    assert.equal(r.stderr, `voiceoverfit: A fit with --music works in a folder of musicfit's own in the system's temp folder, ${cut(t4002)}, which is 4002 bytes, and it makes paths there up to 94 bytes longer, past the 4095 bytes a path may have: set TMPDIR to a folder whose path is at most 4001 bytes\n`);
  }
  assert.ok(!fs.existsSync(path.join(dir, "music-4002")));
  assert.deepEqual(fs.readdirSync(t4002), []);
});

test("a fit with --music whose temp folder is not there, is a file or is one it cannot write in is refused before any work, in the dry run too, in words that name TMPDIR, where it failed in the system's words as musicfit's folder was made, once the voice was placed", { skip: !fs.existsSync(MUSICFIT) && "needs the musicfit installed with voiceoverfit" }, () => {
  const music = take("temp-music.wav", { seconds: 10, spans: [[0, 10]], seed: 5 });
  const shut = path.join(dir, "shut-temp");
  fs.mkdirSync(shut, { mode: 0o555 });
  const long = path.join(dir, "é".repeat(128));
  const root = typeof process.getuid === "function" && process.getuid() === 0;
  for (const [tmp, why] of [
    [path.join(dir, "no-temp"), "is not there: set TMPDIR to a folder that is"],
    [voice, "is not a folder: set TMPDIR to one"],
    ...(root ? [] : [[shut, "this run cannot write in: set TMPDIR to a folder it can"]]),
    ...(takes256 ? [] : [[long, "holds a name of 256 bytes, longer than its disk takes: set TMPDIR to another folder"]]),
  ]) {
    for (const extra of [[], ["--dry-run"]]) {
      const r = spawnSync(process.execPath, [CLI, voice, "--cues", "0,3", "--length", "6", "--music", music, "--out", path.join(dir, "no-temp-out"), ...extra], { encoding: "utf8", cwd: dir, env: { ...process.env, TMPDIR: tmp, VOICEOVERFIT_MUSICFIT: MUSICFIT }, timeout: 300000 });
      assert.equal(r.status, 2, r.stderr.slice(-300));
      assert.equal(r.stderr, `voiceoverfit: A fit with --music works in a folder of musicfit's own in the system's temp folder, ${cut(tmp)}, which ${why}\n`);
    }
  }
  assert.ok(!fs.existsSync(path.join(dir, "no-temp-out")));
});

test("the room an --out leaves counts every name a run makes there, and the temp folder's counts the names the musicfit installed with voiceoverfit makes in its own folder, as its lib/out.js has them", { skip: !fs.existsSync(MUSICFIT) && "needs the musicfit installed with voiceoverfit" }, () => {
  const names = [...new Set(Object.values(out.NAMES).flat())].flatMap((n) => (n === out.MUSIC ? out.MUSICFIT.map((m) => `${out.MUSIC}/${m}`) : [n]));
  const inside = Math.max(...[...names, ...names.map((n) => `.old/${n}`), out.MARK].map(bytes));
  assert.ok(out.OUT_ROOM >= 1 + bytes(`voiceoverfit-kept-${"9".repeat(10)}-ffffff`) + 1 + inside);
  // musicfit's own names, read from its code: its hidden folder, its kept
  // folder and note, its outputs, and what goes in its .tmp.
  const source = fs.readFileSync(path.join(MUSICFIT, "skills", "musicfit", "scripts", "lib", "out.js"), "utf8");
  assert.match(source, /\.musicfit-part-\$\{process\.pid\}-\$\{crypto\.randomBytes\(4\)\.toString\("hex"\)\}/);
  assert.match(source, /const KEPT = "musicfit-kept\.txt";/);
  assert.match(source, /replace\(\/\^\\\.musicfit-part-\/, "musicfit-kept-"\)/);
  const outputs = JSON.parse(/const OUTPUTS = (\[[^\]]*\]);/.exec(source)[1]);
  const held = Math.max(...[...outputs, "video.mp4"].flatMap((n) => [n, `.old/${n}`]).map(bytes), bytes(".tmp/sound.m4a"), bytes("musicfit-kept.txt"));
  const room = 1 + bytes(`voiceoverfit-music-${"9".repeat(10)}-XXXXXX`) + 1 + bytes("out") + 1 + bytes(`.musicfit-part-${"9".repeat(10)}-ffffffff`) + 1 + held;
  assert.equal(room, 94);
});

// Every name a run is given from the folder it was started in is made whole
// from it, which the system does not do for one taken away since, or for one
// past 4095 bytes. Until 0.2.5 a dry run from the first said a run would
// work, and the run ended with the system's "ENOENT: no such file or
// directory, uv_cwd" once its work was done.
const posix = process.platform === "win32" && "needs a folder the system gives no path of, as Linux and macOS have";
const GONE = "The folder voiceoverfit was started in is not there any more: run it from one that is there";
const DEEP = "The folder voiceoverfit was started in has a path longer than the system takes: run it from a folder nearer the root";

// Each run is given whole paths, so only its start folder is wrong. `start`
// runs a command line from that folder.
function refusedFrom(start, said) {
  const to = path.join(dir, `lost-${made++}`);
  const calls = [{ command: "check", voice }, { command: "clean", voice }, { voice, cues: "0,3" }];
  for (const call of calls) {
    for (const extra of [{}, { "dry-run": true }, { json: true }]) {
      const job = path.join(dir, `job-${made++}.json`);
      const text = JSON.stringify({ ...call, ...extra, out: to });
      fs.writeFileSync(job, text);
      const once = start([CLI, "--params-once", job]);
      const words = `${said}, and ${cut(job)} was left as it was`;
      assert.deepEqual([once.status, once.stderr], [2, `voiceoverfit: ${words}\n`], text);
      if (extra.json) assert.deepEqual(JSON.parse(once.stdout), { ok: false, error: words });
      else assert.equal(once.stdout, "");
      assert.equal(fs.readFileSync(job, "utf8"), text);
    }
  }
  for (const extra of [[], ["--dry-run"]]) {
    const typed = start([CLI, voice, "--cues", "0,3", "--out", to, ...extra]);
    assert.deepEqual([typed.status, typed.stderr], [2, `voiceoverfit: ${said}\n`]);
  }
  assert.ok(!fs.existsSync(to));
  // What needs no folder is given from there too, and what is wrong with the
  // options themselves is told first.
  assert.equal(start([CLI, "--version"]).status, 0);
  assert.equal(start([CLI, "--help"]).status, 0);
  assert.match(start([CLI, voice, "--cues", "0,3", "--lufs", "loud"]).stderr, /^voiceoverfit: --lufs /);
}

test("a run started in a folder taken away since is refused before any work in words that say so, whatever its paths, through --params-once, whose file is left as it was, and the flags, in a dry run and with --json too", { skip: posix }, () => {
  refusedFrom((args) => {
    const gone = fs.mkdtempSync(path.join(dir, "gone-"));
    return spawnSync("sh", ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone, process.execPath, ...args], { encoding: "utf8", cwd: dir, timeout: 300000 });
  }, GONE);
  // A file of parameters named from that folder went with it.
  for (const flag of ["--params-once", "--params"]) {
    const gone = fs.mkdtempSync(path.join(dir, "gone-"));
    const r = spawnSync("sh", ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone, process.execPath, CLI, flag, "job.json"], { encoding: "utf8", cwd: dir, timeout: 300000 });
    assert.deepEqual([r.status, r.stderr], [2, `voiceoverfit: ${GONE}\n`], flag);
  }
  const there = spawnSync(process.execPath, [CLI, "--params-once", "no-such-job.json"], { encoding: "utf8", cwd: dir, timeout: 300000 });
  assert.deepEqual([there.status, there.stderr], [2, "voiceoverfit: Cannot read no-such-job.json: no such file\n"]);
});

test("a run started in a folder whose own path is of 4096 bytes, or past it, is refused before any work in words that say so, and not that the folder is gone", { skip: posix || (process.platform !== "linux" && "the bound is Linux's") }, () => {
  const root = path.join(dir, "past");
  fs.mkdirSync(root);
  // Made and entered one folder at a time, as no path names the last one, and
  // removed by rm, which walks down the same way.
  const here = process.cwd();
  const into = (letters) => {
    fs.mkdirSync("d".repeat(letters));
    process.chdir("d".repeat(letters));
  };
  try {
    process.chdir(root);
    for (let rest = 4096 - bytes(process.cwd()); rest; ) {
      const letters = rest <= 251 ? rest - 1 : rest < 260 ? 200 : 250;
      into(letters);
      rest -= letters + 1;
    }
    for (const more of [0, 250]) {
      if (more) into(more);
      const start = (args) => spawnSync(process.execPath, args, { encoding: "utf8", timeout: 300000 });
      refusedFrom(start, DEEP);
      // A file of parameters in that folder is read, and left.
      fs.writeFileSync("job.json", JSON.stringify({ command: "check", voice }));
      const near = start([CLI, "--params-once", "job.json"]);
      assert.deepEqual([near.status, near.stderr], [2, `voiceoverfit: ${DEEP}, and job.json was left as it was\n`]);
      assert.ok(fs.existsSync("job.json"));
    }
  } finally {
    process.chdir(here);
    spawnSync("rm", ["-rf", root]);
  }
});

test("a run started in a folder whose path the system does not give, as macOS does not where the terminal may not look at the folder, is refused before any work in words that give the system's code, and one for which it gives any of its codes for a path too long, in the words for that", () => {
  const from = (code) => {
    const shut = path.join(dir, `shut-cwd-${code}.js`);
    fs.writeFileSync(shut, `process.cwd = () => { throw Object.assign(new Error("${code}: said by the system, uv_cwd"), { code: "${code}" }); };\n`);
    return (args) => spawnSync(process.execPath, ["--require", shut, ...args], { encoding: "utf8", cwd: dir, timeout: 300000 });
  };
  const said = "The system does not give the path of the folder voiceoverfit was started in (EPERM): run it from another folder";
  refusedFrom(from("EPERM"), said);
  // A file of parameters named from that folder is left there.
  fs.writeFileSync(path.join(dir, "shut-job.json"), JSON.stringify({ command: "check", voice }));
  const near = from("EPERM")([CLI, "--params-once", "shut-job.json"]);
  assert.deepEqual([near.status, near.stderr], [2, `voiceoverfit: ${said}, and shut-job.json was left as it was\n`]);
  assert.ok(fs.existsSync(path.join(dir, "shut-job.json")));
  for (const code of ["ENOBUFS", "ERANGE", "ENAMETOOLONG"]) {
    const r = from(code)([CLI, "check", voice, "--dry-run"]);
    assert.deepEqual([r.status, r.stderr], [2, `voiceoverfit: ${DEEP}\n`], code);
  }
});
