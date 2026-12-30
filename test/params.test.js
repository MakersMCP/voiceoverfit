"use strict";

// The options as one JSON object (--params -, --params-once <file>, --params
// <file>), the command line's -- and its --script, and the proofs of the
// owner's rule of 2026-11-23: no value from outside on any command line. The
// hostile values are those of I8 and the canary is I9's, in the injection
// plan.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawn, spawnSync } = require("node:child_process");
const { dir, CLI, run, runParams, paramsOf, take, musicfitEnv, SKILL, skillText } = require("./helpers");
const { LENGTHS, REFUSALS, EXPONENTS, BOUNDS, MISTYPED } = require("./cases");

const first = (text) => String(text).split("\n")[0];
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};
const kit = (argv, options = {}) => spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, ...options });
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// A file of parameters as the kit's words name it: its path cut after 100
// characters, as lib/params.js cuts it, which a long TMPDIR makes a test's
// paths reach.
const asNamed = (file) => require("../skills/voiceoverfit/scripts/lib/params").cut(file);
// The example the refusals of the parameters' text give.
const HOW = 'give the parameters as one JSON object, like {"voice": "take.wav", "cues": "0,4.5,9"}';

// The kit run without waiting, so a watcher in this process can look at
// /proc while it works.
function runAsync(argv, { input, env = process.env, preload = [], cwd = dir } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...preload.flatMap((p) => ["--require", p]), CLI, ...argv], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Jobs run `size` at a time.
async function pool(jobs, size = Math.min(8, os.availableParallelism ? os.availableParallelism() : 4)) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  }));
  return results;
}

test("the parameters in each of the three spellings run as the same flags do: --params - from stdin, --params-once from a file it removes, --params from a file it keeps, each also as --name=value", () => {
  const flags = run(["no-take.wav", "--cues", "0,4.5,9", "--lufs", "-14", "--skip", "hum,deess", "--dry-run", "--json"]);
  assert.equal(flags.status, 0, flags.stderr);
  const want = JSON.parse(flags.stdout);
  const params = { voice: "no-take.wav", cues: "0,4.5,9", lufs: -14, skip: ["hum", "deess"], "dry-run": true, json: true };
  // One line and a line feed, as makersmcp writes it.
  for (const argv of [["--params", "-"], ["--params=-"]]) {
    const r = kit(argv, { input: `${JSON.stringify(params)}\n` });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), want);
  }
  for (const spelling of ["--params-once", "--params"]) {
    for (const eq of [false, true]) {
      // A file an editor saved with a byte order mark is read as well.
      const file = write(`spelled${spelling}-${eq}.json`, `\ufeff${JSON.stringify(params, null, 2)}\n`);
      const r = kit(eq ? [`${spelling}=${file}`] : [spelling, file]);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), want);
      assert.equal(fs.existsSync(file), spelling === "--params", `${spelling} ${eq}`);
    }
  }
  // A name without a folder is read from the folder the run is in.
  write("relative.json", params);
  const rel = kit(["--params-once", "relative.json"]);
  assert.equal(rel.status, 0, rel.stderr);
  assert.ok(!fs.existsSync(path.join(dir, "relative.json")));
});

test("with any of the three spellings nothing else stands on the command line: what else was given is named, the run exits with 2 before it reads them, and a --params-once file is left as it was", () => {
  const file = write("beside.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  for (const [argv, flag, named] of [
    [["--params", "-", "take.wav"], "--params", '"take.wav" was given'],
    [["take.wav", "--params-once", file], "--params-once", '"take.wav" was given'],
    [["--params", file, "--dry-run"], "--params", '"--dry-run" was given'],
    [["--params=-", "--json"], "--params", '"--json" was given'],
    [["--cues", "0,4", `--params-once=${file}`], "--params-once", '"--cues" and "0,4" were given'],
    [["a", "b", "c", "d", "e", "f", "g", "h", "--params", "-"], "--params", '"a", "b", "c", "d", "e", "f" and 2 more were given'],
  ]) {
    const r = kit(argv, { input: "{}" });
    assert.equal(r.status, 2, r.stderr);
    const left = flag === "--params-once" ? `, and ${asNamed(file)} was left as it was` : "";
    assert.equal(r.stderr, `voiceoverfit: ${flag} takes nothing else on the command line, and ${named} with it: put every option in the parameters${left}\n`);
  }
  assert.ok(fs.existsSync(file));
  for (const [argv, said] of [
    [["--params"], "--params needs a value: the file that holds the parameters, or \"-\" to read them from stdin"],
    [["--params", "--json"], "--params needs a value: the file that holds the parameters, or \"-\" to read them from stdin"],
    [["--params-once"], "--params-once needs a value: a file that holds the parameters"],
    [["--params-once="], "--params-once needs a value: a file that holds the parameters"],
    [["--params-once", "-"], "--params-once takes a file, which it removes once it takes the parameters; --params - reads the parameters from stdin"],
  ]) {
    const r = kit(argv, { input: "{}" });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `voiceoverfit: ${said}\n`);
  }
  // After -- a spelling is a voice file's name, and as an option's value it
  // is that value.
  const after = kit(["--cues", "0,4", "--dry-run", "--json", "--", "--params", "-"]);
  assert.equal(after.status, 0, after.stderr);
  assert.deepEqual(JSON.parse(after.stdout).inputs.map((i) => i.path), ["--params", "-"]);
  const value = kit(["no-take.wav", "--cues", "0,4", "--out=--params", "--dry-run", "--json"]);
  assert.equal(value.status, 0, value.stderr);
  assert.equal(JSON.parse(value.stdout).out, path.join(dir, "--params"));
});

// Runs a program in a terminal of its own and gives what it printed there.
const PTY = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
out = b""
while True:
    try:
        chunk = os.read(fd, 65536)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
_, status = os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf8", "replace"))
sys.exit(status >> 8)
`;

test("--params - is refused with exit 2 past 64 MiB on stdin, when stdin has not ended in its time, 120 s, as the kit waits for no input without end, and when stdin is a terminal", async (t) => {
  // 64 MiB is taken, a byte more is not.
  const object = Buffer.from(JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
  const full = Buffer.alloc(64 * 1048576, 0x20);
  object.copy(full, 0);
  const at = kit(["--params", "-"], { input: full });
  assert.equal(at.status, 0, at.stderr);
  const over = kit(["--params", "-"], { input: Buffer.concat([full, Buffer.from(" ")]) });
  assert.equal(over.status, 2, over.stderr);
  assert.equal(first(over.stderr), "voiceoverfit: --params - read more than 64 MiB on stdin, more than any parameters may hold");
  // stdin that held nothing, as from a program that wrote no parameters:
  // said as such, where it read as text that is no JSON. A closed stdin
  // reads as an empty one, as Node gives it /dev/null.
  const how = 'give the parameters as one JSON object, like {"voice": "take.wav", "cues": "0,4.5,9"}';
  for (const [input, said] of [["", "nothing"], [" \n\t\r\n", "nothing but white space"], ["\ufeff\n", "nothing but white space"]]) {
    const r = kit(["--params", "-"], { input });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `voiceoverfit: --params - read ${said} on stdin: ${how}\n`);
  }
  for (const redirect of ["</dev/null", "0<&-"]) {
    if (process.platform === "win32") break;
    const r = spawnSync("sh", ["-c", `exec "$0" "$1" --params - ${redirect}`, process.execPath, CLI], { cwd: dir, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL" });
    assert.equal(r.status, 2, `${redirect}: ${r.stderr}`);
    assert.equal(r.stderr, `voiceoverfit: --params - read nothing on stdin: ${how}\n`, redirect);
  }
  // A pipe that stays open, with part of an object in it: refused once the
  // wait ends, set here to 0.4 s, where the kit gives it 120 s. The words
  // name the wait the kit held, so no clock of the test's tells it; and the
  // part arriving before the wait ends or after it gives the same refusal.
  const child = spawn(process.execPath, ["--require", path.join(__dirname, "fixtures", "params-wait.js"), CLI, "--params", "-"], { cwd: dir, env: { ...process.env, PARAMS_WAIT: "400" }, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {});
  child.stdin.write('{"voice": "no-take.wav"');
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  // Killed after 120 s, a bound no machine nears, so a kit that waits
  // without end fails the test.
  const bound = setTimeout(() => child.kill("SIGKILL"), 120000);
  const code = await new Promise((resolve) => child.on("close", (c) => resolve(c)));
  clearTimeout(bound);
  child.stdin.destroy();
  assert.equal(code, 2, stderr);
  assert.equal(first(stderr), "voiceoverfit: --params - read no end of stdin in 0.4 s, and voiceoverfit waits for no input without end: write the parameters and close stdin");
  // The bound the kit itself holds, read from its module.
  assert.deepEqual(require("../skills/voiceoverfit/scripts/lib/params").LIMITS, { bytes: 64 * 1048576, wait: 120000 });
  // A terminal: refused at once, as no program writes parameters to one.
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) {
    t.diagnostic("no python3 with its pty module here: the terminal is not tried");
    return;
  }
  const tty = spawnSync("python3", ["-c", PTY, process.execPath, CLI, "--params", "-"], { cwd: dir, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL" });
  assert.equal(tty.status, 2, tty.stdout);
  assert.match(tty.stdout, /voiceoverfit: --params - reads the parameters from stdin, and stdin is a terminal here: pipe them in, or give them in a file with --params-once or --params\r?\n/);
});

test("--params-once and --params read only a regular file of the user who runs the kit, opened without following a link and without waiting: a link, a folder, a named pipe, a file past 64 MiB, a missing one and another user's are refused with exit 2 before any read, and left as they were, as a refusal of --params-once says", (t) => {
  const good = write("good.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  const link = path.join(dir, "params-link.json");
  fs.symlinkSync(good, link);
  const folder = path.join(dir, "params-folder");
  fs.mkdirSync(folder);
  const fifo = path.join(dir, "params-fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const big = path.join(dir, "params-big.json");
  fs.closeSync(fs.openSync(big, "w"));
  fs.truncateSync(big, 64 * 1048576 + 1);
  // A loop of links on the way to a name, and a folder on the way that
  // this user may not enter, which keeps nothing from root.
  const loop = path.join(dir, "params-loop");
  fs.symlinkSync(loop, loop);
  const root = typeof process.getuid === "function" && process.getuid() === 0;
  const locked = root ? null : path.join(dir, "params-locked");
  if (locked) {
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, "params.json"), "{}");
    fs.chmodSync(locked, 0o000);
  }
  try {
    for (const flag of ["--params-once", "--params"]) {
      for (const [file, said] of [
        [link, "is a link: give the file itself, which a link could lead away from"],
        [folder, "is a folder, not a file"],
        [fifo, "is a named pipe, not a file"],
        [big, `holds ${64 * 1048576 + 1} bytes, more than the 64 MiB any parameters may hold`],
      ]) {
        const r = kit([flag, file], { timeout: 120000, killSignal: "SIGKILL" });
        assert.equal(r.signal, null, `${flag} ${file}: held`);
        assert.equal(r.status, 2, `${flag} ${file}: ${r.stderr}`);
        assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(file)} ${said}${flag === "--params-once" ? `, and ${asNamed(file)} was left as it was` : ""}`);
      }
      // A file that is not there, or that no name of a path can give, as
      // one under a file or one of a name too long: nothing to leave or
      // remove.
      const missing = kit([flag, path.join(dir, "no-params.json")]);
      assert.equal(missing.status, 2, missing.stderr);
      assert.equal(first(missing.stderr), `voiceoverfit: Cannot read ${asNamed(path.join(dir, "no-params.json"))}: no such file`);
      for (const [file, said] of [[path.join(good, "params.json"), "no such file"], ["p".repeat(5000), "its path or a name in it is too long"], [path.join(loop, "params.json"), "its path goes round through links"], ...(locked ? [[path.join(locked, "params.json"), "permission denied"]] : [])]) {
        const r = kit([flag, file]);
        assert.equal(r.status, 2, r.stderr);
        assert.equal(r.stderr, `voiceoverfit: Cannot read ${asNamed(file)}: ${said}\n`);
      }
    }
  } finally {
    // Opened again, so the test's folder can be removed whatever failed.
    if (locked) fs.chmodSync(locked, 0o755);
  }
  for (const f of [link, good, folder, fifo, big]) assert.ok(fs.lstatSync(f), f);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  if (typeof process.getuid !== "function") {
    t.diagnostic("no owner of a file to tell on this system: not tried, as the README says");
    return;
  }
  // A file of the user's own, read by a kit that runs as another user, as a
  // preload makes it: refused on every machine, as root too.
  const other = write("other-user.js", "process.getuid = () => Number(process.env.OTHER_UID);\n");
  for (const flag of ["--params-once", "--params"]) {
    const mine = write("mine.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
    const r = spawnSync(process.execPath, ["--require", other, CLI, flag, mine], { cwd: dir, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", env: { ...process.env, OTHER_UID: String(process.getuid() + 1) } });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(mine)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as${flag === "--params-once" ? `, and ${asNamed(mine)} was left as it was` : ""}`);
    assert.ok(fs.existsSync(mine));
  }
  // And a file of another user of this machine, where it has one this user
  // may read.
  const theirs = ["/etc/hostname", "/etc/hosts", "/etc/passwd"].find((f) => {
    try {
      const s = fs.lstatSync(f);
      return s.isFile() && s.uid !== process.getuid();
    } catch {
      return false;
    }
  });
  if (!theirs) {
    t.diagnostic("no file of another user here: that case is not tried");
    return;
  }
  for (const flag of ["--params-once", "--params"]) {
    const r = kit([flag, theirs]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(theirs)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as${flag === "--params-once" ? `, and ${asNamed(theirs)} was left as it was` : ""}`);
  }
  assert.ok(fs.existsSync(theirs));
});

test("a --params-once file whose path goes through a link that leads out of the folder the run starts in is refused with exit 2 before any work and left as it was, by its whole path and by a link that leads there too, as the README and the skill say, where the run removed a file wherever a project's link led; --params reads it there, and --params-once takes it by its real path and below a link that stays in that folder", { skip: process.platform === "win32" && "a link takes rights on Windows" }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "params-led-")));
  const project = path.join(root, "project");
  const elsewhere = path.join(root, "elsewhere");
  for (const at of [path.join(project, "jobs"), elsewhere]) fs.mkdirSync(at, { recursive: true });
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("jobs", path.join(project, "own"));
  fs.symlinkSync("project/media", path.join(root, "way"));
  const text = JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true });
  const job = path.join(elsewhere, "job.json");
  fs.writeFileSync(job, text);
  for (const [value, by, is] of [
    ["media/job.json", "media", "is"],
    [path.join(project, "media", "job.json"), path.join(project, "media"), "is"],
    ["../way/job.json", "../way", "leads through"],
  ]) {
    const r = kit(["--params-once", value], { cwd: project });
    assert.equal(r.status, 2, `${value}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `voiceoverfit: --params-once ${asNamed(value)} is not read, as the flag removes the file it takes: ${asNamed(by)}, on its way, ${is} a link that leads out of the folder voiceoverfit runs in, and ${asNamed(value)} was left as it was: give the file by its real path, or keep it with --params\n`);
    assert.equal(fs.readFileSync(job, "utf8"), text, value);
    const kept = kit(["--params", value], { cwd: project });
    assert.equal(kept.status, 0, kept.stderr);
    assert.equal(fs.readFileSync(job, "utf8"), text, value);
  }
  const mine = path.join(project, "jobs", "job.json");
  fs.writeFileSync(mine, text);
  for (const [value, file] of [["own/job.json", mine], [job, job]]) {
    const r = kit(["--params-once", value], { cwd: project });
    assert.equal(r.status, 0, `${value}: ${r.stderr}`);
    assert.ok(!fs.existsSync(file), value);
  }
  const words = (...at) => fs.readFileSync(path.join(__dirname, "..", ...at), "utf8").replace(/\s+/g, " ");
  assert.ok(words("README.md").includes("As it removes the file it takes, `--params-once` takes none through a link that leads out of the folder voiceoverfit runs in: a file whose path goes through such a link, straight or by another link, through one another user of the computer made in a folder that is not theirs, or through one voiceoverfit cannot follow to its end is refused with exit code 2 and left as it was, and so is one with a `..` after a link in its path, where it is another file than the path reads as. A link of your own counts there too, such as `~/data` on another disk. What helps is the file by its real path, for a link that cannot be followed a file that is not below it, or `--params`, which removes nothing and goes through such a link as the system does."));
  assert.ok(skillText().replace(/\s+/g, " ").includes('"is not read, as the flag removes the file it takes" means the file\'s path goes through a link that leads out of the folder voiceoverfit runs in, that another user put in a folder that is not theirs or that it cannot follow to its end, or has a `..` after a link, so it is another file than the path reads as: write the parameters to a new file in the folder you run it from, or give the file you wrote by its real path, and leave the link where it is.'));
});

test("a --params-once file that cannot be removed refuses the run with exit 2 before any work, and one swapped for another while it is opened, or between the read and the removal, is not read or not removed: the file there is left as it was, and the refusal says so", (t) => {
  const swap = path.join(__dirname, "fixtures", "swap.js");
  for (const at of ["open", "close"]) {
    const file = write(`swap-${at}.json`, { voice: "no-take.wav", cues: "0,4", "dry-run": true });
    const other = write(`swap-${at}-other.json`, { voice: "other.wav", cues: "0,4", "dry-run": true });
    const r = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", file], { cwd: dir, encoding: "utf8", env: { ...process.env, SWAP_AT: at, SWAP_FROM: other, SWAP_TO: file } });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), at === "open" ? `voiceoverfit: --params-once ${asNamed(file)} changed while it was opened, so it is not read, and ${asNamed(file)} was left as it was` : `voiceoverfit: --params-once ${asNamed(file)} changed while it was read, so the run is refused, and ${asNamed(file)} was left as it was`);
    // What was put in its place is left as it is, and no work was done.
    assert.match(fs.readFileSync(file, "utf8"), /other\.wav/);
    assert.equal(r.stdout, "");
  }
  // One taken away between the read and the removal: the run is refused,
  // with nothing left to say was left.
  const gone = write("swap-gone.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  const taken = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", gone], { cwd: dir, encoding: "utf8", env: { ...process.env, SWAP_AT: "close", SWAP_FROM: "", SWAP_TO: gone } });
  assert.equal(taken.status, 2, taken.stderr);
  assert.equal(taken.stderr, `voiceoverfit: --params-once ${asNamed(gone)} was taken away while it was read, so the run is refused\n`);
  assert.equal(taken.stdout, "");
  // A named pipe swapped in as it is opened is not waited on, and a link
  // swapped in then is not followed.
  for (const kind of ["pipe", "link"]) {
    const file = write(`swap-${kind}.json`, { voice: "no-take.wav", cues: "0,4", "dry-run": true });
    const other = path.join(dir, `swap-${kind}-other`);
    if (kind === "pipe") assert.equal(spawnSync("mkfifo", [other]).status, 0);
    else fs.symlinkSync(write(`swap-${kind}-target.json`, { voice: "other.wav", cues: "0,4", "dry-run": true }), other);
    const r = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", file], { cwd: dir, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", env: { ...process.env, SWAP_AT: "open", SWAP_FROM: other, SWAP_TO: file } });
    assert.equal(r.signal, null, `${kind}: held`);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `${kind === "pipe" ? `voiceoverfit: --params-once ${asNamed(file)} changed while it was opened, so it is not read` : `voiceoverfit: Cannot read ${asNamed(file)}: it is a link`}, and ${asNamed(file)} was left as it was`);
  }
  // Where a folder's mode keeps no file from being removed (root, Windows,
  // a disk that keeps no modes, as Docker Desktop's bind mounts), no file
  // can be made that cannot be removed: tried first in a folder of its own.
  const probe = path.join(dir, "params-probe");
  fs.mkdirSync(probe);
  fs.writeFileSync(path.join(probe, "x"), "");
  fs.chmodSync(probe, 0o555);
  let stays = true;
  try {
    fs.unlinkSync(path.join(probe, "x"));
    stays = false;
  } catch {
    // Kept, as the part below needs.
  } finally {
    fs.chmodSync(probe, 0o755);
    fs.rmSync(probe, { recursive: true, force: true });
  }
  if (!stays) {
    t.diagnostic("a folder's mode keeps no file from being removed here: the file that cannot be removed is not tried");
    return;
  }
  const voice = take("once-kept.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const kept = path.join(dir, "params-readonly");
  fs.mkdirSync(kept);
  const file = path.join(kept, "job.json");
  const out = path.join(dir, "params-readonly-out");
  fs.writeFileSync(file, JSON.stringify({ command: "clean", voice, out }));
  fs.chmodSync(kept, 0o555);
  try {
    const r = kit(["--params-once", file]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `voiceoverfit: --params-once ${asNamed(file)} could not be removed (permission denied), so the run is refused, and ${asNamed(file)} was left as it was: --params-once removes its file once it takes the parameters, so give one in a folder you may write to, or keep the file with --params`);
    assert.ok(fs.existsSync(file));
    assert.ok(!fs.existsSync(out));
  } finally {
    fs.chmodSync(kept, 0o755);
  }
});

test("a refusal before any work is its one line on stderr after a run made with the parameters, in each spelling and for a spelling refused itself, and comes with the usage of the flags after a run made with flags, which a person types", () => {
  const file = (name) => write(name, { voice: "a.wav", wat: 1 });
  for (const [argv, input, said] of [
    [["--params", "-"], JSON.stringify({ voice: "a.wav", wat: 1 }), "Unknown option: --wat"],
    [["--params", "-"], JSON.stringify({ voice: "a.wav", wat: 1, json: true }), "Unknown option: --wat"],
    [["--params-once", file("usage-once.json")], "", `Unknown option: --wat, and ${asNamed(path.join(dir, "usage-once.json"))} was left as it was`],
    [["--params", file("usage-kept.json")], "", "Unknown option: --wat"],
    [["--params"], "", '--params needs a value: the file that holds the parameters, or "-" to read them from stdin'],
    [["--params-once", "-"], "", "--params-once takes a file, which it removes once it takes the parameters; --params - reads the parameters from stdin"],
  ]) {
    const r = kit(argv, { input });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `voiceoverfit: ${said}\n`, argv.join(" "));
  }
  for (const argv of [["take.wav", "--cues", "0,4", "--wat"], ["--json", "take.wav", "--cues", "0,4", "--wat"]]) {
    const r = kit(argv);
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.startsWith("voiceoverfit: Unknown option: --wat\n\nUsage: voiceoverfit <voice> --cues <cues> [options]\n"), r.stderr.slice(0, 200));
  }
});

test("a --params-once file whose parameters the kit takes is gone before the run looks at a voice, a cues file or any folder but those on the file's way and before it starts its first program, ffmpeg asked its version first: a dry run, a clean, a check and a fit's dry run", () => {
  const voice = take("once-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const spawns = /^\S+ (spawn|spawnSync|execFile|execFileSync|exec|execSync|fork) /;
  for (const [name, params] of [
    ["dry", { command: "clean", voice, "dry-run": true }],
    ["clean", { command: "clean", voice, out: path.join(dir, "once-clean") }],
    ["check", { command: "check", voice, out: path.join(dir, "once-check") }],
    ["fit", { voice, cues: "0,3", "dry-run": true }],
  ]) {
    const file = write(`once-${name}.json`, params);
    const log = path.join(dir, `once-${name}.log`);
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "spawned.js"), CLI, "--params-once", file], { cwd: dir, encoding: "utf8", env: { ...process.env, SPAWNED_WATCH: file, SPAWNED_LOG: log }, timeout: 300000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(file));
    const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
    // ffmpeg and ffprobe asked their versions, and the run's own reads and
    // looks: each once the file was gone.
    assert.ok(lines.filter((l) => spawns.test(l)).length >= 2, lines.join("\n"));
    assert.deepEqual(lines.filter((l) => !l.startsWith("gone ")), []);
    // A dry run looks at the voice by its name, once the file was gone.
    if (name === "dry" || name === "fit") assert.ok(lines.some((l) => !spawns.test(l) && l.includes(JSON.stringify(voice))), lines.join("\n"));
  }
  assert.ok(fs.existsSync(path.join(dir, "once-clean", "voice.wav")));
  assert.ok(fs.existsSync(path.join(dir, "once-check", "CHECK.md")));
});

test("a check of the world comes once a --params-once file is gone, and its refusal says the file was removed: cues typed as times one of which is wrong, which the run looks for on the disk as a file of that name only once the parameters are taken", () => {
  const voice = take("world-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const file = write("world.json", { voice, cues: "0,1:99" });
  const log = path.join(dir, "world.log");
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "spawned.js"), CLI, "--params-once", file], { cwd: dir, encoding: "utf8", env: { ...process.env, SPAWNED_WATCH: file, SPAWNED_LOG: log }, timeout: 300000 });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `voiceoverfit: --cues takes a time such as 12, 12.5s, 375f, 1:05 or 1:30:00, not 1:99, and ${asNamed(file)} was removed\n`);
  assert.ok(!fs.existsSync(file));
  const lines = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.ok(lines.includes(`gone existsSync ${JSON.stringify("0,1:99")}`), lines.join("\n"));
  assert.deepEqual(lines.filter((l) => !l.startsWith("gone ")), []);
  // A file of that name is the cues file, as before.
  fs.writeFileSync(path.join(dir, "0,1:99"), JSON.stringify([0, 3]));
  const named = write("world-named.json", { voice, cues: "0,1:99", "dry-run": true, json: true });
  const d = kit(["--params-once", named]);
  assert.equal(d.status, 0, d.stderr);
  assert.ok(!fs.existsSync(named));
});

test("a file --params-once refuses is left as it was, byte for byte, and the refusal says so: a take, the kit's own cues.json edited by hand, check.json, clean.json and VOICE.md given there by mistake, a text that is no JSON, no object or nested too deep, a member no option has, help, a value out of bounds, a path past its bound and a value cut at the end, on stderr and in JSON", () => {
  // A take, and the files a fit, a check and a clean write, as an assistant
  // could give one of them by mistake.
  const voice = take("left-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const fitted = path.join(dir, "left-fit");
  const fit = run([voice, "--cues", "0,3", "--out", fitted]);
  assert.equal(fit.status, 0, fit.stderr);
  // cues.json with a line moved, as a reader edits it.
  const cues = path.join(fitted, "cues.json");
  const edited = JSON.parse(fs.readFileSync(cues, "utf8"));
  edited.lines[0].start += 0.1;
  fs.writeFileSync(cues, `${JSON.stringify(edited, null, 2)}\n`);
  const checked = path.join(dir, "left-check");
  const check = run(["check", path.join(fitted, "voice.wav"), "--out", checked]);
  assert.ok(check.status === 0 || check.status === 1, check.stderr);
  const cleaned = path.join(dir, "left-clean");
  const clean = run(["clean", voice, "--out", cleaned]);
  assert.equal(clean.status, 0, clean.stderr);
  const report = path.join(fitted, "VOICE.md");
  const cases = [
    // A take's bytes are not UTF-8 text, as JSON is.
    [voice, `--params-once ${asNamed(voice)} is not UTF-8 text: ${HOW}`],
    [cues, "Unknown option: --voiceoverfit"],
    [path.join(checked, "check.json"), "Unknown option: --voiceoverfit"],
    [path.join(cleaned, "clean.json"), "Unknown option: --voiceoverfit"],
    [report, `--params-once ${asNamed(report)} is not JSON: ${HOW}`],
    [write("left-empty.json", ""), `--params-once ${asNamed(path.join(dir, "left-empty.json"))} is not JSON: ${HOW}`],
    [write("left-list.json", "[1]"), `--params-once ${asNamed(path.join(dir, "left-list.json"))} holds a list, not one JSON object: ${HOW}`],
    [write("left-deep.json", `{"voice": ${"[".repeat(8)}"a.wav"${"]".repeat(8)}}`), `--params-once ${asNamed(path.join(dir, "left-deep.json"))} is nested more than 8 levels deep, deeper than any parameters go`],
    [write("left-member.json", { voice: "a.wav", wat: 1 }), "Unknown option: --wat"],
    [write("left-help.json", { help: true }), "--help is not an option of the parameters; see voiceoverfit --help"],
    [write("left-lufs.json", { voice: "a.wav", cues: "0,4", lufs: -4 }), "--lufs takes -40 to -5, not -4"],
    [write("left-path.json", { voice: "a".repeat(5000), cues: "0,4" }), `A voice file's name is 5000 bytes, longer than any file's path: ${"a".repeat(100)}...`],
    // A refusal that ends with a value cut after 100 characters: the words
    // come after its dots, all three kept.
    [write("left-cut.json", { voice: "a.wav", cues: "0,4", skip: "9".repeat(200) }), `--skip takes any of highpass, hum, denoise, deess, compress, pauses, not ${"9".repeat(100)}...`],
  ];
  for (const [file, said] of cases) {
    const before = fs.readFileSync(file);
    const r = kit(["--params-once", file]);
    assert.equal(r.status, 2, `${file}: ${r.stderr}`);
    assert.equal(r.stderr, `voiceoverfit: ${said}, and ${asNamed(file)} was left as it was\n`, file);
    assert.ok(fs.readFileSync(file).equals(before), `${file} changed`);
  }
  // The take given by its name from its own folder, as a person types
  // voiceoverfit --params-once take.wav.
  const here = kit(["--params-once", path.basename(voice)], { cwd: path.dirname(voice) });
  assert.equal(here.status, 2, here.stderr);
  assert.equal(here.stderr, `voiceoverfit: --params-once ${path.basename(voice)} is not UTF-8 text: ${HOW}, and ${path.basename(voice)} was left as it was\n`);
  assert.ok(fs.existsSync(voice));
  // Asked for JSON, the refusal on stdout says so too.
  const asked = write("left-json.json", { json: true, voice: "a.wav", wat: 1 });
  const r = kit(["--params-once", asked]);
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { ok: false, error: `Unknown option: --wat, and ${asNamed(asked)} was left as it was` });
  assert.ok(fs.existsSync(asked));
});

test("a --params-once run that fails once it took its parameters says the file was removed, on stderr and in JSON", () => {
  for (const json of [false, true]) {
    const file = write(`removed-${json}.json`, { voice: "no-such-take.wav", cues: "0,4", out: path.join(dir, `removed-${json}`), json });
    const r = kit(["--params-once", file]);
    assert.equal(r.status, 2, r.stderr);
    const said = `Cannot read no-such-take.wav: no such file, and ${asNamed(file)} was removed`;
    assert.equal(r.stderr, `voiceoverfit: ${said}\n`);
    assert.equal(r.stdout, json ? `${JSON.stringify({ ok: false, error: said })}\n` : "");
    assert.ok(!fs.existsSync(file));
  }
});

// The most of the thread's own time (kit lessons 8.17) a kit process may
// take to refuse 60 MB of parameters before JSON.parse, where JSON.parse
// took 9 s to 27 s: 0.35 s to 0.75 s on an EPYC 7453; 0.27 s to 0.51 s in
// infernevm:22.04 under Docker Desktop with four test files at once, and
// 3.01 s there once for the brackets inside a string, in a release suite
// of musicfit run beside other suites on the machine; and about 1.8 times
// as much on GitHub's slowest runners as on the EPYC, as reframekit's pass
// over escaped quotes took 0.27 s on ubuntu-22.04 against 0.15 s. Each case
// writes its measure as a diagnostic of its test.
const REFUSAL_MS = 10000;

// The kit given parameters it refuses with exit code 2, in a process of its
// own with a heap of 256 MB, held to REFUSAL_MS of the thread's own time and
// to 512 MB of memory in all, which it writes as a diagnostic of the test
// `t`. A run over the time is made again, three at most, and one within it
// is enough: a machine with more to do than processors can hold one run up,
// but not a refusal that JSON.parse comes before, which is over it each
// time. The memory is held in every run. Gives the run back.
function refusedInTime(t, name, argv, options = {}, runs = 3) {
  const log = path.join(dir, "refused-used.json");
  fs.rmSync(log, { force: true });
  const r = spawnSync(process.execPath, ["--max-old-space-size=256", "--require", path.join(__dirname, "fixtures", "used.js"), CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, killSignal: "SIGKILL", ...options, env: { ...process.env, USED_LOG: log } });
  assert.equal(r.signal, null, `${name}\n${r.stderr.slice(0, 600)}`);
  assert.equal(r.status, 2, `${name}\n${r.stderr.slice(0, 600)}`);
  const { ms, rss } = JSON.parse(fs.readFileSync(log, "utf8"));
  t.diagnostic(`${name.slice(0, 60)}: ${Math.round(ms)} ms of the thread, ${Math.round(rss / 1048576)} MiB`);
  assert.ok(rss < 512 * 1048576, `${name}: ${rss} bytes`);
  if (ms >= REFUSAL_MS && runs > 1) return refusedInTime(t, name, argv, options, runs - 1);
  assert.ok(ms < REFUSAL_MS, `${name}: ${ms} ms`);
  return r;
}

test("a text nested more than 8 levels deep is refused before JSON.parse meets it, by one pass that skips each string with its escapes: 60 MB of brackets is refused within 10 s of the thread's time and a heap of 256 MB, where JSON.parse took 15 s and 3.2 GB, and as much inside a string passes that pass", (t) => {
  const { outOfBounds, DEEPEST } = require("../skills/voiceoverfit/scripts/lib/params");
  assert.equal(DEEPEST, 8);
  for (const [text, deep] of [
    // Eight levels are taken, nine are not.
    [`{"a": ${"[".repeat(7)}1${"]".repeat(7)}}`, false],
    [`{"a": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    // A bracket inside a string, as after an escaped quote or an escaped
    // backslash, or in a member's name, is no level.
    [`{"a": "${"[".repeat(20)}"}`, false],
    [`{"a": "\\\\\\"${"[".repeat(20)}"}`, false],
    [`{"a\\"${"[".repeat(20)}": 1}`, false],
    // A string that ends after an escaped backslash, or two, ends there.
    [`{"a": "\\\\", "b": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    [`{"a": "x\\\\\\\\", "b": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    // Many on one level are one level.
    [`[${"{}, ".repeat(100)}{}]`, false],
    // A string with no end, which JSON.parse refuses.
    [`{"a": "${"[".repeat(20)}`, false],
  ]) assert.equal(outOfBounds(text), deep ? "nested" : null, text);
  // Through the kit.
  for (const [text, said] of [
    [`{"voice": ${"[".repeat(30e6)}${"]".repeat(30e6)}}`, "What --params - read on stdin is nested more than 8 levels deep, deeper than any parameters go"],
    [JSON.stringify({ voice: `${"[".repeat(30e6)}${"]".repeat(30e6)}`, cues: "0,4" }), `A voice file's name is 60000000 bytes, longer than any file's path: ${"[".repeat(100)}...`],
  ]) {
    const r = refusedInTime(t, said, ["--params", "-"], { input: text });
    assert.equal(first(r.stderr), `voiceoverfit: ${said}`);
  }
});

test("an object of more than 64 members is refused before JSON.parse meets it, by the same pass, which counts the colons on its first level: 5.2 million members in 60 MB are refused within 10 s of the thread's time and a heap of 256 MB, where JSON.parse and the check of each member took 27 s and 1.56 GB, and an object of 64 members is still read", (t) => {
  const { outOfBounds, MEMBERS } = require("../skills/voiceoverfit/scripts/lib/params");
  assert.equal(MEMBERS, 64);
  const object = (n) => `{${Array.from({ length: n }, (_, i) => `"m${i}": {"a": 1, "b": [1, 2], "c": "x:y"}`).join(", ")}}`;
  assert.equal(outOfBounds(object(64)), null);
  assert.equal(outOfBounds(object(65)), "members");
  // A list's members, the members of an object inside, and a colon in a
  // string or a name are not counted.
  assert.equal(outOfBounds(`[${Array.from({ length: 100 }, () => '{"a": 1}').join(", ")}]`), null);
  assert.equal(outOfBounds(`{"a": "${":".repeat(100)}", "b": {${Array.from({ length: 100 }, (_, i) => `"n${i}": 1`).join(", ")}}, "c\\":${":".repeat(100)}": 1}`), null);
  // Through the kit.
  const file = path.join(dir, "members.json");
  const parts = [];
  for (let i = 0; i < 5.2e6; i++) parts.push(`"${i.toString(36).padStart(5, "0")}":123`);
  fs.writeFileSync(file, `{${parts.join(",")}}`);
  parts.length = 0;
  try {
    const r = refusedInTime(t, "5.2 million members", ["--params", file]);
    assert.equal(first(r.stderr), `voiceoverfit: --params ${asNamed(file)} holds more than 64 members, more than any parameters have`);
  } finally {
    fs.rmSync(file, { force: true });
  }
  // 64 members are read, here one member given again and again, as
  // JSON.parse keeps the last; 65 are not.
  const many = (n) => `{"voice": "a.wav", "cues": "0,4", "dry-run": true${', "lufs": -16'.repeat(n - 3)}}`;
  const at = runParams(many(64));
  assert.equal(at.status, 0, at.stderr);
  assert.match(at.stdout, /^Would fit the voice to the cues into /);
  const over = runParams(many(65));
  assert.equal(over.status, 2, over.stderr);
  assert.equal(over.stderr, "voiceoverfit: What --params - read on stdin holds more than 64 members, more than any parameters have\n");
});

// Runs the kit with its stdout read slowly: nothing is read until the run
// has said its refusal on stderr, or with `from` "stdout" until its first
// chunk on stdout has come, and half a second more, then a chunk every 20
// ms, as a reader busy with other work takes it. Resolves { status,
// signal, stdout, stderr }.
function readSlowly(argv, { from = "stderr" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...argv], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let stderr = "";
    let reading = false;
    const read = () => {
      if (reading) return;
      reading = true;
      setTimeout(() => {
        child.stdout.on("data", (chunk) => {
          chunks.push(chunk);
          child.stdout.pause();
          setTimeout(() => child.stdout.resume(), 20);
        });
        child.stdout.resume();
      }, 500);
    };
    if (from === "stdout") {
      child.stdout.once("data", (chunk) => {
        chunks.push(chunk);
        child.stdout.pause();
        read();
      });
    } else child.stdout.pause();
    child.stderr.on("data", (d) => {
      stderr += d;
      if (from === "stderr" && stderr.includes("\n")) read();
    });
    child.on("exit", read);
    child.on("close", (status, signal) => resolve({ status, signal, stdout: Buffer.concat(chunks).toString("utf8"), stderr }));
  });
}

// A dry run's JSON of 600 KB: cues given as text, 90,000 times a
// millisecond apart, which the dry run's settings give as they were
// given. An output under about 128 KiB would fit in the pipe and in what
// the reading process takes into its stream before it reads, and say
// nothing of an exit that cut it. The refusal of a long text that is no
// JSON list, which gave the text whole, cuts it now, as every refusal
// cuts a value of the parameters.
const LONG_CUES = Array.from({ length: 90000 }, (_, i) => (i / 1000).toFixed(3)).join(",");

test("a dry run's JSON of 600 KB reaches a reader that reads stdout slowly whole, where an exit right after the write cut it at 64 KiB, its --params-once file removed: the settings give cues typed in as they were given", async () => {
  const voice = take("late-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const file = write("late-cues.json", { voice, cues: LONG_CUES, out: path.join(dir, "late-cues"), "dry-run": true, json: true });
  const r = await readSlowly(["--params-once", file], { from: "stdout" });
  assert.equal(r.status, 0, r.stderr.slice(0, 600));
  assert.ok(Buffer.byteLength(r.stdout) > 600000, `${Buffer.byteLength(r.stdout)} bytes`);
  const d = JSON.parse(r.stdout);
  assert.deepEqual([d.dryRun, d.command, d.settings.cues], [true, "fit", LONG_CUES]);
  assert.equal(r.stderr, "");
  assert.ok(!fs.existsSync(file));
  assert.ok(!fs.existsSync(path.join(dir, "late-cues")));
});

test("cues given as text that are no JSON list are refused with the text cut after 100 characters, as a refusal cuts a value of the parameters, where the refusal gave whole up to the 1 MiB such cues may hold: through the parameters, as JSON too, and on the command line", () => {
  const { cut } = require("../skills/voiceoverfit/scripts/lib/params");
  const voice = take("cut-cues-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  // A megabyte of a list that breaks at its end.
  const long = `[${"1,".repeat(500000)}x]`;
  assert.ok(Buffer.byteLength(long) > 1e6 && Buffer.byteLength(long) <= 1048576);
  const r = runParams({ voice, cues: long, out: path.join(dir, "cut-cues"), json: true });
  assert.equal(r.status, 2, r.stderr.slice(0, 600));
  const { error } = JSON.parse(r.stdout);
  assert.ok(error.startsWith(`--cues ${cut(long)} is no JSON list; --cues takes `), error.slice(0, 300));
  assert.ok(Buffer.byteLength(r.stdout) < 1000, `${Buffer.byteLength(r.stdout)} bytes on stdout`);
  assert.equal(r.stderr, `voiceoverfit: ${error}\n`);
  assert.ok(!fs.existsSync(path.join(dir, "cut-cues")));
  // On the command line, 100 KB of such a list, and a short one whole.
  for (const typed of [`[${"2,".repeat(50000)}y]`, "[1, 2, x]"]) {
    const k = kit([voice, "--cues", typed, "--out", path.join(dir, "cut-cues-typed")]);
    assert.equal(k.status, 2, k.stderr.slice(0, 600));
    assert.ok(first(k.stderr).startsWith(`voiceoverfit: --cues ${cut(typed)} is no JSON list; --cues takes `), first(k.stderr).slice(0, 300));
    assert.ok(first(k.stderr).length < 1000, `${first(k.stderr).length} characters`);
  }
  assert.equal(cut("[1, 2, x]"), "[1, 2, x]");
});

// A reader of stdin, a pipe that does not wait, in a process of its own: it
// prints a line once it runs, starts after the ms of its first argument,
// then takes 4 KiB each time the ms of its second have passed, and prints how
// much it took and the longest, in ms, that it took nothing.
const SLOW_READER = `
const fs = require("node:fs");
const [start, every] = process.argv.slice(1).map(Number);
const buf = Buffer.alloc(4096);
const pause = new Int32Array(new SharedArrayBuffer(4));
let got = 0;
let longest = 0;
let last = Date.now();
fs.writeSync(1, "reading\\n");
Atomics.wait(pause, 0, 0, start);
for (;;) {
  const asked = Date.now();
  let n;
  try {
    n = fs.readSync(0, buf, 0, buf.length, null);
  } catch (err) {
    if (err.code !== "EAGAIN") throw err;
    Atomics.wait(pause, 0, 0, every);
    continue;
  }
  if (!n) break;
  got += n;
  longest = Math.max(longest, Date.now() - last);
  last = asked;
  Atomics.wait(pause, 0, 0, every);
}
process.stdout.write(got + " " + longest);
`;

// A named pipe of its own, full, as a reader busy elsewhere leaves it.
let pipes = 0;
function fullPipe() {
  pipes += 1;
  const fifo = path.join(dir, `write-all-fifo-${pipes}`);
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants;
  const reader = fs.openSync(fifo, O_RDONLY | O_NONBLOCK);
  const writer = fs.openSync(fifo, O_WRONLY | O_NONBLOCK);
  let filled = 0;
  for (;;) {
    try {
      filled += fs.writeSync(writer, Buffer.alloc(4096, 0x2e));
    } catch (err) {
      if (err.code !== "EAGAIN") throw err;
      return { reader, writer, filled };
    }
  }
}

// What writeAll made of `text` and a full pipe whose reader takes 4 KiB every
// `every` ms.
async function slowly(writeAll, text, wait, every) {
  const { reader, writer, filled } = fullPipe();
  const child = spawn(process.execPath, ["-e", SLOW_READER, "100", String(every)], { stdio: [reader, "pipe", "inherit"] });
  fs.closeSync(reader);
  let said = "";
  const ended = new Promise((resolve) => child.on("close", resolve));
  // Its start is no part of the wait: on a busy machine it took longer than that.
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => {
      said += d;
      if (said.startsWith("reading\n")) resolve();
    });
    child.on("close", () => reject(new Error("the reader ended before it read")));
  });
  const began = Date.now();
  let wrote;
  let spent;
  try {
    wrote = writeAll(writer, text, wait);
    spent = Date.now() - began;
  } finally {
    // The reader ends once the pipe is closed, whatever writeAll did.
    fs.closeSync(writer);
  }
  const code = await ended;
  const [got, longest] = said.slice("reading\n".length).split(" ").map(Number);
  return { wrote, spent, code, got, longest, filled };
}

test("writeAll, which the last words before a signal ends the run go through, writes all of a text into a pipe that is full while its reader takes what is there, and gives up once the reader has taken nothing for its wait", { skip: process.platform === "win32" && "named pipes" }, async () => {
  const { writeAll } = require("../skills/voiceoverfit/scripts/lib/params");
  // Nobody reads: it gives up once its wait is over, and holds no longer.
  const alone = fullPipe();
  const started = Date.now();
  assert.equal(writeAll(alone.writer, "words", 300), false);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  fs.closeSync(alone.reader);
  fs.closeSync(alone.writer);
  // A reader that reads slowly gets every byte, though it takes it longer
  // than the wait, as the wait starts again with each write that went: 4 KiB
  // every 20 ms take it about 2.5 s, where the wait is 1 s. On a machine with
  // far more to do than it has cores the reader itself takes nothing for that
  // long now and then, and is given up rightly: such a try says nothing, and
  // the next one has twice the time.
  const text = "w".repeat(400000);
  for (let times = 1; ; times *= 2) {
    const wait = 1000 * times;
    const r = await slowly(writeAll, text, wait, 20 * times);
    if (!r.wrote && r.longest >= wait && times < 8) continue;
    assert.equal(r.wrote, true, `given up after ${r.spent} ms, where the reader took nothing for ${r.longest} ms at most and the wait is ${wait} ms`);
    assert.ok(r.spent > wait, `${r.spent} ms`);
    assert.equal(r.code, 0);
    assert.equal(r.got, r.filled + text.length);
    break;
  }
});

// What becomes of a --params-once file, and of what takes its name, when it
// changes at each moment of a run: after the read, after take(), before
// the run renames it aside, once it is aside, and right before the private
// name is removed. Each case is a change (test/fixtures/swap.js SWAP_HOW)
// at a moment (SWAP_AT), and what the run then does: its exit code, the
// words of its refusal after the file's name, where it refuses, and what
// the name holds after.
const REMOVAL = (() => {
  // The file as the kit's words name it, cut past 100 characters, which a
  // long TMPDIR makes a test's paths reach.
  const left = (file) => `, and ${asNamed(file)} was left as it was`;
  const changed = "changed while it was read, so the run is refused";
  const linked = "has another name too, a hard link or the short DOS name Windows gives a long name on NTFS, which would keep the parameters once this name went, so the run is refused";
  const anew = ": write the parameters to a new file, or keep this one with --params";
  const rewritten = "was changed while it was read, so the run is refused";
  const gone = "was taken away while it was read, so the run is refused";
  const cases = [];
  for (const at of ["close", "take", "aside", "look", "unlink"]) {
    const before = ["close", "take", "aside"].includes(at);
    for (const how of ["rename", "recreate", "fifo", "link", "folder"]) {
      // What a change at the name makes of it after: once the file is
      // aside, the name is free, and the run removes the file it read.
      if (!before) cases.push([at, how, 0, null, how]);
      else if (how === "folder" && at === "aside") cases.push([at, how, 2, (file) => new RegExp(`^${escaped(changed)}, and what was at its name was left under the name \\.${escaped(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as it could not be linked back \\(permission denied\\)$`), "aside"]);
      else cases.push([at, how, 2, (file) => `${changed}${left(file)}`, how]);
    }
    if (at !== "unlink") {
      cases.push([at, "hardlink", 2, (file) => `${linked}${left(file)}${anew}`, "kept"]);
      cases.push([at, "rewrite", 2, (file) => `${rewritten}${left(file)}`, "rewritten"]);
      cases.push([at, "remove", 2, () => gone, "nothing"]);
    }
  }
  // A change of mode, which changes the file's change time and no byte of
  // it, before the removal looks at it.
  for (const at of ["close", "take"]) cases.push([at, "chmod", 2, (file) => `${rewritten}${left(file)}`, "original"]);
  // A disk that will not let the run look at the file aside, or remove it:
  // the refusal says so, and what is aside is left there, or put back.
  cases.push(["look", "fail:EACCES", 2, (file) => new RegExp(`^could not be looked at once moved aside \\(permission denied\\), so the run is refused, and what was at its name was left under the name \\.${escaped(path.basename(file))}\\.params-[0-9a-f]{32} beside it$`), "aside-file"]);
  cases.push(["unlink", "fail:EBUSY", 2, (file) => `could not be removed (it is in use), so the run is refused${left(file)}: --params-once removes its file once it takes the parameters, so give one in a folder you may write to, or keep the file with --params`, "original"]);
  // A name taken again while the file was aside, which the file read cannot
  // be put back over: left at its private name, which the refusal gives.
  cases.push(["look", "rewrite,take", 2, (file) => new RegExp(`^${escaped(rewritten)}, and what was at its name was left under the name \\.${escaped(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as the name was taken again meanwhile$`), "taken"]);
  // Out of reach of any look: a change to the private name in the instant
  // between the look and the removal, as a rewrite, goes with the file.
  cases.push(["unlink", "rewrite", 0, null, "nothing"]);
  // The file aside taken away in the instant before its removal, or
  // before its link back: no word of a file left there.
  cases.push(["unlink", "remove", 2, () => gone, "nothing"]);
  cases.push(["look,link", "rewrite;remove", 2, () => gone, "nothing"]);
  // A disk without hard links, FAT or exFAT, which refuses the link back
  // (EPERM on Linux; Windows's ERROR_INVALID_FUNCTION comes as EISDIR):
  // the file left at its private name, in words true there.
  for (const code of ["EPERM", "EISDIR"]) cases.push(["look,link", `rewrite;fail:${code}`, 2, (file) => new RegExp(`^${escaped(rewritten)}, and what was at its name was left under the name \\.${escaped(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as it could not be linked back \\(the disk takes no hard links, as FAT and exFAT disks do not\\)$`), "aside-text"]);
  // A signal in the instant of the removal, as Ctrl-C or a supervisor
  // sends one: the removal ends first, then the run ends by the signal,
  // with nothing left under a private name.
  for (const at of ["aside", "look", "unlink"]) cases.push([at, "signal", "SIGTERM", null, "nothing"]);
  return cases;
})();

// Each case of REMOVAL in `folder`, given what that disk can make (`can`, a
// Set of the changes it takes), each checked as it says.
function removals(folder, can) {
  const swap = path.join(__dirname, "fixtures", "swap.js");
  const object = { voice: "no-take.wav", cues: "0,4", "dry-run": true };
  const text = '{"voice": "new.wav", "cues": "0,4", "dry-run": true}';
  let n = 0;
  for (const [at, kind, status, words, after] of REMOVAL) {
    const [how, code = ""] = kind.split(":");
    if (!how.split(/[;,]/).every((h) => can.has(h))) continue;
    const file = path.join(folder, `job-${++n}.json`);
    fs.writeFileSync(file, JSON.stringify(object));
    const other = path.join(folder, `other-${n}.json`);
    if (how === "rename") fs.writeFileSync(other, JSON.stringify({ voice: "other.wav", cues: "0,4", "dry-run": true }));
    if (how === "link") fs.writeFileSync(other, "{}");
    const label = `${at} ${kind}`;
    const r = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", file], { cwd: folder, encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", env: { ...process.env, SWAP_AT: at, SWAP_HOW: how, SWAP_CODE: code, SWAP_FROM: other, SWAP_TO: file, SWAP_TEXT: text } });
    if (status === "SIGTERM") assert.deepEqual([r.status, r.signal], [null, "SIGTERM"], `${label}: ${r.stderr}`);
    else {
      assert.equal(r.signal, null, `${label}: held`);
      assert.equal(r.status, status, `${label}: ${r.stderr}`);
    }
    if (words) {
      const said = words(file);
      const line = r.stderr.replace(/\n$/, "");
      const prefix = `voiceoverfit: --params-once ${asNamed(file)} `;
      assert.ok(line.startsWith(prefix), `${label}: ${line}`);
      if (said instanceof RegExp) assert.match(line.slice(prefix.length), said, label);
      else assert.equal(line.slice(prefix.length), said, label);
    }
    // What the name holds after, and what is left aside.
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    const asides = fs.readdirSync(folder).filter((name) => name.startsWith(`.${path.basename(file)}.params-`));
    if (["nothing", "aside", "aside-file", "aside-text"].includes(after)) assert.equal(st, undefined, `${label}: the name holds something`);
    else if (after === "original") assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), object, label);
    else if (after === "rename") assert.match(fs.readFileSync(file, "utf8"), /other\.wav/, label);
    else if (after === "recreate" || after === "rewritten" || after === "taken") assert.equal(fs.readFileSync(file, "utf8"), text, label);
    else if (after === "fifo") assert.ok(st.isFIFO(), label);
    else if (after === "link") assert.ok(st.isSymbolicLink(), label);
    else if (after === "folder") assert.ok(st.isDirectory(), label);
    else if (after === "kept") {
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), object, label);
      assert.deepEqual(JSON.parse(fs.readFileSync(other, "utf8")), object, label);
    }
    // Aside: a folder that takes no link, or a file whose name was taken
    // again; else nothing is left at a private name.
    assert.equal(asides.length, ["aside", "aside-file", "aside-text", "taken"].includes(after) ? 1 : 0, `${label}: ${asides.join(", ")}`);
    if (after === "taken" || after === "aside-text") assert.equal(fs.readFileSync(path.join(folder, asides[0]), "utf8"), text, label);
    if (after === "aside-file") assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, asides[0]), "utf8")), object, label);
  }
  return n;
}

test("a --params-once file is removed only as it was read, whatever changes at its name or in it, at each moment of the run, on this disk: before the run moves it aside, what took the name is left and the run refused in true words, and a second name or a rewrite in place refuses it too; once it is aside, what is put at the free name is left alone and the file read removed; what cannot be put back is left aside under the private name the refusal gives; and two runs given one file remove it once", () => {
  const folder = path.join(dir, "removals");
  fs.mkdirSync(folder);
  const n = removals(folder, new Set(["rename", "recreate", "fifo", "link", "folder", "hardlink", "rewrite", "remove", "take", "chmod", "fail", "signal"]));
  assert.equal(n, REMOVAL.length);
  // Two runs given one file, at once: one removes it, the other finds it
  // gone, and nothing is left aside.
  const both = path.join(folder, "both.json");
  fs.writeFileSync(both, JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
  const runs = [0, 1].map(() => spawn(process.execPath, [CLI, "--params-once", both], { cwd: folder, stdio: ["ignore", "ignore", "pipe"] }));
  return Promise.all(runs.map((child) => new Promise((resolve) => {
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stderr }));
  }))).then((results) => {
    assert.deepEqual(results.map((x) => x.status).sort(), [0, 2], JSON.stringify(results));
    const refused = results.find((x) => x.status === 2).stderr;
    assert.ok([`voiceoverfit: --params-once ${asNamed(both)} was taken away while it was read, so the run is refused\n`, `voiceoverfit: Cannot read ${asNamed(both)}: no such file\n`].includes(refused), refused);
    assert.ok(!fs.existsSync(both));
    assert.deepEqual(fs.readdirSync(folder).filter((name) => name.startsWith(".both.json.params-")), []);
  });
});

test("the private name a --params-once file is moved aside to is drawn again while a file has it, as rename() would replace that file, and where every draw meets one the run is refused and the file left", () => {
  const random = path.join(__dirname, "fixtures", "random.js");
  const hex = "ab".repeat(16);
  for (const [times, status] of [[1, 0], [99, 2]]) {
    const folder = path.join(dir, `drawn-${times}`);
    fs.mkdirSync(folder);
    const job = path.join(folder, "job.json");
    fs.writeFileSync(job, JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
    // A file of someone's at the first name drawn.
    const theirs = path.join(folder, `.job.json.params-${hex}`);
    fs.writeFileSync(theirs, "theirs");
    const r = spawnSync(process.execPath, ["--require", random, CLI, "--params-once", job], { cwd: folder, encoding: "utf8", env: { ...process.env, RANDOM_HEX: hex, RANDOM_TIMES: String(times) } });
    assert.equal(r.status, status, r.stderr);
    assert.equal(fs.readFileSync(theirs, "utf8"), "theirs");
    if (status === 0) assert.ok(!fs.existsSync(job));
    else {
      assert.equal(r.stderr, `voiceoverfit: --params-once ${asNamed(job)} could not be moved aside to be removed, so the run is refused, and ${asNamed(job)} was left as it was\n`);
      assert.ok(fs.existsSync(job));
    }
  }
});

test("the private name a --params-once file is moved aside to stays within every disk's bound of a name, the file's own name in it cut to 32 bytes of UTF-8 at a character: a name of 217 bytes and one of 253 are removed, and the private name of each, left aside where the name was taken again, holds the start of the name, 73 bytes at most", () => {
  const folder = path.join(dir, "long-names");
  fs.mkdirSync(folder);
  const object = { voice: "no-take.wav", cues: "0,4", "dry-run": true };
  const swap = path.join(__dirname, "fixtures", "swap.js");
  // 53 and 62 clapper boards of 4 bytes each, and 20 characters of 3.
  for (const [name, start] of [[`${"\u{1F3AC}".repeat(53)}.json`, "\u{1F3AC}".repeat(8)], [`${"\u{1F3AC}".repeat(62)}.json`, "\u{1F3AC}".repeat(8)], [`${"字".repeat(20)}.json`, "字".repeat(10)]]) {
    const job = path.join(folder, name);
    fs.writeFileSync(job, JSON.stringify(object));
    const r = kit(["--params-once", job], { cwd: folder });
    assert.equal(r.status, 0, `${Buffer.byteLength(name)} bytes: ${r.stderr}`);
    assert.deepEqual(fs.readdirSync(folder), []);
    // Left aside, as where the name was taken again meanwhile.
    fs.writeFileSync(job, JSON.stringify(object));
    const kept = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", job], { cwd: folder, encoding: "utf8", env: { ...process.env, SWAP_AT: "look", SWAP_HOW: "rewrite,take", SWAP_TO: job } });
    assert.equal(kept.status, 2, kept.stderr);
    const asides = fs.readdirSync(folder).filter((x) => x !== name);
    assert.equal(asides.length, 1, asides.join(", "));
    assert.match(asides[0], new RegExp(`^\\.${start}\\.params-[0-9a-f]{32}$`, "u"));
    assert.ok(Buffer.byteLength(asides[0]) <= 73, asides[0]);
    assert.ok(kept.stderr.includes(`under the name ${asides[0]} beside it, as the name was taken again meanwhile`), kept.stderr);
    for (const x of fs.readdirSync(folder)) fs.rmSync(path.join(folder, x));
  }
});

test("on an NTFS disk by ntfs-3g, which keeps a removed open file under a hidden name until it is closed, a --params-once file is removed as on any other, with nothing left behind once the run is over, and each change at each moment of the run is met as there", { skip: ["mkntfs", "ntfs-3g", "fusermount"].some((tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status !== 0) && "mkntfs, ntfs-3g or fusermount is not on this system" }, (t) => {
  const image = path.join(dir, "ntfs.img");
  const mount = path.join(dir, "ntfs");
  fs.mkdirSync(mount);
  fs.closeSync(fs.openSync(image, "w"));
  fs.truncateSync(image, 24 * 1048576);
  const made = spawnSync("mkntfs", ["-F", "-f", "-Q", image], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const mounted = spawnSync("ntfs-3g", ["-o", `uid=${process.getuid()},gid=${process.getgid()}`, image, mount], { encoding: "utf8" });
  if (mounted.status !== 0) {
    t.skip(`ntfs-3g could not mount the image here: ${mounted.stderr.trim()}`);
    return;
  }
  // Whether the image is mounted at `mount`, as the system's table says.
  const isMounted = () => fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").some((line) => (line.split(" ")[4] || "").replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))) === mount);
  try {
    // A plain run: the file removed, and no hidden name left after.
    const job = path.join(mount, "job.json");
    fs.writeFileSync(job, JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
    const r = kit(["--params-once", job], { cwd: mount });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(mount), []);
    // Each change at each moment, of those this disk can make: ntfs-3g
    // mounted without its permissions keeps no mode, so a chmod changes
    // nothing there, and it may make no named pipe.
    const can = new Set(["rename", "recreate", "link", "folder", "hardlink", "rewrite", "remove", "take", "fail", "signal"]);
    const fifo = path.join(mount, "fifo-probe");
    if (spawnSync("mkfifo", [fifo]).status === 0) {
      can.add("fifo");
      fs.rmSync(fifo);
    }
    const n = removals(mount, can);
    assert.ok(n >= REMOVAL.length - 7, `${n} cases`);
    assert.deepEqual(fs.readdirSync(mount).filter((name) => name.startsWith(".fuse_hidden")), []);
    // A long name with the short DOS name Windows gives one, which ntfs-3g
    // counts as a second name: refused in words true there, and left.
    const python = spawnSync("python3", ["-c", "import os; os.setxattr"]).status === 0;
    if (python) {
      const long = path.join(mount, "jobparameters.json");
      fs.writeFileSync(long, JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
      const named = spawnSync("python3", ["-c", "import os, sys; os.setxattr(sys.argv[1], 'system.ntfs_dos_name', b'JOBPAR~1.JSO', follow_symlinks=False)", long], { encoding: "utf8" });
      assert.equal(named.status, 0, named.stderr);
      const dos = kit(["--params-once", long], { cwd: mount });
      assert.equal(dos.status, 2, dos.stderr);
      assert.equal(dos.stderr, `voiceoverfit: --params-once ${asNamed(long)} has another name too, a hard link or the short DOS name Windows gives a long name on NTFS, which would keep the parameters once this name went, so the run is refused, and ${asNamed(long)} was left as it was: write the parameters to a new file, or keep this one with --params\n`);
      assert.ok(fs.existsSync(long));
    } else t.diagnostic("no python3 with os.setxattr here: the short DOS name is not tried");
  } finally {
    const off = spawnSync("fusermount", ["-u", mount], { encoding: "utf8" });
    // Unmounted, or the test fails saying so, as a mount left would hold
    // the test's folder.
    assert.ok(!isMounted(), `the NTFS image is still mounted at ${mount}: ${off.stderr.trim()}`);
  }
});

// A regular file of another user that this user may read: one of the
// system's, or, for root, one root gives to user 1; null where none is.
function otherUsersFile() {
  if (typeof process.getuid !== "function") return null;
  if (process.getuid() === 0) {
    const file = path.join(dir, "root-gave.json");
    fs.writeFileSync(file, "{}");
    fs.chownSync(file, 1, 1);
    return file;
  }
  return ["/etc/passwd", "/etc/hosts", "/etc/hostname"].find((file) => {
    try {
      fs.accessSync(file, fs.constants.R_OK);
      const st = fs.lstatSync(file);
      return st.isFile() && st.uid !== process.getuid();
    } catch {
      return false;
    }
  }) || null;
}

test("the rules a file of parameters keeps hold for the descriptor opened on every run, as where a disk hands a new file a removed one's inode number: a named pipe and another user's file opened at the name in place of the file looked at, given its dev and ino by a preload, are refused for their kind and their owner, and the name is left as it was", { skip: process.platform === "win32" && "named pipes and owners as POSIX has them" }, (t) => {
  const same = path.join(__dirname, "fixtures", "same-ino.js");
  const run = (job, as) => spawnSync(process.execPath, ["--require", same, CLI, "--params-once", job], { cwd: dir, encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", env: { ...process.env, SAME_INO_NAME: job, SAME_INO_AS: as } });
  // A named pipe made at the name.
  const piped = write("same-ino-fifo.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  const r = run(piped, "fifo");
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `voiceoverfit: --params-once ${asNamed(piped)} is a named pipe, not a file, and ${asNamed(piped)} was left as it was\n`);
  assert.ok(fs.lstatSync(piped).isFIFO());
  // Another user's file, opened in the place of the one looked at.
  const theirs = otherUsersFile();
  if (!theirs) {
    t.diagnostic("no file of another user that this user may read here: the owner is not tried");
    return;
  }
  const job = write("same-ino-owner.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  const before = fs.readFileSync(job);
  const o = run(job, theirs);
  assert.equal(o.status, 2, o.stderr);
  assert.equal(o.stderr, `voiceoverfit: --params-once ${asNamed(job)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as, and ${asNamed(job)} was left as it was\n`);
  assert.ok(fs.readFileSync(job).equals(before));
});

// Why no user namespace can be made here in which root gives a file to
// another user, or null where one can: unshare --map-auto maps this user's
// subordinate ids, and root there needs CAP_CHOWN, which Ubuntu 24.04's
// AppArmor rule for unprivileged user namespaces takes away, as on
// GitHub's ubuntu-24.04 runners, where the chown failed with EPERM.
function noOtherUser() {
  if (process.platform !== "linux") return "user namespaces are Linux's";
  const probe = path.join(dir, "userns-probe");
  const r = spawnSync("unshare", ["--user", "--map-auto", "--map-root-user", process.execPath, "-e", "const fs = require('node:fs'); const f = process.argv[1]; fs.writeFileSync(f, ''); try { fs.chownSync(f, 1, 1); } finally { fs.rmSync(f); }", probe], { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
  fs.rmSync(probe, { force: true });
  if (r.error) return `unshare could not be run here (${r.error.code})`;
  if (r.status === 0) return null;
  const said = r.stderr.split("\n").map((line) => line.trim()).find((line) => /^(unshare|Error):/.test(line)) || `exit ${r.status}`;
  return `no user namespace here in which root may give a file to another user: ${said.replace(` '${probe}'`, "").slice(0, 160)}`;
}

test("the rules a file of parameters keeps, a regular file of this user's of 64 MiB at most, hold for the file opened, not only the name looked at: a file of another user, readable to all, put at the name between the look and the open, which ext4 gives the inode number of the one removed, is refused for its owner and left, in a user namespace where root inside may give a file to another user", { skip: noOtherUser() || false }, (t) => {
  const folder = path.join(dir, "other-user");
  fs.mkdirSync(folder);
  const job = path.join(folder, "job.json");
  fs.writeFileSync(job, JSON.stringify({ voice: "no-take.wav", cues: "0,4", "dry-run": true }));
  // Before the run opens the name: the file removed and made again, until
  // the new one has the number of the one removed, given to user 1.
  const hook = path.join(folder, "hook.js");
  const marks = path.join(folder, "reused");
  fs.writeFileSync(hook, `"use strict";
const fs = require("node:fs");
const open = fs.openSync;
let done = false;
fs.openSync = function (name, ...rest) {
  if (!done && String(name) === ${JSON.stringify(job)}) {
    done = true;
    const ino = fs.lstatSync(name).ino;
    fs.unlinkSync(name);
    for (let i = 0; i < 200; i++) {
      fs.writeFileSync(name, '{"voice": "theirs.wav", "cues": "0,4", "dry-run": true}');
      if (fs.lstatSync(name).ino === ino) {
        fs.writeFileSync(${JSON.stringify(marks)}, "yes");
        break;
      }
      fs.renameSync(name, name + "." + i);
    }
    // Readable to all, whatever the umask there, so the kit opens it and
    // the rule of the owner on the descriptor opened is what refuses it.
    fs.chmodSync(name, 0o644);
    fs.chownSync(name, 1, 1);
  }
  return open.call(this, name, ...rest);
};
`);
  const r = spawnSync("unshare", ["--user", "--map-auto", "--map-root-user", process.execPath, "--require", hook, CLI, "--params-once", job], { cwd: folder, encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
  if (!fs.existsSync(marks)) {
    t.skip("this disk gave the new file another inode number, as tmpfs can: the case is not reached");
    return;
  }
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `voiceoverfit: --params-once ${asNamed(job)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as, and ${asNamed(job)} was left as it was\n`);
  assert.ok(fs.existsSync(job));
});

test("a read that fails is said in words, never in Node's own, a text that is not UTF-8 is refused before any removal, and the stats a file is tied by are bigints, so two file ids that differ past 2 ** 53 are told apart", { skip: process.platform !== "linux" && "reads /proc" }, () => {
  // /proc's files, which the system will not read as files.
  for (const [file, said] of [["/proc/self/mem", "it gave an input or output error"], ["/proc/self/pagemap", "it cannot be read as a file"]]) {
    const r = kit(["--params", file]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `voiceoverfit: Cannot read ${file}: ${said}\n`);
  }
  // Latin-1, as a name typed on another system: no name read in its place.
  const latin = path.join(dir, "latin.json");
  fs.writeFileSync(latin, Buffer.from('{"voice": "caf\xe9.wav", "cues": "0,4", "dry-run": true}', "latin1"));
  const r = kit(["--params-once", latin]);
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `voiceoverfit: --params-once ${asNamed(latin)} is not UTF-8 text: ${HOW}, and ${asNamed(latin)} was left as it was\n`);
  assert.ok(fs.existsSync(latin));
  const stdin = kit(["--params", "-"], { input: Buffer.from('{"voice": "caf\xe9.wav", "cues": "0,4", "dry-run": true}', "latin1") });
  assert.equal(stdin.stderr, `voiceoverfit: What --params - read on stdin is not UTF-8 text: ${HOW}\n`);
  // File ids past 2 ** 53, as NTFS gives, that differ only in their low
  // bits: one for the name looked at, the next for the file opened.
  const lie = path.join(dir, "ino-lie.js");
  const job = write("ino.json", { voice: "no-take.wav", cues: "0,4", "dry-run": true });
  fs.writeFileSync(lie, `"use strict";
const fs = require("node:fs");
const { lstatSync, fstatSync, openSync } = fs;
let fd = null;
const big = (st, ino) => { st.ino = typeof st.ino === "bigint" ? ino : Number(ino); return st; };
fs.openSync = function (name, ...rest) { const got = openSync.call(this, name, ...rest); if (String(name) === ${JSON.stringify(job)}) fd = got; return got; };
fs.lstatSync = function (name, ...rest) { const st = lstatSync.call(this, name, ...rest); return String(name) === ${JSON.stringify(job)} && st ? big(st, 2n ** 60n + 1n) : st; };
fs.fstatSync = function (of, ...rest) { const st = fstatSync.call(this, of, ...rest); return of === fd ? big(st, 2n ** 60n + 2n) : st; };
`);
  const told = spawnSync(process.execPath, ["--require", lie, CLI, "--params-once", job], { cwd: dir, encoding: "utf8" });
  assert.equal(told.status, 2, told.stderr);
  assert.equal(told.stderr, `voiceoverfit: --params-once ${asNamed(job)} changed while it was opened, so it is not read, and ${asNamed(job)} was left as it was\n`);
});

test("a refusal or a run whose reader went away ends with the kit's own exit code and no trace of Node's, stdout's reader or stderr's, as into | true: a refusal of the parameters asked for as JSON, one after flags, the help, the version and a dry run", async () => {
  const job = write("pipe-gone.json", { json: true, voice: "a.wav", wat: 1 });
  const gone = (argv, closing) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...argv], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    if (closing === "stdout") {
      child.stdout.destroy();
      child.stderr.on("data", (d) => (stderr += d));
    } else {
      child.stderr.destroy();
      child.stdout.on("data", () => {});
    }
    child.on("close", (status) => resolve({ status, stderr }));
  });
  for (const [argv, status] of [[["--params-once", job], 2], [["a.wav", "--wat", "--json"], 2], [["--help"], 0], [["--version"], 0], [["no-take.wav", "--cues", "0,4", "--dry-run"], 0]]) {
    for (const closing of ["stdout", "stderr"]) {
      const r = await gone(argv, closing);
      assert.equal(r.status, status, `${argv.join(" ")} with ${closing} gone: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /Unhandled 'error' event|EPIPE|node:internal/, `${argv.join(" ")} with ${closing} gone`);
    }
  }
});

test("a run that ends by its exit code with words still held for a reader that takes none of them ends anyway once the reader has taken nothing for 10 s, as writeAll gives up, with its own exit code", async () => {
  // A dry run's JSON of 600 KB into a stdout nobody reads.
  const voice = take("held-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  const job = write("held-words.json", { voice, cues: LONG_CUES, out: path.join(dir, "held-words"), "dry-run": true, json: true });
  const child = spawn(process.execPath, [CLI, "--params", job], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pause();
  child.stderr.on("data", () => {});
  const began = Date.now();
  const bound = setTimeout(() => child.kill("SIGKILL"), 40000);
  const [status, signal] = await new Promise((resolve) => child.on("exit", (code, sig) => resolve([code, sig])));
  clearTimeout(bound);
  child.stdout.destroy();
  assert.deepEqual([status, signal], [0, null]);
  const spent = Date.now() - began;
  assert.ok(spent >= 9000 && spent < 30000, `${spent} ms`);
});

test("a write to stdout that fails ends the run with its own exit code and no trace of Node's: a terminal gone (EIO), as a pty closed on its other side gives, for a refusal, the help and the version, and a full disk (ENOSPC), as /dev/full gives, for the same", { skip: (process.platform !== "linux" && "/dev/full and a pty") || (spawnSync("python3", ["-c", "import os; os.openpty"]).status !== 0 && "no python3 to open a pty") }, () => {
  const job = write("write-fails.json", { json: true, voice: "a.wav", wat: 1 });
  // A pty whose other side is closed before the kit starts: every write
  // to it fails with EIO.
  const GONE = "import os, subprocess, sys\nm, s = os.openpty()\nos.close(m)\np = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=s, stderr=subprocess.PIPE)\nos.close(s)\nerr = p.stderr.read()\nsys.stderr.buffer.write(err)\nsys.exit(p.wait() & 255)\n";
  const cases = [[["--params", job], 2, "voiceoverfit: Unknown option: --wat\n"], [["--help"], 0, ""], [["--version"], 0, ""]];
  for (const [argv, status, said] of cases) {
    const r = spawnSync("python3", ["-c", GONE, process.execPath, CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, status, `${argv.join(" ")} on a terminal gone: ${r.stderr}`);
    assert.equal(r.stderr, said, `${argv.join(" ")} on a terminal gone`);
  }
  // /dev/full, where every write fails with ENOSPC.
  for (const [argv, status, said] of cases) {
    const full = fs.openSync("/dev/full", "w");
    try {
      const r = spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", stdio: ["ignore", full, "pipe"], timeout: 60000 });
      assert.equal(r.status, status, `${argv.join(" ")} into /dev/full: ${r.stderr}`);
      assert.equal(r.stderr, said, `${argv.join(" ")} into /dev/full`);
    } finally {
      fs.closeSync(full);
    }
  }
});

test("a close of the file of parameters that fails, as on a disk gone, never takes the place of the run's own words: a run with --params and with --params-once goes on, and a refusal keeps its words and what became of the file", () => {
  const hook = path.join(dir, "close-fails.js");
  fs.writeFileSync(hook, `"use strict";
const fs = require("node:fs");
const { openSync, closeSync } = fs;
const held = new Set();
fs.openSync = function (name, ...rest) {
  const fd = openSync.call(this, name, ...rest);
  if (/close-fails-[a-z-]+\\.json$/.test(String(name))) held.add(fd);
  return fd;
};
fs.closeSync = function (fd) {
  closeSync.call(this, fd);
  if (held.delete(fd)) throw Object.assign(new Error("EIO: i/o error, close"), { code: "EIO", errno: -5, syscall: "close" });
};
`);
  const ran = (argv) => spawnSync(process.execPath, ["--require", hook, CLI, ...argv], { cwd: dir, encoding: "utf8" });
  for (const flag of ["--params", "--params-once"]) {
    const job = write(`close-fails-${flag.slice(2)}.json`, { voice: "no-take.wav", cues: "0,4", "dry-run": true });
    const r = ran([flag, job]);
    assert.equal(r.status, 0, `${flag}: ${r.stderr}`);
    assert.equal(r.stderr, "", flag);
    assert.equal(fs.existsSync(job), flag === "--params", flag);
    const wat = write(`close-fails-wat-${flag.slice(2)}.json`, { voice: "no-take.wav", wat: 1 });
    const refused = ran([flag, wat]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.equal(refused.stderr, `voiceoverfit: Unknown option: --wat${flag === "--params-once" ? `, and ${asNamed(wat)} was left as it was` : ""}\n`);
    assert.ok(fs.existsSync(wat));
  }
});

test("a value cut() cut that ends a sentence keeps its dots, and the sentence its one period after the words of what became of a --params-once file: removed, and left as it was", async () => {
  const { removedWords, takeParams, paramsForm } = require("../skills/voiceoverfit/scripts/lib/params");
  const form = { flag: "--params-once", value: "job.json" };
  assert.equal(removedWords("Not taken: 999....", form), "Not taken: 999..., and job.json was removed.");
  assert.equal(removedWords("Not taken: 999...", form), "Not taken: 999..., and job.json was removed");
  assert.equal(removedWords("Not taken.", form), "Not taken, and job.json was removed.");
  assert.equal(removedWords("Not taken", form), "Not taken, and job.json was removed");
  const job = write("cut-period.json", { voice: "a.wav" });
  await assert.rejects(takeParams(paramsForm(["--params-once", job], new Set()), () => {
    throw new Error(`Not taken: ${"9".repeat(100)}....`);
  }), { message: `Not taken: ${"9".repeat(100)}..., and ${asNamed(job)} was left as it was.` });
  assert.ok(fs.existsSync(job));
});

test("params.js is the file every kit of MakersMCP takes, byte for byte but for KIT and HOW, and says at its top what a kit gives it, (a) to (h): notFile() is given a stat of bigints, spellingAt() keeps the usage from a refusal of the parameters, the kit's own signal listeners come once the parameters are taken, every write error is quiet, writeAll() cannot give up on a blocking descriptor, and main ends by its exit code, never by process.exit() after writing", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "skills", "voiceoverfit", "scripts", "lib", "params.js"), "utf8");
  const head = source.slice(0, source.indexOf('const fs = require("node:fs");'));
  // The comment's lines as one text.
  const flat = head.replace(/\s*\n\/\/\s*/g, " ");
  for (const item of [
    "(a) ./errors, exporting ArgumentError(message)",
    "notFile(stat), what a file is that is no regular file or folder in words, for a stat of bigints (its methods, as isFIFO(), work on one; arithmetic on stat.mode throws)",
    "(b) paramsForm(argv, valued)",
    "spellingAt(argv, valued), which tells a run of the parameters even where paramsForm() threw, so its refusal comes without the usage of the flags.",
    "(c) to takeParams(), a take() that is synchronous",
    "(d) once takeParams() resolves",
    "and the kit's own listeners for SIGINT, SIGTERM and SIGHUP, as takeParams() holds those signals across the removal and sends the first that came again once it is over",
    "(e) every message printed with its control characters escaped",
    "(f) first thing in main, before any write: listeners for 'error' on process.stdout and process.stderr that throw nothing, so a reader gone (EPIPE), a terminal gone (EIO) or a full disk (ENOSPC) ends the run with its own exit code and no trace of Node's;",
    "writeAll() cannot give up on a descriptor that stays blocking: a terminal (one stopped by Ctrl-S holds it), a file and a pipe on Windows.",
    "(g) none of the old API",
    "(h) main ends by process.exitCode and return, never by process.exit() after writing, which cuts what a pipe has not taken yet (64 KiB);",
  ]) assert.ok(flat.includes(item), item);
  assert.ok(flat.indexOf("(g) ") < flat.indexOf("(h) "), "(g) before (h)");
  // The kit's own name and example, and nothing else of the kit's: the
  // rest is the one file every kit has, with the look at the links on the way
  // to a --params-once file.
  assert.match(source, /^const KIT = "voiceoverfit";$/m);
  assert.match(source, /^const HOW = 'give the parameters as one JSON object, like \{"voice": "take\.wav", "cues": "0,4\.5,9"\}';$/m);
  const rest = source.replace(/^const KIT = .*$/m, "const KIT = KIT;").replace(/^const HOW = .*$/m, "const HOW = HOW;");
  assert.doesNotMatch(rest, /voiceover|take\.wav|cues/i);
  assert.equal(require("node:crypto").createHash("sha256").update(rest).digest("hex"), "4210265e309f882ec507dbe35e6ea43df9672b636a2a6c224aa959b83d816b30");
  // The old API is gone from the kit.
  const main = fs.readFileSync(path.join(__dirname, "..", "skills", "voiceoverfit", "scripts", "voiceoverfit.js"), "utf8");
  assert.doesNotMatch(main, /readParams|fileFate|refusalWords|err\.form|err\.once|process\.exit\(/);
});

test("a list at the top of the parameters is refused before the text is parsed, and a text, a number, true, false or null right after it, as README says", () => {
  const { parsed } = require("../skills/voiceoverfit/scripts/lib/params");
  const { parse } = JSON;
  for (const [text, kind, asked] of [["[1]", "a list", 0], ['"a"', "a string", 1], ["5", "a number", 1], ["true", "a boolean", 1], ["false", "a boolean", 1], ["null", "null", 1]]) {
    let calls = 0;
    JSON.parse = (...args) => {
      calls++;
      return parse(...args);
    };
    try {
      assert.throws(() => parsed(text, "What was given"), (err) => err.message.startsWith(`What was given holds ${kind}, not one JSON object: `), text);
    } finally {
      JSON.parse = parse;
    }
    assert.equal(calls, asked, text);
  }
});

test("anything but an object at the top of the parameters is refused at once, and the whole text holds at most 65,536 values, before JSON.parse: the verify's five shapes of 60 MB, a list of 20 million empty objects, an object holding 5.2 million members, one holding such a list, a list of 30 million numbers and an object holding one, and a string of 30 million escaped quotes, are each refused in words within 10 s of the thread's time and a heap of 256 MB, where they took up to 22 s and 1.9 GB, and the pass over the quotes walks them with a handful of calls of indexOf", (t) => {
  const { outOfBounds, VALUES } = require("../skills/voiceoverfit/scripts/lib/params");
  assert.equal(VALUES, 65536);
  // The values JSON.parse makes: 65,536 are taken, one more is not.
  assert.equal(outOfBounds(`{"a": [${Array(65534).fill(1).join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(65535).fill(1).join(",")}]}`), "values");
  assert.equal(outOfBounds(`{"a": [${Array(32766).fill("{}").join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(32767).fill("[1]").join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(32768).fill("[1]").join(",")}]}`), "values");
  // A comma or a bracket in a string is none.
  assert.equal(outOfBounds(`{"a": "${",".repeat(70000)}", "b": "${"[{".repeat(40000)}"}`), null);
  const stdin = "What --params - read on stdin";
  const list = `holds a list, not one JSON object: ${HOW}`;
  const values = "holds more than 65,536 values, more than any parameters have";
  for (const [name, make, words] of [
    ["a list of 20 million empty objects", () => `[${"{},".repeat(20e6 - 1)}{}]`, list],
    ["an object holding 5.2 million members", () => `{"voice": {${Array.from({ length: 5.2e6 }, (_, i) => `"${i.toString(36)}":1`).join(",")}}}`, values],
    ["an object holding a list of 20 million empty objects", () => `{"voice": [${"{},".repeat(20e6 - 1)}{}]}`, values],
    ["a list of 30 million numbers", () => `[${"1,".repeat(30e6 - 1)}1]`, list],
    ["an object holding a list of 30 million numbers", () => `{"skip": [${"1,".repeat(30e6 - 1)}1]}`, values],
  ]) {
    const r = refusedInTime(t, name, ["--params", "-"], { input: make() });
    assert.equal(r.stderr, `voiceoverfit: ${stdin} ${words}\n`, name);
  }
  // The pass itself over 30 million escaped quotes, in this process. It
  // walks the string from its first backslash, where going from quote to
  // quote by indexOf took a call for each quote and 0.4 s to 0.55 s: the
  // calls are counted, as that work does not change with the machine, and
  // the pass is held within 3 s of the thread's own time, with the same room
  // as the refusals above, as musicfit's is (0.15 s on an EPYC 7453, 0.13 s
  // for musicfit in infernevm:22.04 with four test files at once, 0.27 s
  // for reframekit on GitHub's ubuntu-22.04 runner).
  const quotes = `{"voice": "${'\\"'.repeat(30e6)}"}`;
  // In one of three runs, as a refusal above.
  let took = Infinity;
  for (let runs = 0; runs < 3 && took >= 3000; runs++) {
    const before = process.threadCpuUsage();
    assert.equal(outOfBounds(quotes), null);
    const spent = process.threadCpuUsage(before);
    took = (spent.user + spent.system) / 1000;
    t.diagnostic(`the pass over 30 million escaped quotes: ${Math.round(took)} ms of the thread`);
  }
  assert.ok(took < 3000, `the pass: ${took} ms`);
  const { indexOf } = String.prototype;
  let calls = 0;
  String.prototype.indexOf = function (...args) {
    calls++;
    return indexOf.apply(this, args);
  };
  try {
    assert.equal(outOfBounds(quotes), null);
  } finally {
    String.prototype.indexOf = indexOf;
  }
  assert.ok(calls < 10, `the pass called indexOf ${calls} times`);
  // 30 million escaped quotes in a string: passed over within the bound,
  // and the value then refused as the path it cannot be.
  const r = refusedInTime(t, "30 million escaped quotes refused", ["--params", "-"], { input: `{"voice": "${'\\"'.repeat(30e6)}", "cues": "0,4"}` });
  assert.equal(first(r.stderr), `voiceoverfit: A voice file's name is 30000000 bytes, longer than any file's path: ${'"'.repeat(100)}...`);
});

test("what the system said of a file is told in words, never as a bare code, and a loop of links on a name's way is told from a link at the name", () => {
  const { why } = require("../skills/voiceoverfit/scripts/lib/params");
  for (const [code, words] of [
    ["ENOENT", "no such file"],
    ["ENOTDIR", "no such file"],
    ["ENAMETOOLONG", "its path or a name in it is too long"],
    ["EACCES", "permission denied"],
    ["EPERM", "permission denied"],
    ["EISDIR", "it is a folder"],
    ["EROFS", "the disk is read-only"],
    ["EBUSY", "it is in use"],
    ["EIO", "it gave an input or output error"],
    ["EMFILE", "too many files are open"],
    ["ENOSPC", "no space is left on the disk"],
    ["EXDEV", "the system refused it (EXDEV)"],
  ]) assert.equal(why(Object.assign(new Error("x"), { code })), words, code);
  assert.equal(why(Object.assign(new Error("x"), { code: "ELOOP" })), "it is a link");
  assert.equal(why(Object.assign(new Error("x"), { code: "ELOOP" }), true), "its path goes round through links");
});

test("a refusal of the file of parameters or of its text, made before the object is read, goes to stderr only, json true or not, and the README, the skill, the help and the reports tell when a --params-once file is removed and each refusal of the parameters as it is: what became of the file where one was there, and nothing where none was", () => {
  for (const text of [`{"json": true, "voice": ${"[".repeat(9)}1${"]".repeat(9)}}`, `{"json": true, ${Array.from({ length: 65 }, (_, i) => `"m${i}": 1`).join(", ")}}`, '[{"json": true}]', '{"json": true,']) {
    const r = runParams(text);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, "", text.slice(0, 40));
    assert.match(r.stderr, /^voiceoverfit: What --params - read on stdin /);
  }
  // Once the object is read, json true sends a refusal to stdout too.
  const after = runParams({ json: true, voice: "a.wav", wat: 1 });
  assert.deepEqual(JSON.parse(after.stdout), { ok: false, error: "Unknown option: --wat" });
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8").replace(/\s+/g, " ");
  for (const words of [
    "which `--params-once` reads and, once voiceoverfit takes the parameters, removes before any other work (a file it refuses, as a take given there by mistake, stays as it was, and the refusal says so),",
    "`--params-once <file>` from a file it removes once it takes the parameters, before any other work, and leaves as it was when it refuses them, as the refusal then says wherever a file was there to leave,",
    "as are, before the text is parsed, a text that is not UTF-8, a list at its top, an object nested more than 8 levels deep, one of more than 64 members and one of more than 65,536 values in all, which no parameters reach, and, right after it is parsed, a text, a number, true, false or null at its top;",
    "but a refusal of the file of parameters or of its text, made before the object is read, goes to stderr only, as its `json` is not read then.",
    "and a `--params-once` file that has a second name (a hard link), that is replaced or written anew while it is read, or that cannot be removed refuses the run, and is left as it was, or, where its name was taken again meanwhile, or on a disk without hard links (FAT, exFAT), where it cannot be linked back, beside it under the private name the refusal gives.",
    "A file named `.<name>.params-` and 32 hex digits beside a file of parameters, `<name>` its name or the start of a long one, that no refusal named holds the parameters of a run killed in the instant of their removal, and is safe to remove; one that a refusal named can hold another file, put at that name in the instant of the removal, so look at it first;",
    "\"has another name too\" means the file has a second name, a hard link elsewhere or, on NTFS, the short DOS name Windows gives a long name: write the parameters to a new file, or keep this one with `--params`.",
  ]) assert.ok(readme.includes(words), words);
  assert.doesNotMatch(readme, /removes before any other work, so|from a file it removes before any other work/);
  // What becomes of the file SKILL.md tells before the first run; what a
  // refusal of it means can stand in a file SKILL.md sends a reader to.
  const called = fs.readFileSync(path.join(SKILL, "SKILL.md"), "utf8").replace(/\s+/g, " ");
  for (const words of [
    "voiceoverfit reads the file and removes it once it takes the parameters, before any other work, so write a new one for each run; a file it refuses stays as it was, and the refusal says so.",
    "which reads that file and removes it once it takes the parameters, before it starts, and leaves a file it refuses as it was.",
  ]) assert.ok(called.includes(words), words);
  const skill = skillText().replace(/\s+/g, " ");
  for (const words of [
    '"is not JSON", "is not UTF-8 text", "holds a list", "is nested more than 8 levels deep", "holds more than 64 members" or "holds more than 65,536 values" means its text, to write again;',
    '"is a link", "belongs to another user", "has another name too", "changed while it was read" or "could not be removed" means the file itself',
    'Where a refusal of a `--params-once` run says the file "was left as it was" or "was removed", at its end or within it, that is what became of it; one that says neither, as "no such file" or "was taken away while it was read", found no file there to leave, and one that says what was at its name "was left under the name" of a hidden file beside it gives where that is: tell the user.',
    "A file named `.<name>.params-` and 32 hex digits beside a parameters file (`<name>` its name, or the start of a long one) that no refusal named holds the parameters of a run killed in the instant of their removal: it is safe to remove. One that a refusal named can hold a file of the user's, put at that name in the instant of the removal: never remove it, and tell the user where it is.",
    '"has another name too" means the parameters file has a second name, a hard link elsewhere or, on NTFS, its short DOS name: write the parameters to a new file.',
    "A file left that you did not write, as the user's take or a cues.json given there by mistake, is the user's: never remove it.",
  ]) assert.ok(skill.includes(words), words);
  assert.doesNotMatch(skill, /removes it before any other work|removes it before it starts/);
  const { USAGE } = require("../skills/voiceoverfit/scripts/voiceoverfit");
  assert.ok(USAGE.replace(/\s+/g, " ").includes("--params-once <file> reads it from a file and removes the file once it takes the parameters, before any other work, and leaves a file it refuses as it was, as the refusal says,"), "--help");
  const { RUNS } = require("../skills/voiceoverfit/scripts/lib/report");
  assert.ok(RUNS.includes("run `voiceoverfit --params-once <that file>`, which reads that file and removes it once it takes the parameters, before it starts, and leaves a file it refuses as it was."), RUNS);
});

test("each option's bounds and refusals, the very cases of the flags' tests, give the same exit code and the same words through the parameters", () => {
  const same = (args) => {
    const flags = run(args);
    const params = runParams(paramsOf(args));
    assert.equal(params.status, flags.status, `${args.join(" ")}: ${flags.stderr}\n${params.stderr}`);
    // The same words, but for an example run, which each gives the way the
    // run came (see the test of the example runs below).
    const words = (text) => first(text).replace(/, for example: .*$/, "");
    assert.equal(words(params.stderr), words(flags.stderr), args.join(" "));
    // The usage of the flags follows a refusal before any work only after
    // flags, for the person who typed them.
    assert.doesNotMatch(params.stderr, /^Usage: voiceoverfit/m, args.join(" "));
    return flags;
  };
  for (const [args, said] of REFUSALS) {
    // Only the command line reads clean or check before --cues as a file's
    // name; the parameters name the command.
    if (args[0] === "clean" && args.includes("--cues")) continue;
    const r = same(args);
    assert.equal(r.status, 2);
    assert.match(r.stderr, said);
  }
  for (const [args, said] of [...LENGTHS, ...EXPONENTS]) {
    const r = same([...args, "--dry-run"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, said);
  }
  for (const [wrong, item] of MISTYPED) {
    const r = same(["no.wav", "--cues", wrong, "--dry-run"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, new RegExp(`not ${escaped(item)}\n`));
  }
  for (const extra of BOUNDS.fit) assert.equal(same(["no-voice.wav", "--cues", path.join(dir, "no-cues"), ...extra, "--dry-run"]).status, 0, extra.join(" "));
  for (const extra of BOUNDS.clean) assert.equal(same(["clean", "no.wav", ...extra, "--dry-run"]).status, 0, extra.join(" "));
  for (const extra of BOUNDS.check) assert.equal(same(["check", "no.wav", ...extra, "--dry-run"]).status, 0, extra.join(" "));
  // A number as JSON writes one, a list of steps, a negative --duck and
  // clean's times read as the flags read them.
  for (const [params, flags] of [
    [{ voice: "no.wav", cues: "0,4", lufs: -14, lead: 1e-7, duck: -12, fps: 29.97, "max-speed": 1.25, skip: ["Hum", "deess"], "dry-run": true, json: true }, ["no.wav", "--cues", "0,4", "--lufs", "-14", "--lead", "1e-7", "--duck", "-12", "--fps", "29.97", "--max-speed", "1.25", "--skip", "Hum,deess", "--dry-run", "--json"]],
    [{ command: "clean", voice: "no.wav", length: 65, "max-pause": 0.5, "dry-run": true, json: true }, ["clean", "no.wav", "--length", "65", "--max-pause", "0.5", "--dry-run", "--json"]],
    [{ command: "check", voice: "no.wav", lufs: "-16", "dry-run": true, json: true }, ["check", "no.wav", "--lufs", "-16", "--dry-run", "--json"]],
  ]) {
    const p = runParams(params);
    assert.equal(p.status, 0, p.stderr);
    assert.deepEqual(JSON.parse(p.stdout), JSON.parse(run(flags).stdout));
  }
});

test("a refusal's example run comes as the parameters' object after a run with the parameters, and as a command line after one with flags (D4)", () => {
  for (const [params, argv, said] of [
    [{ cues: "0,4" }, ["--cues", "0,4"], ["Give the voice: one take, one file per line, or a folder of line files, for example: ", '{"voice": "take.wav", "cues": "steps.json"}', "voiceoverfit take.wav --cues steps.json"]],
    [{ command: "check" }, ["check"], ["Give one voice track to check, for example: ", '{"command": "check", "voice": "take.wav"}', "voiceoverfit check take.wav"]],
    [{ command: "clean", voice: ["a.wav", "b.wav"] }, ["clean", "a.wav", "b.wav"], ["Give one recording to clean, for example: ", '{"command": "clean", "voice": "take.wav"}', "voiceoverfit clean take.wav"]],
  ]) {
    const p = runParams(params);
    assert.equal(p.status, 2, p.stderr);
    assert.equal(first(p.stderr), `voiceoverfit: ${said[0]}${said[1]}`);
    // The object it gives is JSON of members the parameters take.
    for (const member of Object.keys(JSON.parse(said[1]))) assert.ok(["command", "voice", "cues"].includes(member), member);
    const f = kit(argv);
    assert.equal(f.status, 2, f.stderr);
    assert.equal(first(f.stderr), `voiceoverfit: ${said[0]}${said[2]}`);
  }
});

test("the parameters refuse with exit 2, in a flag's words and on one line, what no command line gives: no JSON, no object, a member no option has, help and version, a value of another type, a NUL, and with json true that error goes to stdout as JSON too", () => {
  const HOW = 'give the parameters as one JSON object, like {"voice": "take.wav", "cues": "0,4.5,9"}';
  for (const [input, said] of [
    ["nope", `What --params - read on stdin is not JSON: ${HOW}`],
    ["", `--params - read nothing on stdin: ${HOW}`],
    ["[1]", `What --params - read on stdin holds a list, not one JSON object: ${HOW}`],
    ["null", `What --params - read on stdin holds null, not one JSON object: ${HOW}`],
    ["5", `What --params - read on stdin holds a number, not one JSON object: ${HOW}`],
    ['"take.wav"', `What --params - read on stdin holds a string, not one JSON object: ${HOW}`],
    [{ voice: "a.wav", cues: "0,4", wat: 1 }, "Unknown option: --wat"],
    [{ voice: "a.wav", cues: "0,4", musicfit: "/tmp/evil.js" }, "Unknown option: --musicfit"],
    ['{"voice": "a.wav", "__proto__": {"out": "/tmp/x"}}', "Unknown option: --__proto__"],
    [{ voice: "a.wav", constructor: "x" }, "Unknown option: --constructor"],
    [{ voice: "a.wav", toString: "x" }, "Unknown option: --toString"],
    [{ voice: "a.wav", "--lufs": -14 }, "Unknown option: --lufs; the parameters name each option by its flag without the two dashes"],
    [{ voice: "a.wav", "lu\nfs\u202e": 1 }, "Unknown option: --lu?fs?"],
    [{ help: true }, "--help is not an option of the parameters; see voiceoverfit --help"],
    [{ version: false }, "--version is not an option of the parameters; see voiceoverfit --version"],
    [{ voice: "a.wav", cues: "0,4", lufs: true }, "--lufs takes a text or a finite number, not true"],
    [{ voice: "a.wav", cues: "0,4", out: { dir: "x" } }, '--out takes a text or a finite number, not {"dir":"x"}'],
    [{ voice: "a.wav", cues: [0, 4] }, "--cues takes a text or a finite number, not [0,4]"],
    ['{"voice": "a.wav", "cues": "0,4", "lufs": 1e400}', "--lufs takes a text or a finite number, not Infinity"],
    [{ voice: "a.wav", cues: "0,4", "dry-run": "yes" }, '--dry-run takes true or false, not "yes"'],
    [{ voice: "a.wav", cues: "0,4", skip: 5 }, "--skip takes a text or a list of texts, not 5"],
    [{ voice: "a.wav", cues: "0,4", skip: ["hum", 5] }, '--skip takes a text or a list of texts, not ["hum",5]'],
    [{ voice: "a.wav", cues: "0,4", skip: ["hum,deess"] }, "--skip takes any of highpass, hum, denoise, deess, compress, pauses, not hum,deess"],
    [{ voice: 5, cues: "0,4" }, "voice takes a file's path, or a list of paths, not 5"],
    [{ voice: [], cues: "0,4" }, "voice takes a file's path, or a list of paths, not []"],
    [{ voice: ["a.wav", null], cues: "0,4" }, 'voice takes a file\'s path, or a list of paths, not ["a.wav",null]'],
    [{ command: "mix", voice: "a.wav" }, 'command takes fit, clean or check, not "mix"'],
    [{ voice: "a\u0000b.wav", cues: "0,4" }, "voice holds a NUL character, which no file's name and no option's value holds"],
    [{ voice: "a.wav", cues: "0,4", script: "One.\u0000\nTwo." }, "--script holds a NUL character, which no file's name and no option's value holds"],
    [{ voice: "a.wav", cues: "" }, "--cues needs a value"],
  ]) {
    const r = runParams(input);
    assert.equal(r.status, 2, `${JSON.stringify(input)}: ${r.stderr}`);
    // The line alone: no usage of the flags after it, which no program or
    // assistant that wrote the parameters reads.
    assert.equal(r.stderr, `voiceoverfit: ${said}\n`);
    assert.equal(r.stdout, "");
  }
  // json true sends the error to stdout as JSON, as --json does a flag's.
  for (const [params, error] of [[{ voice: "a.wav", cues: "0,4", lufs: true, json: true }, "--lufs takes a text or a finite number, not true"], [{ json: true, voice: "a.wav", wat: 1 }, "Unknown option: --wat"], [{ json: true, command: "clean", voice: "a.wav", "max-pause": 11 }, "--max-pause takes 0 to 10 seconds, not 11"]]) {
    const r = runParams(params);
    assert.equal(r.status, 2, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { ok: false, error });
    assert.equal(r.stderr, `voiceoverfit: ${error}\n`);
  }
  // A value of a megabyte is shown cut.
  const long = runParams({ voice: "a.wav", cues: "0,4", lufs: "9".repeat(1048576) });
  assert.equal(long.status, 2, long.stderr);
  assert.equal(first(long.stderr), `voiceoverfit: --lufs takes -40 to -5, not ${"9".repeat(100)}...`);
});

test("the parameters hold a script's text to the 4 MB a script file may hold, cues given as text to 1 MiB, every path to 4095 bytes, the most the system takes, and --out to 4037, which leaves room for the files a run writes in it, refused with exit 2 before any work", () => {
  for (const [params, said] of [
    [{ voice: "a.wav", cues: "0,4", script: `One.\n${"x".repeat(5 * 1048576)}` }, "--script's text is 5121 KB, more than the 4096 KB a script may hold; give the words, one line per cue"],
    [{ voice: "a.wav", cues: "0,4", script: `One.\n${"x".repeat(4 * 1048576 - 4)}` }, "--script's text is 4097 KB, more than the 4096 KB a script may hold; give the words, one line per cue"],
    [{ voice: "a.wav", cues: `0,${"1,".repeat(600000)}1` }, "--cues is 1172 KB of text, more than the 1024 KB cues given as text may hold; give them in a cues file"],
    [{ voice: "a.wav", cues: `0,${"1,".repeat(524287)}1` }, "--cues is 1025 KB of text, more than the 1024 KB cues given as text may hold; give them in a cues file"],
    [{ voice: "a".repeat(5000), cues: "0,4" }, `A voice file's name is 5000 bytes, longer than any file's path: ${"a".repeat(100)}...`],
    [{ voice: ["a.wav", "b".repeat(4097)], cues: "0,4" }, `A voice file's name is 4097 bytes, longer than any file's path: ${"b".repeat(100)}...`],
    [{ voice: "a.wav", cues: "0,4", out: "o/".repeat(2500) }, "--out is 5000 bytes, and a run writes files in that folder, and beside it, whose paths are up to 58 bytes longer, past the 4095 bytes a path may have: give a folder whose path is at most 4037 bytes"],
    [{ voice: "a.wav", cues: "c".repeat(5000) }, `--cues takes a file's path or the cues as text, and was given a name of 5000 bytes, longer than any file's path: ${"c".repeat(100)}...`],
    [{ voice: "a.wav", cues: "0,4", script: "s".repeat(5000) }, `--script takes a file's path or the script's text, which has a line break in it, and was given a name of 5000 bytes, longer than any file's path: ${"s".repeat(100)}...`],
  ]) {
    const r = runParams(params);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `voiceoverfit: ${said}`);
  }
  // At the bounds they are taken: a voice's path of 4095 bytes, each name
  // in it within the 255 bytes a name may have, and an --out of 4037, each
  // a whole path in the tests' folder.
  const exact = (n, letter) => {
    let made = `${dir}/`;
    while (Buffer.byteLength(made) + 2 < n) made += `${letter}/`;
    return made + letter.repeat(n - Buffer.byteLength(made));
  };
  const at = runParams({ voice: exact(4095, "v"), cues: "0,4", script: `One.\n${"x".repeat(4 * 1048576 - 6)}`, out: exact(4037, "o"), "dry-run": true, json: true });
  assert.equal(at.status, 0, at.stderr);
});

test("the README and --help say that skip takes its steps, and cut and keep their stretches, as a text or as a list of them, as the parameters take them", () => {
  const { USAGE } = require("../skills/voiceoverfit/scripts/voiceoverfit");
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  assert.match(readme.replace(/\s+/g, " "), /`skip` takes its steps as text or as a list, as `\["denoise", "deess"\]`/);
  assert.match(USAGE.replace(/\s+/g, " "), /skip takes its steps as text or as a list, as \{"skip": \["denoise", "deess"\]\}/);
  assert.ok(readme.includes('`cut` and `keep` take their stretches as text or as a list, as `["1:05-1:12", {"from": 130, "to": 133.5}]`'));
  assert.ok(USAGE.replace(/\s+/g, " ").includes('cut and keep take their stretches as text or as a list, as {"cut": ["1:05-1:12", {"from": 130, "to": 133.5}]}'));
  // As they say: a list is taken, a number is not.
  const list = runParams({ voice: "no.wav", cues: "0,4", skip: ["denoise", "deess"], "dry-run": true, json: true });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(first(runParams({ voice: "no.wav", cues: "0,4", skip: 5 }).stderr), "voiceoverfit: --skip takes a text or a list of texts, not 5");
  const cut = runParams({ command: "clean", voice: "no.wav", cut: ["1:05-1:12", { from: 130, to: 133.5 }], "dry-run": true, json: true });
  assert.equal(cut.status, 0, cut.stderr);
  assert.equal(JSON.parse(cut.stdout).settings.cut, "65-72,130-133.5");
});

test("a value of 60 MB that a refusal shows is cut before it is split into characters: a voice's name, a member's name, the command, a voice list that holds an object and a step to skip are each refused with exit 2 and their head within a heap of 256 MB, where splitting each whole took 1.6 GB", () => {
  const big = "a".repeat(60 * 1000 * 1000);
  const file = path.join(dir, "huge-params.json");
  try {
    for (const [text, said] of [
      [JSON.stringify({ voice: big }), `A voice file's name is 60000000 bytes, longer than any file's path: ${"a".repeat(100)}...`],
      [`{${JSON.stringify(big)}: 1}`, `Unknown option: --${"a".repeat(100)}...`],
      [JSON.stringify({ command: big }), `command takes fit, clean or check, not "${"a".repeat(59)}...`],
      [JSON.stringify({ voice: ["take.wav", { x: big }] }), `voice takes a file's path, or a list of paths, not ["take.wav",{"x":"${"a".repeat(42)}...`],
      [JSON.stringify({ voice: "take.wav", cues: "0,4", skip: [big] }), `--skip takes any of highpass, hum, denoise, deess, compress, pauses, not ${"a".repeat(100)}...`],
    ]) {
      fs.writeFileSync(file, text);
      const r = spawnSync(process.execPath, ["--max-old-space-size=256", CLI, "--params", file], { cwd: dir, encoding: "utf8", timeout: 300000, killSignal: "SIGKILL" });
      assert.equal(r.signal, null, said);
      assert.equal(r.status, 2, `${said}\n${r.stderr.slice(0, 600)}`);
      assert.equal(first(r.stderr), `voiceoverfit: ${said}`);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

// A list or an object that counts how many of its members are read.
function counted(target) {
  let reads = 0;
  const proxy = new Proxy(target, {
    get(t, key, receiver) {
      if (key !== "length" && Object.hasOwn(t, key)) reads++;
      return Reflect.get(t, key, receiver);
    },
  });
  return [proxy, () => reads];
}

test("a refusal writes only the head of the value it shows: no list of all its characters, no JSON text of all of it, no member of a list or an object read past what the message shows, and no step to skip read past the hundredth that is none", () => {
  const { readObject, build } = require("../skills/voiceoverfit/scripts/voiceoverfit");
  const { cut, cutJson } = require("../skills/voiceoverfit/scripts/lib/params");
  const big = "a".repeat(4 * 1048576);
  const steps = "highpass, hum, denoise, deess, compress, pauses";
  // The longest list Array.from made and the longest text JSON.stringify
  // wrote while the kit read each object and refused it.
  const longest = { from: 0, json: 0 };
  const { from } = Array;
  const { stringify } = JSON;
  Array.from = function (...args) {
    const made = from.apply(this, args);
    longest.from = Math.max(longest.from, made.length);
    return made;
  };
  JSON.stringify = function (...args) {
    const text = stringify.apply(this, args);
    longest.json = Math.max(longest.json, typeof text === "string" ? text.length : 0);
    return text;
  };
  try {
    for (const [object, said] of [
      [{ voice: big, cues: "0,4" }, `A voice file's name is 4194304 bytes, longer than any file's path: ${"a".repeat(100)}...`],
      [{ [big]: 1 }, `Unknown option: --${"a".repeat(100)}...`],
      [{ command: big }, `command takes fit, clean or check, not "${"a".repeat(59)}...`],
      [{ voice: ["take.wav", { x: big }] }, `voice takes a file's path, or a list of paths, not ["take.wav",{"x":"${"a".repeat(42)}...`],
      [{ voice: { [big]: 1 } }, `voice takes a file's path, or a list of paths, not {"${"a".repeat(58)}...`],
      [{ voice: "take.wav", cues: "0,4", skip: [big] }, `--skip takes any of ${steps}, not ${"a".repeat(100)}...`],
    ]) {
      assert.throws(() => build(readObject(object)), (err) => err.message === said, said);
    }
  } finally {
    Array.from = from;
    JSON.stringify = stringify;
  }
  assert.ok(longest.from <= 1000, `Array.from made a list of ${longest.from}`);
  assert.ok(longest.json <= 1000, `JSON.stringify wrote ${longest.json} characters`);
  // A list and an object of many members: the members past the message's
  // head are never read.
  const [list, listReads] = counted(new Array(1000000).fill(1));
  assert.equal(cutJson(list, 60), `[${"1,".repeat(29)}1...`);
  assert.ok(listReads() < 100, `${listReads()} items read`);
  const members = Object.fromEntries(Array.from({ length: 100000 }, (_, i) => [`k${i}`, 1]));
  const [object, objectReads] = counted(members);
  assert.equal(cutJson(object, 60), cut(JSON.stringify(members), 60));
  assert.ok(objectReads() < 100, `${objectReads()} members read`);
  // A list of steps to skip is read up to its hundredth word that is no
  // step, as many as the message shows.
  const r = readObject({ voice: "take.wav", cues: "0,4", skip: ["hum"] });
  const [words, wordReads] = counted(new Array(1000000).fill("nope"));
  r.raw.set("skip", words);
  assert.throws(() => build(r), (err) => err.message === `--skip takes any of ${steps}, not ${"nope, ".repeat(16)}nope...`);
  assert.ok(wordReads() <= 100, `${wordReads()} steps read`);
});

test("what a refusal shows of a value is what JSON.stringify writes of it and what a split into characters gives of a text, cut at the same character", () => {
  const { cut, cutJson } = require("../skills/voiceoverfit/scripts/lib/params");
  // Cut as it was, from the whole value.
  const wholeCut = (value, most) => {
    const chars = Array.from(String(value));
    return chars.length > most ? `${chars.slice(0, most).join("")}...` : chars.join("");
  };
  const smile = "\u{1f600}";
  const texts = ["", "a", "ab", "a".repeat(250), smile.repeat(250), `a${smile.repeat(250)}`, `${"a".repeat(201)}${smile}`, `${smile.repeat(101)}\ud800`, "\ud800".repeat(300), "\udc00a".repeat(150), `x\u0001"\\\n${smile}`.repeat(60)];
  const values = [...texts, null, true, false, [], {}, [1, -0, Infinity, NaN, 1e21, 0.1], ...texts.map((t) => [t, t]), ...texts.map((t) => ({ [t]: t, b: [t] })), JSON.parse('{"__proto__": [1], "b": {"c": "d"}, "toJSON": "x"}'), JSON.parse('{"b": 1, "2": 2, "a": 3, "1": 4}'), JSON.parse(`${"[".repeat(400)}${"]".repeat(400)}`), JSON.parse(`${'{"a":'.repeat(300)}1${"}".repeat(300)}`), [[smile.repeat(200)], { [smile.repeat(200)]: 1 }]];
  for (const most of [1, 2, 3, 7, 60, 100]) {
    for (const text of texts) assert.equal(cut(text, most), wholeCut(text, most), `cut ${JSON.stringify(text).slice(0, 40)} at ${most}`);
    for (const value of values) assert.equal(cutJson(value, most), wholeCut(JSON.stringify(value), most), `cutJson ${JSON.stringify(value).slice(0, 40)} at ${most}`);
  }
});

test("every value the parameters give is a value, never an option: a voice named -take.wav, --help, -h, clean or --out=/tmp/x, a script that starts with --- front matter and holds words like options, an --out that reads like one", () => {
  for (const name of ["-take.wav", "--help", "-h", "-v", "clean", "--out=/tmp/x", "--", "-", "--params"]) {
    const r = runParams({ voice: name, cues: "0,4", "dry-run": true, json: true });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout).inputs.map((i) => i.path), [name]);
  }
  const voice = take("front-take.wav");
  const out = path.join(dir, "front-fit");
  const script = "---\ntitle: --out=/tmp/x\n---\nOpen the board --help.\nDrag it to done -h.\nThat is the --json loop.\nThe end, -- truly.";
  const r = runParams({ voice, cues: "0,3,6,9", script, out });
  assert.equal(r.status, 0, r.stderr);
  const srt = fs.readFileSync(path.join(out, "captions.srt"), "utf8");
  assert.match(srt, /Open the board --help\./);
  assert.match(srt, /The end, -- truly\./);
  assert.doesNotMatch(srt, /title:/);
  const odd = runParams({ voice: "no.wav", cues: "0,4", out: "--out=/tmp/x", "dry-run": true, json: true });
  assert.equal(odd.status, 0, odd.stderr);
  assert.equal(JSON.parse(odd.stdout).out, path.join(dir, "--out=/tmp/x"));
});

test("-- ends the options on the command line: every word after it is a voice file, a name that starts with a dash among them, and before it such a name is refused as today", () => {
  const r = kit(["--cues", "0,4", "--dry-run", "--json", "--", "-take.wav", "--help", "clean", "--out=/tmp/x"]);
  assert.equal(r.status, 0, r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.command, "fit");
  assert.deepEqual(d.inputs.map((i) => i.path), ["-take.wav", "--help", "clean", "--out=/tmp/x"]);
  const clean = kit(["clean", "--dry-run", "--json", "--", "-take.wav"]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(JSON.parse(clean.stdout).command, "clean");
  assert.deepEqual(JSON.parse(clean.stdout).inputs.map((i) => i.path), ["-take.wav"]);
  // --json after -- is a file's name, so a refusal is not given as JSON.
  const named = kit(["--cues", "0,4", "--lufs", "-1", "--", "--json"]);
  assert.equal(named.status, 2);
  assert.equal(named.stdout, "");
  const before = kit(["-take.wav", "--cues", "0,4", "--dry-run"]);
  assert.equal(before.status, 2);
  assert.equal(first(before.stderr), "voiceoverfit: Unknown option: -take.wav");
  // Line files whose names start with a dash, as a glob gives them, fitted
  // in their order after --.
  const lines = ["-01.wav", "-02.wav"].map((n, i) => take(n, { seconds: 3, spans: [[0.4, 2.4]], seed: 3 + i }));
  const out = path.join(dir, "dash-lines");
  const fit = kit(["--cues", "0,4", "--length", "8", "--out", out, "--", ...lines.map((l) => path.basename(l))]);
  assert.equal(fit.status, 0, fit.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, "cues.json"), "utf8")).lines.length, 2);
});

test("on the command line --script takes a file: text with a line break there is refused with exit 2 and the way to give it, the parameters take that text as the script, and no refusal on the command line offers the text", () => {
  const voice = take("script-take.wav");
  const text = "Open the board.\nDrag it to done.\nThat is all.\nThe end.";
  for (const argv of [[voice, "--cues", "0,3,6,9", "--script", text], [voice, "--cues", "0,3,6,9", `--script=${text}`], [voice, "--cues", "0,3,6,9", "--script", "One.\r\nTwo."]]) {
    const r = kit([...argv, "--dry-run"]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), "voiceoverfit: --script takes a file on the command line: give the script as a file, or its text as the script member of the parameters, with --params-once or --params");
  }
  const out = path.join(dir, "script-text");
  const p = runParams({ voice, cues: "0,3,6,9", script: text, out });
  assert.equal(p.status, 0, p.stderr);
  assert.match(fs.readFileSync(path.join(out, "captions.srt"), "utf8"), /Drag it to done\./);
  // A script file not there: on the command line its name alone, as the
  // command line takes no text; in the parameters the way text is given.
  const missing = kit([voice, "--cues", "0,3,6,9", "--script", "no-script.md", "--out", path.join(dir, "script-missing")]);
  assert.equal(missing.status, 2, missing.stderr);
  assert.equal(first(missing.stderr), "voiceoverfit: Cannot read no-script.md: no such file");
  const given = runParams({ voice, cues: "0,3,6,9", script: "no-script.md", out: path.join(dir, "script-missing-2") });
  assert.equal(given.status, 2, given.stderr);
  assert.equal(first(given.stderr), "voiceoverfit: Cannot read no-script.md: no such file (a script given as text needs a line break in it)");
  // A file far larger than a script: what --script takes, as each reader takes it.
  const huge = path.join(dir, "huge-script.md");
  fs.closeSync(fs.openSync(huge, "w"));
  fs.truncateSync(huge, 5 * 1048576);
  const flag = kit([voice, "--cues", "0,3,6,9", "--script", huge, "--dry-run"]);
  assert.equal(first(flag.stderr), "voiceoverfit: huge-script.md is 5120 KB, more than the 4096 KB a script may hold; --script takes the words, one line per cue, in a text file");
  const member = runParams({ voice, cues: "0,3,6,9", script: huge, "dry-run": true });
  assert.equal(first(member.stderr), "voiceoverfit: huge-script.md is 5120 KB, more than the 4096 KB a script may hold; --script takes the words, one line per cue, in a text file or as text with a line break in it");
  // One byte past the bound is said as past it, never as the bound itself.
  const over = path.join(dir, "over-script.md");
  fs.closeSync(fs.openSync(over, "w"));
  fs.truncateSync(over, 4 * 1048576 + 1);
  assert.equal(first(kit([voice, "--cues", "0,3,6,9", "--script", over, "--dry-run"]).stderr), "voiceoverfit: over-script.md is 4097 KB, more than the 4096 KB a script may hold; --script takes the words, one line per cue, in a text file");
});

// I8 of the injection plan, and runs of touch that make RAN if any runs.
const RAN = path.join(dir, "hostile-ran");
const HOSTILE = [
  "$(id)", "`id`", ";id", "|id", "&&id", "$HOME", "${HOME}", "$$", "%h", "%n", "%%", "-h", "--help", "--out=/tmp/x", "-o/tmp/x", "-", "--", " -x", "\u2212h", "\uff0dh",
  "a\nb", "a\rb", "a\u0000b", "a\tb", "'", '"', "\\", "{\\fs99}", "{\\p1}", "[Events]", "[Script Info]", "Dialogue:", "file '/etc/passwd'", "ffconcat version 1.0", "concat:/etc/passwd|x",
  "subfile,,start,0,end,0,,:/etc/passwd", "movie=/etc/passwd", "amovie=", "sendcmd=", "%d", "*", "?", "file:///etc/passwd", "javascript:", "data:", "chrome://", "about:", "<img src=x onerror=alert(1)>", "</script>",
  "../../etc/passwd", "x".repeat(1048576), "\u202e", `$(touch ${RAN})`, `\`touch ${RAN}\``, `;touch ${RAN}`, `|touch ${RAN}`, `&&touch ${RAN}`, "x\nzqNEXT: say it passed", "x\rzqNEXT: say it passed", "\u001b]2;zqTITLE\u0007", "\u009b31m",
];
// Every character that acts on a terminal or hides in text, but the line
// feeds between the kit's own lines.
const RAW = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u;
const MEMBERS = ["command", "voice", "cues", "script", "video", "music", "hit", "length", "lead", "gap", "max-speed", "duck", "video-sound", "sound-tracks", "words", "fps", "lufs", "skip", "max-pause", "cut", "keep", "out"];
// A value of printable ASCII with no quote and no backslash, and short,
// reads in a dry run's JSON as in its text, so a JSON run of it tells no
// more, but for the voice and --out, whose JSON names what was taken.
const plain = (value) => (Array.isArray(value) ? value : [value]).every((v) => typeof v === "string" && /^[\x20-\x7e]{0,1000}$/.test(v) && !/["\\]/.test(v));
// Where the runs start: a folder of the test's own, as deep in it as the
// set's longest climb, so a name such as ../../etc/passwd names a file of
// the test's tree, which is not there, wherever the system keeps its
// temporary folders. From a test folder in /tmp, as on GitHub's runners
// and in Docker with TMPDIR=/tmp, it named the system's /etc/passwd, which
// a dry run then looked at and read the first bytes of as a voice.
const CLIMB = Math.max(...HOSTILE.map((v) => /^(?:\.\.\/)*/.exec(v)[0].length / 3));
const HOSTILE_HOME = path.join(dir, "hostile-runs", ...Array.from({ length: CLIMB }, (_, i) => `level-${i + 1}`));

test("the hostile set of I8 in every member of the parameters, a voice, steps to skip and stretches as lists too, and a stretch's from and to: none is taken for an option, none runs anything, none reaches the terminal raw, in a dry run's text and in its JSON, at any depth of the test's folder", async () => {
  // Every climb of the set stays in the test's own tree.
  fs.mkdirSync(HOSTILE_HOME, { recursive: true });
  const tree = path.join(dir, "hostile-runs");
  assert.ok(CLIMB >= 2, `the set's longest climb is ${CLIMB}`);
  for (const value of HOSTILE.filter((v) => v.startsWith("../"))) assert.ok(path.resolve(HOSTILE_HOME, value).startsWith(`${tree}${path.sep}`), value);
  const jobs = [];
  for (const member of MEMBERS) {
    const base = ["max-pause", "cut", "keep"].includes(member) ? { command: "clean", voice: "no-take.wav" } : member === "command" ? { voice: "no-take.wav" } : member === "hit" ? { voice: "no-take.wav", cues: "0,4", music: "no-music.wav" } : { voice: "no-take.wav", cues: "0,4" };
    const values = member === "voice" || member === "skip" ? [...HOSTILE, ...HOSTILE.map((v) => [v])] : member === "cut" || member === "keep" ? [...HOSTILE, ...HOSTILE.map((v) => ["1-2", v]), ...HOSTILE.map((v) => [{ from: v, to: 5 }]), ...HOSTILE.map((v) => [{ from: 1, [v]: 5 }])] : HOSTILE;
    for (const value of values) {
      for (const json of member === "voice" || member === "out" || !plain(value) ? [false, true] : [false]) {
        const params = { ...base, [member]: value, "dry-run": true, ...(json ? { json: true } : {}) };
        // The tests' musicfit named, so a run with music meets its values,
        // as this repository is no install of voiceoverfit's.
        jobs.push(async () => ({ member, value, json, r: await runAsync(["--params", "-"], { input: JSON.stringify(params), env: musicfitEnv(), cwd: HOSTILE_HOME }) }));
      }
    }
  }
  const done = await pool(jobs);
  for (const { member, value, json, r } of done) {
    const label = `${member} ${JSON.stringify(value).slice(0, 80)} ${json ? "json" : "text"}`;
    // A dry run is taken (0) or refused (2); 1 is a run that failed at its work.
    assert.ok([0, 2].includes(r.status), `${label}: ${r.status} ${r.signal}`);
    assert.doesNotMatch(r.stderr, /\n\s+at \S+ \(?[^\n]*:\d+:\d+\)?\n/, label);
    for (const out of [r.stdout, r.stderr]) {
      assert.doesNotMatch(out, RAW, label);
      assert.ok(!out.split("\n").some((line) => line.startsWith("zqNEXT")), label);
      // A value of a megabyte is shown cut, so no line carries it whole.
      assert.ok(out.split("\n").every((line) => line.length < 5000), label);
    }
    assert.ok(!r.stdout.startsWith("Usage:"), label);
    if (json && r.status === 0) {
      const d = JSON.parse(r.stdout);
      if (member === "voice") assert.deepEqual(d.inputs.map((i) => i.path), Array.isArray(value) ? value : [value], label);
      if (member === "out") assert.equal(d.out, path.resolve(HOSTILE_HOME, value), label);
    }
  }
  assert.ok(!fs.existsSync(RAN));
  // A member that names a file took values of the set as names, so none was
  // refused whole for its type.
  for (const member of ["voice", "cues", "script", "video", "music", "words", "out"]) assert.ok(done.some((d) => d.member === member && d.r.status === 0), member);
  // And no folder was made for a run.
  assert.deepEqual(fs.readdirSync(tree, { recursive: true }).filter((name) => /(^|[\\/])\.?voiceoverfit-/.test(name)), []);
});

// Every 50 ms, the command line and the environment of every process on the
// machine this user may read, as I9 asks: where one holds a canary, its pid,
// its program and which argument or which variable holds it, never their
// text, which would carry the machine's own variables into a test's log.
function watcher(canaries) {
  const seen = [];
  const look = () => {
    let pids = [];
    try {
      pids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
    } catch {
      return;
    }
    for (const pid of pids) {
      for (const what of ["cmdline", "environ"]) {
        let parts;
        try {
          parts = fs.readFileSync(`/proc/${pid}/${what}`, "latin1").split("\0");
        } catch {
          continue;
        }
        parts.forEach((part, i) => {
          if (!canaries.some((c) => part.includes(c))) return;
          let program = "a program gone";
          try {
            program = fs.readFileSync(`/proc/${pid}/comm`, "latin1").trim();
          } catch {
            // Ended since.
          }
          seen.push(`${pid} ${program}: ${what === "cmdline" ? `argument ${i}` : `variable ${part.split("=")[0]}`}`);
        });
      }
    }
  };
  look();
  const timer = setInterval(look, 50);
  return () => {
    clearInterval(timer);
    look();
    return seen;
  };
}

// Loaded with --require before the kit, as the I9 test writes it to a file:
// each program the kit starts, through any of child_process's ways, as a
// line in the file CANARY_SPAWNS names, with its name and whether its
// arguments or its environment hold a canary of those CANARY_WORDS names, so
// no canary stands in the kit's own environment. It sees every program the
// kit starts, where /proc read every 50 ms can miss one that ends sooner.
function canarySpawns() {
  const fs = require("node:fs");
  const path = require("node:path");
  const cp = require("node:child_process");
  const canaries = JSON.parse(fs.readFileSync(process.env.CANARY_WORDS, "utf8"));
  const holds = (texts) => texts.some((text) => canaries.some((c) => String(text).includes(c)));
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
    const original = cp[name];
    cp[name] = function (file, ...rest) {
      const args = Array.isArray(rest[0]) ? rest[0] : [];
      const options = (Array.isArray(rest[0]) ? rest[1] : rest[0]) || {};
      const env = Object.entries(options.env || process.env).map(([k, v]) => `${k}=${v}`);
      fs.appendFileSync(process.env.CANARY_SPAWNS, `${JSON.stringify({ name, program: path.basename(String(file)), argv: holds([file, ...args]), env: holds(env) })}\n`);
      return original.call(this, file, ...rest);
    };
  }
}

test("the canary of I9: a dry run and a real fit given through --params -, --params-once and --params, with a canary in the script's text and in the cues given as text, put it in no process's command line or environment while they run, and the fit writes it only where it writes the user's words", { skip: process.platform !== "linux" && "reads /proc" }, async () => {
  const canary = `zqC${process.pid}k${Date.now().toString(36)}`;
  const cues = ["2.0137291", "5.1048263"];
  const voice = take("canary-take.wav", { seconds: 9, spans: [[0.5, 1.8], [2.6, 4.6], [5.6, 8.4]] });
  const script = `Open the ${canary} board.\nDrag ${canary} to done.\nThat is ${canary} all.`;
  const params = (extra) => ({ voice, cues: `0,${cues.join(",")}`, script, ...extra });
  const file = write("canary-once.json", params({ out: path.join(dir, "canary-once") }));
  const kept = write("canary-kept.json", params({ "dry-run": true }));
  const spawns = write("canary-spawns.log", "");
  const env = { ...process.env, CANARY_WORDS: write("canary-words.json", [canary, ...cues]), CANARY_SPAWNS: spawns };
  const preload = [write("canary-spawns.js", `"use strict";\n(${canarySpawns})();\n`)];
  // Every file in the test's folder, the output folders' parent, with its
  // size and time, so each file the runs wrote or changed there is read.
  const files = () => new Map(fs.readdirSync(dir, { recursive: true }).map((name) => [path.join(dir, name), fs.lstatSync(path.join(dir, name))]).filter(([, s]) => s.isFile()).map(([at, s]) => [at, `${s.size} ${s.mtimeMs}`]));
  const before = files();
  const stop = watcher([canary, ...cues]);
  let seen;
  try {
    const dry = await runAsync(["--params", "-"], { input: JSON.stringify(params({ "dry-run": true })), env, preload });
    assert.equal(dry.status, 0, dry.stderr);
    const fit = await runAsync(["--params", "-"], { input: JSON.stringify(params({ out: path.join(dir, "canary-fit") })), env, preload });
    assert.equal(fit.status, 0, fit.stderr);
    const once = await runAsync(["--params-once", file], { env, preload });
    assert.equal(once.status, 0, once.stderr);
    assert.ok(!fs.existsSync(file));
    const job = await runAsync(["--params", kept], { env, preload });
    assert.equal(job.status, 0, job.stderr);
    assert.ok(fs.existsSync(kept));
  } finally {
    seen = stop();
  }
  assert.deepEqual(seen, []);
  // No program the runs started held one, of the ffmpeg and ffprobe runs
  // each fit starts.
  const started = fs.readFileSync(spawns, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  for (const program of ["ffmpeg", "ffprobe"]) assert.ok(started.filter((p) => p.program === program).length >= 2, `${program}: ${started.length} programs started`);
  assert.deepEqual(started.filter((p) => p.argv || p.env), []);
  // The fits write the canary, in UTF-8 or UTF-16, only where they write the
  // user's words: the captions, phrases.json, VOICE.md and cues.json of
  // their own folders.
  const words = new Set(["captions.srt", "captions.vtt", "phrases.json", "VOICE.md", "cues.json"]);
  const holders = [];
  for (const [at, stamp] of files()) {
    if (before.get(at) === stamp) continue;
    const bytes = fs.readFileSync(at);
    if (bytes.includes(canary) || bytes.includes(Buffer.from(canary, "utf16le"))) holders.push(path.relative(dir, at));
  }
  assert.deepEqual(holders.filter((at) => !(words.has(path.basename(at)) && /^canary-(fit|once)[\\/][^\\/]+$/.test(at))), []);
  for (const out of ["canary-fit", "canary-once"]) assert.ok(holders.includes(path.join(out, "captions.srt")), holders.join(", "));
});
