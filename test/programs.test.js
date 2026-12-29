"use strict";

// The programs a run starts, ffmpeg and ffprobe, and the musicfit --music
// runs, as a run finds them and asks them their versions before any work:
// what it says of one that cannot be started or does not answer as itself,
// which is only what is certain, and that one that answers, as a wrapper
// does, goes ahead.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { dir, run, take, CLI, FAKE_MUSICFIT, fakePackage } = require("./helpers");
// A note as VOICE.md writes it, as text (see report's prose).
const { prose } = require("../skills/voiceoverfit/scripts/lib/report");
// The kit's own version, which the run through npx its musicfit refusals
// suggest names.
const version = require("../skills/voiceoverfit/scripts/lib/version");
const programs = require("../skills/voiceoverfit/scripts/lib/programs");

const INSTALL = "brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg";
// How each message ends: for a program a variable names, and for one found.
const ADVICE = {
  FFMPEG_PATH: `Set FFMPEG_PATH to an ffmpeg that runs, or unset it and install one (${INSTALL}).`,
  FFPROBE_PATH: `Set FFPROBE_PATH to an ffprobe that runs, or unset it and install ffmpeg, which comes with ffprobe (${INSTALL}).`,
  ffmpeg: `Install ffmpeg (${INSTALL}) or set FFMPEG_PATH to an ffmpeg that runs.`,
  ffprobe: `Install ffmpeg, which comes with ffprobe (${INSTALL}), or set FFPROBE_PATH to an ffprobe that runs.`,
};
const VARIABLE = { ffmpeg: "FFMPEG_PATH", ffprobe: "FFPROBE_PATH" };
const ROLES = ["ffmpeg", "ffprobe"];
const posix = process.platform !== "win32";
const linux = process.platform === "linux";
const { FFMPEG_PATH, FFPROBE_PATH, ...base } = process.env;
// The real programs, as a shell finds them.
const real = (name) => (posix ? spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim() : "");
const hasFfmpeg = Boolean(real("ffmpeg") && real("ffprobe"));

// A folder of the stand-ins of a case, with a file in it for each program,
// from what `body` gives for its name.
function cases(root) {
  const at = (...names) => path.join(root, ...names);
  const put = (name, body, mode = 0o755) => {
    fs.mkdirSync(at(name), { recursive: true });
    for (const role of ROLES) {
      fs.writeFileSync(at(name, role), typeof body === "function" ? body(role) : body);
      fs.chmodSync(at(name, role), mode);
    }
  };
  return { at, put };
}

// What a run says of a file that ran when asked its version and did not
// answer, as the test sees it run the same way: the first line it printed,
// on its error output, else on its output, and how it ended.
function printed(file, role, env = base) {
  const r = spawnSync(file, ["-version"], { encoding: "utf8", env });
  const first = (text) =>
    String(text || "")
      .split(/\r?\n/)
      .find((line) => line.trim());
  const line = first(r.stderr);
  const how = r.signal ? `was stopped by ${r.signal}` : `exited with ${r.status}`;
  const words = line && r.status === 0 && !first(r.stdout) ? `it printed ${programs.quoted(line)} on its error output, nothing on its output, and exited with 0` : line || first(r.stdout) ? `it printed ${programs.quoted(line || first(r.stdout))} and ${how}` : r.signal ? `it was stopped by ${r.signal}` : `it printed nothing and exited with ${r.status}`;
  return `did not run as ${role}: ${words}`;
}

const lacking = (role, line) => `did not run as ${role}: the system could not start it, as an interpreter or a loader it needs is not there${line ? `; its first line is ${programs.quoted(line)}` : ""}`;

// A run in a folder of its own, with an empty TMPDIR: it ends with code 2,
// as a refusal before any work does (kit-lessons 7.23), where it ended with
// 1, or with `code` where the system was short of something to start the
// program, and the message, as JSON on stdout too, and leaves no out folder
// and nothing in TMPDIR. A message given as a pattern is one whose words the
// program prints in an order of its own.
function refuser(root, input) {
  let n = 0;
  return (env, args, message, { spawn = (a, options) => run(a, options), code = 2 } = {}) => {
    const folder = path.join(root, "runs", String(n++));
    const tmp = path.join(folder, "tmp");
    fs.mkdirSync(tmp, { recursive: true });
    const r = spawn([...args, input, "--out", path.join(folder, "out"), "--json"], { env: { ...base, ...env, TMPDIR: tmp } });
    const what = `${JSON.stringify(env)} ${args.join(" ")}`;
    // On the terminal after the kit's name, which a message that names the
    // kit first already has: "voiceoverfit needs ffmpeg" is not printed as
    // "voiceoverfit: voiceoverfit needs ffmpeg" (v9 round).
    if (message instanceof RegExp) {
      const source = message.source.replace(/^\^|\$$/g, "");
      assert.match(r.stderr, new RegExp(`^${/^voiceoverfit /.test(source) ? "" : "voiceoverfit: "}${source}\n$`), what);
      assert.match(JSON.parse(r.stdout).error, message, what);
    } else {
      assert.equal(r.stderr, `${message.startsWith("voiceoverfit ") ? "" : "voiceoverfit: "}${message}\n`, what);
      assert.deepEqual(JSON.parse(r.stdout), { ok: false, error: message }, what);
    }
    assert.doesNotMatch(r.stderr, /^voiceoverfit: voiceoverfit /, what);
    assert.equal(r.status, code, what);
    assert.deepEqual(fs.readdirSync(folder), ["tmp"], what);
    assert.deepEqual(fs.readdirSync(tmp), [], what);
  };
}

const message = (role, place, words, advice) => `voiceoverfit needs ${role}, and ${place}, ${words}. ${advice}`;
// The message for a program its variable points to.
const pointed = (role, file, words) => message(role, `${VARIABLE[role]} points to ${file}`, words.startsWith("where ") ? words : `which ${words}`, ADVICE[VARIABLE[role]]);

test("a line a program printed is quoted as it is, its control characters written out and a long one cut in its middle", () => {
  assert.equal(programs.quoted("ffmpeg: not found"), '"ffmpeg: not found"');
  assert.equal(programs.quoted("a\tb\rc\x1b[31m\u200bé日本"), '"a\\tb\\rc\\x1b[31m\\u200bé日本"');
  assert.equal(programs.quoted(`${"a".repeat(150)}${"b".repeat(100)}`), `"${"a".repeat(120)}...${"b".repeat(80)}"`);
  const said = (r) => programs.happened({ code: 0, signal: null, stdout: "", stderr: "", ...r });
  assert.equal(said({}), "it printed nothing and exited with 0");
  assert.equal(said({ code: 3, stderr: "\n  \nsomething went wrong\nmore\n", stdout: "an answer\n" }), 'it printed "something went wrong" and exited with 3');
  assert.equal(said({ stderr: "ffmpeg version 9.9\n" }), 'it printed "ffmpeg version 9.9" on its error output, nothing on its output, and exited with 0');
  assert.equal(said({ code: null, signal: "SIGKILL" }), "it was stopped by SIGKILL");
});

test("an ffmpeg or ffprobe that cannot be started or does not answer as itself when asked its version stops a run before any work, exit 2 as a refusal (where it exited 1, which makersmcp read as a run that began its work, v8 round), no out folder and nothing in TMPDIR, with its variable or the PATH that gave it, its path, and what the system or the program said", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the files that cannot be run are Linux's") }, async (t) => {
  const root = path.join(dir, "unstarted");
  const { at, put } = cases(root);
  const voice = take("unstarted.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const refused = refuser(root, voice);
  const asRoot = process.getuid() === 0;
  const found = { ffmpeg: real("ffmpeg"), ffprobe: real("ffprobe") };
  const bytes = { ffmpeg: fs.readFileSync(fs.realpathSync(found.ffmpeg)), ffprobe: fs.readFileSync(fs.realpathSync(found.ffprobe)) };
  const swap = (buffer, from, to) => {
    const i = buffer.indexOf(from, 0, "latin1");
    const copy = Buffer.from(buffer);
    copy.write(to, i, "latin1");
    return copy;
  };
  const elf = (b) => b.length > 64 && b.readUInt32BE(0) === 0x7f454c46;
  // A library each program needs and the loader that starts it, each with a
  // letter changed, so the system finds neither.
  const library = (role) => (/libavdevice\.so\.\d+/.exec(bytes[role].toString("latin1")) || [""])[0];
  const loader = (role) => (/\/lib[\w/.-]*\/ld-[\w.-]+\.so\.\d+/.exec(bytes[role].subarray(0, 4096).toString("latin1")) || [""])[0];
  const gone = (name) => `${name.slice(0, -1)}${name.endsWith("9") ? "8" : "9"}`;
  const linked = ROLES.every((role) => elf(bytes[role]) && library(role) && loader(role));
  if (linked) {
    put("libmiss", (role) => swap(bytes[role], library(role), library(role).replace("libavdevice", "libavdevicX")));
    put("noloader", (role) => swap(bytes[role], loader(role), gone(loader(role))));
  }
  // The other processor, by the number ELF gives it.
  const other = { x64: 183, arm64: 62 }[process.arch];
  if (other)
    put("arm", (role) => {
      const copy = Buffer.from(bytes[role]);
      copy.writeUInt16LE(other, 18);
      return copy;
    });
  put("pe", Buffer.concat([Buffer.from("4d5a90000300000004000000ffff0000b800000000000000400000000000000000", "hex"), Buffer.alloc(4096)]));
  put("macho", Buffer.concat([Buffer.from("cffaedfe07000001030000000200000000", "hex"), Buffer.alloc(4096)]));
  put("empty", "");
  put("text", "not a program\n");
  put("missing-interpreter", "#!/nonexistent/sh\n");
  put("unmarked", (role) => bytes[role], 0o644);
  put("others", (role) => bytes[role], 0o055);
  // A folder shared into a container, as Docker Desktop's are, can let a
  // file's owner run it on the bits for other users: no such case is made
  // there.
  const ownerRuns = (() => {
    try {
      fs.accessSync(at("others", ROLES[0]), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  })();
  for (const role of ROLES) fs.mkdirSync(at("folder", role), { recursive: true });
  for (const name of ["linkdir", "dangling", "loop"]) fs.mkdirSync(at(name), { recursive: true });
  for (const role of ROLES) {
    fs.symlinkSync(at("folder", role), at("linkdir", role));
    fs.symlinkSync(at("nowhere", role), at("dangling", role));
    fs.symlinkSync(at("loop", `${role}-b`), at("loop", role));
    fs.symlinkSync(at("loop", role), at("loop", `${role}-b`));
  }
  put("locked", (role) => bytes[role]);
  fs.writeFileSync(at("afile"), "x");
  put("silent", "#!/bin/sh\nexit 0\n");
  put("failing", "#!/bin/sh\necho 'something went wrong' >&2\nexit 3\n");
  put("crashing", "#!/bin/sh\nkill -SEGV $$\n");
  // Each program named by its variable, the other one the real one.
  const named = (folder, what) => {
    for (const role of ROLES) {
      const file = at(folder, role);
      const env = role === "ffmpeg" ? { FFMPEG_PATH: file, FFPROBE_PATH: found.ffprobe } : { FFMPEG_PATH: found.ffmpeg, FFPROBE_PATH: file };
      const words = what(file, role);
      if (!(words instanceof RegExp)) {
        refused(env, ["check"], pointed(role, file, words));
        continue;
      }
      const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      refused(env, ["check"], new RegExp(`^${escape(pointed(role, file, "\0")).replace("\0", words.source)}$`));
    }
  };
  const list = [
    ["nothing at the path", "nothing", () => "where there is none"],
    ["a path through a file", "afile", () => `where there is none, as ${at("afile")} is a file, not a folder`],
    ["a folder", "folder", () => "is a folder"],
    ["a link to a folder", "linkdir", () => "is a folder"],
    ["a link to nothing", "dangling", () => "is a link to a file that is not there"],
    ["a loop of links", "loop", () => "goes through a loop of links"],
    ["a file without the permission to run it", "unmarked", () => "is not executable"],
    ["a file only other users may run", "others", () => "may not be run: permission denied", asRoot ? "root may run it" : ownerRuns && "this filesystem lets the file's owner run it"],
    ["an empty file, which the shell runs and which prints nothing", "empty", (file, role) => `did not run as ${role}: it printed nothing and exited with 0`],
    ["a text file with no #! line", "text", printed],
    ["a script whose interpreter is not there", "missing-interpreter", (file, role) => lacking(role, "#!/nonexistent/sh")],
    ["a program whose loader the machine lacks", "noloader", (file, role) => lacking(role, null), !linked && "the system's ffmpeg names no loader"],
    ["a program that needs a shared library the machine lacks", "libmiss", printed, !linked && "the system's ffmpeg is not linked to libavdevice"],
    // Node starts a file the system cannot run with /bin/sh, as execvp does,
    // and the shell runs the parts of the file's first line side by side, so
    // their messages come in either order and at times on one line, which a
    // line over 200 characters shows with its middle cut out: only its start,
    // the program's path, is the same every time, and of a path that runs
    // past the cut, 120 characters in, as one in a long TMPDIR can, its first
    // 100 characters.
    // A machine that runs the other processor's programs through an emulator,
    // as the virtual machine Docker Desktop runs containers in can, starts it
    // there, and the run quotes what the emulator printed.
    [
      "a program for another processor",
      "arm",
      (file, role) => {
        const said = printed(file, role);
        if (!said.startsWith(`did not run as ${role}: it printed "${file.slice(0, 100)}`)) return said;
        return new RegExp(`did not run as ${role}: it printed "${file.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*" and exited with \\d+`);
      },
      !other && "needs an x86-64 or ARM64 machine",
    ],
    ["a Windows program", "pe", printed],
    ["a macOS program", "macho", printed],
    ["a program that says nothing when asked its version", "silent", (file, role) => `did not run as ${role}: it printed nothing and exited with 0`],
    ["a program that fails when asked its version", "failing", (file, role) => `did not run as ${role}: it printed "something went wrong" and exited with 3`],
    ["a program that crashes when asked its version", "crashing", (file, role) => `did not run as ${role}: it was stopped by SIGSEGV`],
  ];
  for (const [title, folder, what, skip] of list) await t.test(title, { skip }, () => named(folder, what));
  await t.test("a name that is not on PATH", () => {
    refused({ FFMPEG_PATH: "no-program-by-this-name" }, ["check"], `voiceoverfit needs ffmpeg, and FFMPEG_PATH names no-program-by-this-name, which is not on PATH. ${ADVICE.FFMPEG_PATH}`);
    refused({ FFPROBE_PATH: "no-program-by-this-name" }, ["check"], `voiceoverfit needs ffprobe, and FFPROBE_PATH names no-program-by-this-name, which is not on PATH. ${ADVICE.FFPROBE_PATH}`);
  });
  await t.test("a file in a folder this user may not enter", { skip: asRoot && "root enters any folder" }, (t2) => {
    fs.chmodSync(at("locked"), 0o000);
    try {
      // A folder shared into a container, as Docker Desktop's are, can let
      // its owner in whatever its bits say: no such case is made there.
      const entered = (() => {
        try {
          fs.accessSync(at("locked", ROLES[0]), fs.constants.X_OK);
          return true;
        } catch {
          return false;
        }
      })();
      if (entered) return t2.skip("this filesystem lets the folder's owner in");
      named("locked", () => "may not be run: permission denied");
    } finally {
      fs.chmodSync(at("locked"), 0o755);
    }
  });
  // On PATH, with nothing named: the system passes over a folder, a file this
  // user may not run and a link to nothing, and the first of them is named
  // when no program comes after them; it stops at the first file that ran
  // and did not answer.
  const onPath = (where, name, words) => `voiceoverfit needs ${name}, and the ${name} on PATH, ${at(where, name)}, ${words}. ${ADVICE[name]}`;
  await t.test("a PATH whose first match is a folder, with nothing after it, or a file that runs and does not answer", () => {
    refused({ PATH: at("folder") }, ["check"], onPath("folder", "ffmpeg", "is a folder"));
    refused({ PATH: `${at("dangling")}${path.delimiter}${at("unmarked")}` }, ["check"], onPath("dangling", "ffmpeg", "is a link to a file that is not there"));
    refused({ PATH: `${at("pe")}${path.delimiter}${base.PATH}` }, ["check"], onPath("pe", "ffmpeg", printed(at("pe", "ffmpeg"), "ffmpeg")));
    // ffmpeg found first on PATH, alone in its folder, and ffprobe after it.
    fs.mkdirSync(at("lone"), { recursive: true });
    fs.symlinkSync(fs.realpathSync(found.ffmpeg), at("lone", "ffmpeg"));
    refused({ PATH: [at("lone"), at("failing"), base.PATH].join(path.delimiter) }, ["check"], onPath("failing", "ffprobe", 'did not run as ffprobe: it printed "something went wrong" and exited with 3'));
  });
  await t.test("the ffprobe next to the ffmpeg FFMPEG_PATH names", () => {
    fs.mkdirSync(at("pair"), { recursive: true });
    fs.copyFileSync(at("failing", "ffprobe"), at("pair", "ffprobe"));
    fs.chmodSync(at("pair", "ffprobe"), 0o755);
    fs.symlinkSync(fs.realpathSync(found.ffmpeg), at("pair", "ffmpeg"));
    refused({ FFMPEG_PATH: at("pair", "ffmpeg") }, ["check"], `voiceoverfit needs ffprobe, and the ffprobe next to ${at("pair", "ffmpeg")}, ${at("pair", "ffprobe")}, did not run as ffprobe: it printed "something went wrong" and exited with 3. Set FFPROBE_PATH to an ffprobe that runs.`);
  });
  // A file system mounted noexec, in a mount namespace of its own, where the
  // run is root of a user namespace.
  const mount = at("noexec");
  fs.mkdirSync(mount, { recursive: true });
  const namespaced = spawnSync("unshare", ["-rm", "sh", "-c", 'mount -t tmpfs -o noexec,size=1m tmpfs "$1"', "sh", mount], { encoding: "utf8" }).status === 0;
  await t.test("a file on a file system mounted noexec", { skip: !namespaced && "needs unshare to mount a file system of its own" }, () => {
    // Room for a static build, as the pinned 9.0.2's 173 MB ffmpeg is.
    const inside = (role, mode) => (args, options) => spawnSync("unshare", ["-rm", "sh", "-c", 'mount -t tmpfs -o noexec,size=512m tmpfs "$1" && cp "$2" "$1/$3" && chmod "$4" "$1/$3" && shift 4 && exec "$@"', "sh", mount, fs.realpathSync(found[role]), role, mode, process.execPath, CLI, ...args], { encoding: "utf8", timeout: 600_000, ...options });
    for (const [mode, what] of [["755", "may not be run: permission denied"], ["644", "is not executable"]]) {
      refused({ FFMPEG_PATH: path.join(mount, "ffmpeg"), FFPROBE_PATH: found.ffprobe }, ["check"], pointed("ffmpeg", path.join(mount, "ffmpeg"), what), { spawn: inside("ffmpeg", mode) });
      refused({ FFMPEG_PATH: found.ffmpeg, FFPROBE_PATH: path.join(mount, "ffprobe") }, ["check"], pointed("ffprobe", path.join(mount, "ffprobe"), what), { spawn: inside("ffprobe", mode) });
    }
  });
  // With no file descriptor left for the pipes of the first program it
  // starts: a node that holds all it may but three.
  await t.test("no file descriptor left to start a program with", () => {
    const hold = at("hold-fds.js");
    fs.writeFileSync(hold, 'const fs = require("node:fs");\nconst held = [];\ntry {\n  for (;;) held.push(fs.openSync(__filename, "r"));\n} catch {}\nfor (let i = 0; i < 3; i++) fs.closeSync(held.pop());\n');
    const limited = (args, options) => spawnSync("sh", ["-c", 'ulimit -n 256 && exec "$@"', "sh", process.execPath, "-r", hold, CLI, ...args], { encoding: "utf8", timeout: 600_000, ...options });
    refused({}, ["check"], "voiceoverfit could not start ffmpeg: too many open files. Raise the limit on open files (ulimit -n) and run it again.", { spawn: limited, code: 1 });
  });
  // An environment too large to start a program with: one variable of
  // 140,000 bytes, set inside the run, as a node given it whole would not
  // start. It ends with 1, as --help and the README say (v9 round: they
  // named none but a system short of open files, processes or memory, or
  // a program that does not answer in time).
  await t.test("an environment too large to start a program with", () => {
    const big = at("big-env.js");
    fs.writeFileSync(big, 'process.env.VOICEOVERFIT_TEST_BIG = "x".repeat(140000);\n');
    const sized = (args, options) => spawnSync(process.execPath, ["-r", big, CLI, ...args], { encoding: "utf8", timeout: 600_000, ...options });
    refused({}, ["check"], "voiceoverfit could not start ffmpeg: its environment is too large. Run it with fewer or shorter environment variables.", { spawn: sized, code: 1 });
  });
});

test("an ffmpeg found nowhere on PATH, or an ffprobe found nowhere beside the ffmpeg on it, stops a run before any work with exit 2, as a refusal, saying how to get one (item 4 of the v8 rechecks: no test ran that refusal, and taking its exit code back passed every test)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "PATH is a list of folders here") }, () => {
  const root = path.join(dir, "nowhere");
  const voice = take("nowhere.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const refused = refuser(root, voice);
  const empty = path.join(root, "empty");
  fs.mkdirSync(empty, { recursive: true });
  refused({ PATH: empty }, ["check"], "voiceoverfit needs ffmpeg. Install it (brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg) or set FFMPEG_PATH to it.");
  // ffmpeg alone on PATH, a link to it, with no ffprobe beside it.
  const lone = path.join(root, "lone");
  fs.mkdirSync(lone, { recursive: true });
  fs.symlinkSync(fs.realpathSync(real("ffmpeg")), path.join(lone, "ffmpeg"));
  refused({ PATH: lone }, ["check"], "voiceoverfit needs ffprobe, which comes with ffmpeg. Install it (brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg) or set FFMPEG_PATH to it. Set FFPROBE_PATH when it sits somewhere else.");
});

test("an ffmpeg that gives no answer in time when asked its version is stopped once the time is up, and the run stops saying only that, with no advice to install one", { skip: !posix && "the stand-ins are shell scripts" }, async () => {
  const ffmpeg = require("../skills/voiceoverfit/scripts/lib/ffmpeg");
  const file = path.join(dir, "late", "ffmpeg");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const saved = process.env.FFMPEG_PATH;
  try {
    process.env.FFMPEG_PATH = file;
    const started = Date.now();
    // It may answer on another try: no refusal, so the run ends with 1.
    await assert.rejects(ffmpeg.ready(500), (err) => err.message === `voiceoverfit could not check ffmpeg, ${file}: it gave no answer in 0.5 s when asked its version, as on a machine short of memory. Run voiceoverfit again.` && err.exitCode === undefined);
    assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
  } finally {
    if (saved === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = saved;
  }
});

test("a wrapper in ffmpeg's place that answers as ffmpeg goes ahead: with no #! line, and when its shell first says something of a line it goes past; a program a run checked that the system cannot start during the work says what the system said", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the wrappers are Linux shell scripts") }, () => {
  const root = path.join(dir, "wrappers");
  fs.mkdirSync(root, { recursive: true });
  const voice = take("wrapped.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const wrap = (shape, role, target) => {
    const file = path.join(root, shape, role);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${shape === "unmarked" ? "" : "#!/bin/sh\n"}${shape === "warns" ? "no-such-command-of-a-wrapper\n" : ""}exec ${JSON.stringify(target)} "$@"\n`, { mode: 0o755 });
    return file;
  };
  for (const shape of ["unmarked", "warns"]) {
    const env = { ...base, FFMPEG_PATH: wrap(shape, "ffmpeg", real("ffmpeg")), FFPROBE_PATH: wrap(shape, "ffprobe", real("ffprobe")) };
    const r = run(["check", voice, "--out", path.join(root, `${shape}-check`)], { env });
    assert.ok(r.status === 0 || r.status === 1, r.stderr);
    assert.ok(fs.existsSync(path.join(root, `${shape}-check`, "check.json")), r.stderr);
  }
  const failure = (code) => programs.startFailure("/opt/ffmpeg/ffprobe", Object.assign(new Error(`spawn /opt/ffmpeg/ffprobe ${code}`), { code, errno: -require("node:os").constants.errno[code], syscall: "spawn /opt/ffmpeg/ffprobe" })).message;
  assert.equal(failure("EMFILE"), "voiceoverfit could not start ffprobe: too many open files. Raise the limit on open files (ulimit -n) and run it again.");
  assert.equal(failure("EACCES"), "voiceoverfit could not start ffprobe, /opt/ffmpeg/ffprobe, again: permission denied. Check that it is still there and may be run, and run voiceoverfit again.");
});

test("an ffprobe or an ffmpeg that a run found before any work and that goes missing during it is said to, with what the system said, where the take was said to be not there, as that message says \"no such file or directory\", and judged by its words (v12 second round, beside items 0, 5, 11 and 18 of the v12 first rechecks)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the stand-ins are shell scripts") }, () => {
  const root = path.join(dir, "gone");
  const voice = take("gone.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  // A stand-in that answers its version as the real one and is then no
  // longer there, as one taken away while the run works.
  const gone = (role) => {
    const file = path.join(root, role, role);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = "-version" ]; then rm -f "$0"; fi\nexec ${JSON.stringify(real(role))} "$@"\n`, { mode: 0o755 });
    return file;
  };
  for (const role of ROLES) {
    const file = gone(role);
    const env = { ...base, FFMPEG_PATH: role === "ffmpeg" ? file : real("ffmpeg"), FFPROBE_PATH: role === "ffprobe" ? file : real("ffprobe") };
    const r = run(["check", voice, "--out", path.join(root, `${role}-check`)], { env });
    assert.equal(r.status, 1, `${role}: ${r.stderr}`);
    assert.equal(r.stderr.trim().split("\n").pop(), `voiceoverfit could not start ${role}, ${file}, again: no such file or directory. Check that it is still there and may be run, and run voiceoverfit again.`, role);
  }
});

test("the musicfit --music runs is asked its version before any work, and one that does not answer with one stops the run with where it was found and what it printed (the sixth fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the stand-ins are scripts") }, () => {
  const root = path.join(dir, "musicfit-unstarted");
  fs.mkdirSync(root, { recursive: true });
  const voice = take("musicfit-unstarted.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const track = path.join(root, "track.wav");
  fs.copyFileSync(voice, track);
  const script = path.join(root, "musicfit.js");
  fs.writeFileSync(script, 'process.stderr.write("Error: Cannot find module \'./lib/audio\'\\n");\nprocess.exit(1);\n');
  // A package that names musicfit and this script, as voiceoverfit asks of the musicfit it runs.
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "musicfit", bin: { musicfit: "musicfit.js" } }));
  const refused = refuser(root, voice);
  refused({ VOICEOVERFIT_MUSICFIT: root }, ["--cues", "0,2", "--music", track], `voiceoverfit needs musicfit for --music, and VOICEOVERFIT_MUSICFIT points to ${fs.realpathSync(script)}, which did not run as musicfit: it printed "Error: Cannot find module './lib/audio'" and exited with 1. Run voiceoverfit from npm, with npx voiceoverfit@${version} or after npm install voiceoverfit@${version}, which installs musicfit with it, or set VOICEOVERFIT_MUSICFIT to the whole path of an installed musicfit package's folder.`);
  refused({ VOICEOVERFIT_MUSICFIT: script }, ["--cues", "0,2", "--music", track, "--dry-run"], `voiceoverfit needs musicfit for --music, and VOICEOVERFIT_MUSICFIT points to ${fs.realpathSync(script)}, which did not run as musicfit: it printed "Error: Cannot find module './lib/audio'" and exited with 1. Run voiceoverfit from npm, with npx voiceoverfit@${version} or after npm install voiceoverfit@${version}, which installs musicfit with it, or set VOICEOVERFIT_MUSICFIT to the whole path of an installed musicfit package's folder.`);
});

test("a program that prints a line of its own on its output before its version, as a wrapper can, stops a run before any work, since that line would go into every sound and report the run reads from it; one that prints the version and exits with an error does too, and one that says something on its error output goes ahead (the seventh fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the stand-ins are Linux shell scripts") }, () => {
  const root = path.join(dir, "chatty");
  const voice = take("chatty.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const stand = (name, body) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { mode: 0o755 });
    return file;
  };
  const refused = refuser(root, voice);
  for (const role of ROLES) {
    const chatty = stand(`out/${role}`, `#!/bin/sh\necho "Using ${real(role)}"\nexec ${JSON.stringify(real(role))} "$@"\n`);
    refused({ [VARIABLE[role]]: chatty }, ["check"], `voiceoverfit needs ${role}, and ${VARIABLE[role]} points to ${chatty}, which printed "Using ${real(role)}" on its output before its version: that line would go into everything voiceoverfit reads from it. ${ADVICE[VARIABLE[role]]}`);
    const failing = stand(`failing/${role}`, `#!/bin/sh\necho "${role} version 9.9"\nexit 1\n`);
    refused({ [VARIABLE[role]]: failing }, ["check"], `voiceoverfit needs ${role}, and ${VARIABLE[role]} points to ${failing}, which did not run as ${role}: it printed "${role} version 9.9" and exited with 1. ${ADVICE[VARIABLE[role]]}`);
  }
  // On its error output, as a shell's warning: it goes ahead.
  const env = { ...base, FFMPEG_PATH: stand("err/ffmpeg", `#!/bin/sh\necho "a word on the error output" >&2\nexec ${JSON.stringify(real("ffmpeg"))} "$@"\n`) };
  const r = run(["check", voice, "--out", path.join(root, "err-check")], { env });
  assert.ok(fs.existsSync(path.join(root, "err-check", "check.json")), r.stderr);
});

test("with no PATH at all a run looks for ffmpeg and ffprobe where the system does, in /usr/bin and /bin, and finds them there (the seventh fix round)", { skip: (ROLES.some((name) => !fs.existsSync(`/usr/bin/${name}`)) && "needs /usr/bin/ffmpeg and /usr/bin/ffprobe") || (!linux && "the system's default path is Linux's here") }, () => {
  const { PATH, ...none } = base;
  const saved = process.env.PATH;
  delete process.env.PATH;
  try {
    assert.deepEqual(programs.folders(), ["/usr/bin", "/bin"]);
  } finally {
    process.env.PATH = saved;
  }
  const voice = take("no-path.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const r = spawnSync(process.execPath, [CLI, "check", voice, "--out", path.join(dir, "no-path-check")], { encoding: "utf8", cwd: dir, env: none, timeout: 300000 });
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, "no-path-check", "check.json")), r.stderr);
});

test("a musicfit for --music that exits with 0 and prints no version is refused before any work (the seventh fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the stand-ins are scripts") }, () => {
  const root = path.join(dir, "musicfit-silent");
  fs.mkdirSync(root, { recursive: true });
  const voice = take("musicfit-silent.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const track = path.join(root, "track.wav");
  fs.copyFileSync(voice, track);
  const script = path.join(root, "musicfit.js");
  fs.writeFileSync(script, "process.exit(0);\n");
  // A package that names musicfit and this script, as voiceoverfit asks of the musicfit it runs.
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "musicfit", bin: { musicfit: "musicfit.js" } }));
  refuser(root, voice)({ VOICEOVERFIT_MUSICFIT: root }, ["--cues", "0,2", "--music", track], `voiceoverfit needs musicfit for --music, and VOICEOVERFIT_MUSICFIT points to ${fs.realpathSync(script)}, which did not run as musicfit: it printed nothing and exited with 0. Run voiceoverfit from npm, with npx voiceoverfit@${version} or after npm install voiceoverfit@${version}, which installs musicfit with it, or set VOICEOVERFIT_MUSICFIT to the whole path of an installed musicfit package's folder.`);
});

test("an ffmpeg kept to the formats users' files come in, as a hosted service's guard keeps it, reads a video's sound, which goes from one ffmpeg to the next in Matroska, and a file of a format it will not open is said to be that, never damaged (the seventh fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the stand-ins are Linux shell scripts") }, () => {
  const root = path.join(dir, "kept");
  fs.mkdirSync(root, { recursive: true });
  // As the guards do: a format whitelist given to every input, without NUT.
  const formats = "aac,matroska,mov,mp3,mp4,wav,f32le,flac,ogg,webm";
  const guard = path.join(root, "ffmpeg");
  fs.writeFileSync(guard, `#!/bin/bash\nargs=()\nfor a in "$@"; do\n  if [ "$a" = "-i" ]; then args+=(-format_whitelist ${formats}); fi\n  args+=("$a")\ndone\nexec ${JSON.stringify(real("ffmpeg"))} "\${args[@]}"\n`, { mode: 0o755 });
  const env = { ...base, FFMPEG_PATH: guard, FFPROBE_PATH: real("ffprobe") };
  const voice = take("kept.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002 });
  const video = path.join(root, "kept.mp4");
  const made = spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10:d=6", "-i", voice, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const r = run(["check", video, "--out", path.join(root, "kept-check")], { env });
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  assert.ok(fs.existsSync(path.join(root, "kept-check", "check.json")), r.stderr);
  // An AIFF file, which that ffmpeg will not open. A NUT file, which it
  // also left out, is a format voiceoverfit does not read, refused before
  // ffmpeg sees it (V20 of the injection audit of 2026-11-23).
  const nut = path.join(root, "kept.nut");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-c:a", "pcm_s16le", nut]).status, 0);
  const notRead = run(["check", nut, "--out", path.join(root, "kept-nut")], { env });
  assert.equal(notRead.status, 2, notRead.stderr);
  assert.match(notRead.stderr, /^voiceoverfit: Cannot read kept\.nut: voiceoverfit reads sound and video in WAV /);
  const aiff = path.join(root, "kept.aiff");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-c:a", "pcm_s16be", aiff]).status, 0);
  const n = run(["check", aiff, "--out", path.join(root, "kept-aiff")], { env });
  const { readError } = require("../skills/voiceoverfit/scripts/lib/ffmpeg");
  assert.equal(n.status, 1, n.stdout);
  // ffmpeg 4.4 and 8 name the demuxer the whitelist refused, nut, and the
  // pinned 9.0.2 names none ("[in#0 @ ...] Format not on whitelist"), so the
  // message names the format where ffmpeg does, and where it does not, says
  // it may be the file's or voiceoverfit's own Matroska, with a way out
  // for each, by the version of the ffmpeg this test runs (the twenty-first
  // fix round, where it took either message on every ffmpeg).
  const major = Number((/^ffmpeg version n?(\d+)/.exec(spawnSync(real("ffmpeg"), ["-version"], { encoding: "utf8" }).stdout) || [])[1]);
  if (major < 9) assert.match(n.stderr, /^voiceoverfit: Cannot read kept\.aiff: the ffmpeg this run uses will not open the aiff format, as its whitelist of formats leaves it out \("Format not on whitelist"\)\. That is how that ffmpeg is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ffmpeg that opens this one with FFMPEG_PATH; a clean or a fit with a video also needs one that opens MP4, which they write and read back\.$/m);
  else assert.match(n.stderr, /^voiceoverfit: Cannot read kept\.aiff: the ffmpeg this run uses will not open its format, as its whitelist of formats leaves it out \("Format not on whitelist"\)\. That is how that ffmpeg is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ffmpeg that opens this one with FFMPEG_PATH; a clean or a fit with a video also needs one that opens MP4, which they write and read back\.$/m);
  // What it says of what ffmpeg printed with no call to tell whose format
  // it refused, naming no demuxer, whatever runs the test.
  assert.match(readError("/x/clip.mp4", "[in#0 @ 0x55d0] Format not on whitelist 'mov,mp4'\nError opening input files: Invalid argument\n", { given: true }).message, /^Cannot read clip\.mp4: the ffmpeg this run uses will not open its format, or the format voiceoverfit hands the sound on in between two ffmpegs, as its whitelist of formats leaves it out/);
  // Whose format it was is told by the call that refused it, the one that
  // read the file or the one that read voiceoverfit's pipe, never by the
  // file's name (kit-lessons 2.11): a Matroska file named .mp4, refused as
  // it is read, is said to be of a format that ffmpeg will not open, where
  // its name had it called voiceoverfit's own (v12 round, D29); and the
  // format of the pipe the call read is the one named, also where ffmpeg
  // names no demuxer, as 9.0.2 names none (v12 second round).
  const refused = (pipeIn, said = "[matroska,webm @ 0x55d0] Format not on whitelist 'mov,mp4'") => Object.assign(new Error("Invalid argument"), { said: `${said}\nError opening input files: Invalid argument`, pipeIn });
  assert.match(readError("/x/clip.mp4", refused(false)).message, /^Cannot read clip\.mp4: the ffmpeg this run uses will not open the matroska format, as its whitelist of formats leaves it out/);
  assert.match(readError("/x/clip.mp4", refused(false, "[in#0 @ 0x55d0] Format not on whitelist 'mov,mp4'")).message, /^Cannot read clip\.mp4: the ffmpeg this run uses will not open its format, as its whitelist of formats leaves it out/);
  assert.match(readError("/x/clip.mkv", refused("matroska")).message, /^Cannot read clip\.mkv: the ffmpeg this run uses will not open matroska, the format voiceoverfit hands a video's sound on in between two ffmpegs/);
  assert.match(readError("/x/clip.mp3", refused("wav", "[in#0 @ 0x55d0] Format not on whitelist 'mp3'")).message, /^Cannot read clip\.mp3: the ffmpeg this run uses will not open wav, the format voiceoverfit hands a file's sound on in between two ffmpegs/);
  // Raw floats are voiceoverfit's own sound, handed to ffmpeg by itself.
  assert.match(readError("/x/clip.wav", refused("f32le", "[in#0 @ 0x55d0] Format not on whitelist 'wav'")).message, /^the ffmpeg this run uses will not open f32le, the raw floats in which voiceoverfit hands ffmpeg the sound it works on, as its whitelist/);
});

test("which format an ffmpeg kept to some formats refused, the file's or the one voiceoverfit hands a sound on in between two ffmpegs, is told by the call that refused it, on every ffmpeg; and a take that is no video has its loudness measured through such an ffmpeg that leaves Matroska out, as it was before every take's sound went through Matroska to the meter, where check, clean and a fit of a WAV take there ended with ffmpeg's closing words and exit 1 (v12 second round, items 1 and 9 of the v12 first rechecks; v12 third round, items 0 and 3 of the v12 second rechecks)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the stand-ins are Linux shell scripts") }, () => {
  const root = path.join(dir, "kept-nomkv");
  fs.mkdirSync(root, { recursive: true });
  // As a guard does, with no Matroska and no WebM on its list.
  const guard = path.join(root, "ffmpeg");
  fs.writeFileSync(guard, `#!/bin/bash\nargs=()\nfor a in "$@"; do\n  if [ "$a" = "-i" ]; then args+=(-format_whitelist aac,mov,mp3,mp4,wav,f32le,flac,ogg); fi\n  args+=("$a")\ndone\nexec ${JSON.stringify(real("ffmpeg"))} "\${args[@]}"\n`, { mode: 0o755 });
  const env = { ...base, FFMPEG_PATH: guard, FFPROBE_PATH: real("ffprobe") };
  const voice = take("nomkv.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002 });
  // A WAV take is read and measured, as the same take is with no guard.
  const own = (args, out) => {
    const r = run([...args, "--out", path.join(root, out)], { env });
    assert.ok(r.status === 0 || r.status === 1, `${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  own(["check", voice], "nomkv-check");
  const plain = run(["check", voice, "--out", path.join(root, "plain-check")], { env: { ...base, FFMPEG_PATH: real("ffmpeg"), FFPROBE_PATH: real("ffprobe") } });
  const strip = (file) => { const j = JSON.parse(fs.readFileSync(file, "utf8")); delete j.sums; return j; };
  assert.deepEqual(strip(path.join(root, "nomkv-check", "check.json")), strip(path.join(root, "plain-check", "check.json")));
  assert.equal(own(["clean", voice], "nomkv-clean").status, 0);
  assert.equal(own([voice, "--cues", "0,3"], "nomkv-fit").status, 0);
  // A video's sound goes to the second ffmpeg in Matroska, which this one
  // refuses at that pipe: said to be voiceoverfit's own format.
  const video = path.join(root, "nomkv.mp4");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10:d=6", "-i", voice, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]).status, 0);
  const v = run(["check", video, "--out", path.join(root, "nomkv-video")], { env });
  assert.equal(v.status, 1, v.stderr);
  assert.match(v.stderr, /^voiceoverfit: Cannot read nomkv\.mp4: the ffmpeg this run uses will not open matroska, the format voiceoverfit hands a video's sound on in between two ffmpegs, as its whitelist of formats leaves it out \("Format not on whitelist"\)\. That is how that ffmpeg is set up, not a fault of the file: give voiceoverfit an ffmpeg that opens matroska with FFMPEG_PATH\.$/m);
  // A take in Matroska, refused as it is read, under a name that ends in
  // .mkv and one that ends in .mp4: said to be the file's own format, named
  // where ffmpeg names its demuxer, as 4.4 and 8 do and 9.0.2 does not.
  const major = Number((/^ffmpeg version n?(\d+)/.exec(spawnSync(real("ffmpeg"), ["-version"], { encoding: "utf8" }).stdout) || [])[1]);
  // An ffmpeg that will not open raw floats, the format voiceoverfit hands
  // ffmpeg the sound it works on in: said so where a clean hands it some,
  // where once the meter took them no more it said only "Error opening
  // input: Invalid argument" (v12 third round, beside items 0, 3 and 11 of
  // the v12 second rechecks).
  const noRaw = path.join(root, "noraw", "ffmpeg");
  fs.mkdirSync(path.dirname(noRaw), { recursive: true });
  fs.writeFileSync(noRaw, fs.readFileSync(guard, "utf8").replace("aac,mov,mp3,mp4,wav,f32le,flac,ogg", "aac,matroska,mov,mp3,mp4,wav,flac,ogg,webm"), { mode: 0o755 });
  const nr = run(["clean", voice, "--out", path.join(root, "noraw-clean")], { env: { ...env, FFMPEG_PATH: noRaw } });
  assert.equal(nr.status, 1, nr.stderr);
  assert.ok(nr.stderr.includes('voiceoverfit: the ffmpeg this run uses will not open f32le, the raw floats in which voiceoverfit hands ffmpeg the sound it works on, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the file: give voiceoverfit an ffmpeg that opens f32le with FFMPEG_PATH.'), nr.stderr);
  // One that will not open WAV, the format a file's sound goes to the
  // meter in: the meter reads it again as raw floats, the first ffmpeg's
  // rate, channels and layout from its WAV header, so an MP3 take is
  // checked as with no whitelist, and a FLAC take of FC and LFE has its
  // LFE left out as there, where a0b6d21 measured such takes there (v12
  // third round, beside items 0 and 3 of the v12 second rechecks).
  const noWav = path.join(root, "nowav", "ffmpeg");
  fs.mkdirSync(path.dirname(noWav), { recursive: true });
  fs.writeFileSync(noWav, fs.readFileSync(guard, "utf8").replace("aac,mov,mp3,mp4,wav,f32le,flac,ogg", "aac,matroska,mov,mp3,mp4,f32le,flac,ogg,webm"), { mode: 0o755 });
  const mp3 = path.join(root, "nowav.mp3");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-c:a", "libmp3lame", "-b:a", "128k", mp3]).status, 0);
  const flac = path.join(root, "nowav-fclfe.flac");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-filter_complex", "[0:a]asplit=2[a][b];[b]volume=0.5[c];[a][c]join=inputs=2:channel_layout=FC+LFE", flac]).status, 0);
  // A MOV laid out as LFE and FC, in the order the file keeps them, whose
  // layout the first ffmpeg's WAV header cannot name: the raw floats are
  // given the layout ffprobe reads in the file, as the WAV is (v12 fourth
  // round, items 0 and 6 of the v12 third rechecks).
  const lfefc = path.join(root, "nowav-lfefc.mov");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-filter_complex", "[0:a]asplit=2[a][b];[b]volume=0.5[c];[a][c]join=inputs=2:channel_layout=FC+LFE,channelmap=map=1|0:channel_layout=LFE+FC", "-c:a", "pcm_s16le", lfefc]).status, 0);
  for (const [file, name] of [[mp3, "nowav-mp3"], [flac, "nowav-flac"], [lfefc, "nowav-lfefc"]]) {
    const nw = run(["check", file, "--out", path.join(root, `${name}-check`)], { env: { ...env, FFMPEG_PATH: noWav } });
    assert.ok(nw.status === 0 || nw.status === 1, nw.stderr);
    const fine = run(["check", file, "--out", path.join(root, `${name}-fine`)], { env: { ...env, FFMPEG_PATH: real("ffmpeg") } });
    assert.deepEqual(strip(path.join(root, `${name}-check`, "check.json")), strip(path.join(root, `${name}-fine`, "check.json")), name);
  }
  // A FLAC with no sample in it: the first ffmpeg writes a WAV header and
  // nothing after it, which the raw floats such an ffmpeg is handed then
  // leave out, so the meter is refused it as giving no sound, as it is
  // through WAV, where the header counted as sound would have it measured
  // at peaks of 0 dB (v12 fourth round, item 8 of the v12 third rechecks).
  const empty = path.join(root, "nowav-empty.flac");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "0", "-c:a", "flac", empty]).status, 0);
  const meter = `require(${JSON.stringify(path.resolve(__dirname, "../skills/voiceoverfit/scripts/lib/ffmpeg.js"))}).loudness(process.argv[1], {}).then((r) => console.log(JSON.stringify(r)), (e) => console.log(e.message));`;
  for (const ff of [noWav, real("ffmpeg")]) {
    const m = spawnSync(process.execPath, ["-e", meter, empty], { encoding: "utf8", env: { ...env, FFMPEG_PATH: ff } });
    assert.equal(m.stdout.trim(), "Cannot read nowav-empty.flac: the ffmpeg this run uses read the stretch of its sound from 0.00 s without an error, but gave no sound for it.", `${ff}: ${m.stdout}${m.stderr}`);
  }
  // A clean and a fit read back the WAV they write, which such an ffmpeg
  // will not open, only for what check of it reads: they write their files,
  // that voice.wav's room tone and hum not measured, as check of it through
  // that ffmpeg reads nothing, and a note says why, where they stopped with
  // exit code 1 and wrote nothing, though a0b6d21 cleaned and fitted the same
  // take there (v12 fifth round, item 0 of the v12 fourth rechecks). A
  // video's MP4, which a fit and a clean of a video read back, is said to be
  // a file the run wrote, with another ffmpeg as the way out, where the
  // message sent the user to give the sound in a format it opens, such as
  // WAV, the one it had refused, and a fit's mix put under the picture ended
  // with ffmpeg's closing words (v12 fourth round, items 1, 10 and 16 of the
  // v12 third rechecks).
  const ownSaid = (name, format) => `voiceoverfit: Cannot read ${name}, a file this run wrote and reads back to measure it: the ffmpeg this run uses will not open ${major < 9 ? format : "its format"}, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the file: a clean and a fit read back the WAV they write, and for a video the MP4, so give voiceoverfit an ffmpeg that opens both with FFMPEG_PATH.`;
  const unread = (after, tool = "ffmpeg") => `The ${tool} this run uses will not open WAV, as its whitelist of formats leaves it out ("Format not on whitelist"), so voice.wav was not read back to measure it: its room tone${after ? " after" : ""} is not measured, and a check of voice.wav needs an ffmpeg and an ffprobe that open WAV.`;
  for (const [args, out, report, after] of [[["clean", mp3], "nowav-own-clean", "clean.json", true], [[mp3, "--cues", "0,3"], "nowav-own-fit", "cues.json", false]]) {
    const r = run([...args, "--out", path.join(root, out)], { env: { ...env, FFMPEG_PATH: noWav } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(unread(after)), r.stdout);
    const j = JSON.parse(fs.readFileSync(path.join(root, out, report), "utf8"));
    assert.deepEqual(j.notes.filter((n) => / this run uses will not open WAV/.test(n)), [unread(after)], out);
    assert.equal(after ? j.room.after : j.room, null, out);
    const md = fs.readFileSync(path.join(root, out, "VOICE.md"), "utf8");
    assert.ok(md.includes(`- ${prose(unread(after))}`), md);
    assert.ok(md.includes("and voice.wav was not read back to measure it, as a note below says."), md);
    assert.match(md, /\| Room tone at the new loudness \| -?\d+ dBFS \| not measured \|/);
    for (const f of ["voice.wav", "wave.png", "VOICE.md"]) assert.ok(fs.existsSync(path.join(root, out, f)), `${out}/${f}`);
    // Read through an ffmpeg that opens WAV, the voice.wav it wrote checks.
    const c = run(["check", path.join(root, out, "voice.wav"), "--out", path.join(root, `${out}-check`)], { env });
    assert.equal(c.status, 0, c.stderr);
  }
  // A take with a mains hum: the hum after is not measured either, as the
  // note and the hum row say; and through an ffprobe kept to formats without
  // WAV too, as a hosted guard's can be, its probe of the voice.wav written
  // is refused as the read of it is, and gives the same.
  const humMp3 = path.join(root, "nowav-hum.mp3");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", take("nowav-hum.wav", { seconds: 8, spans: [[0.5, 2.6], [3.3, 5.6], [6.2, 7.6]], noise: 0.002, hum: 0.01 }), "-c:a", "libmp3lame", "-b:a", "128k", humMp3]).status, 0);
  // The note names the program whose call refused it: an ffprobe kept so,
  // as it reads the voice.wav first, where the note said the ffmpeg (v12
  // sixth round, item 4 of the v12 fifth rechecks).
  const unreadHum = (after, tool = "ffmpeg") => `The ${tool} this run uses will not open WAV, as its whitelist of formats leaves it out ("Format not on whitelist"), so voice.wav was not read back to measure it: its room tone and its hum${after ? " after" : ""} are not measured, and a check of voice.wav needs an ffmpeg and an ffprobe that open WAV.`;
  const noWavProbe = path.join(root, "nowavprobe", "ffprobe");
  fs.mkdirSync(path.dirname(noWavProbe), { recursive: true });
  fs.writeFileSync(noWavProbe, `#!/bin/bash\nexec ${JSON.stringify(real("ffprobe"))} -format_whitelist aac,matroska,mov,mp3,mp4,f32le,flac,ogg,webm "$@"\n`, { mode: 0o755 });
  for (const [probe, out, tool] of [[real("ffprobe"), "nowav-hum-clean", "ffmpeg"], [noWavProbe, "nowav-hum-probe-clean", "ffprobe"]]) {
    const r = run(["clean", humMp3, "--out", path.join(root, out)], { env: { ...env, FFMPEG_PATH: noWav, FFPROBE_PATH: probe } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(unreadHum(true, tool)), r.stdout);
    const k = JSON.parse(fs.readFileSync(path.join(root, out, "clean.json"), "utf8"));
    assert.equal(k.hum.afterNotMeasured, true, out);
    assert.match(fs.readFileSync(path.join(root, out, "VOICE.md"), "utf8"), /\| 50 Hz hum \| -?\d+ dBFS \| not measured \|/);
  }
  const humFit = run([humMp3, "--cues", "0,3,6", "--out", path.join(root, "nowav-hum-fit")], { env: { ...env, FFMPEG_PATH: noWav, FFPROBE_PATH: noWavProbe } });
  assert.equal(humFit.status, 0, humFit.stderr);
  assert.ok(humFit.stdout.includes(unreadHum(false, "ffprobe")), humFit.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "nowav-hum-fit", "cues.json"), "utf8")).hum.afterNotMeasured, true);
  // An ffprobe kept so beside an ffmpeg that opens WAV, as FFPROBE_PATH can
  // name one: a clean's note names the ffprobe, and a WAV take refused by it
  // is sent to FFPROBE_PATH, where both named the ffmpeg and sent the user
  // to FFMPEG_PATH, which changes nothing there (v12 sixth round, item 4 of
  // the v12 fifth rechecks).
  const probeOnly = { ...env, FFMPEG_PATH: real("ffmpeg"), FFPROBE_PATH: noWavProbe };
  const po = run(["clean", mp3, "--out", path.join(root, "nowav-probe-only")], { env: probeOnly });
  assert.equal(po.status, 0, po.stderr);
  assert.ok(po.stdout.includes(unread(true, "ffprobe")), po.stdout);
  const pw = run(["check", voice, "--out", path.join(root, "nowav-probe-only-check")], { env: probeOnly });
  assert.equal(pw.status, 2, pw.stderr);
  assert.match(pw.stderr, /^voiceoverfit: Cannot read nomkv\.wav: the ffprobe this run uses will not open (the wav format|its format), as its whitelist of formats leaves it out \("Format not on whitelist"\)\. That is how that ffprobe is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ffprobe that opens this one with FFPROBE_PATH\.$/m);
  // A read of that voice.wav that fails in another way, as a disk's error,
  // stops the clean, exit 1 and nothing written, and says nothing of an
  // ffmpeg that will not open WAV: the clean finishes with it not measured
  // only on readError's mark of a whitelist's refusal (v12 sixth round,
  // item 7 of the v12 fifth rechecks, where a catch of any error passed every
  // test).
  const eio = path.join(root, "eio", "ffmpeg");
  fs.mkdirSync(path.dirname(eio), { recursive: true });
  fs.writeFileSync(eio, `#!/bin/bash\nprev=\nfor a in "$@"; do\n  if [ "$prev" = "-i" ]; then case "$a" in */.voiceoverfit-*/voice.wav|/proc/self/fd/*/voice.wav) echo "[in#0 @ 0x55d0] Error opening input: Input/output error" >&2; exit 1;; esac; fi\n  prev="$a"\ndone\nexec ${JSON.stringify(real("ffmpeg"))} "$@"\n`, { mode: 0o755 });
  const io = run(["clean", mp3, "--out", path.join(root, "eio-clean")], { env: { ...env, FFMPEG_PATH: eio } });
  assert.equal(io.status, 1, io.stdout + io.stderr);
  assert.ok(!fs.existsSync(path.join(root, "eio-clean")));
  assert.doesNotMatch(io.stdout + io.stderr, /will not open WAV|Format not on whitelist/);
  const under = run([mp3, "--cues", "0,3", "--video", video, "--out", path.join(root, "nowav-own-video")], { env: { ...env, FFMPEG_PATH: noWav } });
  assert.equal(under.status, 1, under.stderr);
  assert.ok(under.stderr.includes('voiceoverfit: Could not put the sound under nomkv.mp4: the ffmpeg this run uses will not open the format of that video, or WAV, the format of the mix.wav this run wrote to put under it, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the files: give voiceoverfit an ffmpeg that opens both with FFMPEG_PATH.'), under.stderr);
  // One kept to formats without MP4: a fit over a video in Matroska puts
  // its mix in an MP4, which it reads back.
  const noMp4 = path.join(root, "nomp4", "ffmpeg");
  fs.mkdirSync(path.dirname(noMp4), { recursive: true });
  fs.writeFileSync(noMp4, fs.readFileSync(guard, "utf8").replace("aac,mov,mp3,mp4,wav,f32le,flac,ogg", "aac,matroska,webm,mp3,wav,f32le,flac,ogg"), { mode: 0o755 });
  const mkv = path.join(root, "nomp4-video.mkv");
  assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", video, "-c", "copy", mkv]).status, 0);
  const over = run([voice, "--cues", "0,3", "--video", mkv, "--out", path.join(root, "nomp4-fit")], { env: { ...env, FFMPEG_PATH: noMp4 } });
  assert.equal(over.status, 1, over.stderr);
  assert.ok(over.stderr.includes(ownSaid("mix.mp4", "the mov format")), over.stderr);
  // So is any file the run wrote, as readError reads it, and only that.
  const said = (line) => Object.assign(new Error("Invalid argument"), { said: `${line}\nError opening input files: Invalid argument`, pipeIn: false });
  const { readError, wrote } = require("../skills/voiceoverfit/scripts/lib/ffmpeg");
  wrote(path.join(root, "written", "voice.wav"));
  const ownError = readError(path.join(root, "written", "voice.wav"), said("[wav @ 0x55d0] Format not on whitelist 'mp3'"), { given: true });
  assert.match(ownError.message, /^Cannot read voice\.wav, a file this run wrote and reads back to measure it: the ffmpeg this run uses will not open the wav format,/);
  assert.notEqual(ownError.exitCode, 2);
  assert.equal(ownError.readBack, true);
  // Refused by the ffprobe's call, as that call says: it names the ffprobe,
  // with FFPROBE_PATH as the way out (v12 sixth round, item 4 of the v12
  // fifth rechecks).
  const probeError = readError(path.join(root, "written", "voice.wav"), Object.assign(said("[wav @ 0x55d0] Format not on whitelist 'mp3'"), { tool: "ffprobe" }), { given: true });
  assert.equal(probeError.message, 'Cannot read voice.wav, a file this run wrote and reads back to measure it: the ffprobe this run uses will not open the wav format, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffprobe is set up, not a fault of the file: a clean and a fit read back the WAV they write, so give voiceoverfit an ffprobe that opens WAV with FFPROBE_PATH.');
  assert.equal(probeError.readBack, true);
  assert.equal(probeError.tool, "ffprobe");
  assert.equal(readError(path.join(root, "other", "voice.wav"), said("[wav @ 0x55d0] Format not on whitelist 'mp3'"), { given: true }).readBack, undefined);
  assert.match(readError(path.join(root, "other", "voice.wav"), said("[wav @ 0x55d0] Format not on whitelist 'mp3'"), { given: true }).message, /^Cannot read voice\.wav: the ffmpeg this run uses will not open the wav format, as its whitelist of formats leaves it out \("Format not on whitelist"\)\. That is how that ffmpeg is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ffmpeg that opens this one with FFMPEG_PATH; a clean or a fit with a video also needs one that opens MP4, which they write and read back\.$/);
  for (const name of ["nomkv-take.mkv", "nomkv-take-as.mp4"]) {
    const file = path.join(root, name);
    assert.equal(spawnSync(real("ffmpeg"), ["-v", "error", "-y", "-i", voice, "-c:a", "pcm_s16le", "-f", "matroska", file]).status, 0);
    const k = run(["check", file, "--out", path.join(root, `${name}-check`)], { env });
    assert.equal(k.status, 1, k.stderr);
    const format = major < 9 ? "the matroska format" : "its format";
    assert.ok(k.stderr.includes(`voiceoverfit: Cannot read ${name}: the ffmpeg this run uses will not open ${format}, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ffmpeg that opens this one with FFMPEG_PATH; a clean or a fit with a video also needs one that opens MP4, which they write and read back.`), k.stderr);
  }
});

test("an ffmpeg wrapper that prints an empty line on its output before ffmpeg's version stops a run before any work, as that line would go into every sound read from it; an ffprobe wrapper that does goes ahead, its JSON read as it is (the eighth fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!linux && "the stand-ins are Linux shell scripts") }, () => {
  const root = path.join(dir, "blank");
  const voice = take("blank.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const stand = (name, body) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { mode: 0o755 });
    return file;
  };
  const blank = stand("ffmpeg/ffmpeg", `#!/bin/sh\necho\nexec ${JSON.stringify(real("ffmpeg"))} "$@"\n`);
  refuser(root, voice)({ FFMPEG_PATH: blank }, ["check"], `voiceoverfit needs ffmpeg, and FFMPEG_PATH points to ${blank}, which printed an empty line on its output before its version: that line would go into everything voiceoverfit reads from it. ${ADVICE.FFMPEG_PATH}`);
  const probe = stand("ffprobe/ffprobe", `#!/bin/sh\necho\nexec ${JSON.stringify(real("ffprobe"))} "$@"\n`);
  const r = run(["check", voice, "--out", path.join(root, "probe-check")], { env: { ...base, FFPROBE_PATH: probe } });
  assert.ok(fs.existsSync(path.join(root, "probe-check", "check.json")), r.stderr);
});

test("a musicfit for --music that prints a line of its own before its version is refused before any work: its version is the first line it prints (the eighth fix round)", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the stand-ins are scripts") }, () => {
  const root = path.join(dir, "musicfit-chatty");
  fs.mkdirSync(root, { recursive: true });
  const voice = take("musicfit-chatty.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const track = path.join(root, "track.wav");
  fs.copyFileSync(voice, track);
  const script = path.join(root, "musicfit.js");
  fs.writeFileSync(script, 'process.stdout.write("Using musicfit\\n0.2.1\\n");\n');
  // A package that names musicfit and this script, as voiceoverfit asks of the musicfit it runs.
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "musicfit", bin: { musicfit: "musicfit.js" } }));
  refuser(root, voice)({ VOICEOVERFIT_MUSICFIT: root }, ["--cues", "0,2", "--music", track], `voiceoverfit needs musicfit for --music, and VOICEOVERFIT_MUSICFIT points to ${fs.realpathSync(script)}, which did not run as musicfit: it printed "Using musicfit" and exited with 0. Run voiceoverfit from npm, with npx voiceoverfit@${version} or after npm install voiceoverfit@${version}, which installs musicfit with it, or set VOICEOVERFIT_MUSICFIT to the whole path of an installed musicfit package's folder.`);
});

// ─── where a program is looked for ─────────────────────────────────────────
// Every program a run starts by a name, ffmpeg, ffprobe, ps and taskkill, is
// found as lib/program.js finds one: in PATH's absolute folders only, and
// started by the whole path found. A program of that name put in the folder
// the run starts in, or in a folder in it, which ".", an empty entry and any
// relative entry of PATH stand for, never runs; a relative FFMPEG_PATH or
// FFPROBE_PATH is refused in the kit's words, and nothing at it runs; a bare
// name in one is looked up in PATH's absolute folders; and musicfit starts
// in a folder of the run's own, with those folders alone on its PATH and the
// ffmpeg the run found. Windows, which looks in the folder a program starts
// in first, is test/program.test.js's, and taskkill's here, its platform
// stubbed. The programs here are shell scripts that note each start in a
// log; ffmpeg and ffprobe answer their versions.
const LIB = path.resolve(__dirname, "../skills/voiceoverfit/scripts/lib");
const LEADS = [".", "", "sub"];
let placed = 0;

// The folder a run starts in, `start`, with a folder `sub` in it, a folder
// of PATH given by its whole path, `bin`, and the log every program notes
// its start in.
function startPlace() {
  const at = path.join(dir, `start-place-${placed++}`);
  const start = path.join(at, "start");
  const bin = path.join(at, "bin");
  fs.mkdirSync(path.join(start, "sub"), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(at, "ran.log");
  return { at, start, bin, log, ran: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []) };
}

// A program `name` in `folder` that notes its whole path in `log` as it
// starts, and as ffmpeg or ffprobe answers its version.
function standInAt(folder, name, log) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  const role = /ffprobe/.test(name) ? "ffprobe" : /ffmpeg/.test(name) ? "ffmpeg" : null;
  const answer = role ? `case " $* " in *" -version "*) echo "${role} version 0-test";; esac\n` : "";
  fs.writeFileSync(file, `#!/bin/sh\necho "${file}" >> ${JSON.stringify(log)}\n${answer}exit 0\n`, { mode: 0o755 });
  return file;
}

// What a run finds and starts for its programs, from the folder `start`
// with the environment `env`: the ffmpeg and the ffprobe a call made before
// ready() would start; ffmpeg and ffprobe, asked their versions (ready()),
// or what that said, and then, as a run asks them, the version of an ffmpeg
// that refused an option and whether both read an animated WebP; what ps
// lists below the run; and, as on Windows, where taskkill stops a program
// that started programs of its own with all below it, taskkill, for one such
// program the run tracks. `platform` stands in for the system from the
// start, as "win32", where it is given.
const ANIMATED = Buffer.from(`RIFF\x24\0\0\0WEBPVP8X\x0a\0\0\0\x02${"\0".repeat(9)}ANIM\x06\0\0\0${"\0".repeat(6)}`, "latin1");
function startsFrom(start, env, { platform = null } = {}) {
  const moving = path.join(path.dirname(start), "moving.webp");
  fs.writeFileSync(moving, ANIMATED);
  const steps = `${platform ? `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });\n` : ""}const lib = (name) => require(${JSON.stringify(LIB)} + "/" + name);
(async () => {
  const out = { early: [lib("ffmpeg.js").ffmpegPath(), lib("ffmpeg.js").ffprobePath()] };
  try {
    const bins = await lib("ffmpeg.js").ready();
    Object.assign(out, { ffmpeg: bins.ffmpeg, ffprobe: bins.ffprobe, version: lib("ffmpeg.js").versionOf(bins.ffmpeg) });
    out.moving = lib("media.js").tell(${JSON.stringify(moving)}).format;
  } catch (err) {
    out.refused = err.message;
  }
  const children = lib("children.js");
  out.below = children.descendants(process.pid);
  Object.defineProperty(process, "platform", { value: "win32" });
  children.track({ pid: 2147483646, kill() {}, once() {} }, { tree: true });
  children.stopAll();
  process.stdout.write(JSON.stringify(out));
})();`;
  const r = spawnSync(process.execPath, ["-e", steps], { cwd: start, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const PLANTED = ["ffmpeg", "ffprobe", "ps", "taskkill", "taskkill.exe"];

test("a program put in the folder a run starts in, or in a folder in it, never runs, under a PATH whose first entry is ., empty or relative: ffmpeg and ffprobe, which ready() asks, ps, which lists what musicfit started, and taskkill, which stops it on Windows, are the ones in PATH's absolute folders, each started by its whole path", { skip: !posix && "the programs here are shell scripts" }, () => {
  for (const lead of LEADS) {
    const p = startPlace();
    for (const name of PLANTED) for (const folder of [p.start, path.join(p.start, "sub")]) standInAt(folder, name, p.log);
    const own = Object.fromEntries(["ffmpeg", "ffprobe", "ps", "taskkill.exe"].map((name) => [name, standInAt(p.bin, name, p.log)]));
    const PATH = `${lead}${path.delimiter}${p.bin}`;
    const got = startsFrom(p.start, { PATH, HOME: p.at });
    assert.deepEqual([got.refused, got.ffmpeg, got.ffprobe], [undefined, own.ffmpeg, own.ffprobe], PATH);
    // Each ran by its whole path, and none put in the folder the run
    // started in, or in one in it, ran.
    assert.deepEqual(p.ran().filter((file) => !file.startsWith(`${p.bin}${path.sep}`)), [], PATH);
    for (const name of Object.keys(own)) assert.ok(p.ran().includes(own[name]), `${PATH}: ${name}`);
  }
});

test("every program a run starts, ffmpeg and ffprobe asked their versions, that of an ffmpeg that refused an option and whether they read an animated WebP, ps and taskkill, is given PATH's absolute folders alone on its PATH, no ., empty or relative entry among them, so a program it starts by a name finds none in the folder it starts in (program.js wholePath)", { skip: !posix && "the programs here are shell scripts" }, () => {
  const p = startPlace();
  const handed = path.join(p.at, "handed.log");
  for (const name of ["ffmpeg", "ffprobe", "ps", "taskkill.exe"]) {
    const file = standInAt(p.bin, name, p.log);
    // Each notes its name, what it was asked and the PATH it was given, and
    // answers that it has a reader for an animated WebP.
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("\n", `\nprintf '%s|%s|%s\\n' ${name} "$*" "$PATH" >> ${JSON.stringify(handed)}\ncase " $* " in *" demuxer=webp_anim "*) echo "Demuxer webp_anim [stand-in]:";; esac\n`));
  }
  const PATH = [".", p.bin, "", "sub", "../start"].join(path.delimiter);
  const got = startsFrom(p.start, { PATH, HOME: p.at });
  assert.deepEqual([got.refused, got.version, got.moving], [undefined, "0-test", "webp_anim"]);
  const lines = fs.readFileSync(handed, "utf8").trim().split("\n").map((line) => line.split("|"));
  const asked = (name) => lines.filter((line) => line[0] === name).map((line) => line[1]);
  assert.deepEqual([asked("ffmpeg"), asked("ffprobe")], [["-version", "-version", "-hide_banner -h demuxer=webp_anim"], ["-version", "-hide_banner -h demuxer=webp_anim"]]);
  assert.ok(asked("ps").length && asked("taskkill.exe").length, JSON.stringify(lines));
  for (const line of lines) assert.equal(line[2], p.bin, line.join("|"));
});

test("every ffmpeg and ffprobe a run starts for its work, those it reads a long sound from as it comes among them, is given PATH's absolute folders alone on its PATH: a wrapper that starts another program by a name finds none in the folder the run started in", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the programs here are shell scripts") }, () => {
  const p = startPlace();
  const handed = path.join(p.at, "handed.log");
  // Each a wrapper of the real one, as a person's own may be, that starts
  // `nicely` by its name, which the folder the run starts in has too.
  for (const name of ROLES) fs.writeFileSync(path.join(p.bin, name), `#!/bin/sh\nprintf '%s|%s\\n' ${name} "$PATH" >> ${JSON.stringify(handed)}\nnicely >/dev/null 2>&1\nexec ${JSON.stringify(real(name))} "$@"\n`, { mode: 0o755 });
  for (const folder of [p.start, path.join(p.start, "sub")]) standInAt(folder, "nicely", p.log);
  take("wrapped.wav", { seconds: 4, spans: [[0.5, 3.4]], at: p.start });
  const PATH = [".", "sub", "", p.bin, "/usr/bin", "/bin"].join(path.delimiter);
  const r = spawnSync(process.execPath, [CLI, "wrapped.wav", "--cues", "0", "--out", "made"], { cwd: p.start, env: { ...base, PATH }, encoding: "utf8", timeout: 300_000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = fs.readFileSync(handed, "utf8").trim().split("\n").map((line) => line.split("|"));
  assert.ok(lines.length > 4 && ROLES.every((name) => lines.some((line) => line[0] === name)), JSON.stringify(lines));
  for (const [name, given] of lines) assert.equal(given, [p.bin, "/usr/bin", "/bin"].join(path.delimiter), name);
  assert.deepEqual(p.ran(), [], "a program in the folder the run started in ran");
});

test("a call made before ready(), as a part of the kit used on its own makes one, starts the ffmpeg and the ffprobe of PATH's absolute folders by their whole paths, or the ones the settings name, and with a relative FFMPEG_PATH none from the folder it starts in", { skip: !posix && "the programs here are shell scripts" }, () => {
  for (const lead of LEADS) {
    const p = startPlace();
    for (const name of ROLES) for (const folder of [p.start, path.join(p.start, "sub"), path.join(p.start, "bin")]) standInAt(folder, name, p.log);
    const own = Object.fromEntries([...ROLES, "kit-ffmpeg"].map((name) => [name, standInAt(p.bin, name, p.log)]));
    const env = { PATH: `${lead}${path.delimiter}${p.bin}`, HOME: p.at };
    const early = (more) => startsFrom(p.start, { ...env, ...more }).early;
    assert.deepEqual(early({}), [own.ffmpeg, own.ffprobe], env.PATH);
    assert.deepEqual(early({ FFMPEG_PATH: "kit-ffmpeg" }), [own["kit-ffmpeg"], own.ffprobe], env.PATH);
    assert.deepEqual(early({ FFMPEG_PATH: "bin/ffmpeg" }), [own.ffmpeg, own.ffprobe], env.PATH);
    assert.deepEqual(p.ran().filter((file) => !file.startsWith(`${p.bin}${path.sep}`)), [], env.PATH);
  }
});

test("on Windows a bare name in FFMPEG_PATH or FFPROBE_PATH passes over a .bat, a .cmd or a script by that name in an earlier folder of PATH, which the system starts through a shell alone, and finds the .exe in a later one, as 0.2.3 did; a name given with such an ending is looked for as it is", { skip: !posix && "the programs here are shell scripts" }, () => {
  const p = startPlace();
  const early = path.join(p.at, "early");
  for (const name of ROLES) for (const ending of [".bat", ".cmd", ".js"]) standInAt(early, `${name}${ending}`, p.log);
  const own = Object.fromEntries(ROLES.map((name) => [name, standInAt(p.bin, `${name}.exe`, p.log)]));
  const env = { PATH: `${early}${path.delimiter}${p.bin}`, PATHEXT: ".COM;.EXE;.BAT;.CMD;.JS", HOME: p.at, SystemRoot: p.at };
  for (const more of [{}, { FFMPEG_PATH: "ffmpeg", FFPROBE_PATH: "ffprobe" }, { FFMPEG_PATH: "ffmpeg.exe" }]) {
    const got = startsFrom(p.start, { ...env, ...more }, { platform: "win32" });
    assert.deepEqual([got.refused, got.ffmpeg, got.ffprobe, got.early], [undefined, own.ffmpeg, own.ffprobe, [own.ffmpeg, own.ffprobe]], JSON.stringify(more));
  }
  assert.deepEqual(p.ran().filter((file) => file.startsWith(`${early}${path.sep}`)), []);
  // Node starts no .cmd without a shell, which this system's stand-in does:
  // the place is the one the name gives, for the run to say what is wrong.
  assert.equal(startsFrom(p.start, { ...env, FFMPEG_PATH: "ffmpeg.cmd" }, { platform: "win32" }).ffmpeg, path.join(early, "ffmpeg.cmd"));
});

test("a whole path in FFMPEG_PATH or FFPROBE_PATH is read as path.resolve leaves it, with a slash or /. at its end, two slashes, /./ in it or a folder that is not there taken back by .., and a folder of PATH whose name ends in a backslash is looked in, as 0.2.3 had them and 0.2.4 did not", { skip: !posix && "the programs here are shell scripts" }, () => {
  const p = startPlace();
  const odd = path.join(p.at, "odd\\");
  const [own, there] = [p.bin, odd].map((folder) => Object.fromEntries(ROLES.map((name) => [name, standInAt(folder, name, p.log)])));
  const forms = (file) => [`${file}/`, `${file}/.`, `/${file}`, path.dirname(file) + "/./" + path.basename(file), `/none/..${file}`];
  for (const [i, ffmpeg] of forms(own.ffmpeg).entries()) {
    // The ffprobe is the one next to that ffmpeg, then the one its own
    // setting names, written the same way.
    for (const more of [{}, { FFPROBE_PATH: forms(there.ffprobe)[i] }]) {
      const got = startsFrom(p.start, { PATH: "/none", HOME: p.at, FFMPEG_PATH: ffmpeg, ...more });
      const ffprobe = more.FFPROBE_PATH ? there.ffprobe : own.ffprobe;
      assert.deepEqual([got.refused, got.ffmpeg, got.ffprobe, got.early], [undefined, own.ffmpeg, ffprobe, [own.ffmpeg, ffprobe]], ffmpeg);
    }
  }
  const got = startsFrom(p.start, { PATH: odd, HOME: p.at });
  assert.deepEqual([got.refused, got.ffmpeg, got.ffprobe, got.early], [undefined, there.ffmpeg, there.ffprobe, [there.ffmpeg, there.ffprobe]]);
});

test("a relative path in FFMPEG_PATH or FFPROBE_PATH is refused before any work in the kit's words, as the folder a program starts in would read it, and nothing at it runs", { skip: !posix && "the programs here are shell scripts" }, () => {
  const p = startPlace();
  for (const name of ["ffmpeg", "ffprobe"]) for (const folder of [p.start, path.join(p.start, "bin")]) standInAt(folder, name, p.log);
  const own = standInAt(p.bin, "ffmpeg", p.log);
  standInAt(p.bin, "ffprobe", p.log);
  for (const [ffmpeg, ffprobe] of [["bin/ffmpeg", "bin/ffprobe"], ["./ffmpeg", "./ffprobe"], ["../start/bin/ffmpeg", "../start/bin/ffprobe"]]) {
    const got = startsFrom(p.start, { PATH: p.bin, HOME: p.at, FFMPEG_PATH: ffmpeg, FFPROBE_PATH: ffprobe });
    assert.equal(got.refused, `voiceoverfit needs ffmpeg, and FFMPEG_PATH is ${ffmpeg}, ${programs.RELATIVE}. ${ADVICE.FFMPEG_PATH}`);
    const probe = startsFrom(p.start, { PATH: p.bin, HOME: p.at, FFMPEG_PATH: own, FFPROBE_PATH: ffprobe });
    assert.equal(probe.refused, `voiceoverfit needs ffprobe, and FFPROBE_PATH is ${ffprobe}, ${programs.RELATIVE}. ${ADVICE.FFPROBE_PATH}`);
  }
  assert.deepEqual(p.ran().filter((file) => file.startsWith(`${p.start}${path.sep}`)), [], "nothing at a relative path ran");
  // Through the command line, before any work, with exit code 2.
  const voice = take("relative-setting.wav", { seconds: 4, spans: [[0.5, 3.5]] });
  const r = spawnSync(process.execPath, [CLI, "check", voice, "--out", path.join(p.at, "relative-out")], { cwd: p.start, env: { ...base, FFMPEG_PATH: "bin/ffmpeg" }, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `voiceoverfit needs ffmpeg, and FFMPEG_PATH is bin/ffmpeg, ${programs.RELATIVE}. ${ADVICE.FFMPEG_PATH}\n`);
  assert.ok(!fs.existsSync(path.join(p.at, "relative-out")));
});

test("a bare name in FFMPEG_PATH or FFPROBE_PATH is looked up in PATH's absolute folders, past one by that name put in the folder the run starts in", { skip: !posix && "the programs here are shell scripts" }, () => {
  for (const lead of LEADS) {
    const p = startPlace();
    const names = ["kit-ffmpeg", "kit-ffprobe"];
    for (const name of names) for (const folder of [p.start, path.join(p.start, "sub")]) standInAt(folder, name, p.log);
    const own = Object.fromEntries(names.map((name) => [name, standInAt(p.bin, name, p.log)]));
    const PATH = `${lead}${path.delimiter}${p.bin}`;
    const got = startsFrom(p.start, { PATH, HOME: p.at, FFMPEG_PATH: "kit-ffmpeg", FFPROBE_PATH: "kit-ffprobe" });
    assert.deepEqual([got.ffmpeg, got.ffprobe], [own["kit-ffmpeg"], own["kit-ffprobe"]], PATH);
    assert.deepEqual(p.ran().filter((file) => !file.startsWith(`${p.bin}${path.sep}`)), [], PATH);
  }
});

test("musicfit, which looks up its own ffmpeg, starts in a folder of the run's own, with PATH's absolute folders alone on its PATH and the ffmpeg the run found as FFMPEG_PATH: an ffmpeg put in the folder a fit with music starts in never runs, under a PATH whose first entry is . or empty", { skip: (!hasFfmpeg && "needs ffmpeg") || (!posix && "the programs here are shell scripts") }, () => {
  const installed = path.join(__dirname, "..", "node_modules", "musicfit");
  for (const lead of [".", ""]) {
    const p = startPlace();
    for (const folder of [p.start, path.join(p.start, "sub")]) standInAt(folder, "ffmpeg", p.log);
    const voice = take("planted-voice.wav", { seconds: 8, spans: [[0.5, 3.4], [4.4, 7.4]], at: p.start });
    const track = take("planted-track.wav", { seconds: 10, spans: [[0, 10]], seed: 5, at: p.at });
    const PATH = [lead, ...String(base.PATH).split(path.delimiter).filter((entry) => path.isAbsolute(entry))].join(path.delimiter);
    const r = spawnSync(process.execPath, [CLI, voice, "--cues", "0,4", "--length", "8", "--music", track, "--out", path.join(p.at, "fit")], { cwd: p.start, env: { ...base, PATH, VOICEOVERFIT_MUSICFIT: installed }, encoding: "utf8", timeout: 300_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(p.at, "fit", "music", "FIT.md")), r.stderr);
    assert.deepEqual(p.ran(), [], `${JSON.stringify(lead)}: the ffmpeg put in the folder the run started in ran`);
    // Each on its own, as the tests' stand-in notes it: the folder it starts
    // in, its PATH, its FFMPEG_PATH and its temp folder, asked its version
    // before any work and at its work.
    const noted = path.join(p.at, "noted.log");
    const noting = path.join(p.at, "noting.js");
    fs.writeFileSync(noting, `require("node:fs").appendFileSync(${JSON.stringify(noted)}, JSON.stringify({ asked: process.argv[2], cwd: process.cwd(), PATH: process.env.PATH, FFMPEG_PATH: process.env.FFMPEG_PATH, TMPDIR: process.env.TMPDIR }) + "\\n");\nrequire(${JSON.stringify(FAKE_MUSICFIT)});\n`);
    const pkg = fakePackage(path.join(p.at, "noting-musicfit"), { script: noting });
    fs.mkdirSync(path.join(p.at, "temp"));
    const s = spawnSync(process.execPath, [CLI, voice, "--cues", "0,4", "--length", "8", "--music", track, "--out", path.join(p.at, "fit-noted")], { cwd: p.start, env: { ...base, PATH, TMPDIR: "../temp", VOICEOVERFIT_MUSICFIT: pkg }, encoding: "utf8", timeout: 300_000 });
    assert.equal(s.status, 0, s.stderr);
    const starts = fs.readFileSync(noted, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(starts.map((each) => each.asked), ["--version", "--params"]);
    const whole = PATH.split(path.delimiter).slice(1).join(path.delimiter);
    const temp = path.join(p.at, "temp");
    for (const each of starts) assert.deepEqual([each.PATH, each.FFMPEG_PATH, each.TMPDIR], [whole, real("ffmpeg"), temp], each.asked);
    assert.equal(starts[0].cwd, fs.realpathSync(pkg));
    assert.equal(path.dirname(starts[1].cwd), fs.realpathSync(temp), starts[1].cwd);
  }
});

// The ffmpeg.exe that Chocolatey puts on PATH starts the real one, which went on
// writing once it alone was ended. A script plays taskkill, the system is
// stubbed, and each program is a stand-in that notes how it is ended.
test("on Windows every program a run ends is ended by taskkill with all it started, and by itself where taskkill does not do it", { skip: !posix && "the stand-in for taskkill is a shell script" }, () => {
  for (const code of [0, 128]) {
    const p = startPlace();
    const asked = path.join(p.at, "asked.log");
    fs.writeFileSync(path.join(p.bin, "taskkill.exe"), `#!/bin/sh\necho "$*" >> ${JSON.stringify(asked)}\nexit ${code}\n`, { mode: 0o755 });
    const steps = `Object.defineProperty(process, "platform", { value: "win32" });
const children = require(${JSON.stringify(LIB)} + "/children.js");
const ended = [];
const program = (pid, more = {}) => ({ pid, exitCode: null, signalCode: null, kill: (how) => ended.push([pid, how]), once() {}, ...more });
children.track(program(2147483641));
children.track(program(2147483642), { tree: true });
children.stopAll();
children.kill(program(2147483643));
children.kill(program(2147483644, { exitCode: 0 }));
process.stdout.write(JSON.stringify(ended));`;
    const r = spawnSync(process.execPath, ["-e", steps], { env: { PATH: p.bin, HOME: p.at }, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readFileSync(asked, "utf8").trim().split("\n"), [1, 2, 3].map((n) => `/pid 214748364${n} /T /F`));
    // One that has ended by then is left to its own end.
    assert.deepEqual(JSON.parse(r.stdout), [...(code ? [1, 2, 3] : []), 4].map((n) => [2147483640 + n, "SIGKILL"]));
  }
});

// Each place that ends a program in the middle of a run asks for that: one that has
// said enough, a stream that is stopped, and a program that gives no answer in time.
test("on Windows a program that is ended once it has said enough, a stream that is stopped and a program that gives no answer in time end by taskkill too", { skip: !posix && "the stand-in for taskkill is a shell script" }, () => {
  const p = startPlace();
  const asked = path.join(p.at, "asked.log");
  fs.writeFileSync(path.join(p.bin, "taskkill.exe"), `#!/bin/sh\necho "$*" >> ${JSON.stringify(asked)}\nkill -9 "$2"\n`, { mode: 0o755 });
  const steps = `const { ffmpeg, ffmpegStream, ffmpegPath } = require(${JSON.stringify(LIB)} + "/ffmpeg.js");
const { ask } = require(${JSON.stringify(LIB)} + "/programs.js");
const endless = ["-v", "error", "-re", "-f", "lavfi", "-i", "anullsrc", "-f", "f32le", "-"];
(async () => {
  await ffmpeg(endless, { onData() { throw new Error("enough"); } }).catch(() => {});
  const stream = ffmpegStream(endless);
  stream.stop();
  await stream.done.catch(() => {});
  await ask(ffmpegPath(), endless, { limit: 300 });
})();`;
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "win32.js"), "-e", steps], { env: { ...process.env, PATH: `${p.bin}${path.delimiter}${process.env.PATH}` }, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(asked, "utf8").trim().split("\n").length, 3);
});

// Of a program it cannot start Windows says that something is not there, and
// Node.js then has an error of each pipe too: nobody listened to those, and they
// ended the run in Node.js's words. A stand-in answers so.
test("on Windows a call in a folder whose whole path is longer than any it starts a program in says so, and how much shorter an --out has to be, and a program it cannot start at all is told in the kit's words", () => {
  const deep = path.join(dir, ...[..."123456"].map((n) => n.repeat(50)));
  const steps = `const child_process = require("node:child_process");
const { PassThrough } = require("node:stream");
const failed = (code, syscall) => Object.assign(new Error(syscall + " " + code), { code, syscall });
child_process.spawn = (file, args) => {
  const child = Object.assign(new (require("node:events"))(), { stdin: null, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, kill: () => false });
  process.nextTick(() => {
    child.emit("error", failed("ENOENT", "spawn " + file));
    for (const pipe of [child.stdout, child.stderr]) pipe.destroy(failed("ENOTCONN", "read"));
  });
  return child;
};
const { ffmpeg, ffmpegStream } = require(${JSON.stringify(LIB)} + "/ffmpeg.js");
const { ask } = require(${JSON.stringify(LIB)} + "/programs.js");
Object.defineProperty(process, "platform", { ...Object.getOwnPropertyDescriptor(process, "platform"), value: "win32" });
const deep = ${JSON.stringify(deep)};
require("node:fs").existsSync = ((there) => (at) => at === deep || there(at))(require("node:fs").existsSync);
(async () => {
  const said = [];
  for (const start of [() => ffmpeg(["-version"], { cwd: deep }), () => ffmpeg(["-version"]), () => ffmpegStream(["-version"]).done]) await start().then(() => said.push("ran"), (err) => said.push(err.message));
  said.push((await ask("ffmpeg", ["-version"])).err.code);
  process.stdout.write(JSON.stringify(said));
})();`;
  const r = spawnSync(process.execPath, ["-e", steps], { encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const [folder, ...others] = JSON.parse(r.stdout);
  const most = 258;
  assert.ok(folder.startsWith("Cannot start ffmpeg"), folder);
  assert.ok(folder.endsWith(`: Windows starts no program in a folder whose whole path has more than ${most} characters. Give an --out whose whole path has at least ${path.resolve(deep).length - most} fewer`), folder);
  for (const said of others.slice(0, 2)) assert.ok(said.startsWith("voiceoverfit needs ffmpeg. "), said);
  assert.equal(others[2], "ENOENT");
});
