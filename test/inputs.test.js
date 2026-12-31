"use strict";

// How the files a run reads reach ffprobe and ffmpeg: told by their own
// first bytes against one fixed table and named with -f in every call that
// opens them, a list of other files refused before any work, and the video
// a document names taken only as a file of its own next to it (V19 to V22
// of the injection audit of 2026-11-23).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { dir, run, ffmpeg, take, read, plainDir, musicfitEnv, FAKE_PACKAGE, deepLink, skillText } = require("./helpers");
const lib = (name) => require(`../skills/voiceoverfit/scripts/lib/${name}`);

const ENDINGS = ".wav, .wave, .w64, .mp3, .m4a, .qta, .aac, .flac, .ogg, .oga, .opus, .webm, .aif, .aiff, .caf, .amr, .wma, .3gp, .3ga, .mp4, .mov or .mkv";
const tone = (seconds = 2) => ["-f", "lavfi", "-i", `sine=frequency=220:sample_rate=48000:duration=${seconds}`];
const moving = (seconds = 2, size = "64x48") => ["-f", "lavfi", "-i", `testsrc=size=${size}:rate=25:duration=${seconds}`];

// A folder's line files go by their names' endings, and a phone's recorder has its own: an iPhone 16 or newer
// can write its voice memos as .qta, an Android writes .3gp, .3ga or .amr. Those were left out of a folder
// without a word, and a folder of them alone ended in "holds no sound files".
test("a folder of line files takes a phone recorder's own files, and says which names it takes where it finds none", (t) => {
  const at = fs.mkdtempSync(path.join(dir, "phone-lines-"));
  t.after(() => fs.rmSync(at, { recursive: true, force: true }));
  const lines = ["Yeni Kayıt 2.qta", "Yeni Kayıt 10.QTA", "line-1.3gp", "line-2.3ga", "line-3.amr", "line-4.w64", "line-5.m4a"];
  for (const name of [...lines, "script.md", "cover.jpg", "line-6.mka", ".line-7.qta"]) fs.writeFileSync(path.join(at, name), "x");
  const { voiceFiles } = lib("voice-fit");
  assert.deepEqual(voiceFiles([at]).files.map((f) => path.basename(f)), ["line-1.3gp", "line-2.3ga", "line-3.amr", "line-4.w64", "line-5.m4a", "Yeni Kayıt 2.qta", "Yeni Kayıt 10.QTA"]);
  for (const name of lines) fs.rmSync(path.join(at, name));
  assert.throws(() => voiceFiles([at]), (err) => err.message === `${at} holds no sound files by their names, which end in ${ENDINGS}: name the files themselves instead, as one given by its name is told by its first bytes`);
  // The help, the README and the skill's reference give the same endings.
  const words = (text) => text.replace(/\s+/g, " ");
  const own = (name) => words(fs.readFileSync(path.join(__dirname, "..", name), "utf8"));
  assert.ok(words(run(["--help"]).stdout).includes(`its files whose names end in ${ENDINGS}, what a fit`));
  assert.ok(own("README.md").includes(`gives the files in it whose names end in ${ENDINGS}, in name order`));
  assert.ok(own("skills/voiceoverfit/references/fit.md").includes(`gives the fit its files whose names end in ${ENDINGS} (not .mka)`));
});

test("a folder's lines are in the order a recorder numbers them: the one it gives no number is the first", (t) => {
  // An iPhone's names, in English and in Turkish, Windows' own and a Mac's, a take of a number under ten and
  // one over it, and files of one name that end differently.
  const folders = [
    ["New Recording.qta", "New Recording 2.qta", "New Recording 3.m4a", "New Recording 10.qta"],
    ["Yeni Kayıt.m4a", "Yeni Kayıt 2.m4a", "Yeni Kayıt 11.m4a"],
    ["Recording.m4a", "Recording (2).m4a", "Recording (10).m4a"],
    ["Untitled.wav", "Untitled 2.wav", "Untitled 3.wav"],
    ["line.mp3", "line-1.mp3", "line-2.mp3", "line-10.mp3"],
    ["1.m4a", "1.WAV", "2.wav", "10.wav"],
  ];
  const { voiceFiles } = lib("voice-fit");
  for (const names of folders) {
    const at = fs.mkdtempSync(path.join(dir, "order-"));
    t.after(() => fs.rmSync(at, { recursive: true, force: true }));
    for (const name of [...names].reverse()) fs.writeFileSync(path.join(at, name), "x");
    assert.deepEqual(voiceFiles([at]).files.map((f) => path.basename(f)), names);
  }
});

// One small file of each format of the table, made by the ffmpeg on PATH,
// AMR and BW64 by hand, as few ffmpegs write them: [name, format told].
function formats(at) {
  fs.mkdirSync(at, { recursive: true });
  const made = [
    ["a.wav", "wav", [...tone(), "-c:a", "pcm_s16le"]],
    ["a-rf64.wav", "wav", [...tone(), "-c:a", "pcm_s16le", "-rf64", "always"]],
    ["a.w64", "w64", [...tone(), "-c:a", "pcm_s16le", "-f", "w64"]],
    ["a.aiff", "aiff", [...tone(), "-c:a", "pcm_s16be"]],
    ["a-aifc.aiff", "aiff", [...tone(), "-c:a", "pcm_f32be", "-f", "aiff"]],
    ["a.caf", "caf", [...tone(), "-c:a", "pcm_s16le"]],
    ["a.flac", "flac", tone()],
    ["a.ogg", "ogg", [...tone(), "-c:a", "libvorbis"]],
    ["a.opus", "ogg", [...tone(), "-c:a", "libopus"]],
    ["a.mp3", "mp3", [...tone(), "-c:a", "libmp3lame"]],
    ["a-bare.mp3", "mp3", [...tone(), "-c:a", "libmp3lame", "-id3v2_version", "0", "-write_xing", "0"]],
    ["a.aac", "aac", [...tone(), "-c:a", "aac", "-f", "adts"]],
    ["a.m4a", "mov", [...tone(), "-c:a", "aac"]],
    ["a.mov", "mov", [...moving(), ...tone(), "-c:v", "mpeg4", "-c:a", "aac", "-shortest"]],
    ["a.mp4", "mov", [...moving(), ...tone(), "-c:v", "libx264", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]],
    ["a.3gp", "mov", [...moving(2, "128x96"), ...tone(), "-c:v", "h263", "-c:a", "aac", "-shortest"]],
    ["a.mkv", "matroska", [...moving(), ...tone(), "-c:v", "mpeg4", "-c:a", "flac", "-shortest"]],
    ["a.webm", "matroska", [...tone(), "-c:a", "libopus"]],
    ["a.wma", "asf", [...tone(), "-c:a", "wmav2"]],
    ["a.wmv", "asf", [...moving(), ...tone(), "-c:v", "wmv2", "-c:a", "wmav2", "-shortest"]],
    ["a.ts", "mpegts", [...moving(), ...tone(), "-c:v", "mpeg2video", "-c:a", "mp2", "-shortest", "-f", "mpegts"]],
    ["a.m2ts", "mpegts", [...moving(), ...tone(), "-c:v", "mpeg2video", "-c:a", "mp2", "-shortest", "-f", "mpegts", "-mpegts_m2ts_mode", "1"]],
    ["a.mpg", "mpeg", [...moving(), ...tone(), "-c:v", "mpeg1video", "-c:a", "mp2", "-shortest", "-f", "mpeg"]],
    ["a.flv", "flv", [...moving(), ...tone(), "-c:v", "flv", "-c:a", "aac", "-shortest"]],
    ["a.avi", "avi", [...moving(), ...tone(), "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-shortest"]],
    ["a.mxf", "mxf", [...moving(2, "720x576"), ...tone(), "-c:v", "mpeg2video", "-pix_fmt", "yuv422p", "-c:a", "pcm_s16le", "-shortest", "-f", "mxf"]],
    ["a.dv", "dv", [...moving(2, "720x576"), ...tone(), "-c:v", "dvvideo", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-ac", "2", "-shortest", "-f", "dv"]],
    ["a-ntsc.dv", "dv", ["-f", "lavfi", "-i", "testsrc=size=720x480:rate=30000/1001:duration=2", ...tone(), "-c:v", "dvvideo", "-pix_fmt", "yuv411p", "-c:a", "pcm_s16le", "-ac", "2", "-shortest", "-f", "dv"]],
    ["a.au", "au", [...tone(), "-c:a", "pcm_s16be", "-f", "au"]],
    ["a24.au", "au", [...tone(), "-c:a", "pcm_s24be", "-f", "au"]],
    ["a.png", "png_pipe", [...moving(1), "-frames:v", "1"]],
    ["a.jpg", "jpeg_pipe", [...moving(1), "-frames:v", "1"]],
  ];
  for (const [name, , args] of made) ffmpeg([...args, path.join(at, name)]);
  const bw = fs.readFileSync(path.join(at, "a-rf64.wav"));
  bw.write("BW64", 0, "latin1");
  fs.writeFileSync(path.join(at, "a-bw64.wav"), bw);
  // A MOV whose first box is one a QuickTime movie or an XDCAM file starts
  // with, which ffmpeg skips: the ftyp box renamed.
  const boxes = ["ediw", "pict", "prfl"];
  for (const box of boxes) {
    const mov = fs.readFileSync(path.join(at, "a.mov"));
    assert.equal(mov.toString("latin1", 4, 8), "ftyp");
    mov.write(box, 4, "latin1");
    fs.writeFileSync(path.join(at, `a-${box}.mov`), mov);
  }
  // The AMR storage format's mark, then 100 frames of mode 7 (AMR-NB, 12.2
  // kb/s, 31 bytes) or mode 8 (AMR-WB, 23.85 kb/s, 60 bytes).
  const amr = (mark, head, size) => Buffer.concat([Buffer.from(mark, "latin1"), ...Array.from({ length: 100 }, (_, i) => Buffer.concat([Buffer.from([head]), Buffer.alloc(size, (i * 37) & 0xff)]))]);
  fs.writeFileSync(path.join(at, "a.amr"), amr("#!AMR\n", 0x3c, 31));
  fs.writeFileSync(path.join(at, "a-wb.amr"), amr("#!AMR-WB\n", 0x44, 60));
  return [...made.map(([name, format]) => [name, format]), ["a-bw64.wav", "wav"], ...boxes.map((box) => [`a-${box}.mov`, "mov"]), ["a.amr", "amr"], ["a-wb.amr", "amr"]];
}

// An ID3v2.3 tag of `size` bytes: a title frame, then padding.
function id3(size = 512) {
  const text = Buffer.from("\x00A title", "latin1");
  const frame = Buffer.concat([Buffer.from("TIT2", "latin1"), Buffer.from([0, 0, 0, text.length, 0, 0]), text]);
  const body = Buffer.concat([frame, Buffer.alloc(size - 10 - frame.length)]);
  const n = body.length;
  return Buffer.concat([Buffer.from("ID3\x03\x00\x00", "latin1"), Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]), body]);
}

const ENTRIES = "format=duration,format_name,start_time:stream=index,codec_type,codec_name,sample_rate,channels,duration,start_time,width,height,nb_frames";
const probed = (file, format) => spawnSync("ffprobe", ["-v", "error", ...(format ? ["-f", format] : []), "-show_entries", ENTRIES, "-of", "json", file], { encoding: "utf8" });
const sound = (file, format) => spawnSync("ffmpeg", ["-hide_banner", "-v", "error", ...(format ? ["-f", format] : []), "-i", file, "-map", "0:a:0", "-f", "md5", "-"], { encoding: "utf8" });

test("one small file of each format the table holds, made with ffmpeg, is told by its own first bytes, and ffprobe and ffmpeg read it with -f as they read it by its content, its sound to the sample", async () => {
  const at = path.join(dir, "formats");
  const files = formats(at);
  const media = lib("media");
  const { probe } = lib("ffmpeg");
  for (const [name, format] of files) {
    const file = path.join(at, name);
    assert.equal(media.tell(file).format, format, name);
    const plain = probed(file);
    assert.equal(plain.status, 0, `${name}: ${plain.stderr}`);
    assert.equal(probed(file, format).stdout, plain.stdout, name);
    const picture = /_pipe$/.test(format);
    if (!picture) {
      const was = sound(file);
      assert.equal(was.status, 0, `${name}: ${was.stderr}`);
      assert.equal(sound(file, format).stdout, was.stdout, name);
    }
    // The kit's own probe reads a sound in each, and a still in a picture.
    const info = await probe(file);
    assert.equal(info.format, JSON.parse(plain.stdout).format.format_name, name);
    if (picture) assert.ok(info.video && info.video.still && !info.audio, name);
    else assert.ok(info.audio, name);
  }
});

test("a raw DV given as the video, whose frames ffprobe gives an average rate of 60000 a second beside its header's 25, is taken at its header's rate with no note of a rate that varies, as a DV's does not (O7 of the final verify)", () => {
  const at = path.join(dir, "dv-video");
  fs.mkdirSync(at, { recursive: true });
  const video = path.join(at, "x-dv.dv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=720x576:rate=25:duration=8", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=8", "-c:v", "dvvideo", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-ac", "2", "-shortest", "-f", "dv", video]);
  const voice = take("dv-video-take.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]] });
  const out = path.join(at, "vo");
  const r = run([voice, "--cues", "0,3", "--video", video, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(path.join(out, "cues.json")).fps, 25);
  const said = r.stdout + fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  assert.doesNotMatch(said, /changes its frame rate as it plays/);
});

test("an MXF, a raw DV and an AU, which voiceoverfit 0.1.1 read, are told by their first bytes and read as before: checked as a take, and fitted over as a video", () => {
  const { READS } = lib("media");
  for (const name of ["MXF", "DV", "AU"]) assert.ok(READS.includes(name), READS);
  const at = path.join(dir, "rows-mxf-dv-au");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("rows-take.wav", { seconds: 4, spans: [[0.5, 3.5]], noise: 0.002 });
  const loud = ["-f", "lavfi", "-i", "aevalsrc=0.2*sin(2*PI*330*t):s=48000:d=5"];
  const mxf = path.join(at, "camera.mxf");
  ffmpeg([...moving(5, "720x576"), ...loud, "-c:v", "mpeg2video", "-pix_fmt", "yuv422p", "-c:a", "pcm_s16le", "-shortest", "-f", "mxf", mxf]);
  const dv = path.join(at, "tape.dv");
  ffmpeg([...moving(5, "720x576"), ...loud, "-c:v", "dvvideo", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-ac", "2", "-shortest", "-f", "dv", dv]);
  const au = path.join(at, "take.au");
  ffmpeg(["-i", voice, "-c:a", "pcm_s24be", "-f", "au", au]);
  let n = 0;
  for (const file of [au, dv, mxf]) {
    const r = run(["check", file, "--out", path.join(at, `check-${n++}`)]);
    assert.ok(r.status === 0 || r.status === 1, `${path.basename(file)}: ${r.stderr}`);
    assert.ok(fs.existsSync(path.join(at, `check-${n - 1}`, "check.json")), r.stderr);
  }
  for (const video of [dv, mxf]) {
    const out = path.join(at, `fit-${n++}`);
    const r = run([voice, "--cues", "0", "--video", video, "--out", out]);
    assert.equal(r.status, 0, `${path.basename(video)}: ${r.stderr}`);
    assert.equal(read(path.join(out, "cues.json")).video, "mix.mp4");
  }
});

test("an animated PNG is read as the moving picture it is, and an animated WebP where the build has a reader for it, else refused as a still as before, while a PNG or a WebP of one picture stays a still", () => {
  const { tell } = lib("media");
  const at = path.join(dir, "animated");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("animated-take.wav", { seconds: 4, spans: [[0.5, 3.5]], noise: 0.002 });
  const frames = ["-f", "lavfi", "-i", "testsrc=size=64x48:rate=10:duration=5"];
  const apng = path.join(at, "moving.png");
  ffmpeg([...frames, "-f", "apng", apng]);
  const still = path.join(at, "still.png");
  ffmpeg([...frames, "-frames:v", "1", still]);
  const webp = path.join(at, "moving.webp");
  ffmpeg([...frames, "-c:v", "libwebp_anim", "-loop", "0", "-f", "webp", webp]);
  const one = path.join(at, "still.webp");
  ffmpeg([...frames, "-frames:v", "1", "-c:v", "libwebp", one]);
  assert.equal(tell(apng).format, "apng");
  assert.equal(tell(still).format, "png_pipe");
  assert.equal(tell(one).format, "webp_pipe");
  // A build has a reader for an animated WebP where it lists webp_anim.
  const lists = (tool) => /^Demuxer webp_anim\b/m.test(spawnSync(tool, ["-hide_banner", "-h", "demuxer=webp_anim"], { encoding: "utf8" }).stdout);
  const animated = lists("ffprobe") && lists("ffmpeg");
  assert.equal(tell(webp).format, animated ? "webp_anim" : "webp_pipe");
  const fit = (video, name) => run([voice, "--cues", "0", "--video", video, "--out", path.join(at, name)]);
  const moving = fit(apng, "fit-apng");
  assert.equal(moving.status, 0, moving.stderr);
  assert.equal(read(path.join(at, "fit-apng", "cues.json")).video, "mix.mp4");
  const anim = fit(webp, "fit-webp");
  if (animated) {
    assert.equal(anim.status, 0, anim.stderr);
    assert.equal(read(path.join(at, "fit-webp", "cues.json")).video, "mix.mp4");
  } else {
    assert.equal(anim.status, 2, anim.stderr);
    assert.match(anim.stderr, /moving\.webp is a still picture, not a video/);
  }
  const stills = fit(still, "fit-still");
  assert.equal(stills.status, 2, stills.stderr);
  assert.match(stills.stderr, /still\.png is a still picture, not a video/);
});

test("a name image2 reads as a numbered sequence, a glob or planes is read as the one file it names, as a take, a line of a fit, a video with or without sound in MP4, FLV and Matroska, and music, the dry runs too, and named pipes where image2 would look hold no run", () => {
  const at = path.join(dir, "patterns");
  const pipes = [];
  const pipe = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const r = spawnSync("mkfifo", [file], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    pipes.push(file);
  };
  const as = (name, from) => {
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.copyFileSync(from, name);
    return name;
  };
  const voice = take("patterns-take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002 });
  const film = path.join(dir, "patterns-film.mp4");
  ffmpeg([...moving(7, "160x90"), "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
  // Each name beside the pipes image2 would open for it: a numbered
  // sequence, a glob in the name and in a folder, and planes.
  const numbered = as(path.join(at, "A", "c%d.png"), voice);
  pipe(path.join(at, "A", "c1.png"));
  pipe(path.join(at, "A", "c2.png"));
  const globbed = as(path.join(at, "B", "g%*.png"), voice);
  pipe(path.join(at, "B", "gA.png"));
  const folder = as(path.join(at, "C", "%*", "a.png"), voice);
  pipe(path.join(at, "C", "other", "a.png"));
  pipe(path.join(at, "C", "private", "a.png"));
  const planes = as(path.join(at, "D", "frame.y"), voice);
  pipe(path.join(at, "D", "frame.U"));
  pipe(path.join(at, "D", "frame.V"));
  const video = as(path.join(at, "E", "v%d.png"), film);
  pipe(path.join(at, "E", "v1.png"));
  const music = as(path.join(at, "F", "m%d.png"), voice);
  pipe(path.join(at, "F", "m1.png"));
  // Videos with sound in FLV and Matroska, whose reads list their packets
  // and find where their sound starts and where it has gaps (packetEnd,
  // packetsUpTo, firstSound, soundGaps), each naming the format with -f.
  const flvFilm = path.join(dir, "patterns-film.flv");
  ffmpeg([...moving(7, "160x90"), "-i", voice, "-c:v", "flv", "-c:a", "aac", "-shortest", flvFilm]);
  const mkvFilm = path.join(dir, "patterns-film.mkv");
  ffmpeg([...moving(7, "160x90"), "-i", voice, "-c:v", "mpeg4", "-c:a", "flac", "-shortest", mkvFilm]);
  const flv = as(path.join(at, "G", "f%d.png"), flvFilm);
  pipe(path.join(at, "G", "f1.png"));
  const mkv = as(path.join(at, "H", "k%d.png"), mkvFilm);
  pipe(path.join(at, "H", "k1.png"));
  try {
    let n = 0;
    const runs = (args, ok = [0, 1]) => {
      // A run held for good is killed outright, which its own stop on a
      // signal cannot take for a run that ended (T12 of the first review).
      const r = run([...args, "--out", path.join(dir, `patterns-out-${n++}`)], { timeout: 300000, killSignal: "SIGKILL" });
      assert.equal(r.signal, null, `${args.join(" ")}: killed, held by a pipe`);
      assert.ok(ok.includes(r.status), `${args.join(" ")}: ${r.status} ${r.stderr}`);
      return r;
    };
    for (const take_ of [numbered, globbed, folder, planes]) {
      for (const dry of [[], ["--dry-run"]]) {
        runs(["check", take_, ...dry]);
        runs(["clean", take_, ...dry], [0]);
        runs([take_, "--cues", "0,3", ...dry], [0]);
      }
    }
    for (const dry of [[], ["--dry-run"]]) {
      const r = runs([voice, "--cues", "0,3", "--video", video, ...dry], [0]);
      if (!dry.length) assert.equal(read(path.join(dir, `patterns-out-${n - 1}`, "cues.json")).video, "mix.mp4", r.stdout);
    }
    // The music is read as the run reads it, before any work, with the
    // tests' musicfit named, as this repository is no install of voiceoverfit.
    const m = run([voice, "--cues", "0,3", "--music", music, "--length", "8", "--dry-run", "--out", path.join(dir, `patterns-out-${n++}`)], { timeout: 300000, killSignal: "SIGKILL", env: musicfitEnv() });
    assert.equal(m.signal, null, "the music: killed, held by a pipe");
    assert.equal(m.status, 0, m.stderr);
    for (const film of [flv, mkv]) {
      runs(["check", film]);
      runs(["clean", film], [0]);
      const r = runs([voice, "--cues", "0,3", "--video", film], [0]);
      assert.equal(read(path.join(dir, `patterns-out-${n - 1}`, "cues.json")).video, "mix.mp4", r.stdout);
    }
  } finally {
    // A reader held by one of the pipes is let go.
    for (const p of pipes) {
      try {
        fs.closeSync(fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
      } catch {
        // No reader is waiting.
      }
    }
  }
});

test("a list of other files saved under a media file's name, an ffconcat list, an HLS playlist, a DASH manifest with its <MPD far in or behind an ID3 tag, an IMF composition or an SDP description, is refused before any work, the dry run too, as a take, a line, a video and music, and no file it names is read", () => {
  const at = path.join(dir, "lists");
  const secrets = path.join(at, "secrets");
  const here = path.join(at, "case");
  fs.mkdirSync(secrets, { recursive: true });
  fs.mkdirSync(here, { recursive: true });
  const secret = take("secret.wav", { seconds: 11, spans: [[0.5, 10.5]], at: secrets, seed: 31 });
  const secretTs = path.join(secrets, "secret.ts");
  ffmpeg(["-i", secret, "-c:a", "aac", "-f", "mpegts", secretTs]);
  const secretM4a = path.join(secrets, "secret.m4a");
  ffmpeg(["-i", secret, "-c:a", "aac", secretM4a]);
  const privateMp4 = path.join(secrets, "private.mp4");
  ffmpeg([...moving(9, "200x150"), "-c:v", "libx264", "-pix_fmt", "yuv420p", privateMp4]);
  take("beside.wav", { seconds: 11, spans: [[0.5, 10.5]], at: here, seed: 33 });
  const voice = take("lists-take.wav", { seconds: 8, spans: [[0.5, 3.5], [4.5, 7.5]] });
  const far = `<!--${" ".repeat(200 * 1024)}-->\n`;
  const mpd = (base, kind) => `<?xml version="1.0"?>\n${far}<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT11S" minBufferTime="PT1S"><Period><AdaptationSet mimeType="${kind}"><Representation id="1" bandwidth="128000"><BaseURL>${base}</BaseURL></Representation></AdaptationSet></Period></MPD>\n`;
  const hls = `#EXTM3U\n#EXT-X-TARGETDURATION:11\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:11,\n${secretTs}\n#EXT-X-ENDLIST\n`;
  const lists = [
    ["concat.wav", "ffconcat version 1.0\nfile beside.wav\n", "an ffconcat list"],
    ["concat.mp4", "ffconcat version 1.0\nfile beside.wav\n", "an ffconcat list"],
    ["hls.wav", hls, "an HLS playlist"],
    ["hls.mp4", hls, "an HLS playlist"],
    ["hls.m3u8", hls, "an HLS playlist"],
    ["dash.wav", mpd(secretM4a, "audio/mp4"), "a DASH manifest"],
    ["dash.mp4", mpd(privateMp4, "video/mp4"), "a DASH manifest"],
    ["id3-dash.wav", Buffer.concat([id3(), Buffer.from(mpd(secretM4a, "audio/mp4"))]), "a DASH manifest"],
    ["id3-dash.mp4", Buffer.concat([id3(), Buffer.from(mpd(privateMp4, "video/mp4"))]), "a DASH manifest"],
    ["imf.mp4", `<?xml version="1.0"?>\n<CompositionPlaylist xmlns="http://www.smpte-ra.org/schemas/2067-3/2016"><ContentTitle>x</ContentTitle></CompositionPlaylist>\n`, "an IMF composition"],
    ["sdp.wav", "v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio 5004 RTP/AVP 0\n", "an SDP description"],
  ];
  let n = 0;
  for (const [name, body, kind] of lists) {
    const file = path.join(here, name);
    fs.writeFileSync(file, body);
    const said = `Cannot read ${name}: it is ${kind}, a list of other files or streams for ffmpeg to open, and voiceoverfit reads media files: give the recording or the video itself`;
    for (const args of [["check", file], ["clean", file], [file, "--cues", "0,4"], [voice, "--cues", "0,4", "--video", file], [voice, "--cues", "0,4", "--music", file, "--length", "8"]]) {
      for (const dry of [[], ["--dry-run"]]) {
        const out = path.join(dir, `lists-out-${n++}`);
        const r = run([...args, ...dry, "--out", out], { cwd: here, timeout: 300000, env: musicfitEnv() });
        assert.equal(r.status, 2, `${[...args, ...dry].join(" ")}: ${r.stdout}${r.stderr}`);
        assert.ok(r.stderr.includes(said), `${[...args, ...dry].join(" ")}: ${r.stderr}`);
        assert.ok(!fs.existsSync(out), `${[...args, ...dry].join(" ")}: wrote ${out}`);
      }
    }
  }
  // As a line file of a folder, and in a dry run with another file
  // missing, which makes no plan.
  const lines = path.join(at, "lines");
  fs.mkdirSync(lines, { recursive: true });
  fs.copyFileSync(voice, path.join(lines, "01.wav"));
  fs.copyFileSync(path.join(here, "dash.wav"), path.join(lines, "02.wav"));
  for (const dry of [[], ["--dry-run"]]) {
    const r = run([lines, "--cues", "0,8", "--length", "16", ...dry, "--out", path.join(dir, `lists-out-${n++}`)], { timeout: 300000 });
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.includes("Cannot read 02.wav: it is a DASH manifest"), r.stderr);
  }
  const missing = run([path.join(here, "dash.wav"), "--cues", "0,4", "--video", path.join(here, "no-such.mp4"), "--dry-run"], { timeout: 300000 });
  assert.equal(missing.status, 2, missing.stdout + missing.stderr);
  assert.ok(missing.stderr.includes("Cannot read dash.wav: it is a DASH manifest"), missing.stderr);
});

test("each list rule mirrors its demuxer's probe in ffmpeg on the text before the file's first NUL byte after its ID3 tags: #EXTM3U and ffconcat version at its start, <MPD and <CompositionPlaylist anywhere in any case, and a line that starts c=IN IP", () => {
  const { tell, READS } = lib("media");
  const at = path.join(dir, "list-rules");
  fs.mkdirSync(at, { recursive: true });
  const mp3 = path.join(at, "bare.mp3");
  ffmpeg([...tone(), "-c:a", "libmp3lame", "-id3v2_version", "0", "-write_xing", "0", mp3]);
  const wav = path.join(at, "bare.wav");
  ffmpeg([...tone(), "-c:a", "pcm_s16le", wav]);
  const write = (name, ...parts) => {
    const file = path.join(at, name);
    fs.writeFileSync(file, Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, "latin1")))));
    return file;
  };
  const list = (file, kind) => assert.throws(() => tell(file), (err) => err.message.startsWith(`Cannot read ${path.basename(file)}: it is ${kind}, a list of other files or streams`), path.basename(file));
  const none = (file) => assert.throws(() => tell(file), (err) => err.message === `Cannot read ${path.basename(file)}: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`, path.basename(file));
  // ffmpeg's SDP probe takes a line that starts c=IN IP anywhere before the
  // first NUL, however the text starts and whatever follows it.
  list(write("sdp-mp3.mp3", "v=1\r\nc=IN IP4 127.0.0.1\r\nm=audio 5004 RTP/AVP 14\r\n", fs.readFileSync(mp3)), "an SDP description");
  list(write("sdp-far.wav", "a line\n".repeat(30000), "c=IN IP6 ::1\n"), "an SDP description");
  list(write("sdp-crlf.wav", "o=x\n\rc=IN IP4 10.0.0.1\n"), "an SDP description");
  // Its DASH and IMF probes look for their marks anywhere, in any case.
  list(write("dash-plain.wav", "Notes on a stream\n<mpd profiles=\"urn:mpeg:dash:profile:isoff-live:2011\">\n"), "a DASH manifest");
  list(write("imf-plain.mp4", "x <compositionplaylist>\n"), "an IMF composition");
  list(write("hls.wav", "#EXTM3U\n#EXTINF:1,\nx.ts\n"), "an HLS playlist");
  list(write("concat.wav", "ffconcat version 1.0\nfile x.wav\n"), "an ffconcat list");
  list(write("id3-sdp.wav", id3(), "c=IN IP4 127.0.0.1\n"), "an SDP description");
  // What none of those probes takes is no list: a BOM before #EXTM3U, a
  // space before ffconcat, an SDP text with no c=IN IP line, a mark after
  // a NUL byte, and a media file whose bytes after its header hold one.
  none(write("bom-hls.wav", "\xEF\xBB\xBF#EXTM3U\nx.ts\n"));
  none(write("space-concat.wav", " ffconcat version 1.0\nfile x.wav\n"));
  none(write("v0.wav", "v=0\no=- 0 0 IN IP4 x\ns=x\n"));
  none(write("after-nul.wav", "text\u0000<MPD>c=IN IP4 1.2.3.4\n"));
  assert.equal(tell(write("wav-mark.wav", fs.readFileSync(wav), "\nc=IN IP4 1.2.3.4\n<MPD>")).format, "wav");
});

test("a file of no format of the table is refused before any work, naming the formats voiceoverfit reads, and so is an empty one", () => {
  const at = path.join(dir, "noformat");
  fs.mkdirSync(at, { recursive: true });
  const text = path.join(at, "notes.wav");
  fs.writeFileSync(text, "not a recording\n");
  const empty = path.join(at, "empty.wav");
  fs.writeFileSync(empty, "");
  const { READS } = lib("media");
  const nut = path.join(at, "take.nut");
  ffmpeg([...tone(), "-c:a", "pcm_s16le", nut]);
  for (const [file, said] of [[text, `Cannot read notes.wav: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`], [nut, `Cannot read take.nut: voiceoverfit reads sound and video in ${READS}`], [empty, "Cannot read empty.wav: it is empty"]]) {
    for (const dry of [[], ["--dry-run"]]) {
      const r = run(["check", file, ...dry, "--out", path.join(at, "out")]);
      assert.equal(r.status, 2, r.stderr);
      assert.ok(r.stderr.includes(said), r.stderr);
    }
  }
  // The way out the README and the skill give, tried: converted, it reads.
  const wav = path.join(at, "take-copy.wav");
  ffmpeg(["-i", nut, wav]);
  const back = run(["check", wav, "--out", path.join(at, "out-copy")]);
  assert.ok(back.status === 0 || back.status === 1, back.stderr);
  assert.ok(fs.existsSync(path.join(at, "out-copy", "check.json")), back.stderr);
});

test("an MP3 or an ADTS AAC is told by frames from the first byte after its ID3 tags, zero bytes before them passed by, and an MPEG-PS with no pack header first, in which three chained frames turned up after other bytes, is told as the MPEG-PS it is and not by those frames", () => {
  const { tell } = lib("media");
  const at = path.join(dir, "frames");
  fs.mkdirSync(at, { recursive: true });
  const mp3 = path.join(at, "bare.mp3");
  ffmpeg([...tone(), "-c:a", "libmp3lame", "-id3v2_version", "0", "-write_xing", "0", mp3]);
  const aac = path.join(at, "bare.aac");
  ffmpeg([...tone(), "-c:a", "aac", "-f", "adts", aac]);
  const ps = path.join(at, "full.mpg");
  ffmpeg([...moving(), ...tone(), "-c:v", "mpeg1video", "-c:a", "mp2", "-shortest", "-f", "mpeg", ps]);
  const write = (name, ...parts) => {
    const file = path.join(at, name);
    fs.writeFileSync(file, Buffer.concat(parts));
    return file;
  };
  // Zero bytes before the first frame, as a tagger can leave after a tag,
  // are passed by, as ffmpeg's demuxers pass them, and read as before.
  const zeros = write("zeros.mp3", Buffer.alloc(2000), fs.readFileSync(mp3));
  assert.equal(tell(zeros).format, "mp3");
  assert.equal(tell(write("tag-zeros.mp3", id3(), Buffer.alloc(300), fs.readFileSync(mp3))).format, "mp3");
  assert.equal(tell(write("zeros.aac", Buffer.alloc(2000), fs.readFileSync(aac))).format, "aac");
  const read = run(["check", zeros, "--out", path.join(at, "check-zeros")]);
  assert.ok(read.status === 0 || read.status === 1, read.stderr);
  assert.ok(fs.existsSync(path.join(at, "check-zeros", "check.json")), read.stderr);
  // An MPEG-PS whose first pack header is cut off so it starts with its
  // system header: as MP3 frames it was read as noise, or called damaged.
  // Frames after other bytes are told only by a long run of them (see the
  // next test), and its own units, one after another, tell it.
  const cut = fs.readFileSync(ps).subarray(12);
  assert.deepEqual([...cut.subarray(0, 4)], [0, 0, 1, 0xbb]);
  assert.equal(tell(write("nopack.mpg", cut)).format, "mpeg");
});

test("a broadcast recorded from its middle, cut at a byte or behind a recorder's own head, and an MXF with a run-in, whose own start lies up to 64 KiB in, are told as what they are, and their sound is that of the whole file; where it lies further in, the file is refused as of no format of the table", () => {
  const { tell, READS } = lib("media");
  const at = path.join(dir, "late");
  fs.mkdirSync(at, { recursive: true });
  const make = (name, args) => {
    const file = path.join(at, name);
    ffmpeg([...moving(4), ...tone(4), ...args, "-shortest", file]);
    return fs.readFileSync(file);
  };
  const ts = make("whole.ts", ["-c:v", "mpeg2video", "-c:a", "mp2", "-f", "mpegts"]);
  const m2ts = make("whole.m2ts", ["-c:v", "mpeg2video", "-c:a", "mp2", "-f", "mpegts", "-mpegts_m2ts_mode", "1"]);
  const ps = make("whole.mpg", ["-c:v", "mpeg2video", "-c:a", "mp2", "-f", "vob"]);
  const mxf = make("whole.mxf", ["-c:v", "mpeg2video", "-c:a", "pcm_s16le", "-ar", "48000", "-f", "mxf"]);
  // A recorder's head: text of its own, with no NUL byte in it.
  const head = (length) => Buffer.from("recorded by a set-top box, chapter marks follow: 00:01:12 ".repeat(1200)).subarray(0, length);
  const sound = (file, format) => execFileSync("ffmpeg", ["-v", "error", "-f", format, "-i", file, "-map", "0:a:0", "-f", "md5", "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  // Packets of 204 bytes, 16 of check bytes after each of 188.
  const checked = Buffer.concat(Array.from({ length: ts.length / 188 }, (_, i) => Buffer.concat([ts.subarray(i * 188, (i + 1) * 188), Buffer.alloc(16, 0x5a)])));
  fs.writeFileSync(path.join(at, "whole.204.ts"), checked);
  for (const [name, format, whole] of [["ts", "mpegts", ts], ["204.ts", "mpegts", checked], ["m2ts", "mpegts", m2ts], ["mpg", "mpeg", ps], ["mxf", "mxf", mxf]]) {
    const wanted = sound(path.join(at, `whole.${name}`), format);
    for (const far of [300, 5000, 65000]) {
      const file = path.join(at, `head${far}.${name}`);
      fs.writeFileSync(file, Buffer.concat([head(far), whole]));
      assert.equal(tell(file).format, format, `${name} behind ${far} bytes`);
      assert.equal(sound(file, format), wanted, `${name} behind ${far} bytes`);
    }
    // Past the first 64 KiB no format is looked for.
    const far = path.join(at, `far.${name}`);
    fs.writeFileSync(far, Buffer.concat([head(66000), whole]));
    assert.throws(() => tell(far), (err) => err.message === `Cannot read far.${name}: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`);
  }
  // Cut inside its first packets, as a recording started from the middle.
  const cutTs = path.join(at, "cut.ts");
  fs.writeFileSync(cutTs, ts.subarray(100));
  assert.equal(tell(cutTs).format, "mpegts");
  const cutPs = path.join(at, "cut.mpg");
  fs.writeFileSync(cutPs, ps.subarray(1000));
  assert.equal(tell(cutPs).format, "mpeg");
  // The whole way through: a check of one of each reads it.
  for (const file of ["head5000.ts", "head5000.mpg", "head5000.mxf", "cut.mpg"]) {
    const out = path.join(at, `check-${file}`);
    const r = run(["check", path.join(at, file), "--out", out]);
    assert.ok(r.status === 0 || r.status === 1, `${file}: ${r.stderr}`);
    assert.ok(fs.existsSync(path.join(out, "check.json")), `${file}: ${r.stderr}`);
  }
});

// The last frame of a stream's sound ends a file, and the first ones start a
// file cut there, so both were told by those frames alone: 0.35 s of a take
// of 6 s was read, with exit code 0.
test("a short MPEG-TS or MPEG-PS behind other bytes, or cut where a frame of its sound starts, is told as what it is, never as the MP3 or the AAC its frames are, and its sound is that of the whole file", () => {
  const { tell } = lib("media");
  const at = path.join(dir, "late-short");
  fs.mkdirSync(at, { recursive: true });
  const head = (length) => Buffer.from("recorded by a set-top box, chapter marks follow: 00:01:12 ".repeat(100)).subarray(0, length);
  const write = (name, b) => {
    fs.writeFileSync(path.join(at, name), b);
    return path.join(at, name);
  };
  const wrong = [];
  let forms = 0;
  const sound = (s) => ["-f", "lavfi", "-i", `anoisesrc=d=${s}:c=pink:r=48000:a=0.3:seed=${s}`, "-ac", "1"];
  for (const [ext, format, codecs] of [["ts", "mpegts", [["aac", "32k"], ["aac", "64k"], ["mp2", "64k"]]], ["mpg", "mpeg", [["mp2", "32k"], ["mp2", "64k"], ["mp2", "192k"]]]]) {
    for (const [codec, rate] of codecs) {
      for (const s of [1, 2, 3, 6]) {
        const whole = path.join(at, `${codec}-${rate}-${s}.${ext}`);
        ffmpeg([...sound(s), "-c:a", codec, "-b:a", rate, "-f", ext === "ts" ? "mpegts" : "vob", whole]);
        const b = fs.readFileSync(whole);
        // Its first frame of sound, past the first packet's head.
        const frame = b.findIndex((x, i) => x === 0xff && (b[i + 1] & 0xf0) === 0xf0 && i > 20);
        for (const [how, form] of [["300", Buffer.concat([head(300), b])], ["5000", Buffer.concat([head(5000), b])], ["cut", b.subarray(frame)]]) {
          forms++;
          let is;
          try {
            is = tell(write(`form.${ext}`, form)).format;
          } catch (err) {
            is = err.message;
          }
          if (is !== format) wrong.push(`${codec} ${rate} ${s} s ${how}: ${is}`);
        }
      }
    }
  }
  assert.deepEqual([forms, wrong], [72, []]);
  // The whole way through.
  const whole = fs.readFileSync(path.join(at, "aac-64k-6.ts"));
  const behind = write("behind.ts", Buffer.concat([head(300), whole]));
  const out = path.join(at, "check");
  const r = run(["check", behind, "--out", out]);
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  assert.ok(Math.abs(read(path.join(out, "check.json")).audio.seconds - 6) < 0.1, r.stdout);
});

test("a file with only some marks of a format is told as none of the table: a JPEG XL in its box, a DSF, bare or behind an ID3 tag, an EBML file of another type though the word matroska stands in it, packets whose head says they hold nothing, a text whose lines stand as far apart as an MPEG-TS's packets, its fourth letters counting up, a font's numbers that read as an MPEG-PS's packets of no length, an MXF's key with no MXF behind it, and a zip or a tar that holds a film as it is; and a playlist whose lines stand 188, 192 or 204 bytes apart is told as the list it is", () => {
  const { tell, READS } = lib("media");
  const at = path.join(dir, "marks");
  fs.mkdirSync(at, { recursive: true });
  const write = (name, ...parts) => {
    const file = path.join(at, name);
    fs.writeFileSync(file, Buffer.concat(parts.map((part) => Buffer.from(part))));
    return file;
  };
  const none = (file) => assert.throws(() => tell(file), (err) => err.message === `Cannot read ${path.basename(file)}: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`, path.basename(file));
  // A JPEG XL's first box, then an ftyp of its own, as every such file has.
  none(write("picture.jxl", [0, 0, 0, 12], "JXL ", [0x0d, 0x0a, 0x87, 0x0a], [0, 0, 0, 20], "ftypjxl ", [0, 0, 0, 0], "jxl ", Buffer.alloc(4000, 7)));
  const dsf = Buffer.alloc(8000);
  dsf.write("DSD ", 0, "latin1");
  dsf.writeUInt32LE(28, 4);
  dsf.write("fmt ", 28, "latin1");
  none(write("take.dsf", dsf));
  none(write("tagged.dsf", id3(), dsf));
  // An EBML header of the type "private", with the word in another element.
  const type = Buffer.concat([Buffer.from([0x42, 0x82, 0x87]), Buffer.from("private")]);
  const other = Buffer.concat([Buffer.from([0xec, 0x88]), Buffer.from("matroska")]);
  none(write("other.mkv", [0x1a, 0x45, 0xdf, 0xa3, 0x80 | (type.length + other.length)], type, other, Buffer.alloc(4000, 7)));
  // A sync byte every 188 bytes, each packet's head saying it holds neither
  // a field nor a payload.
  const packet = Buffer.alloc(188, 0x20);
  packet[0] = 0x47;
  packet[3] = 0x00;
  none(write("empty.ts", ...Array(400).fill(packet)));
  // A playlist's lines may stand as far apart as an MPEG-TS's packets do.
  for (const size of [188, 192, 204]) {
    const line = (text) => `${text.padEnd(size - 1, "0")}\n`;
    const list = write(`list${size}.ts`, line("#EXTM3U"), ...Array(400).fill(line("G/p/private.ts?")));
    assert.throws(() => tell(list), (err) => err.message.startsWith(`Cannot read list${size}.ts: it is an HLS playlist`), `lines of ${size} bytes`);
    // One without the first line that says so.
    none(write(`plain${size}.ts`, line("my tapes"), ...Array(400).fill(line("G/p/private.ts?"))));
    none(write(`count${size}.ts`, line("my tapes"), ...Array.from({ length: 400 }, (_, i) => line(`G/p${i % 10}.ts?`))));
    none(write(`first${size}.ts`, ...Array.from({ length: 400 }, (_, i) => line(`G/p${i % 10}.ts?`))));
  }
  // Rows of a font's numbers, each 6 bytes or 16, as two fonts have them.
  for (const row of [[0, 0, 1, 0xfe, 0, 0], [0, 0, 1, 0xfb, 0, 0x0a, 2, 0x13, 0, 0x0a, 1, 0xf7, 0, 0, 2, 9]]) {
    none(write("font.ttf", [0, 1, 0, 0, 0, 19], Buffer.alloc(3000, 7), ...Array(200).fill(row), Buffer.alloc(3000, 7)));
  }
  // The key an MXF starts with, in a list of such keys.
  const key = [0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01, 0x0d, 0x01, 0x02, 0x01, 0x01, 0x02];
  none(write("magic", "MIME-Magic\0\n[50:application/mxf]\n>0=\0\x0e", key, "+257\n[50:application/x-more]\n", Buffer.alloc(4000, 0x37)));
  // A film stored as it is in a zip or a tar, whose own head comes first.
  const film = (name, format) => {
    ffmpeg([...moving(2), ...tone(2), "-c:v", "mpeg2video", "-c:a", "mp2", "-shortest", "-f", format, path.join(at, name)]);
    return fs.readFileSync(path.join(at, name));
  };
  const stored = film("film.ts", "mpegts");
  const zip = Buffer.alloc(30);
  zip.write("PK\x03\x04", 0, "latin1");
  zip.writeUInt16LE(8, 26);
  none(write("film.zip", zip, "film.mpg", film("film.mpg", "vob")));
  const tar = Buffer.alloc(512);
  tar.write("film.ts", 0, "latin1");
  tar.write("ustar", 257, "latin1");
  none(write("film.tar", tar, stored));
  // An SDP description is one with a NUL in a line too, as ffmpeg reads its
  // lines.
  const sdp = write("call.ts", "v=0\0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio 50004 RTP/AVP 0\n", stored);
  assert.throws(() => tell(sdp), (err) => err.message.startsWith("Cannot read call.ts: it is an SDP description"));
});

test("an MP3 or an ADTS AAC whose frames start after other bytes, as a stream recorded from its middle, a file cut at a byte or one with junk in front, is told when 32 or more frames of one kind follow one another from a place in its first 64 KiB, or run to its end, and read from that frame on with -skip_initial_bytes, its samples those of the stream from there; with fewer it is refused in words that name the bytes before its first frame, with the command that converts it (O5 of the second review round)", () => {
  const { tell, skipOf, startOf } = lib("media");
  const { INPUT } = lib("ffmpeg");
  const at = path.join(dir, "frames-later");
  fs.mkdirSync(at, { recursive: true });
  // MPEG-1 Layer III at 48 kHz and 128 kb/s: every frame is 384 bytes.
  const mp3 = path.join(at, "bare.mp3");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=4", "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "0", "-write_xing", "0", mp3]);
  const aac = path.join(at, "bare.aac");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=4", "-c:a", "aac", "-f", "adts", aac]);
  const frames = fs.readFileSync(mp3);
  assert.equal(frames.length % 384, 0);
  // The same in stereo: frames of the same size, of another kind.
  const mp3Stereo = path.join(at, "bare-stereo.mp3");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=4", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "0", "-write_xing", "0", mp3Stereo]);
  const stereo = fs.readFileSync(mp3Stereo);
  assert.equal(stereo.length % 384, 0);
  // Junk with no zero byte and no 0xFF in it, as a stream's start can hold.
  const junk = Buffer.from(Array.from({ length: 700 }, (_, i) => 1 + ((i * 37 + 11) % 250)));
  const write = (name, ...parts) => {
    const file = path.join(at, name);
    fs.writeFileSync(file, Buffer.concat(parts));
    return file;
  };
  const md5 = (args) => spawnSync("ffmpeg", ["-v", "error", ...args, "-map", "0:a:0", "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();
  // Each is told, opened past what comes before the run, and read as the
  // bytes from there, written as a file of their own, read.
  const aacStart = (() => {
    const b = fs.readFileSync(aac);
    let p = 0;
    while (p < 301) p += ((b[p + 3] & 3) << 11) | (b[p + 4] << 3) | (b[p + 5] >> 5);
    return p;
  })();
  const cases = [
    ["cut.mp3", "mp3", frames.subarray(20001), 384 - (20001 % 384), 0],
    ["junk.mp3", "mp3", Buffer.concat([junk, frames]), 700, 0],
    ["tag-junk.mp3", "mp3", Buffer.concat([id3(), junk, frames]), 700, 512],
    ["thirty-two.mp3", "mp3", Buffer.concat([junk, frames.subarray(0, 32 * 384), junk]), 700, 0],
    ["to-the-end.mp3", "mp3", Buffer.concat([junk, frames.subarray(0, 5 * 384)]), 700, 0],
    ["cut.aac", "aac", fs.readFileSync(aac).subarray(301), aacStart - 301, 0],
    ["junk.aac", "aac", Buffer.concat([junk, fs.readFileSync(aac)]), 700, 0],
  ];
  for (const [name, format, bytes, lead, tag] of cases) {
    const file = write(name, bytes);
    assert.equal(tell(file).format, format, name);
    assert.equal(skipOf(file), tag + lead, name);
    assert.equal(startOf(file), tag + lead, name);
    assert.deepEqual(INPUT(file).slice(0, 4), ["-skip_initial_bytes", String(tag + lead), "-f", format], name);
    const from = write(`from-${name}`, bytes.subarray(tag + lead));
    assert.equal(md5(INPUT(file)), md5(["-f", format, "-i", from]), name);
  }
  // ADTS frames of 5000 bytes, of which fewer than 32 fit in what is read to
  // tell a file, run on past its end, and tell it too.
  const big = Buffer.concat([Buffer.from([0xff, 0xf1, 0x4c, 0x82, 0x71, 0x1f, 0xfc]), Buffer.alloc(5000 - 7)]);
  const wide = write("wide.aac", junk, ...Array(40).fill(big));
  assert.equal(tell(wide).format, "aac");
  assert.equal(skipOf(wide), 700);
  // A run of the command line reads one, and the dry run takes it.
  const check = run(["check", path.join(at, "junk.mp3"), "--out", path.join(at, "check-junk")]);
  assert.ok(check.status === 0 || check.status === 1, check.stderr);
  assert.ok(fs.existsSync(path.join(at, "check-junk", "check.json")), check.stderr);
  const dry = run(["check", path.join(at, "junk.mp3"), "--dry-run", "--out", path.join(at, "check-junk-dry")]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!fs.existsSync(path.join(at, "check-junk-dry")));
  // Fewer frames of one kind in a row after other bytes are refused, by the
  // bytes before the first of them, behind the tags.
  for (const [name, bytes, words] of [
    ["thirty-one.mp3", Buffer.concat([junk, frames.subarray(0, 31 * 384), junk]), "700 bytes come before what reads as its first MP3 frame, and only 31 frames of one kind follow it in a row"],
    ["tag-few.mp3", Buffer.concat([id3(), junk, frames.subarray(0, 3 * 384), junk]), "700 bytes after its ID3 tags come before what reads as its first MP3 frame, and only 3 frames of one kind follow it in a row"],
    // Frames that follow one another by their lengths, 20 in mono and 20 in
    // stereo, are no run of one kind.
    ["mixed.mp3", Buffer.concat([junk, frames.subarray(0, 20 * 384), stereo.subarray(0, 20 * 384), junk]), "700 bytes come before what reads as its first MP3 frame, and only 20 frames of one kind follow it in a row"],
  ]) {
    const file = write(name, bytes);
    const said = `Cannot read ${name}: ${words}, where voiceoverfit reads a stream whose frames start after other bytes only when 32 or more do, or run to its end, as one recorded from its middle or cut at a byte does. A copy converted reads, and this command writes one: ffmpeg -i <this file> <the copy>.wav`;
    assert.throws(() => tell(file), (err) => err.message === said, name);
    for (const dry of [[], ["--dry-run"]]) {
      const r = run(["check", file, ...dry, "--out", path.join(at, "check-few")]);
      assert.equal(r.status, 2, r.stderr);
      assert.ok(r.stderr.includes(said), r.stderr);
      assert.ok(!fs.existsSync(path.join(at, "check-few")));
    }
  }
});

test("an MP3 or an ADTS AAC whose first frames after other bytes break off before 32, by damage, a dropout or more junk, is read from the first of three or more frames of the long run's kind, ffmpeg passing by what lies between, so none of its first sound is lost and its read is 0.1.1's, a read that probes the whole file (O6 of the third review round)", () => {
  const { tell, skipOf } = lib("media");
  const { INPUT } = lib("ffmpeg");
  const at = path.join(dir, "frames-broken");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("broken-take.wav", { seconds: 20, spans: [[0.12, 0.65], [1.2, 6.5], [7.5, 11.9], [13.4, 19.5]], at });
  // MPEG-1 Layer III at 48 kHz and 128 kb/s, every frame 384 bytes, and ADTS.
  const mp3 = path.join(at, "bare.mp3");
  ffmpeg(["-i", voice, "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "0", "-write_xing", "0", mp3]);
  const aac = path.join(at, "bare.aac");
  ffmpeg(["-i", voice, "-ac", "1", "-c:a", "aac", "-f", "adts", aac]);
  const frames = fs.readFileSync(mp3);
  assert.equal(frames.length % 384, 0);
  const adts = fs.readFileSync(aac);
  const bounds = [0];
  while (bounds[bounds.length - 1] < adts.length) {
    const p = bounds[bounds.length - 1];
    bounds.push(p + (((adts[p + 3] & 3) << 11) | (adts[p + 4] << 3) | (adts[p + 5] >> 5)));
  }
  const junk = (n) => Buffer.from(Array.from({ length: n }, (_, i) => 1 + ((i * 37 + 11) % 250)));
  const md5 = (args) => spawnSync("ffmpeg", ["-v", "error", ...args, "-map", "0:a:0", "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();
  // 700 bytes, frames 2 to 21, 500 bytes, then the rest from frame 22; and
  // a tag, 100 bytes, three frames, 700 bytes, the rest.
  for (const [name, bytes, lead] of [
    ["few20.mp3", Buffer.concat([junk(700), frames.subarray(384, 384 * 21), junk(500), frames.subarray(384 * 21)]), 700],
    ["few20.aac", Buffer.concat([junk(700), adts.subarray(bounds[1], bounds[21]), junk(500), adts.subarray(bounds[21])]), 700],
    ["few3tag.mp3", Buffer.concat([id3(), junk(100), frames.subarray(0, 384 * 3), junk(700), frames.subarray(384 * 3)]), 512 + 100],
    // A lone frame in the bytes before is no run of three: the read starts
    // at the long run (R4N6 of the fourth review round).
    ["lone.mp3", Buffer.concat([junk(700), frames.subarray(0, 384), junk(500), frames.subarray(384)]), 700 + 384 + 500],
  ]) {
    const file = path.join(at, name);
    fs.writeFileSync(file, bytes);
    assert.equal(tell(file).format, path.extname(name).slice(1), name);
    assert.equal(skipOf(file), lead, name);
    assert.equal(md5(INPUT(file)), md5(["-i", file]), name);
  }
  // Five frames of another kind, in stereo, before the long run are no
  // frames of its kind: the read starts at the long run (R4N6).
  const stereo = path.join(at, "bare-stereo.mp3");
  ffmpeg(["-i", voice, "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "0", "-write_xing", "0", stereo]);
  const other = fs.readFileSync(stereo);
  assert.equal(other.length % 384, 0);
  const kinds = path.join(at, "kinds.mp3");
  fs.writeFileSync(kinds, Buffer.concat([junk(700), other.subarray(0, 384 * 5), junk(500), frames]));
  assert.equal(tell(kinds).format, "mp3");
  assert.equal(skipOf(kinds), 700 + 384 * 5 + 500);
});

test("a file behind an ID3 tag is read with -skip_initial_bytes before -f in every call, its samples those of its copy with no tag, as a WAV, an AIFF, a CAF, a Matroska file, a WMA, an AVI, an FLV, an AMR and a picture; an MP4 or a MOV behind one is refused before any work with the copy without the tag as the way out, which reads; an MP3, an AAC, a FLAC and an Ogg behind one read as before", async () => {
  const { probe, decodeAll } = lib("ffmpeg");
  const { tell } = lib("media");
  const at = path.join(dir, "tagged");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("tagged-take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002 });
  const made = { wav: voice };
  for (const [ext, args] of [["aiff", ["-c:a", "pcm_s16be"]], ["caf", ["-c:a", "pcm_s16le"]], ["mkv", ["-c:a", "flac"]], ["wma", ["-c:a", "wmav2"]], ["avi", ["-c:a", "pcm_s16le"]], ["flv", ["-c:a", "aac", "-f", "flv"]], ["m4a", ["-c:a", "aac"]], ["mp3", ["-c:a", "libmp3lame", "-id3v2_version", "0"]], ["aac", ["-c:a", "aac", "-f", "adts"]], ["flac", []], ["ogg", ["-c:a", "libvorbis"]]]) {
    made[ext] = path.join(at, `take.${ext}`);
    ffmpeg(["-i", voice, ...args, made[ext]]);
  }
  // AMR by hand, which few ffmpegs write: its mark, then frames of mode 7.
  made.amr = path.join(at, "take.amr");
  fs.writeFileSync(made.amr, Buffer.concat([Buffer.from("#!AMR\n", "latin1"), ...Array.from({ length: 150 }, (_, i) => Buffer.concat([Buffer.from([0x3c]), Buffer.alloc(31, (i * 37) & 0xff)]))]));
  made.png = path.join(at, "still.png");
  ffmpeg([...moving(1), "-frames:v", "1", made.png]);
  const tagged = (ext) => {
    const file = path.join(at, `id3-take.${ext}`);
    fs.writeFileSync(file, Buffer.concat([id3(512), fs.readFileSync(made[ext])]));
    return file;
  };
  const samples = async (file) => {
    await probe(file);
    const x = await decodeAll(file, { channels: 1 });
    return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  };
  for (const [ext, format] of [["wav", "wav"], ["aiff", "aiff"], ["caf", "caf"], ["mkv", "matroska"], ["wma", "asf"], ["avi", "avi"], ["flv", "flv"], ["amr", "amr"]]) {
    const file = tagged(ext);
    assert.equal(tell(file).format, format, ext);
    assert.ok((await samples(file)).equals(await samples(made[ext])), `${ext}: the samples behind the tag differ from the copy's`);
  }
  // A picture behind a tag is read too, as the still it is.
  const picture = tagged("png");
  assert.equal(tell(picture).format, "png_pipe");
  const stillInfo = await probe(picture);
  assert.ok(stillInfo.video && stillInfo.video.still && !stillInfo.audio);
  // A check of a tagged WAV gives the numbers of its copy with no tag.
  const numbers = (file, out) => {
    const r = run(["check", file, "--out", path.join(at, out), "--json"]);
    assert.ok(r.status === 0 || r.status === 1, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.ok(j.audio && Number.isFinite(j.audio.integrated), r.stdout);
    return JSON.stringify([j.audio, j.checks, j.pass]);
  };
  assert.equal(numbers(tagged("wav"), "check-tagged-wav"), numbers(made.wav, "check-plain-wav"));
  // An MP4 or a MOV keeps where its samples lie from the file's first byte.
  const m4a = tagged("m4a");
  const words = "Cannot read id3-take.m4a: it starts with an ID3 tag of 512 bytes before an MP4 or a MOV, which counts where its samples lie from the file's first byte, so the tag sends every read to the wrong place: ffmpeg 9 reads none of it, and ffmpeg 8 and 4.4 read other bytes as its sound. A copy without the tag reads, and this command writes one: ffmpeg -skip_initial_bytes 512 -f data -i <this file> -map 0 -c copy -f data <the copy>.mp4";
  for (const args of [["check", m4a], ["clean", m4a], [m4a, "--cues", "0,3"]]) {
    for (const dry of [[], ["--dry-run"]]) {
      const r = run([...args, ...dry, "--out", path.join(at, "out")]);
      assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
      assert.ok(r.stderr.includes(words), r.stderr);
    }
  }
  // The command the refusal gives, with the file and a copy in place of its
  // tags, writes a file a run reads, the very bytes after the tag.
  const command = /this command writes one: (ffmpeg .*)$/m.exec(run(["check", m4a]).stderr)[1];
  const out = path.join(at, "copy-m4a.mp4");
  const args = command.replace("<this file>", "\u0000in").replace("<the copy>.mp4", "\u0000out").split(" ").slice(1).map((w) => (w === "\u0000in" ? m4a : w === "\u0000out" ? out : w));
  const wrote = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.deepEqual(fs.readFileSync(out), fs.readFileSync(made.m4a));
  const back = run(["check", out, "--out", path.join(at, "check-copy-m4a")]);
  assert.ok(back.status === 0 || back.status === 1, back.stderr);
  assert.ok(fs.existsSync(path.join(at, "check-copy-m4a", "check.json")), back.stderr);
  for (const ext of ["mp3", "aac", "flac", "ogg"]) {
    const r = run(["check", tagged(ext), "--out", path.join(at, `check-${ext}`)]);
    assert.ok(r.status === 0 || r.status === 1, `${ext}: ${r.stderr}`);
    assert.ok(fs.existsSync(path.join(at, `check-${ext}`, "check.json")), ext);
  }
});

test("an MP3 or an AAC behind an ID3v2 tag whose size is written as a plain number, as some taggers write it, is read whole from the tag's end on, its samples those of its copy with no tag, where one with a cover past 64 KiB was refused, and nothing else is told behind such a tag; and a Matroska file whose header gives no type is read as one, where it was refused, and one cut in its header is not (media-changes 1 and 4)", async () => {
  const { probe, decodeAll } = lib("ffmpeg");
  const { tell, startOf } = lib("media");
  const at = path.join(dir, "plain-tag");
  fs.mkdirSync(at, { recursive: true });
  // Bytes no frame starts with, the same in every run.
  const junk = (n) => {
    let x = 0x9e3779b9;
    return Buffer.from(Uint8Array.from({ length: n }, () => {
      x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x6d2b79f5;
      return (x >>> 24) % 255;
    }));
  };
  const tag = (length, size = length) => {
    const head = Buffer.from("ID3\x04\0\0\0\0\0\0APIC", "latin1");
    head.writeUInt32BE(size, 6);
    return Buffer.concat([head, junk(length - 4)]);
  };
  const file = path.join(at, "it");
  const put = (...parts) => fs.writeFileSync(file, Buffer.concat(parts));
  const none = () => assert.throws(() => tell(file), /its first bytes are those of none of them|come before what reads as its first/);
  const samples = async (name) => {
    await probe(name);
    const x = await decodeAll(name, { channels: 1 });
    return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  };
  const voice = take("plain-tag-take.wav", { seconds: 4, spans: [[0.5, 1.6], [2.3, 3.4]], noise: 0.002 });
  const made = {};
  for (const [ext, args] of [["mp3", ["-c:a", "libmp3lame", "-id3v2_version", "0", "-write_id3v1", "0"]], ["aac", ["-c:a", "aac"]], ["mkv", ["-c:a", "flac"]]]) {
    made[ext] = path.join(at, `take.${ext}`);
    ffmpeg(["-i", voice, ...args, made[ext]]);
  }
  // The size of the first has a byte past 127, which no size of seven bits
  // has, and that of the second none, so it reads as one of 42,224 too. Both
  // covers hold more than the 64 KiB in which such frames are looked for.
  const [odd, even] = [0x249f4, 0x24970];
  for (const ext of ["mp3", "aac"]) {
    const bare = fs.readFileSync(made[ext]);
    const plain = await samples(made[ext]);
    assert.ok(plain.length > 4 * 3 * 48000, `${ext}: ${plain.length}`);
    for (const length of [odd, even, 1000]) {
      put(tag(length), bare);
      assert.equal(tell(file).format, ext, `${ext} behind ${length}`);
      assert.equal(startOf(file), 10 + length, `${ext} behind ${length}`);
      assert.ok((await samples(file)).equals(plain), `${ext} behind ${length}: the samples differ from the copy's`);
    }
    // Sound that starts anywhere but at the tag's end, a tag as long as the
    // file or longer, and another format behind such a tag are none.
    for (const length of [odd, even]) {
      for (const parts of [[tag(length), junk(20), bare], [tag(length)], [tag(length, length + bare.length + 9000), bare], [tag(length), fs.readFileSync(voice)]]) {
        put(...parts);
        none();
      }
    }
  }
  // A tag whose size is written as the format has it, other bytes and then the
  // sound, a later frame of which starts where that size, read as a plain
  // number, ends: 384 (00 00 03 00) reads as 768. It is read from its first
  // frame. LAME's own first frame, which is of another kind, is left out.
  const lame = fs.readFileSync(made.mp3);
  const frame = lame.indexOf(Buffer.from([0xff, 0xfb]), 4);
  assert.ok(frame > 0 && lame[2 * frame] === 0xff && 384 % frame === 0, `a frame of ${frame} bytes`);
  const right = tag(384, 0x300);
  put(right, junk(frame), lame.subarray(frame));
  assert.equal(tell(file).format, "mp3");
  assert.equal(startOf(file), 10 + 384 + frame);
  // The header of a Matroska file with its type, the element 0x4282, made an
  // empty one of the same length.
  const mkv = fs.readFileSync(made.mkv);
  const type = mkv.indexOf(Buffer.from([0x42, 0x82, 0x88]));
  assert.ok(type > 0 && type < 60);
  const untyped = Buffer.from(mkv);
  untyped.set([0xec, 0x89], type);
  untyped.fill(0, type + 2, type + 11);
  put(untyped);
  assert.equal(tell(file).format, "matroska");
  assert.ok((await samples(file)).equals(await samples(made.mkv)), "the samples of a Matroska file with no type");
  put(mkv.subarray(0, type));
  none();
});

test("a stream whose decoder an ffprobe or an ffmpeg kept to some codecs leaves out, as the hosted guard's do, is named as such, never as an unknown or damaged file, and the guard's whole list is not quoted", () => {
  const home = plainDir("codec-kept");
  const file = path.join(home, "s64.wav");
  ffmpeg([...tone(4), "-c:a", "pcm_s64le", file]);
  const guard = path.join(__dirname, "fixtures", "guard");
  const real = (tool) => spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  const probeKept = run(["check", file, "--out", path.join(home, "c1")], { env: { ...process.env, FFMPEG_PATH: path.join(guard, "ffmpeg"), FFPROBE_PATH: path.join(guard, "ffprobe") } });
  assert.equal(probeKept.status, 2, probeKept.stderr);
  assert.ok(probeKept.stderr.includes('Cannot read s64.wav: the ffprobe this run uses will not decode its pcm_s64le stream, as its whitelist of codecs leaves pcm_s64le out ("Codec (pcm_s64le) not on whitelist"). That is how that ffprobe is set up, not a fault of the file'), probeKept.stderr);
  const decodeKept = run(["check", file, "--out", path.join(home, "c2")], { env: { ...process.env, FFMPEG_PATH: path.join(guard, "ffmpeg"), FFPROBE_PATH: real("ffprobe") } });
  assert.equal(decodeKept.status, 1, decodeKept.stderr);
  assert.ok(decodeKept.stderr.includes('Cannot read s64.wav: the ffmpeg this run uses will not decode its pcm_s64le stream, as its whitelist of codecs leaves pcm_s64le out ("Codec (pcm_s64le) not on whitelist"). That is how that ffmpeg is set up, not a fault of the file'), decodeKept.stderr);
  for (const r of [probeKept, decodeKept]) assert.doesNotMatch(r.stderr, /damaged|does not know this format|012v,aac/);
});

// A video of one colour with a tone of its own, for a document to name.
function privateVideo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "color=c=red:size=200x150:rate=25:duration=9", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=9", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
  return file;
}

test("a link, or a file with more than one name, under the video name a steps.json, a timeline or an earlier fit's cues.json gives is refused where the fit would take it, the dry run too, and taken when given with --video", () => {
  const at = path.join(dir, "named-links");
  const holiday = privateVideo(path.join(at, "private", "holiday.mp4"));
  const voice = take("named-links-take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002 });
  const steps = (folder) => {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, "steps.json");
    fs.writeFileSync(file, JSON.stringify({ kind: "demo", tool: "easyscreenshotkit", video: { file: "demo.mp4", duration: 9, fps: 25 }, steps: [{ n: 1, start: 0, end: 4, label: "one" }, { n: 2, start: 4.5, end: 9, label: "two" }] }));
    return file;
  };
  let n = 0;
  const refused = (args, said) => {
    for (const dry of [[], ["--dry-run"]]) {
      const out = path.join(at, `out-${n++}`);
      const r = run([...args, ...dry, "--out", out]);
      assert.equal(r.status, 2, `${[...args, ...dry].join(" ")}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(said), r.stderr);
      assert.ok(!fs.existsSync(out));
    }
  };
  const words = (named, name, why = "is a link") => `${named}, and ${name} there ${why}; voiceoverfit takes the video a cues file names only as a file of its own next to it, with one name and never through a link, so that a link left there leads no fit to another file: give the video with --video`;
  // A relative link next to a steps.json, an absolute one next to a
  // timeline, a link and a hard link next to an earlier fit's cues.json and
  // a steps.json.
  const proj = steps(path.join(at, "proj"));
  fs.symlinkSync("../private/holiday.mp4", path.join(at, "proj", "demo.mp4"));
  refused([voice, "--cues", proj], words("steps.json names demo.mp4 as its video", "demo.mp4"));
  // A dry run with another file missing makes no plan, and refuses it too.
  const short = run([voice, "--cues", proj, "--script", path.join(at, "no-such-script.md"), "--dry-run"]);
  assert.equal(short.status, 2, short.stdout + short.stderr);
  assert.ok(short.stderr.includes(words("steps.json names demo.mp4 as its video", "demo.mp4")), short.stderr);
  const film = path.join(at, "film");
  fs.mkdirSync(film, { recursive: true });
  const timeline = path.join(film, "film.timeline.json");
  fs.writeFileSync(timeline, JSON.stringify({ seconds: 9, clips: [{ index: 1, start: 0, seconds: 4, kind: "title" }, { index: 2, start: 4.5, seconds: 4.5, kind: "shot" }] }));
  fs.symlinkSync(holiday, path.join(film, "film.mp4"));
  refused([voice, "--cues", timeline], words("film.timeline.json is the timeline of film.mp4", "film.mp4"));
  const again = path.join(at, "again");
  fs.mkdirSync(again, { recursive: true });
  const cues = path.join(again, "cues.json");
  fs.writeFileSync(cues, JSON.stringify({ voiceoverfit: "0.1.1", kind: "fit", length: 9, fps: 25, lines: [{ cue: 1, cueTime: 0, label: "one" }, { cue: 2, cueTime: 4.5, label: "two" }], source: { videoFile: "demo.mp4" } }));
  fs.symlinkSync(holiday, path.join(again, "demo.mp4"));
  refused([voice, "--cues", cues], words("cues.json names demo.mp4 as its video", "demo.mp4"));
  const hard = steps(path.join(at, "hard"));
  fs.linkSync(holiday, path.join(at, "hard", "demo.mp4"));
  refused([voice, "--cues", hard], words("steps.json names demo.mp4 as its video", "demo.mp4", "has more than one name"));
  // The way out, tried: the same link given with --video is the user's.
  const given = run([voice, "--cues", proj, "--video", path.join(at, "proj", "demo.mp4"), "--out", path.join(at, "given")]);
  assert.equal(given.status, 0, given.stderr);
  assert.equal(read(path.join(at, "given", "cues.json")).video, "mix.mp4");
});

test("a dry run lets go of every file it held to tell it, the video a steps.json names and a folder's line files, and the folder it would write in, before it returns (W8 of the whole review)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "dry-held");
  const lines = path.join(at, "lines");
  fs.mkdirSync(lines, { recursive: true });
  const one = take("01.wav", { at: lines, seconds: 4, spans: [[0.3, 3.6]] });
  const two = take("02.wav", { at: lines, seconds: 4, spans: [[0.3, 3.6]], seed: 23 });
  const video = path.join(at, "demo.mp4");
  ffmpeg([...moving(9), "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
  const steps = path.join(at, "steps.json");
  fs.writeFileSync(steps, JSON.stringify({ kind: "demo", tool: "easyscreenshotkit", video: { file: "demo.mp4", duration: 9, fps: 25 }, steps: [{ n: 1, start: 0, end: 4, label: "one" }, { n: 2, start: 4.5, end: 9, label: "two" }] }));
  const held = path.join(at, "held.json");
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "heldatexit.js"), CLI, lines, "--cues", steps, "--dry-run"], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, HELD_PATHS: JSON.stringify([fs.realpathSync(dir), video, one, two]), HELD_TO: held } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("demo.mp4"), r.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(held, "utf8")), []);
});

test("a video a document names, or that an earlier fit's cues.json vouches for, is read through the descriptor it was told and hashed from, so a link put in its place while the run works brings no other file into mix.mp4 nor its hash into cues.json", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, () => {
  const { CLI } = require("./helpers");
  const { wholeSumOf } = lib("cues");
  const at = path.join(dir, "held");
  const own = privateVideo(path.join(at, "proj", "demo.mp4"));
  const secret = path.join(at, "private", "secret.mp4");
  fs.mkdirSync(path.dirname(secret), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "color=c=blue:size=160x120:rate=25:duration=9", "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=9", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", secret]);
  const voice = take("held-take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002 });
  const picture = (file) => spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();
  // A copy of each video as it was, as the swap unlinks the one in place.
  const was = path.join(at, "was-demo.mp4");
  fs.copyFileSync(own, was);
  const swapped = (from, to, args, out) => {
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapvideo.js"), CLI, ...args, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: from, SWAP_TO: to, SWAP_WHEN: "0:V:0" } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.lstatSync(to).isSymbolicLink(), "the swap was made");
    return r;
  };
  // A steps.json's video next to it, swapped for a link to the secret one
  // right before the call that puts its picture into mix.mp4.
  const steps = path.join(at, "proj", "steps.json");
  fs.writeFileSync(steps, JSON.stringify({ kind: "demo", tool: "easyscreenshotkit", video: { file: "demo.mp4", duration: 9, fps: 25 }, steps: [{ n: 1, start: 0, end: 4, label: "one" }, { n: 2, start: 4.5, end: 9, label: "two" }] }));
  fs.symlinkSync(secret, path.join(at, "proj", "swap.mp4"));
  const out = path.join(at, "fit-steps");
  swapped(path.join(at, "proj", "swap.mp4"), own, [voice, "--cues", steps], out);
  assert.equal(picture(path.join(out, "mix.mp4")), picture(was));
  assert.notEqual(picture(path.join(out, "mix.mp4")), picture(secret));
  assert.equal(read(path.join(out, "cues.json")).source.videoSum, wholeSumOf(was));
  // An earlier fit's video where that fit had it, vouched for by its hash,
  // swapped the same way after the hash.
  const src = path.join(at, "src");
  fs.mkdirSync(src, { recursive: true });
  const clip = path.join(src, "clip.mp4");
  fs.copyFileSync(was, clip);
  const earlier = path.join(at, "earlier");
  assert.equal(run([voice, "--cues", "0,4.5", "--video", clip, "--out", earlier]).status, 0);
  fs.symlinkSync(secret, path.join(src, "swap.mp4"));
  const again = path.join(at, "fit-again");
  swapped(path.join(src, "swap.mp4"), clip, [voice, "--cues", path.join(earlier, "cues.json")], again);
  assert.equal(read(path.join(again, "cues.json")).video, "mix.mp4");
  assert.equal(picture(path.join(again, "mix.mp4")), picture(was));
  assert.equal(read(path.join(again, "cues.json")).source.videoSum, wholeSumOf(was));
});

test("a folder's line files are read through the descriptors they were told from, so a link put in a line file's place while the run works, and taken out again between its reads, brings no other recording into voice.wav", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "held-lines");
  const lines = path.join(at, "lines");
  fs.mkdirSync(lines, { recursive: true });
  take("01.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: lines });
  take("02.wav", { seconds: 9, spans: [[0.5, 4.1], [4.8, 8.2]], noise: 0.002, at: lines, seed: 23 });
  const secret = take("held-lines-secret.wav", { seconds: 9, spans: [[0.5, 8.5]], at, seed: 41 });
  fs.symlinkSync(secret, path.join(at, "swap.wav"));
  const sound = (file) => spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();
  const args = (out) => [lines, "--cues", "0,9", "--length", "18", "--out", out];
  const plain = path.join(at, "plain");
  assert.equal(run(args(plain)).status, 0);
  // 02.wav swapped for a link to the secret around every read of its sound,
  // after the look that told it, and put back after each.
  const mark = path.join(at, "swaps.txt");
  const out = path.join(at, "swapped");
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapline.js"), CLI, ...args(out)], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: path.join(at, "swap.wav"), SWAP_TO: path.join(lines, "02.wav"), SWAP_WHEN: "pcm_f32le", SWAP_MARK: mark } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(mark), "a link was put in its place");
  assert.ok(fs.lstatSync(path.join(lines, "02.wav")).isFile());
  assert.equal(sound(path.join(out, "voice.wav")), sound(path.join(plain, "voice.wav")));
});

test("a recording, a track, a video and line files given by their names are read through the descriptors they were told from too, so another file put in the place of one while the run works, and taken out again between its reads, reaches nothing the run writes (kit-lessons 3.23)", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "held-given");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at });
  const second = take("second.wav", { seconds: 9, spans: [[0.5, 4.1], [4.8, 8.2]], noise: 0.002, at, seed: 23 });
  const video = privateVideo(path.join(at, "film.mp4"));
  const secret = take("secret.wav", { seconds: 9, spans: [[0.5, 8.5]], at, seed: 41 });
  const secretFilm = path.join(at, "secret.mp4");
  ffmpeg(["-f", "lavfi", "-i", "color=c=blue:size=160x120:rate=25:duration=9", "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=9", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", secretFilm]);
  const stream = (file, which) => spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", which, ...(which === "0:v:0" ? ["-c", "copy"] : []), "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();
  // The same run twice: as it is, and with a link to a file of another
  // person's in the place of `to` around every read of it, put back after.
  const both = (name, args, to, other, made) => {
    const plain = path.join(at, `${name}-plain`);
    const p = run([...args, "--out", plain]);
    assert.equal(p.status, 0, p.stderr);
    const from = path.join(at, `${name}-swap`);
    fs.symlinkSync(other, from);
    const mark = path.join(at, `${name}-swaps.txt`);
    const out = path.join(at, `${name}-out`);
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapline.js"), CLI, ...args, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: from, SWAP_TO: to, SWAP_MARK: mark } });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(fs.existsSync(mark), `${name}: a link was put in its place`);
    assert.ok(fs.lstatSync(to).isFile(), `${name}: put back`);
    assert.deepEqual(made(out), made(plain), name);
  };
  both("clean", ["clean", voice], voice, secret, (out) => stream(path.join(out, "voice.wav"), "0:a:0"));
  both("check", ["check", voice], voice, secret, (out) => read(path.join(out, "check.json")).checks);
  both("fit", [voice, "--cues", "0,4.5", "--length", "10"], voice, secret, (out) => stream(path.join(out, "voice.wav"), "0:a:0"));
  both("video", [voice, "--cues", "0,4.5", "--video", video], video, secretFilm, (out) => ["0:v:0", "0:a:0"].map((which) => stream(path.join(out, "mix.mp4"), which)));
  both("lines", [voice, second, "--cues", "0,9", "--length", "18"], second, secret, (out) => stream(path.join(out, "voice.wav"), "0:a:0"));
});

// A recording written over in place is the file the run holds open, with other
// bytes in it: the first reads were of one recording and the later ones of the
// other, and the run ended with exit 0 and a sound that was neither's.
test("a recording, a line file, a track, a video or music written over in place while the run works stops the run, whenever that comes before its files go in, with the out folder as it was, and one whose rights change or that gets a second name does not", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "written-over");
  fs.mkdirSync(at, { recursive: true });
  const first = take("take.wav", { seconds: 5, spans: [[0.3, 2.1], [2.8, 4.6]], noise: 0.002, at });
  const second = take("second.wav", { seconds: 5, spans: [[0.3, 2.3], [3, 4.5]], noise: 0.002, at, seed: 23 });
  const other = take("other.wav", { seconds: 5, spans: [[0.3, 4.5]], at, seed: 41 });
  const film = privateVideo(path.join(at, "film.mp4"));
  const blue = path.join(at, "blue.mp4");
  ffmpeg(["-f", "lavfi", "-i", "color=c=blue:size=160x120:rate=25:duration=9", "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=9", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", blue]);
  let n = 0;
  const go = (args, to, from, moment, before = []) => {
    // The run works on a copy of the file it is to be written over.
    const folder = path.join(at, `run-${++n}`);
    fs.mkdirSync(folder);
    const file = path.join(folder, path.basename(to));
    fs.copyFileSync(to, file);
    const mark = path.join(folder, "mark");
    const out = path.join(folder, "out");
    const r = spawnSync(process.execPath, [...before, "--require", path.join(__dirname, "fixtures", "rewrite.js"), CLI, ...args.map((a) => (a === to ? file : a)), "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, VOICEOVERFIT_MUSICFIT: FAKE_PACKAGE, REWRITE_TO: file, REWRITE_AT: String(moment), REWRITE_MARK: mark, ...(from ? { REWRITE_FROM: from } : { REWRITE_FROM: "" }) } });
    const what = `${args.map((a) => path.basename(a)).join(" ")}, ${moment}: ${r.stdout}${r.stderr}`;
    assert.ok(fs.existsSync(mark), `not changed: ${what}`);
    if (!from) return assert.equal(r.status, 0, what);
    assert.equal(r.status, 2, what);
    assert.ok(r.stderr.includes(`voiceoverfit: Cannot read ${path.basename(file)}: it changed while the run worked. Run it again once nothing writes to it\n`), what);
    assert.deepEqual(fs.readdirSync(folder).sort(), ["mark", path.basename(file)].sort(), what);
  };
  const fit = ["--cues", "0,2.5", "--length", "6"];
  go(["clean", first], first, other, 2);
  go(["check", first], first, other, "last");
  go([first, ...fit], first, other, 2);
  go([first, ...fit], first, other, "last");
  go([first, second, "--cues", "0,5", "--length", "10"], second, other, "last");
  go([first, "--cues", "0,2.5", "--video", film], film, blue, "last");
  // Music is read to its end as musicfit gets its copy: what comes after that
  // is nothing to the run (see musicfit.test.js).
  go([first, ...fit, "--music", second], second, other, 1);
  go(["clean", first], first, null, 2);
  // Where a file is opened by its name each time.
  const mac = ["--require", path.join(__dirname, "fixtures", "darwin.js")];
  go(["clean", first], first, other, "last", mac);
  go([first, ...fit], first, other, 2, mac);
  go(["clean", first], first, null, 2, mac);
  // A folder's line file, read by its name off Linux.
  for (const before of [[], mac]) {
    const lines = path.join(at, `lines-${before.length}`);
    fs.mkdirSync(lines);
    fs.copyFileSync(first, path.join(lines, "01.wav"));
    fs.copyFileSync(second, path.join(lines, "02.wav"));
    const mark = path.join(at, `lines-${before.length}-mark`);
    const out = path.join(at, `lines-${before.length}-out`);
    const r = spawnSync(process.execPath, [...before, "--require", path.join(__dirname, "fixtures", "rewrite.js"), CLI, lines, "--cues", "0,5", "--length", "10", "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, REWRITE_TO: path.join(lines, "02.wav"), REWRITE_FROM: other, REWRITE_AT: "last", REWRITE_MARK: mark } });
    assert.ok(fs.existsSync(mark));
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.includes("voiceoverfit: Cannot read 02.wav: it changed while the run worked. Run it again once nothing writes to it\n"), r.stderr);
    assert.ok(!fs.existsSync(out));
  }
});

test("on macOS and Windows, where a file given by its name is opened by that name, another file that came in its place is refused, and a link the user gave works as long as it leads to the file it led to (kit-lessons 3.23)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "given-by-name");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at });
  const second = take("second.wav", { seconds: 9, spans: [[0.5, 4.1], [4.8, 8.2]], noise: 0.002, at, seed: 23 });
  const video = privateVideo(path.join(at, "film.mp4"));
  const link = path.join(at, "link.wav");
  let n = 0;
  // The run takes this machine for macOS, and another file, or a link to
  // one, is renamed over `to` as the first call that opens it starts.
  const go = (args, to, other) => {
    const out = path.join(at, `out-${n++}`);
    const mac = ["--require", path.join(__dirname, "fixtures", "darwin.js")];
    const swap = other ? ["--require", path.join(__dirname, "fixtures", "swapvideo.js")] : [];
    const r = spawnSync(process.execPath, [...mac, ...swap, CLI, ...args, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, VOICEOVERFIT_MUSICFIT: FAKE_PACKAGE, ...(other ? { SWAP_FROM: other, SWAP_TO: to, SWAP_WHEN: to } : {}) } });
    if (!other) return assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.lstatSync(other, { throwIfNoEntry: false }), "the swap was made");
    assert.ok(r.status === 1 || r.status === 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(`Cannot read ${to}: another file came in its place while the run worked`), r.stderr);
    assert.ok(!fs.existsSync(out));
  };
  const other = (name) => {
    const file = path.join(at, name);
    fs.copyFileSync(second, file);
    return file;
  };
  const linkTo = (target, name = "relink") => {
    const file = path.join(at, name);
    fs.symlinkSync(target, file);
    return file;
  };
  const kept = path.join(at, "kept.wav");
  fs.copyFileSync(voice, kept);
  const fresh = () => fs.copyFileSync(kept, voice);
  // Each run renames another file over the one given: put back after it.
  const back = (file, from) => {
    fs.rmSync(file, { force: true });
    fs.copyFileSync(from, file);
  };
  go(["clean", voice], voice, other("o1.wav"));
  back(voice, kept);
  go(["check", voice], voice, linkTo(second));
  back(voice, kept);
  go([voice, "--cues", "0,4.5", "--length", "10"], voice, other("o2.wav"));
  back(voice, kept);
  fresh();
  go([second, voice, "--cues", "0,9", "--length", "18"], voice, other("o3.wav"));
  back(voice, kept);
  const film = path.join(at, "film-kept.mp4");
  fs.copyFileSync(video, film);
  const blue = path.join(at, "blue.mp4");
  fs.copyFileSync(video, blue);
  go([voice, "--cues", "0,4.5", "--video", video], video, blue);
  back(video, film);
  // A link given: read as it stands, and refused once it leads elsewhere.
  fs.symlinkSync(voice, link);
  go(["clean", link], link);
  go([link, second, "--cues", "0,9", "--length", "18"], link);
  go(["clean", link], link, linkTo(second, "relink-2"));
  const track = path.join(at, "track.wav");
  fs.symlinkSync(second, track);
  go([voice, "--cues", "0,4.5", "--length", "10", "--music", track], track);
  go([voice, "--cues", "0,4.5", "--length", "10", "--music", track], track, linkTo(voice, "relink-3"));
});

// The rate a fit counts at with no --fps, for the run a check suggests.
test("a check of a fit's track reads the fit's video through the file it opened, as every file it reads, and never by its name", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "check-video");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  const video = privateVideo(path.join(at, "film.mp4"));
  const out = path.join(at, "fit");
  assert.equal(run([voice, "--cues", "0,3", "--video", video, "--out", out]).status, 0);
  const other = path.join(at, "other.mp4");
  fs.copyFileSync(video, other);
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapvideo.js"), CLI, "check", path.join(out, "voice.wav"), "--lufs", "-22", "--out", path.join(at, "check")], { cwd: at, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: other, SWAP_TO: video, SWAP_WHEN: video } });
  assert.equal(r.status, 1, r.stderr);
  // The fit it suggests, on that video.
  assert.equal(read(path.join(at, "check", "check.json")).fitAgain.video, "./film.mp4");
  assert.ok(fs.existsSync(other), "no program was given the video by its name");
});

test("a clean and a check let go of the file they held as they end, a dry run and a run that fails among them, as a fit does (kit-lessons 3.23)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "given-let-go");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  const silent = path.join(at, "silent.wav");
  ffmpeg(["-f", "lavfi", "-i", "anullsrc=channel_layout=mono:sample_rate=48000:duration=4", silent]);
  const held = path.join(at, "held.json");
  const letGo = (args, status) => {
    fs.rmSync(held, { force: true });
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "heldatexit.js"), CLI, ...args], { cwd: at, encoding: "utf8", timeout: 300000, env: { ...process.env, HELD_PATHS: JSON.stringify([voice, silent]), HELD_TO: held } });
    assert.equal(r.status, status, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(held, "utf8")), [], args.join(" "));
  };
  letGo(["clean", voice, "--out", path.join(at, "c")], 0);
  letGo(["clean", voice, "--dry-run"], 0);
  letGo(["clean", silent, "--out", path.join(at, "s")], 1);
  letGo(["check", voice, "--out", path.join(at, "k")], 0);
  letGo(["check", voice, "--dry-run"], 0);
  letGo([voice, "--cues", "0,3", "--length", "7", "--out", path.join(at, "f")], 0);
});

test("a file given by its name that is a link out of its own folder is read, and the run says so, with the name of the file it led to, in the summary, the dry run and the report; a link that stays in its folder gets no word (kit-lessons 3.2)", () => {
  const at = path.join(dir, "given-links");
  const priv = path.join(at, "private");
  const proj = path.join(at, "proj");
  fs.mkdirSync(path.join(proj, "raw"), { recursive: true });
  fs.mkdirSync(priv, { recursive: true });
  take("diary.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: priv });
  take("own.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: path.join(proj, "raw") });
  privateVideo(path.join(priv, "home.mp4"));
  fs.writeFileSync(path.join(priv, "notes.txt"), "The first line.\nThe second line.\n");
  fs.writeFileSync(path.join(priv, "times.json"), "[0, 4.5]");
  fs.writeFileSync(path.join(priv, "words.json"), JSON.stringify({ words: ["The", "first", "line.", "The", "second", "line."].map((word, i) => ({ word, start: (i < 3 ? 0.6 : 2.5) + i, end: (i < 3 ? 1.4 : 3.3) + i })) }));
  const link = (name, to) => {
    fs.symlinkSync(to, path.join(proj, name));
    return path.join(proj, name);
  };
  const voice = link("take.wav", "../private/diary.wav");
  const said = (name, to) => `${name} is a link to ${to} in another folder, and that file is the one read.`;
  const holds = (args, says, report) => {
    const dry = run([...args, "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    const out = path.join(at, `out-${args[0].replace(/\W/g, "").slice(-8)}-${says.length}`);
    const r = run([...args, "--out", out]);
    assert.ok(r.status === 0 || (args[0] === "check" && r.status === 1), r.stderr);
    const md = fs.readFileSync(path.join(out, report), "utf8").replace(/\\(?=[!-/:-@[-`{-~])/g, "");
    for (const [where, text] of [["dry run", dry.stdout], ["summary", r.stdout], [report, md]]) {
      for (const one of says) assert.equal(text.split(one).length, 2, `${where}: ${one}\n${text}`);
      assert.equal(text.split(" is a link to ").length - 1, says.length, `${where}\n${text}`);
    }
    const json = read(path.join(out, report === "CHECK.md" ? "check.json" : fs.existsSync(path.join(out, "clean.json")) ? "clean.json" : "cues.json"));
    assert.deepEqual((json.notes || []).filter((n) => n.includes(" is a link to ")), says);
  };
  holds(["clean", voice], [said("take.wav", "diary.wav")], "VOICE.md");
  holds(["check", voice], [said("take.wav", "diary.wav")], "CHECK.md");
  holds(
    [voice, "--cues", link("cues.json", "../private/times.json"), "--script", link("script.txt", path.join(priv, "notes.txt")), "--words", link("take.words.json", "../private/words.json"), "--video", link("film.mp4", "../private/home.mp4")],
    [said("take.wav", "diary.wav"), said("cues.json", "times.json"), said("script.txt", "notes.txt"), said("film.mp4", "home.mp4"), said("take.words.json", "words.json")],
    "VOICE.md",
  );
  // Links that stay in the folder they are in, or go below it.
  const near = link("near.wav", "raw/own.wav");
  holds(["clean", near], [], "VOICE.md");
  holds(["check", near], [], "CHECK.md");
  // One that leads to the very folder it is in stays in it.
  assert.equal(require("../skills/voiceoverfit/scripts/lib/led").ledTo(link("here", ".")), null);
  // A folder of line files reached through a link.
  const lines = path.join(priv, "lines");
  fs.mkdirSync(lines);
  take("01.wav", { seconds: 3, spans: [[0.3, 2.6]], at: lines });
  take("02.wav", { seconds: 3, spans: [[0.3, 2.6]], at: lines, seed: 9 });
  const folder = "lines is a link to the folder lines elsewhere, and its line files are the ones read.";
  holds([link("lines", "../private/lines"), "--cues", "0,4", "--length", "8"], [folder], "VOICE.md");
  // A dry run with a file missing says it of the ones that are there, where
  // it said nothing of any: the files it is asked about are the user's to
  // look at before the run reads them.
  const gone = path.join(proj, "not-there");
  const some = (args, says) => {
    const r = run([...args, "--dry-run"], { env: { ...process.env, VOICEOVERFIT_MUSICFIT: FAKE_PACKAGE } });
    assert.equal(r.status, 0, r.stderr);
    for (const one of says) assert.equal(r.stdout.split(one).length, 2, `${one}\n${r.stdout}`);
    assert.equal(r.stdout.split(" is a link to ").length - 1, says.length, r.stdout);
  };
  const at_ = (name) => path.join(proj, name);
  some([voice, "--cues", at_("cues.json"), "--script", at_("script.txt"), "--words", at_("take.words.json"), "--video", at_("film.mp4"), "--music", `${gone}.wav`], [said("take.wav", "diary.wav"), said("cues.json", "times.json"), said("script.txt", "notes.txt"), said("film.mp4", "home.mp4"), said("take.words.json", "words.json")]);
  some(["clean", voice, "--words", `${gone}.json`], [said("take.wav", "diary.wav")]);
  some(["clean", `${gone}.wav`, "--words", at_("take.words.json")], [said("take.words.json", "words.json")]);
  some([at_("lines"), "--cues", `${gone}.json`], [folder]);
  some(["check", `${gone}.wav`], []);
  // One below a link that leads to a name no disk takes is not there.
  fs.symlinkSync("n".repeat(300), at_("long"));
  some([path.join(at_("long"), "a.wav"), "--cues", at_("cues.json")], [said("cues.json", "times.json")]);
});

// A disk that ignores letter case finds a name in any letters, and Linux says
// where an open file is with each name as it was first looked up: a take given
// as Proj/take.wav was said to be a link where a program had opened proj/ before.
test("a file given in other letters than its disk was first asked for it is said to be no link, and one that lies in another folder of such a name is", { skip: process.platform !== "linux" && "only Linux tells where an open file is" }, () => {
  const { keepLed, ledTo, forgetLed } = require("../skills/voiceoverfit/scripts/lib/led");
  const at = path.join(dir, "letters");
  const voice = path.join(at, "Proj", "take.wav");
  fs.mkdirSync(path.dirname(voice), { recursive: true });
  fs.writeFileSync(voice, "a take");
  const { readlinkSync, lstatSync } = fs;
  const led = () => {
    const fd = fs.openSync(voice, "r");
    try {
      keepLed(voice, fd);
      return ledTo(voice);
    } finally {
      fs.closeSync(fd);
      forgetLed();
    }
  };
  fs.readlinkSync = (link, ...rest) => {
    const to = readlinkSync(link, ...rest);
    return String(link).startsWith("/proc/self/fd/") ? Buffer.from(to.toString("latin1").replace("/Proj/", "/proj/"), "latin1") : to;
  };
  try {
    assert.deepEqual(led(), { name: "take.wav" }, "nothing has that name");
    fs.mkdirSync(path.join(at, "proj"));
    assert.deepEqual(led(), { name: "take.wav" }, "another folder has it");
    fs.lstatSync = (name, ...rest) => lstatSync(String(name).replace(/\/proj$/, "/Proj"), ...rest);
    assert.equal(led(), null);
  } finally {
    Object.assign(fs, { readlinkSync, lstatSync });
  }
});

// The path the system gives a file's own is cut off past the length it takes,
// and the name of the file a link led to was asked from there: a link that
// goes by such folders was read with no word of it. The system names the file
// once it is open, but not one that lies in such folders itself.
test("a file given by its name that is a link out of its own folder by folders whose whole path is longer than the system takes is said to be one, with the name of the file it led to, and without it where that file lies in such folders, or was not opened, as in a dry run with another file missing", { skip: process.platform !== "linux" && "made by the paths of descriptors" }, () => {
  const at = path.join(dir, "deep-given");
  const priv = path.join(at, "private");
  const proj = path.join(at, "proj");
  for (const each of [proj, path.join(priv, "lines")]) fs.mkdirSync(each, { recursive: true });
  const voice = take("take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: proj });
  fs.writeFileSync(path.join(priv, "notes.txt"), "The first line.\nThe second line.\n");
  fs.writeFileSync(path.join(priv, "times.json"), "[0, 4.5]");
  fs.writeFileSync(path.join(priv, "words.json"), JSON.stringify({ words: ["The", "first", "line.", "The", "second", "line."].map((word, i) => ({ word, start: (i < 3 ? 0.6 : 2.5) + i, end: (i < 3 ? 1.4 : 3.3) + i })) }));
  for (const name of ["01.wav", "02.wav"]) take(name, { seconds: 3, spans: [[0.3, 2.6]], at: path.join(priv, "lines") });
  const names = { "cues.json": "times.json", "script.txt": "notes.txt", "take.words.json": "words.json", lines: "lines" };
  const said = (name, to) => `${name} is a link to ${to || "a file"} in another folder, and that file is the one read.`;
  const texts = Object.keys(names).slice(0, 3);
  for (const inside of [false, true]) {
    const deep = path.join(at, `deep-${inside}`);
    fs.mkdirSync(deep);
    const away = [];
    const given = [voice, "--cues", path.join(deep, "cues.json"), "--script", path.join(deep, "script.txt"), "--words", path.join(deep, "take.words.json")];
    try {
      for (const [name, to] of Object.entries(names)) away.unshift(deepLink(deep, name, path.join(priv, to), { inside }));
      for (const [i, [args, says]] of [
        [[...given, "--dry-run"], texts.map((name) => said(name, inside ? null : names[name]))],
        [[...given, "--out", path.join(at, `out-${inside}`)], texts.map((name) => said(name, inside ? null : names[name]))],
        [[path.join(deep, "lines"), "--cues", "0,4", "--length", "8", "--dry-run"], [`lines is a link to ${inside ? "a folder" : "the folder lines"} elsewhere, and its line files are the ones read.`]],
        // The cues are read here too, as a run reads them first.
        [[...given, "--video", path.join(deep, "not-there.mp4"), "--dry-run"], texts.map((name) => said(name, inside || name !== "cues.json" ? null : names[name]))],
      ].entries()) {
        const r = run(args);
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(r.stdout.match(/\S+ is a link to .*/g), says, `${inside} ${i}\n${r.stdout}`);
      }
    } finally {
      for (const each of away) each();
    }
  }
});

// A name on Linux is any bytes, and one that is no UTF-8 reads as text with a
// U+FFFD in it: where a link led was asked by that text, which is no name
// there, or another folder's.
test("a file given by its name that is a link by a folder whose name is no UTF-8 text is said to be one, also where a folder of the name that text reads as stands beside it", { skip: process.platform !== "linux" && "made of names that are no UTF-8" }, () => {
  const at = path.join(dir, "bytes-given");
  const proj = path.join(at, "proj");
  const priv = path.join(at, "private");
  for (const each of [priv, path.join(proj, "in\ufffd")]) fs.mkdirSync(each, { recursive: true });
  const bytes = (...parts) => Buffer.concat(parts.map((part) => (typeof part === "number" ? Buffer.from([part]) : Buffer.from(part))));
  // The voice's folder has such a name, and none stands beside it.
  fs.mkdirSync(bytes(`${at}/raw`, 0xff));
  fs.copyFileSync(take("bytes-given.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002 }), bytes(`${at}/raw`, 0xff, "/diary.wav"));
  fs.symlinkSync(bytes("../raw", 0xff, "/diary.wav"), path.join(proj, "take.wav"));
  // The cues' is a link of such a name out of the folder, beside a plain
  // folder in it that the text reads as.
  fs.writeFileSync(path.join(priv, "times.json"), "[0, 4.5]");
  fs.writeFileSync(path.join(proj, "in\ufffd", "times.json"), "[0, 5.5]");
  fs.symlinkSync("../private", bytes(`${proj}/in`, 0xff));
  fs.symlinkSync(bytes("in", 0xff, "/times.json"), path.join(proj, "cues.json"));
  for (const more of [["--dry-run"], ["--out", path.join(at, "out")]]) {
    const r = run([path.join(proj, "take.wav"), "--cues", path.join(proj, "cues.json"), ...more]);
    assert.equal(r.status, 0, r.stderr);
    for (const [name, to] of [["take.wav", "diary.wav"], ["cues.json", "times.json"]]) assert.equal(r.stdout.split(`${name} is a link to ${to} in another folder, and that file is the one read.`).length, 2, r.stdout);
  }
  assert.deepEqual(read(path.join(at, "out", "cues.json")).lines.map((l) => l.cueTime), [0, 4.5]);
});

// The note was taken from the name once the run had made its plan: a link
// put there, turned or taken away since the file was opened gave the name of
// another file than the one read, or no word.
test("the note on a link given is of the file that was opened, whatever comes at its name after: one taken away for a file of its own, or turned, names where it led, so does one whose file was saved anew, and a folder of line files whose link turned, and a link put in a file's place gets none", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "given-links-later");
  const priv = path.join(at, "private");
  const proj = path.join(at, "proj");
  for (const each of [path.join(priv, "lines"), path.join(priv, "more")]) fs.mkdirSync(each, { recursive: true });
  const diary = take("diary.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: priv });
  const home = privateVideo(path.join(priv, "home.mp4"));
  fs.writeFileSync(path.join(priv, "notes.txt"), "The first line.\nThe second line.\n");
  fs.writeFileSync(path.join(priv, "times.json"), "[0, 4.5]");
  fs.writeFileSync(path.join(priv, "other.json"), "[0, 5]");
  for (const name of ["01.wav", "02.wav"]) for (const into of ["lines", "more"]) take(name, { seconds: 3, spans: [[0.3, 2.6]], at: path.join(priv, into) });
  const own = (from) => (to) => fs.copyFileSync(from, to);
  const link = (to) => (name) => fs.symlinkSync(to, name);
  const text = (words) => (name) => fs.writeFileSync(name, words);
  // `made` stands at each name, and `swapped` comes at some while the run
  // works.
  const says = (args, made, swapped, wanted, { env = {}, mac = false, status = 0 } = {}) => {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.mkdirSync(proj, { recursive: true });
    for (const [name, make] of Object.entries(made)) make(path.join(proj, name));
    const swaps = Object.entries(swapped).map(([name, make], i) => {
      const from = path.join(at, `swap-${i}`);
      fs.rmSync(from, { force: true });
      make(from);
      return [from, path.join(proj, name)];
    });
    const need = (name) => ["--require", path.join(__dirname, "fixtures", name)];
    const r = spawnSync(process.execPath, [...(mac ? need("darwin.js") : []), ...need("swapnames.js"), CLI, ...args.map((a) => (Object.hasOwn(made, a) ? path.join(proj, a) : a)), "--dry-run"], { cwd: at, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAPS: JSON.stringify(swaps), ...env } });
    assert.equal(r.status, status, r.stderr);
    for (const [from] of swaps) assert.ok(!fs.lstatSync(from, { throwIfNoEntry: false }), "the swap was made");
    if (status) return assert.ok(r.stderr.includes(wanted), r.stderr);
    assert.deepEqual(r.stdout.match(/\S+ is a link to .*/g) || [], wanted, r.stdout);
  };
  const said = (name, to) => `${name} is a link to ${to} in another folder, and that file is the one read.`;
  const cut = ["--cues", "cues.json", "--script", "script.txt"];
  const texts = { "cues.json": link("../private/times.json"), "script.txt": text("The first line.\nThe second line.\n") };
  const turned = { "cues.json": link("../private/other.json"), "script.txt": link("../private/notes.txt") };
  if (process.platform === "linux") {
    // Right after the take is opened, the last of them.
    says(["take.wav", ...cut, "--video", "film.mp4"], { "take.wav": link("../private/diary.wav"), "film.mp4": link("../private/home.mp4"), ...texts }, { "take.wav": own(diary), "../private/home.mp4": own(home), ...turned }, [said("take.wav", "diary.wav"), said("cues.json", "times.json"), said("film.mp4", "home.mp4")], { env: { SWAP_OPEN: "take.wav" } });
    says(["lines", "--cues", "0,4", "--length", "8"], { lines: link("../private/lines") }, { lines: link("../private/more") }, ["lines is a link to the folder lines elsewhere, and its line files are the ones read."]);
    for (const command of ["clean", "check"]) {
      says([command, "take.wav"], { "take.wav": link("../private/diary.wav") }, { "take.wav": own(diary) }, [said("take.wav", "diary.wav")]);
      says([command, "take.wav"], { "take.wav": own(diary) }, { "take.wav": link("../private/diary.wav") }, []);
    }
  }
  // On macOS and Windows a recording whose name leads elsewhere since is
  // refused, and the texts are read once.
  says(["take.wav", ...cut, "--length", "10"], { "take.wav": own(diary), ...texts }, turned, [said("cues.json", "times.json")], { env: { SWAP_OPEN: "take.wav" }, mac: true });
  // Turned between the opens of two line files, the rest came from another
  // folder, and were laid as this one's lines.
  // Off Linux the first is looked at by its name first.
  for (const mac of [false, true]) says(["lines", "--cues", "0,4", "--length", "8"], { lines: link("../private/lines") }, { lines: link("../private/more") }, mac || process.platform !== "linux" ? "01.wav: another file came in its place while the run worked" : "lines led to another folder while the run opened its line files: run it again", { env: { SWAP_OPEN: "01.wav" }, mac, status: 2 });
});

test("a fit reads its cues file once: another file put in its place while the run works gives it no cue and no word (kit-lessons 3.23)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "cues-once");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  const cues = path.join(at, "cues.json");
  fs.writeFileSync(cues, JSON.stringify([{ start: 0, label: "one" }, { start: 3, label: "two" }]));
  const other = path.join(at, "other.json");
  fs.writeFileSync(other, JSON.stringify([{ start: 1, label: "private" }, { start: 5, label: "words" }]));
  // Swapped as the first program after the cues are read starts: the
  // video's probe, before the frame rate the cues count at is known.
  const video = privateVideo(path.join(at, "film.mp4"));
  const out = path.join(at, "out");
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapvideo.js"), CLI, voice, "--cues", cues, "--video", video, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: other, SWAP_TO: cues } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(other), "the swap was made");
  assert.deepEqual(read(path.join(out, "cues.json")).lines.map((l) => [l.cueTime, l.label]), [[0, "one"], [3, "two"]]);
  // A dry run too, where its plan read the file again: these are past --length.
  const late = path.join(at, "late.json");
  fs.writeFileSync(late, JSON.stringify([{ start: 50 }, { start: 60 }]));
  const swapped = (args, from, to, env) => {
    const run = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "swapnames.js"), CLI, voice, ...args, "--length", "8", "--dry-run"], { cwd: at, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAPS: JSON.stringify([[from, to]]), ...env } });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(!fs.existsSync(from) && fs.existsSync(to), "the swap was made");
    return run.stdout;
  };
  swapped(["--cues", cues], late, cues, { SWAP_OPEN: "cues.json" });
  // Times typed in as a list stay that, though a file of that name comes
  // there, which the dry run then named as its cues file.
  fs.writeFileSync(late, "[1]");
  assert.match(swapped(["--cues", "[0, 4]"], late, path.join(at, "[0, 4]"), {}), /^ {2}settings {2}--cues \[0, 4\] /m);
});

// Python's subprocess starts a program so.
test("an ffprobe or an ffmpeg that is a script that starts the program and passes no open file on is said to be one, with the way out, where the run said that the file was not there", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, () => {
  const at = path.join(dir, "no-descriptors");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  for (const [tool, variable, status] of [["ffprobe", "FFPROBE_PATH", 2], ["ffmpeg", "FFMPEG_PATH", 1]]) {
    const script = path.join(at, `only-${tool}`, tool);
    fs.mkdirSync(path.dirname(script));
    const real = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(script, `#!/bin/bash\nfor at in /proc/$$/fd/*; do n="\${at##*/}"; if [ "$n" -gt 2 ] && [ "$n" -lt 255 ]; then exec {n}>&-; fi; done\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    const out = path.join(at, `out-${tool}`);
    const r = run(["clean", voice, "--out", out], { env: { ...process.env, [variable]: script } });
    assert.equal(r.status, status, r.stderr);
    assert.ok(r.stderr.includes(`Cannot read take.wav: the ${tool} this run uses did not get the file voiceoverfit holds open and hands to it, as when a script that starts ${tool} passes no open file on. Set ${variable} to ${tool} itself.`), r.stderr);
    assert.ok(!fs.existsSync(out));
  }
  // The skill quotes it.
  assert.ok(skillText().includes('"did not get the file voiceoverfit holds open"'));
});

test("where the system numbers files past what a double holds, as NTFS does, or numbers none, another file in a given file's place is refused on macOS and Windows all the same", () => {
  const { CLI } = require("./helpers");
  const { oneFile, oneFolder } = lib("led");
  const at = path.join(dir, "file-ids");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  // Two files whose numbers read as one double.
  const used = 40000;
  const id = (file) => Number(fs.statSync(file, { bigint: true }).ino + (BigInt(used) << 48n));
  let other;
  for (let i = 0; i < 200 && (!other || id(other) !== id(voice)); i++) {
    other = path.join(at, `other-${i}.wav`);
    fs.copyFileSync(voice, other);
  }
  assert.equal(id(other), id(voice));
  const kept = path.join(at, "kept.wav");
  fs.renameSync(voice, kept);
  for (const ids of [String(used), "none"]) {
    const from = path.join(at, `from-${ids}.wav`);
    fs.linkSync(other, from);
    fs.rmSync(voice, { force: true });
    fs.linkSync(kept, voice);
    const go = (more) => spawnSync(process.execPath, [...["darwin.js", "ntfs.js", ...more].flatMap((name) => ["--require", path.join(__dirname, "fixtures", name)]), CLI, "clean", voice, "--out", path.join(at, `out-${ids}-${more.length}`)], { cwd: at, encoding: "utf8", timeout: 300000, env: { ...process.env, IDS_USED: ids, SWAPS: JSON.stringify([[from, voice]]), SWAP_AT: "2" } });
    const plain = go([]);
    assert.equal(plain.status, 0, plain.stderr);
    const r = go(["swapnames.js"]);
    assert.ok(!fs.existsSync(from), "the swap was made");
    assert.ok(r.stderr.includes(`Cannot read ${voice}: another file came in its place while the run worked`), r.stderr);
  }
  const st = (more) => ({ dev: 1n, ino: 5n, size: 7n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n, ...more });
  assert.ok(oneFile(st(), st({ size: 8n, mtimeNs: 2n })));
  assert.ok(!oneFile(st(), st({ dev: 2n })));
  assert.ok(!oneFile(st(), st({ ino: 6n })));
  for (const each of ["size", "mtimeNs", "ctimeNs", "birthtimeNs"]) assert.ok(!oneFile(st({ ino: 0n }), st({ ino: 0n, [each]: 9n })), each);
  assert.ok(oneFolder(st({ ino: 0n }), st({ ino: 0n, size: 8n, mtimeNs: 2n, ctimeNs: 2n })));
  assert.ok(!oneFolder(st({ ino: 0n }), st({ ino: 0n, birthtimeNs: 2n })));
  assert.ok(!oneFolder(st(), st({ dev: 2n })) && !oneFolder(st(), st({ ino: 6n })));
  // No disk in one of the two looks.
  for (const one of [oneFile, oneFolder]) for (const [a, b] of [[0n, 1n], [1n, 0n]]) assert.deepEqual([one(st({ dev: a }), st({ dev: b })), one(st({ dev: a }), st({ dev: b, ino: 6n }))], [true, false]);
});

// So Node 22.12 to 22.16, 24.0 and 24.1 look at a file on Windows 11: each take
// and each video was refused there, as another file that came in its place.
test("where a look at a file by its name gives no disk, a clean, a fit and a check read it as ever", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "no-disk");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("take.wav", { seconds: 6, spans: [[0.5, 2.6], [3.3, 5.6]], noise: 0.002, at });
  const video = path.join(at, "screen.mp4");
  ffmpeg([...moving(6), "-i", voice, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
  const none = path.join(at, "none.js");
  fs.writeFileSync(none, `"use strict";
const fs = require("node:fs");
for (const name of ["statSync", "lstatSync"]) {
  const look = fs[name];
  fs[name] = Object.assign(function (...args) {
    const st = look.apply(this, args);
    if (st) st.dev = typeof st.dev === "bigint" ? 0n : 0;
    return st;
  }, look);
}
`);
  for (const [i, args] of [["clean", voice], ["clean", video], ["clean", video, "--max-pause", "0.3"], [voice, "--cues", "0,3", "--video", video], ["check", voice]].entries()) {
    for (const like of [[], ["darwin.js"]]) {
      const preload = [none, ...like.map((name) => path.join(__dirname, "fixtures", name))].flatMap((name) => ["--require", name]);
      const r = spawnSync(process.execPath, [...preload, CLI, ...args, "--out", path.join(at, `out-${i}-${like.length}`)], { cwd: at, encoding: "utf8", env: { ...process.env, SWAP_FROM: "", SWAP_TO: "" } });
      assert.equal(r.status, 0, `${args.join(" ")} ${like}: ${r.stderr}`);
    }
  }
});

test("where a look at a file by its name gives no disk, a file read by its name is told once, as anywhere, where each call of ffmpeg's opened it and told it again; another file in its place, or the same written over, is refused as ever", () => {
  const { tell, toldOf } = lib("media");
  const at = path.join(dir, "no-disk-told");
  fs.mkdirSync(at, { recursive: true });
  const [voice, over, other] = ["take.wav", "over.wav", "other.wav"].map((name, i) => take(name, { seconds: 1 + i, spans: [[0.2, 0.8]], at }));
  const { statSync, openSync } = fs;
  let opened = 0;
  fs.statSync = (...args) => {
    const st = statSync(...args);
    return st && typeof st.dev === "bigint" ? Object.assign(st, { dev: 0n }) : st;
  };
  fs.openSync = (...args) => {
    opened++;
    return openSync(...args);
  };
  try {
    for (const file of [voice, over]) tell(file, { given: true });
    opened = 0;
    assert.deepEqual([toldOf(voice).format, toldOf(voice).format, opened], ["wav", "wav", 0]);
    fs.renameSync(other, voice);
    assert.throws(() => toldOf(voice), /take\.wav: another file came in its place while the run worked/);
    fs.appendFileSync(over, Buffer.alloc(400));
    assert.throws(() => toldOf(over), /over\.wav: it changed while the run worked/);
  } finally {
    Object.assign(fs, { statSync, openSync });
  }
});

// A file reached by a link has its disk there, which its own name does not give.
test("on Windows a file reached by a link is the file it leads to where a look by its own name gives no disk, and another file is not", () => {
  const { identity } = lib("out");
  const at = path.join(dir, "one-by-link");
  fs.mkdirSync(at, { recursive: true });
  const [own, other, link] = ["voice.wav", "other.wav", "link.wav"].map((name) => path.join(at, name));
  for (const file of [own, other]) fs.writeFileSync(file, "x");
  fs.symlinkSync(own, link);
  const { statSync } = fs;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  fs.statSync = (at, ...rest) => {
    const s = statSync(at, ...rest);
    return s && typeof s.dev === "bigint" && !fs.lstatSync(at).isSymbolicLink() ? Object.assign(s, { dev: 0n }) : s;
  };
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    assert.equal(identity(link), identity(own));
    assert.notEqual(identity(link), identity(other));
    assert.equal(identity(path.join(at, "none.wav")), null);
  } finally {
    fs.statSync = statSync;
    Object.defineProperty(process, "platform", platform);
  }
});

test("the checks that hold a line file to the size and hash an earlier run's report beside it keeps read it through the descriptor it is held by on Linux, so a file put in its place since is not what they hash (round 1b's open item)", { skip: process.platform !== "linux" && "a descriptor's /proc/self/fd name is Linux's" }, async () => {
  const media = lib("media");
  const cues = lib("cues");
  const at = path.join(dir, "held-sums");
  fs.mkdirSync(at, { recursive: true });
  const line = take("02.wav", { at, seconds: 2, spans: [[0.2, 1.8]] });
  const other = take("held-sums-other.wav", { at, seconds: 3, spans: [[0.2, 2.8]], seed: 7 });
  const was = cues.wholeSumOf(line);
  await media.tellFile(line, { follow: false, hold: true });
  fs.renameSync(other, line);
  try {
    assert.equal(cues.wholeSumOf(line, was), was);
    assert.equal(cues.holdsSum(line, was), true);
    assert.equal(await cues.heldSum(line, was), true);
    assert.equal(await cues.writtenSumOf(line), was);
    assert.equal(await cues.keptSumOf(line), was);
  } finally {
    await media.release(line);
  }
  // Let go, its name leads to the other file.
  assert.notEqual(cues.wholeSumOf(line), was);
});

test("on macOS and Windows, where a folder's line files are opened by their names, a line file whose name leads to another file than the one told is refused, a file of its own as a link is, so no other recording is laid as its line (D18 of the third review round)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "lines-by-name");
  const lines = path.join(at, "lines");
  fs.mkdirSync(lines, { recursive: true });
  take("01.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: lines });
  const line = take("02.wav", { seconds: 9, spans: [[0.5, 4.1], [4.8, 8.2]], noise: 0.002, at: lines, seed: 23 });
  const other = take("lines-by-name-other.wav", { seconds: 9, spans: [[0.5, 8.5]], at, seed: 41 });
  // The run takes this machine for macOS, and the other file is renamed
  // over 02.wav as the first call that opens it, its probe's ffprobe, starts.
  const out = path.join(at, "out");
  const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "darwin.js"), "--require", path.join(__dirname, "fixtures", "swapvideo.js"), CLI, lines, "--cues", "0,9", "--length", "18", "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: other, SWAP_TO: line, SWAP_WHEN: line } });
  assert.ok(!fs.existsSync(other), "the swap was made");
  assert.ok(r.status === 1 || r.status === 2, r.stdout + r.stderr);
  assert.ok(r.stderr.includes(`Cannot read ${line}: another file came in its place while the run worked`), r.stderr);
  assert.ok(!fs.existsSync(out));
});

test("a folder of more line files than the run may hold open beside what its work needs, or as many given by their names, is refused before any work, the dry run too, in words that say why and what to do", { skip: (process.platform !== "linux" && "line files are held on Linux alone") || (spawnSync("prlimit", ["--version"]).status !== 0 && "no prlimit to lower the limit with") || (spawnSync("prlimit", ["--nofile=100:100", "true"]).status !== 0 && "prlimit cannot set a limit of 100 open files here") }, () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "many-lines");
  // With 100 files open at most, 120 line files run out as they are
  // opened, and 40 leave too few for the run's work.
  for (const count of [120, 40]) {
    const lines = path.join(at, `lines${count}`);
    fs.mkdirSync(lines, { recursive: true });
    for (let i = 1; i <= count; i++) take(`${String(i).padStart(3, "0")}.wav`, { seconds: 0.8, spans: [[0.1, 0.7]], at: lines, seed: i });
    const cues = Array.from({ length: count }, (_, i) => i).join(",");
    for (const dry of [["--dry-run"], []]) {
      for (const [given, said] of [[[lines], `lines${count} holds ${count} line files`], [fs.readdirSync(lines).map((n) => path.join(lines, n)), `The fit is given ${count} line files`]]) {
        const out = path.join(at, `out${count}-${dry.length}-${given.length}`);
        const r = spawnSync("prlimit", ["--nofile=100:100", process.execPath, CLI, ...given, "--cues", cues, "--length", String(count + 5), ...dry, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000 });
        assert.equal(r.status, 2, `${count} line files: ${r.stdout}${r.stderr}`);
        assert.ok(r.stderr.includes(`${said}, and voiceoverfit keeps each open from the look that tells it to the end of the run, so that a file put in a line file's place while the run works brings no other recording into the fit; this process may not have that many open beside the ones its work needs (ulimit -n): raise that limit and run it again`), r.stderr);
        assert.ok(!fs.existsSync(out));
      }
    }
  }
});

test("on macOS and Windows, where ffmpeg opens a held video by its name, that name is looked at against the descriptor the video was told from before each call, so a link put in its place while the run works stops the run before any later call reads through it (S13 of the second review round)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "held-by-name");
  const own = privateVideo(path.join(at, "proj", "demo.mp4"));
  const secret = path.join(at, "private", "secret.mp4");
  fs.mkdirSync(path.dirname(secret), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "color=c=blue:size=160x120:rate=25:duration=9", "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=9", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", secret]);
  const voice = take("by-name-take.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002 });
  // The run takes this machine for macOS, and the link goes in as the first
  // call that opens the video, the probe's ffprobe, starts; every call after
  // opens the name again.
  const swapped = (from, to, args, out) => {
    const link = fs.lstatSync(from).isSymbolicLink();
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "darwin.js"), "--require", path.join(__dirname, "fixtures", "swapvideo.js"), CLI, ...args, "--out", out], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, SWAP_FROM: from, SWAP_TO: to, SWAP_WHEN: to } });
    assert.ok(link ? fs.lstatSync(to).isSymbolicLink() : !fs.existsSync(from), "the swap was made");
    assert.ok(r.status === 1 || r.status === 2, r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(out, "mix.mp4")));
    return r;
  };
  const steps = path.join(at, "proj", "steps.json");
  fs.writeFileSync(steps, JSON.stringify({ kind: "demo", tool: "easyscreenshotkit", video: { file: "demo.mp4", duration: 9, fps: 25 }, steps: [{ n: 1, start: 0, end: 4, label: "one" }, { n: 2, start: 4.5, end: 9, label: "two" }] }));
  fs.symlinkSync(secret, path.join(at, "proj", "swap.mp4"));
  const r = swapped(path.join(at, "proj", "swap.mp4"), own, [voice, "--cues", steps], path.join(at, "fit-steps"));
  assert.ok(r.stderr.includes("steps.json names demo.mp4 as its video, and demo.mp4 there is a link"), r.stderr);
  // The same video put back, and another file of its own put in its place:
  // said of another file, not of a link (R4N5 of the fourth review round).
  fs.unlinkSync(own);
  privateVideo(own);
  fs.copyFileSync(secret, path.join(at, "proj", "other.mp4"));
  const plain = swapped(path.join(at, "proj", "other.mp4"), own, [voice, "--cues", steps], path.join(at, "fit-steps-other"));
  assert.ok(plain.stderr.includes(`Cannot read ${own}: another file came in its place while the run worked`), plain.stderr);
  // An earlier fit's video, vouched for by its hash where that fit had it,
  // a link put in its place, and then another file of its own.
  const src = path.join(at, "src");
  fs.mkdirSync(src, { recursive: true });
  const clip = path.join(src, "clip.mp4");
  fs.copyFileSync(secret, clip);
  const earlier = path.join(at, "earlier");
  assert.equal(run([voice, "--cues", "0,4.5", "--video", clip, "--out", earlier]).status, 0);
  fs.symlinkSync(own, path.join(src, "swap.mp4"));
  const again = swapped(path.join(src, "swap.mp4"), clip, [voice, "--cues", path.join(earlier, "cues.json")], path.join(at, "fit-again"));
  assert.ok(again.stderr.includes(`Cannot read ${clip}: another file came in its place while the run worked`), again.stderr);
  fs.unlinkSync(clip);
  fs.copyFileSync(secret, clip);
  fs.copyFileSync(own, path.join(src, "other.mp4"));
  const other = swapped(path.join(src, "other.mp4"), clip, [voice, "--cues", path.join(earlier, "cues.json")], path.join(at, "fit-other"));
  assert.ok(other.stderr.includes(`Cannot read ${clip}: another file came in its place while the run worked`), other.stderr);
  // One that fit was given through a link, which leads to the same file
  // still, is taken as it was.
  const linked = path.join(src, "linked.mp4");
  fs.symlinkSync(secret, linked);
  const through = path.join(at, "through");
  assert.equal(run([voice, "--cues", "0,4.5", "--video", linked, "--out", through]).status, 0);
  const mac = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "darwin.js"), CLI, voice, "--cues", path.join(through, "cues.json"), "--out", path.join(at, "fit-through")], { cwd: dir, encoding: "utf8", timeout: 300000 });
  assert.equal(mac.status, 0, mac.stderr);
  assert.ok(fs.existsSync(path.join(at, "fit-through", "mix.mp4")));
});

test("each layer that keeps a link from leading a run to another file holds on its own: the look at a file a document names, and the open of a file without following a link, with one name where asked", () => {
  // A fit refuses such a file twice, as the cues file is read and again as
  // the file is opened, and the mutation pass found each covering the
  // other; so each is held here alone.
  const { beside } = lib("cues");
  const { tell } = lib("media");
  const at = path.join(dir, "layers");
  fs.mkdirSync(at, { recursive: true });
  const own = path.join(at, "demo.mp4");
  ffmpeg([...moving(1), ...tone(1), "-c:v", "mpeg4", "-c:a", "aac", "-shortest", own]);
  const other = path.join(at, "other.mp4");
  fs.copyFileSync(own, other);
  fs.symlinkSync("demo.mp4", path.join(at, "link.mp4"));
  fs.symlinkSync("nowhere.mp4", path.join(at, "dangling.mp4"));
  fs.linkSync(other, path.join(at, "hard.mp4"));
  assert.equal(beside(own), "ok");
  assert.equal(beside(path.join(at, "link.mp4")), "link");
  assert.equal(beside(path.join(at, "dangling.mp4")), "link");
  assert.equal(beside(path.join(at, "hard.mp4")), "names");
  assert.equal(beside(path.join(at, "none.mp4")), null);
  assert.equal(beside(at), null);
  const words = (why) => `refused for ${why}`;
  assert.throws(() => tell(path.join(at, "link.mp4"), { follow: false, refuse: words }), /^ArgumentError: refused for link$/);
  assert.throws(() => tell(path.join(at, "hard.mp4"), { follow: false, oneName: true, refuse: words }), /^ArgumentError: refused for names$/);
  assert.equal(tell(own, { follow: false, oneName: true, refuse: words }).format, "mov");
  // A path the user gives is followed, as they chose it.
  assert.equal(tell(path.join(at, "link.mp4")).format, "mov");
  assert.equal(tell(path.join(at, "hard.mp4")).format, "mov");
});

test("a link among a folder's line files is refused before any work, the dry run too, and taken when the line files are given by their names", () => {
  const at = path.join(dir, "line-links");
  const lines = path.join(at, "lines");
  fs.mkdirSync(lines, { recursive: true });
  const voice = take("01.wav", { seconds: 9, spans: [[0.5, 3.6], [4.3, 8.6]], noise: 0.002, at: lines });
  const secret = take("line-links-secret.wav", { seconds: 9, spans: [[0.5, 8.5]], at, seed: 41 });
  fs.symlinkSync(secret, path.join(lines, "02.wav"));
  for (const dry of [[], ["--dry-run"]]) {
    const out = path.join(at, `out${dry.length}`);
    const r = run([lines, "--cues", "0,9", "--length", "18", ...dry, "--out", out]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.stderr.includes("lines holds 02.wav, a link; voiceoverfit takes a folder's line files only as files of their own in that folder, never through a link, so that a link left there brings no other recording into the fit: put the file itself in the folder, or give the line files by their names"), r.stderr);
    assert.ok(!fs.existsSync(out));
  }
  // The way out, tried: line files given by their names are the user's.
  const named = run([voice, path.join(lines, "02.wav"), "--cues", "0,9", "--length", "18", "--out", path.join(at, "by-name")]);
  assert.equal(named.status, 0, named.stderr);
});

test("a video an earlier fit's cues.json vouches for is hashed whole once in a run, the sum the vouch found serving as the one the new cues.json keeps, and once in a dry run (W3 of the whole review)", () => {
  const { CLI } = require("./helpers");
  const at = path.join(dir, "vouched-once");
  fs.mkdirSync(at, { recursive: true });
  const film = path.join(at, "vid.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=8", "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
  const voice = take("vouched-once-take.wav", { at, seconds: 6, spans: [[0.5, 2.2], [3.2, 5.4]] });
  const earlier = path.join(at, "earlier");
  assert.equal(run([voice, "--cues", "0,3", "--video", film, "--out", earlier]).status, 0);
  for (const dry of [[], ["--dry-run"]]) {
    const counted = path.join(at, `hashes${dry.length}.txt`);
    const r = spawnSync(process.execPath, ["--require", path.join(__dirname, "fixtures", "hashcount.js"), CLI, voice, "--cues", path.join(earlier, "cues.json"), ...dry, "--out", path.join(at, `again${dry.length}`)], { cwd: dir, encoding: "utf8", timeout: 300000, env: { ...process.env, HASH_SIZE: String(fs.statSync(film).size), HASH_TO: counted } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(counted, "utf8"), "1", dry.length ? "the dry run" : "the run");
  }
  assert.equal(read(path.join(at, "again0", "cues.json")).video, "mix.mp4");
  assert.equal(read(path.join(at, "again0", "cues.json")).source.videoSum, read(path.join(earlier, "cues.json")).source.videoSum);
});

test("a new take on an earlier fit's cues.json takes the video where that fit had it only while the whole file is the one that fit was on: a video changed in its middle at the same size is not, and a cues.json of voiceoverfit 0.1, which kept a hash of its ends alone, vouches for none", () => {
  const at = path.join(dir, "vouched");
  const proj = path.join(at, "proj");
  fs.mkdirSync(proj, { recursive: true });
  const film = path.join(proj, "vid.mp4");
  // About 1.7 MB, so its middle lies far from its first and last 64 KB.
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=14", "-c:v", "libx264", "-b:v", "1M", "-pix_fmt", "yuv420p", film]);
  const voice = take("vouched-take.wav");
  const earlier = path.join(proj, "vo");
  assert.equal(run([voice, "--cues", "0,3.5,7,10.5", "--video", film, "--out", earlier]).status, 0);
  const was = read(path.join(earlier, "cues.json"));
  assert.equal(was.source.videoAt, "../vid.mp4");
  const { wholeSumOf } = require("../skills/voiceoverfit/scripts/lib/cues");
  assert.equal(was.source.videoSum, wholeSumOf(film));
  const again = (name) => {
    const out = path.join(proj, name);
    const r = run([voice, "--cues", path.join(earlier, "cues.json"), "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    return { r, c: read(path.join(out, "cues.json")), mp4: fs.existsSync(path.join(out, "mix.mp4")) };
  };
  const whole = again("vo-whole");
  assert.equal(whole.c.video, "mix.mp4");
  assert.ok(whole.mp4);
  // Bytes in its middle replaced in place by others of the file: the same
  // size and the same first and last 64 KB.
  const b = fs.readFileSync(film);
  const ends = (x) => [x.length, x.subarray(0, 65536).toString("hex"), x.subarray(x.length - 65536).toString("hex")];
  const before = ends(b);
  const mid = Math.floor(b.length / 2);
  assert.ok(mid - 4096 > 65536 && mid + 4096 < b.length - 65536, String(b.length));
  b.copy(b, mid, mid - 4096, mid);
  fs.writeFileSync(film, b);
  assert.deepEqual(ends(fs.readFileSync(film)), before);
  const edited = again("vo-edited");
  assert.equal(edited.c.video, null);
  assert.ok(!edited.mp4);
  assert.match(edited.r.stdout, /cues\.json names vid\.mp4 as its video, and it is not next to cues\.json, nor at \.\.\/vid\.mp4 from there, where that fit had it \(the file there is not the one that fit was on\): without it there is no mix\.wav or mix\.mp4\./);
  // A cues.json written by voiceoverfit 0.1 kept the size and a hash of the
  // first and last 64 KB, which vouch for no file now.
  const old = path.join(at, "old");
  fs.mkdirSync(old, { recursive: true });
  const { sumOf } = require("../skills/voiceoverfit/scripts/lib/cues");
  fs.writeFileSync(path.join(old, "cues.json"), JSON.stringify({ ...was, voiceoverfit: "0.1.1", source: { ...was.source, videoAt: "../proj/vid.mp4", videoSum: sumOf(film) } }));
  const r = run([voice, "--cues", path.join(old, "cues.json"), "--out", path.join(at, "vo-old")]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(path.join(at, "vo-old", "cues.json")).video, null);
  assert.match(r.stdout, /cues\.json names vid\.mp4 as its video, and it is not next to cues\.json, nor taken at \.\.\/proj\/vid\.mp4 from there, where that fit had it, as that cues\.json keeps no hash of all of it to know it by: without it there is no mix\.wav or mix\.mp4\./);
});
