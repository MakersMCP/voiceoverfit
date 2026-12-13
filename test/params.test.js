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
const { dir, CLI, run, runParams, paramsOf, take, musicfitEnv } = require("./helpers");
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

// The kit run without waiting, so a watcher in this process can look at
// /proc while it works.
function runAsync(argv, { input, env = process.env, preload = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...preload.flatMap((p) => ["--require", p]), CLI, ...argv], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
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
    assert.equal(r.stderr, `voiceoverfit: ${flag} takes nothing else on the command line, and ${named} with it: put every option in the parameters\n`);
  }
  assert.ok(fs.existsSync(file));
  for (const [argv, said] of [
    [["--params"], "--params needs a value: the file that holds the parameters, or \"-\" to read them from stdin"],
    [["--params", "--json"], "--params needs a value: the file that holds the parameters, or \"-\" to read them from stdin"],
    [["--params-once"], "--params-once needs a value: a file that holds the parameters"],
    [["--params-once="], "--params-once needs a value: a file that holds the parameters"],
    [["--params-once", "-"], "--params-once takes a file, which it removes once read; --params - reads the parameters from stdin"],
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

test("--params-once and --params read only a regular file of the user who runs the kit, opened without following a link and without waiting: a link, a folder, a named pipe, a file past 64 MiB, a missing one and another user's are refused with exit 2 before any read, and left as they were", (t) => {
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
      assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(file)} ${said}`);
    }
    const missing = kit([flag, path.join(dir, "no-params.json")]);
    assert.equal(missing.status, 2, missing.stderr);
    assert.equal(first(missing.stderr), `voiceoverfit: Cannot read ${asNamed(path.join(dir, "no-params.json"))}: no such file`);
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
    assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(mine)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as`);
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
    assert.equal(first(r.stderr), `voiceoverfit: ${flag} ${asNamed(theirs)} belongs to another user: voiceoverfit reads parameters only from a file of the user it runs as`);
  }
  assert.ok(fs.existsSync(theirs));
});

test("a --params-once file that cannot be removed refuses the run with exit 2 before any work, and one swapped for another while it is opened or read is not read or not removed", (t) => {
  const swap = path.join(__dirname, "fixtures", "swap.js");
  for (const at of ["open", "close"]) {
    const file = write(`swap-${at}.json`, { voice: "no-take.wav", cues: "0,4", "dry-run": true });
    const other = write(`swap-${at}-other.json`, { voice: "other.wav", cues: "0,4", "dry-run": true });
    const r = spawnSync(process.execPath, ["--require", swap, CLI, "--params-once", file], { cwd: dir, encoding: "utf8", env: { ...process.env, SWAP_AT: at, SWAP_FROM: other, SWAP_TO: file } });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), at === "open" ? `voiceoverfit: --params-once ${asNamed(file)} changed while it was opened, so it is not read` : `voiceoverfit: --params-once ${asNamed(file)} changed while it was read, so it is not removed, and the run is refused`);
    // What was put in its place is left as it is.
    assert.match(fs.readFileSync(file, "utf8"), /other\.wav/);
  }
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
    assert.equal(first(r.stderr), kind === "pipe" ? `voiceoverfit: --params-once ${asNamed(file)} changed while it was opened, so it is not read` : `voiceoverfit: Cannot read ${asNamed(file)}: it is a link`);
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
    assert.equal(first(r.stderr), `voiceoverfit: --params-once ${asNamed(file)} could not be removed (permission denied), and the run is refused: --params-once removes its file before any other work, so give one in a folder you may write to, or keep the file with --params`);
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
    [["--params-once", file("usage-once.json")], "", "Unknown option: --wat"],
    [["--params", file("usage-kept.json")], "", "Unknown option: --wat"],
    [["--params"], "", '--params needs a value: the file that holds the parameters, or "-" to read them from stdin'],
    [["--params-once", "-"], "", "--params-once takes a file, which it removes once read; --params - reads the parameters from stdin"],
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

test("a --params-once file is gone before the run starts its first program, in a dry run and in a run that works", () => {
  const voice = take("once-take.wav", { seconds: 6, spans: [[0.5, 2.5], [3.2, 5.5]] });
  for (const [name, params] of [["dry", { command: "clean", voice, "dry-run": true }], ["clean", { command: "clean", voice, out: path.join(dir, "once-clean") }]]) {
    const file = write(`once-${name}.json`, params);
    const log = path.join(dir, `once-${name}.log`);
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "spawned.js"), CLI, "--params-once", file], { cwd: dir, encoding: "utf8", env: { ...process.env, SPAWNED_WATCH: file, SPAWNED_LOG: log }, timeout: 300000 });
    assert.equal(r.status, 0, r.stderr);
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    // ffmpeg and ffprobe asked their versions, and the clean's own reads.
    assert.ok(lines.length >= (name === "dry" ? 2 : 4), lines.join("\n"));
    assert.deepEqual(lines.filter((l) => !l.startsWith("gone ")), []);
    assert.ok(!fs.existsSync(file));
  }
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

test("the parameters hold a script's text to the 4 MB a script file may hold, cues given as text to 1 MiB, and every path to 4096 bytes, refused with exit 2 before any work", () => {
  for (const [params, said] of [
    [{ voice: "a.wav", cues: "0,4", script: `One.\n${"x".repeat(5 * 1048576)}` }, "--script's text is 5121 KB, more than the 4096 KB a script may hold; give the words, one line per cue"],
    [{ voice: "a.wav", cues: "0,4", script: `One.\n${"x".repeat(4 * 1048576 - 4)}` }, "--script's text is 4097 KB, more than the 4096 KB a script may hold; give the words, one line per cue"],
    [{ voice: "a.wav", cues: `0,${"1,".repeat(600000)}1` }, "--cues is 1172 KB of text, more than the 1024 KB cues given as text may hold; give them in a cues file"],
    [{ voice: "a.wav", cues: `0,${"1,".repeat(524287)}1` }, "--cues is 1025 KB of text, more than the 1024 KB cues given as text may hold; give them in a cues file"],
    [{ voice: "a".repeat(5000), cues: "0,4" }, `A voice file's name is 5000 bytes, longer than any file's path: ${"a".repeat(100)}...`],
    [{ voice: ["a.wav", "b".repeat(4097)], cues: "0,4" }, `A voice file's name is 4097 bytes, longer than any file's path: ${"b".repeat(100)}...`],
    [{ voice: "a.wav", cues: "0,4", out: "o".repeat(5000) }, `--out takes a path, and was given 5000 bytes, longer than any file's path: ${"o".repeat(100)}...`],
    [{ voice: "a.wav", cues: "c".repeat(5000) }, `--cues takes a file's path or the cues as text, and was given a name of 5000 bytes, longer than any file's path: ${"c".repeat(100)}...`],
    [{ voice: "a.wav", cues: "0,4", script: "s".repeat(5000) }, `--script takes a file's path or the script's text, and was given a name of 5000 bytes, longer than any file's path: ${"s".repeat(100)}...`],
  ]) {
    const r = runParams(params);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(first(r.stderr), `voiceoverfit: ${said}`);
  }
  // At the bounds they are taken.
  const at = runParams({ voice: "v".repeat(4096), cues: "0,4", script: `One.\n${"x".repeat(4 * 1048576 - 6)}`, "dry-run": true, json: true });
  assert.equal(at.status, 0, at.stderr);
});

test("the README and --help say that skip takes its steps as a text or as a list of them, as the parameters take them", () => {
  const { USAGE } = require("../skills/voiceoverfit/scripts/voiceoverfit");
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  assert.match(readme.replace(/\s+/g, " "), /`skip` takes its steps as text or as a list, as `\["denoise", "deess"\]`/);
  assert.match(USAGE.replace(/\s+/g, " "), /skip takes its steps as text or as a list, as \{"skip": \["denoise", "deess"\]\}/);
  // As they say: a list is taken, a number is not.
  const list = runParams({ voice: "no.wav", cues: "0,4", skip: ["denoise", "deess"], "dry-run": true, json: true });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(first(runParams({ voice: "no.wav", cues: "0,4", skip: 5 }).stderr), "voiceoverfit: --skip takes a text or a list of texts, not 5");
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
const MEMBERS = ["command", "voice", "cues", "script", "video", "music", "hit", "length", "lead", "gap", "max-speed", "duck", "video-sound", "words", "fps", "lufs", "skip", "max-pause", "out"];
// A value of printable ASCII with no quote and no backslash, and short,
// reads in a dry run's JSON as in its text, so a JSON run of it tells no
// more, but for the voice and --out, whose JSON names what was taken.
const plain = (value) => (Array.isArray(value) ? value : [value]).every((v) => /^[\x20-\x7e]{0,1000}$/.test(v) && !/["\\]/.test(v));

test("the hostile set of I8 in every member of the parameters, a voice and steps to skip as lists too: none is taken for an option, none runs anything, none reaches the terminal raw, in a dry run's text and in its JSON", async () => {
  const jobs = [];
  for (const member of MEMBERS) {
    const base = member === "max-pause" ? { command: "clean", voice: "no-take.wav" } : member === "command" ? { voice: "no-take.wav" } : member === "hit" ? { voice: "no-take.wav", cues: "0,4", music: "no-music.wav" } : { voice: "no-take.wav", cues: "0,4" };
    const values = member === "voice" || member === "skip" ? [...HOSTILE, ...HOSTILE.map((v) => [v])] : HOSTILE;
    for (const value of values) {
      for (const json of member === "voice" || member === "out" || !plain(value) ? [false, true] : [false]) {
        const params = { ...base, [member]: value, "dry-run": true, ...(json ? { json: true } : {}) };
        // The tests' musicfit named, so a run with music meets its values,
        // as this repository is no install of voiceoverfit's.
        jobs.push(async () => ({ member, value, json, r: await runAsync(["--params", "-"], { input: JSON.stringify(params), env: musicfitEnv() }) }));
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
      if (member === "out") assert.equal(d.out, path.resolve(dir, value), label);
    }
  }
  assert.ok(!fs.existsSync(RAN));
  // A member that names a file took values of the set as names, so none was
  // refused whole for its type.
  for (const member of ["voice", "cues", "script", "video", "music", "words", "out"]) assert.ok(done.some((d) => d.member === member && d.r.status === 0), member);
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
