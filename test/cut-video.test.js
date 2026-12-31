"use strict";

// clean of a video that is cut in time: every frame of the video given
// carries its own number, so which of them clean.mp4 has, and what is heard
// as each shows, is known to the frame.

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { dir, CLI, run, take, decode, rms, read, ffmpeg, probe, pngPixels } = require("./helpers");
const { RATE, PLAIN, freshOut, atWork, clean, refuses, at, kinds, about, find, numbered, framesOf } = require("./cuts");

// A talk of 24 s with pauses of 2, 2 and 3 s among short ones.
const SPANS = [[0.9, 3], [3.6, 6], [8, 10.4], [11, 12.6], [14.6, 17], [17.5, 19], [22, 23.2]];
const talk = take("talk.wav", { seconds: 24, spans: SPANS, noise: 0.0004, seed: 5 });
const film = numbered("screen.mov", { sound: talk, seconds: 24 });

// What holds of every cut video: its frames are those no cut took, in their
// order and evenly spaced, and what is heard as one shows is what was heard as
// it showed in the video given, in clean.mp4 as in voice.wav. `sound` and
// `picture` are how long after the start of the video given each of the two
// begins in it, `like` how alike the sounds are at the least, 0 where only the
// picture is held to that, as after a cleaning that changes the sound, and
// `heard` the video's sound where a plain decoding does not keep its gaps.
function inStep(r, file, { rate = "30", sound = 0, picture = 0, like = 0.99, heard = null } = {}) {
  const [n, d = 1] = rate.split("/").map(Number);
  const frame = d / n;
  const was = framesOf(file);
  const is = framesOf(path.join(r.out, "clean.mp4"));
  // The places of the picture that stay, and the number of the frame shown at
  // each: before the picture begins, its first. A cut at the end can reach on
  // to the end of the sound, past the last frame.
  const late = Math.round(picture / frame);
  const gone = at(r.c.cuts).map(([from, to]) => [from, to].map((t) => {
    const k = Math.round(t / frame);
    assert.ok(Math.abs(t / frame - k) < 0.05 || k >= was.length + late, `a cut at ${t} s is on no frame`);
    return k;
  }));
  const places = Array.from({ length: was.length + late }, (_, k) => k).filter((k) => !gone.some(([a, b]) => k >= a && k < b));
  assert.deepEqual(is.map((f) => f.n), places.map((k) => Math.max(0, k - late)));
  is.forEach((f, i) => assert.ok(Math.abs(f.t - i * frame) < 0.002, `frame ${i} at ${f.t}`));
  const x = heard || decode(file);
  const under = decode(path.join(r.out, "clean.mp4"));
  let moments = 0;
  for (let i = 6; i < is.length - 6; i += 23) {
    const t = places[i] * frame - sound;
    if (!like) break;
    if (places[i + 5] - places[i - 5] !== 10 || t < 0.2 || rms(x, t - 0.12, t + 0.12) < -32) continue;
    for (const [y, name] of [[r.x, "voice.wav"], [under, "clean.mp4"]]) {
      const f = find(x, y, t - 0.12, t + 0.12, i * frame - 0.12);
      assert.ok(f.like > like && Math.abs(f.at + 0.12 - i * frame) < 0.002, `frame ${is[i].n} at ${i * frame} s of ${name}: ${JSON.stringify(f)}`);
    }
    moments++;
  }
  // The two are as long as each other, within a frame.
  assert.ok(Math.abs(r.x.length / RATE - is.length * frame) < frame, `${r.x.length / RATE} s of sound over ${is.length * frame} s of picture`);
  return { moments, frames: is.length, gone };
}

test("--max-pause cuts a video's pauses, and what lies before its first word and after its last, out of picture and sound together", () => {
  const r = clean(film, [...PLAIN, "--max-pause", "1"]);
  assert.deepEqual(kinds(r.c), ["head", "pause", "pause", "pause", "tail"]);
  const { moments, frames } = inStep(r, film);
  assert.ok(moments >= 12, String(moments));
  assert.deepEqual([r.c.video.cut, r.c.video.rate, typeof r.c.video.encoder, r.c.settings.maxPause], [true, [30, 1], "string", 1]);
  // As an uncut video's names what encoded its picture again.
  assert.equal(r.c.video.picture, r.c.video.encoder);
  assert.ok(Math.abs(frames / 30 - r.c.length.after) < 1 / 30);
  assert.equal(r.c.length.before, 24);
  // No word is touched: frames are cut that lie whole inside the pause.
  for (const [from, to] of at(r.c.cuts)) assert.ok(!SPANS.some(([a, b]) => from < b && to > a), `${from} to ${to}`);
  assert.ok(r.c.pauses.longestAfter > 0.95 && r.c.pauses.longestAfter < 1.08, String(r.c.pauses.longestAfter));
  // VOICE.md: the table, the picture, the cuts to look at.
  assert.match(r.md, /\| From \| To \| Length \| What \| Joins at \|/);
  assert.match(r.md, /Look at these: what a silent part shows is gone too\. `--keep` holds one\./);
  assert.match(r.md, /encoded anew/);
  assert.ok(r.c.notes.some((n) => /^Picture and sound were cut together, so times taken from screen\.mov as it was given, like those of a steps\.json, .* no longer hold for clean\.mp4, and voice\.wav goes with clean\.mp4, not with screen\.mov\.$/.test(n)), r.c.notes.join("\n"));
  const longest = r.md.split("\n").filter((l) => /^- 0:\d\d/.test(l));
  assert.equal(longest.length, 5, r.md);
});

test("the summary of a cut video gives its length before and after, how much came out and its three longest cuts", () => {
  const out = freshOut();
  const r = run(["clean", film, "--out", out, ...PLAIN, "--max-pause", "1"]);
  assert.equal(r.status, 0, r.stderr);
  const c = read(path.join(out, "clean.json"));
  assert.match(r.stdout, new RegExp(`^  Length  24\\.00 s to ${c.length.after.toFixed(2)} s \\(5 cuts, [\\d.]+ s out\\)$`, "m"));
  assert.match(r.stdout, /^  Look {4}the longest cuts: 0:19\.5-0:21\.5 of screen\.mov, at 0:16\.9 of clean\.mp4, 0:06\.5-0:07\.5 of screen\.mov, at 0:05\.9 of clean\.mp4 and 0:13\.1-0:14\.1 of screen\.mov, at 0:11\.5 of clean\.mp4; what a silent part shows is gone too, and --keep holds one$/m);
  assert.match(r.stdout, /^  Video {3}.*encoded anew/m);
});

test("--cut, --keep and --words cut a video as they cut a take: edges in the pauses, ums out, a kept stretch whole", () => {
  const words = path.join(dir, "words.json");
  fs.writeFileSync(words, JSON.stringify({ words: [["So", 0.9, 1.5], ["this", 1.6, 3], ["um", 3.6, 5.92], ["one", 8, 9], ["thing", 9.1, 10.3], ["and", 11, 11.4], ["the", 11.5, 12.6], ["next", 14.6, 17], ["you", 17.5, 18.4], ["see", 18.5, 19], ["ends", 22, 23.2]].map(([word, start, end]) => ({ word, start, end })) }));
  const r = clean(film, [...PLAIN, "--max-pause", "1", "--words", words, "--cut", "0:11-0:12.6", "--keep", "19.5-21.5"]);
  assert.ok(inStep(r, film).moments >= 6);
  assert.deepEqual(r.c.fillers.cut.map((f) => f.text), ["um"]);
  assert.equal(r.c.asked.length, 1);
  about([[r.c.asked[0].from, r.c.asked[0].to]], [[10.87, 12.73]], 0.02);
  assert.ok(!at(r.c.cuts).some(([from, to]) => from < 21.5 && to > 19.5), JSON.stringify(at(r.c.cuts)));
  // Its words, at their times in what came out.
  const left = read(path.join(r.out, "clean-words.json"));
  assert.deepEqual(left.words.map((w) => w.word), ["So", "this", "one", "thing", "next", "you", "see", "ends"]);
  const x = decode(film);
  const was = { So: 0.9, this: 1.6, one: 8, thing: 9.1, next: 14.6, you: 17.5, see: 18.5, ends: 22 };
  for (const w of left.words) {
    const f = find(x, r.x, was[w.word], was[w.word] + 0.4, w.start);
    assert.ok(f.like > 0.98 && Math.abs(f.at - w.start) < 0.002, `${w.word}: ${JSON.stringify([w, f])}`);
  }
});

test("at 29.97 frames a second, in an MP4 with AAC, sound and picture stay in step from the first cut to the last", () => {
  const ntsc = numbered("ntsc.mp4", { sound: talk, seconds: 24, rate: "30000/1001", audio: ["-c:a", "aac", "-b:a", "192k"] });
  const r = clean(ntsc, [...PLAIN, "--max-pause", "0.5", "--cut", "14.2-17.2"]);
  assert.deepEqual(r.c.video.rate, [30000, 1001]);
  assert.ok(inStep(r, ntsc, { rate: "30000/1001", like: 0.98 }).moments >= 8);
  // The whole of the cleaning changes the sound, not where it lies: each word
  // after a pause starts as far from its frame as it did.
  const whole = clean(ntsc, ["--max-pause", "0.5"]);
  inStep(whole, ntsc, { rate: "30000/1001", like: 0 });
  const starts = (x, near) => {
    for (let t = near - 0.1; t < near + 0.2; t += 0.002) if (rms(x, t, t + 0.006) > rms(x, near + 0.2, near + 0.5) - 15) return t - near;
    return NaN;
  };
  const [x, cuts] = [decode(ntsc), at(whole.c.cuts)];
  assert.ok(cuts.length >= 6, JSON.stringify(cuts));
  for (const [from] of SPANS) {
    const now = from - cuts.filter(([, to]) => to <= from).reduce((sum, [a, b]) => sum + b - a, 0);
    const [was, is] = [starts(x, from), starts(whole.x, now)];
    assert.ok(Math.abs(is - was) <= 0.01, `the word at ${from} s, now at ${now} s, starts ${is} s from there, and ${was} s before`);
  }
  // Of so many cuts VOICE.md names the longest to look at.
  assert.match(whole.md, new RegExp(`^Look at these, the 5 longest of ${cuts.length} cuts: what a silent part shows is gone too\\.`, "m"));
  assert.equal(whole.md.split("\n").filter((l) => /^- 0:\d\d/.test(l)).length, 5, whole.md);
});

test("a video cut whose sound starts after its picture: its words are taken on the clock they were made on, and the silence that went is not named", () => {
  const late = numbered("late.mov", { sound: talk, seconds: 25, late: 0.5 });
  const heard = [["So", 0.9, 1.5], ["this", 1.6, 3], ["um", 3.6, 5.92], ["one", 8, 9], ["thing", 9.1, 10.4], ["and", 11, 11.4], ["the", 11.5, 12.6], ["next", 14.6, 17], ["you", 17.5, 18.4], ["see", 18.5, 19], ["ends", 22, 23.2]];
  const files = [0, 0.5].map((shift) => {
    const file = path.join(dir, `late-${shift}.json`);
    fs.writeFileSync(file, JSON.stringify({ language: "en", words: heard.map(([word, start, end]) => ({ word, start: start + shift, end: end + shift })) }));
    return file;
  });
  const [fromSound, fromVideo] = files.map((words) => clean(late, [...PLAIN, "--max-pause", "1", "--words", words]));
  assert.ok(inStep(fromSound, late, { sound: 0.5 }).moments >= 8);
  assert.deepEqual(at(fromSound.c.cuts), at(fromVideo.c.cuts));
  assert.deepEqual(read(path.join(fromSound.out, "clean-words.json")), read(path.join(fromVideo.out, "clean-words.json")));
  assert.ok(fromSound.c.notes.some((n) => /^late-0\.json was read with the 0\.5 s its sound starts after its picture added to its times, as words made from late\.mov's sound alone leave that out: 9\d % of their time falls on the speech so, and \d+ % without it\.$/.test(n)), fromSound.c.notes.join("\n"));
  assert.ok(fromVideo.c.notes.some((n) => /^late-0\.5\.json was read by late\.mov's own clock: 9\d % /.test(n)), fromVideo.c.notes.join("\n"));
  about(fromSound.c.fillers.cut.map((f) => [f.from, f.to]), [[4.1, 6.42]], 0.1);
  // The first word comes at 1.4 s, so of the half second without sound
  // nothing stays.
  assert.ok(!fromSound.c.notes.some((n) => /starts 0\.5 s after/.test(n)), fromSound.c.notes.join("\n"));
  const kept = clean(late, [...PLAIN, "--max-pause", "1", "--keep", "0-2"]);
  assert.ok(inStep(kept, late, { sound: 0.5 }).moments >= 8);
  assert.ok(kept.c.notes.includes("late.mov's sound starts 0.5 s after its picture, and 0.5 s of that are left: voice.wav starts with that much silence, in step with clean.mp4."), kept.c.notes.join("\n"));
  assert.ok(clean(late, PLAIN).c.notes.includes("The sound starts 0.5 s after the picture, so voice.wav starts with 0.5 s of silence and lines up with it."));
});

test("a video cut whose picture starts after its sound shows its first frame from the start, and says so while any of that time stays", () => {
  const early = numbered("early.mov", { sound: talk, seconds: 23.5, late: -0.5 });
  const kept = clean(early, [...PLAIN, "--max-pause", "1", "--keep", "0-2"]);
  assert.ok(inStep(kept, early, { picture: 0.5 }).moments >= 8);
  assert.ok(kept.c.notes.includes("early.mov's sound starts 0.5 s before its picture, so the first 0.5 s of clean.mp4 show the picture's first frame."), kept.c.notes.join("\n"));
  // The first word comes at 0.9 s, so 0.6 s go, and that time with them.
  const cut = clean(early, [...PLAIN, "--max-pause", "1"]);
  assert.ok(inStep(cut, early, { picture: 0.5 }).moments >= 8);
  assert.ok(!cut.c.notes.some((n) => /before its picture|before the picture/.test(n)), cut.c.notes.join("\n"));
});

test("a gap in a cut video's sound is given where the cuts left it in voice.wav, one that was cut is not named, and what comes after it stays in step", () => {
  // The sound's times jump by 0.8 s inside a sentence and by 1 s inside the
  // long pause, as a recording that dropped a stretch has them, each where
  // one of ffmpeg's frames of 4096 samples begins.
  const jumps = [[8.96, 0.8], [19.968, 1]];
  const film = numbered("gaps.mkv", { sound: talk, seconds: 25.8, audio: ["-af", `asetpts='PTS${jumps.map(([t, by]) => `+if(gte(T\\,${t - 0.01})\\,${by}/TB\\,0)`).join("")}'`, "-c:a", "pcm_s16le"] });
  const x = decode(talk);
  const heard = new Float32Array(Math.round(25.8 * RATE));
  jumps.concat([[24, 0]]).reduce(([from, by], [to, more]) => (heard.set(x.subarray(Math.round(from * RATE), Math.round(to * RATE)), Math.round((from + by) * RATE)), [to, by + more]), [0, 0]);
  const r = clean(film, [...PLAIN, "--max-pause", "1"]);
  assert.ok(inStep(r, film, { heard }).moments >= 10);
  // What was cut before it, of the head and of the first long pause.
  const gone = at(r.c.cuts).filter(([, to]) => to < 8.96).reduce((sum, [from, to]) => sum + to - from, 0);
  assert.ok(gone > 1.4 && gone < 1.6, String(gone));
  const where = 8.96 - gone;
  const note = r.c.notes.map((n) => /^Once cut, the sound has a gap of 0\.8 s at ([\d.]+) s of voice\.wav, where the file holds no sound; voice\.wav has silence there, so what comes after stays in step with the picture\.$/.exec(n)).find(Boolean);
  assert.ok(note && Math.abs(Number(note[1]) - where) < 0.011, r.c.notes.join("\n"));
  assert.ok(rms(r.x, where + 0.03, where + 0.77) <= -100 && rms(r.x, where - 0.3, where - 0.01) > -40);
  assert.ok(!r.c.notes.some((n) => /2 gaps/.test(n)));
  // Not cut, both are.
  assert.ok(clean(film, PLAIN).c.notes.some((n) => /^The sound has 2 gaps, 1\.8 s in all, the first at 8\.96 s, where the file holds no sound; /.test(n)));
});

test("a cut video whose picture ends before its sound: clean.mp4 ends with the picture, voice.wav goes on, and both ends are given where the cuts left them", () => {
  const short = numbered("short.mov", { sound: talk, seconds: 14.5 });
  const r = clean(short, [...PLAIN, "--max-pause", "1"]);
  const frames = framesOf(path.join(r.out, "clean.mp4"));
  const before = at(r.c.cuts).reduce((t, [from, to]) => t + Math.max(0, Math.min(14.5, to) - Math.min(14.5, from)), 0);
  assert.ok(Math.abs(frames.length / 30 - (14.5 - before)) < 0.002, `${frames.length} frames, ${before} s cut before 14.5 s`);
  assert.equal(frames[frames.length - 1].n, 434);
  assert.ok(Math.abs(r.c.video.ends - frames.length / 30) < 0.002, String(r.c.video.ends));
  assert.ok(Math.abs(r.x.length / RATE - (24 - r.c.pauses.removed)) < 0.02);
  const ends = `clean.mp4 ends with its picture at ${r.c.video.ends.toFixed(2)} s, and voice.wav runs on to ${r.c.length.after.toFixed(2)} s, with all of the sound that was not cut.`;
  assert.ok(r.c.notes.includes(ends), r.c.notes.join("\n"));
  // The longest cut, of the pause from 19 to 22 s, showed nothing: it is not
  // one to look at, and joins in voice.wav alone.
  assert.deepEqual(r.c.cuts.map((c) => c.shown), [undefined, undefined, undefined, false, false]);
  assert.deepEqual(r.md.split("\n").filter((l) => /^- 0:\d\d/.test(l)).map((l) => l.split(" of ")[0]), ["- 0:06.5-0:07.5", "- 0:13.1-0:14.1", "- 0:00-0:00.6"], r.md);
  const rows = r.md.split("\n").filter((l) => /^\| [\d.]+ s \| [\d.]+ s \|/.test(l)).map((l) => l.split(" | ").pop());
  rows.forEach((said, i) => assert.match(said, i < 3 ? /^[\d.]+ s \|$/ : /^[\d.]+ s, in `voice\.wav` alone \|$/));
  // Its words past the end of clean.mp4 are in voice.wav alone too.
  const words = path.join(dir, "short-words.json");
  fs.writeFileSync(words, JSON.stringify({ words: [["So", 0.9, 3], ["um", 3.6, 5.92], ["one", 8, 10.3], ["and", 11, 12.6], ["next", 14.6, 17], ["you", 17.5, 19], ["ends", 22, 23.2]].map(([word, start, end]) => ({ word, start, end })) }));
  const out = freshOut();
  const said = run(["clean", short, "--out", out, ...PLAIN, "--max-pause", "1", "--words", words]);
  assert.equal(said.status, 0, said.stderr);
  const c = read(path.join(out, "clean.json"));
  assert.ok(read(path.join(out, "clean-words.json")).words.pop().end > c.video.ends);
  const [look] = /^  Look {4}.*$/m.exec(said.stdout);
  assert.equal(look.split(" of clean.mp4").length, 4, look);
  assert.doesNotMatch(look, /0:19|0:2\d/);
  assert.ok(said.stdout.includes(`\n  Words   clean-words.json, the words that stay at their times in voice.wav and clean.mp4, those past ${c.video.ends.toFixed(2)} s in voice.wav alone\n`), said.stdout);
  assert.ok(fs.readFileSync(path.join(out, "VOICE.md"), "utf8").includes(`\`clean-words.json\` has the words that stay, at their times in \`voice.wav\` and \`clean.mp4\`, those past ${c.video.ends.toFixed(2)} s in \`voice.wav\` alone, for captions made of them.`));
  // So where next to nothing of the sound runs on once it is cut: what went
  // after the last word began past the last frame.
  const near = clean(numbered("near.mov", { sound: talk, seconds: 23.667 }), [...PLAIN, "--max-pause", "1"]);
  assert.equal(near.c.video.ends, undefined);
  assert.deepEqual([near.c.cuts.map((x) => x.kind).pop(), near.c.cuts.map((x) => x.shown).pop()], ["tail", false]);
  assert.equal(near.md.split("\n").filter((l) => /^- 0:\d\d/.test(l)).length, 4, near.md);
  // Cuts that lie past its end shorten voice.wav alone, and the picture is
  // the one given.
  const past = clean(short, [...PLAIN, "--cut", "19.5-21.5"]);
  assert.deepEqual([past.c.video.cut, past.c.cuts.length], [false, 1]);
  assert.equal(streamSum(short, "v"), streamSum(path.join(past.out, "clean.mp4"), "v"));
  assert.ok(past.c.notes.includes("All that was cut lies past the end of short.mov's picture, so voice.wav alone is shorter, and clean.mp4 has the picture as it was."), past.c.notes.join("\n"));
});

test("a cut video whose sound runs on past its picture for no more than 5 s once it is cut keeps all of it in clean.mp4, under the last frame, and a cut there is said to join under it", () => {
  // Cut, its picture ends at 15.4 s and its sound at 19 s.
  const r = clean(numbered("closing.mov", { sound: talk, seconds: 18 }), [...PLAIN, "--max-pause", "1"]);
  const file = path.join(r.out, "clean.mp4");
  const frames = framesOf(file);
  const [shown, long] = [frames.length / 30, r.x.length / RATE];
  assert.equal(frames[frames.length - 1].n, 539);
  assert.ok(long - shown > 3 && long - shown < 5, `${shown} s of frames, ${long} s of sound`);
  assert.ok(Math.abs(decode(file).length / RATE - long) < 0.03);
  assert.deepEqual([r.c.video.ends, Math.abs(r.c.video.held - shown) < 0.002], [undefined, true]);
  const note = `clean.mp4's picture ends at ${shown.toFixed(2)} s and its sound runs on to ${long.toFixed(2)} s: its last frame is held to there.`;
  assert.ok(r.c.notes.some((one) => one.startsWith(note)), `${note}\n${r.c.notes.join("\n")}`);
  assert.deepEqual(r.c.cuts.map((c) => c.shown), [undefined, undefined, undefined, false, false]);
  const rows = r.md.split("\n").filter((l) => /^\| [\d.]+ s \| [\d.]+ s \|/.test(l)).map((l) => l.split(" | ").pop());
  rows.forEach((said, i) => assert.match(said, i < 3 ? /^[\d.]+ s \|$/ : /^[\d.]+ s, under the last frame \|$/));
  assert.doesNotMatch(r.md, /in `voice\.wav` alone/);
});

test("a cut video whose sound ends before its picture has silence under the rest, what is after the last word counts to the picture's end, and wave.png shows all of it", () => {
  const long = numbered("long.mov", { sound: talk, seconds: 28 });
  const r = clean(long, [...PLAIN, "--max-pause", "1", "--cut", "3.3-7"]);
  assert.ok(inStep(r, long).moments >= 8);
  // Half a second stays after the last word at 23.2 s.
  const tail = r.c.cuts[r.c.cuts.length - 1];
  assert.equal(tail.kind, "tail");
  assert.ok(Math.abs(tail.to - 28) < 0.001 && tail.from > 23.5 && tail.from < 23.8, JSON.stringify(tail));
  // wave.png's upper strip, 1536 columns from 32 px in, runs to the picture's
  // end, all of that cut in its color, and no cut is marked beside it.
  const png = pngPixels(path.join(r.out, "wave.png"));
  const middle = Array.from({ length: 1536 }, (_, x) => png.at(32 + x, 171).join());
  const red = middle.length - 1 - middle.findLastIndex((color) => color !== middle[0]);
  assert.ok(Math.abs(red - ((28 - tail.from) / 28) * 1536) <= 2, `${red} columns`);
  for (let x = 1568; x < png.width; x++) for (let y = 234; y < 246; y++) assert.notEqual(png.at(x, y).join(), "255,106,61", `${x}, ${y}`);
  const none = clean(long, [...PLAIN, "--cut", "3.3-7"]);
  assert.ok(inStep(none, long).moments >= 8);
  assert.ok(Math.abs(none.x.length / RATE - (28 - none.c.cuts[0].seconds)) < 0.001);
  assert.ok(rms(none.x, none.x.length / RATE - 3, none.x.length / RATE - 0.1) <= -120);
});

test("VOICEOVERFIT_MAX_SECONDS counts a picture that goes on after its sound where the video is to be cut: by the length its file states, in the dry run too, and once read by its frames", () => {
  const short = take("short-talk.wav", { seconds: 12, spans: [[0.9, 3], [6, 8.4], [9, 11]], noise: 0.0004, seed: 5 });
  const long = numbered("long-picture.mkv", { sound: short, seconds: 28, audio: ["-c:a", "pcm_s16le"] });
  const env = { env: { ...process.env, VOICEOVERFIT_MAX_SECONDS: "20" } };
  const refused = (file, more, stated) => {
    const out = freshOut();
    const r = run(["clean", file, "--out", out, ...more], env);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.stderr.includes(`${path.basename(file)} is 28.00 s long${stated ? " as its file states it" : ""}, longer than the 20.00 s VOICEOVERFIT_MAX_SECONDS allows a clean here`), r.stderr);
    assert.ok(!fs.existsSync(out), "nothing written");
    assert.deepEqual(atWork(), []);
  };
  for (const more of [["--max-pause", "1"], ["--cut", "3.5-5"], ["--max-pause", "1", "--dry-run"]]) refused(long, more, true);
  // Not cut, its picture is copied, and voice.wav is as long as its sound.
  assert.equal(run(["clean", long, "--out", freshOut()], env).status, 0);
  // The same video with a header that states 12 s: the length of the whole, a
  // number of milliseconds, and the picture's own, a text.
  const bytes = fs.readFileSync(long);
  const whole = bytes.indexOf(Buffer.from([0x44, 0x89, 0x88])) + 3;
  const own = bytes.indexOf("00:00:28.0");
  assert.ok(Math.abs(bytes.readDoubleBE(whole) - 28000) < 50 && own > 0, "the header is not as ffmpeg writes it");
  bytes.writeDoubleBE(12000, whole);
  bytes.write("00:00:12.0", own);
  const said = path.join(dir, "short-said.mkv");
  fs.writeFileSync(said, bytes);
  for (const more of [["--max-pause", "1"], ["--cut", "3.5-5"]]) refused(said, more, false);
});

// The packets of a file's picture ("v") or sound ("a") as one sum.
function streamSum(file, kind) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", `0:${kind}:0`, "-c", "copy", "-f", "data", "pipe:1"], { maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, String(r.stderr));
  return crypto.createHash("sha256").update(r.stdout).digest("hex");
}

test("a video given none of the options is not cut, and one where they find nothing to cut keeps its picture as it is, each with a note", () => {
  const none = clean(film, PLAIN);
  assert.deepEqual([none.c.cuts, none.c.asked, none.c.video.cut, none.c.settings.maxPause, none.c.length.after], [[], [], false, null, 24]);
  assert.ok(none.c.notes.includes("Nothing was cut from this video: its pauses and its length stay, in step with the picture. --max-pause cuts its long pauses, --words its ums and uhs and --cut the stretches you name, out of picture and sound together."), none.c.notes.join("\n"));
  assert.equal(streamSum(film, "v"), streamSum(path.join(none.out, "clean.mp4"), "v"));
  const wave = fs.readFileSync(path.join(none.out, "wave.png"));
  for (const more of [["--max-pause", "10", "--keep", "0-1,23-"], ["--max-pause", "0"], ["--max-pause", "1", "--skip", "highpass,hum,denoise,deess,compress,pauses"]]) {
    const r = clean(film, [...PLAIN, ...more]);
    assert.deepEqual([r.c.cuts, r.c.video.cut], [[], false], more.join(" "));
    for (const name of ["voice.wav", "clean.mp4"]) assert.ok(fs.readFileSync(path.join(none.out, name)).equals(fs.readFileSync(path.join(r.out, name))), `${name} with ${more.join(" ")}`);
    assert.ok(fs.readFileSync(path.join(r.out, "wave.png")).equals(wave));
    assert.ok(r.c.notes.includes("What was asked for cut nothing from this video: its pauses and its length stay, in step with the picture."), r.c.notes.join("\n"));
  }
});

test("the mark in a cut video's voice.wav and clean.mp4 says whose sound it is, also in what a clean that cuts nothing makes of that voice.wav, and a cut picture's chapters go", () => {
  const meta = path.join(dir, "chapters.txt");
  fs.writeFileSync(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=9000\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=9000\nEND=24000\ntitle=Two\n");
  const book = path.join(dir, "book.mov");
  ffmpeg(["-i", film, "-i", meta, "-map", "0:v", "-map", "0:a", "-map_metadata", "1", "-c", "copy", book]);
  const tags = (file) => {
    const r = spawnSync("ffprobe", ["-v", "error", "-show_format", "-show_chapters", "-of", "json", file], { encoding: "utf8" });
    const j = JSON.parse(r.stdout);
    return { comment: (j.format.tags || {}).comment, chapters: j.chapters.length };
  };
  assert.equal(tags(book).chapters, 2);
  const r = clean(book, [...PLAIN, "--cut", "6-7.9"]);
  const mark = "voiceoverfit clean: the sound of clean.mp4, cut with its picture";
  assert.deepEqual(tags(path.join(r.out, "clean.mp4")), { comment: mark, chapters: 0 });
  assert.equal(tags(path.join(r.out, "voice.wav")).comment, mark);
  assert.ok(r.c.notes.includes("clean.mp4 leaves out book.mov's 2 chapters, since the video was cut."), r.c.notes.join("\n"));
  const whole = clean(book, PLAIN);
  const onIts = "voiceoverfit clean: the sound of its video, on its timeline";
  assert.deepEqual(tags(path.join(whole.out, "clean.mp4")), { comment: onIts, chapters: 2 });
  for (const [made, says] of [[r, mark], [whole, onIts]]) {
    const again = clean(path.join(made.out, "voice.wav"), [...PLAIN, "--max-pause", "0"]);
    assert.equal(tags(path.join(again.out, "voice.wav")).comment, says);
  }
  const shorter = clean(path.join(r.out, "voice.wav"), [...PLAIN, "--max-pause", "0.5"]);
  assert.equal(tags(path.join(shorter.out, "voice.wav")).comment, undefined);
  assert.ok(shorter.c.warnings.some((w) => /^voice\.wav sat on a video's timeline \(the clean\.json next to it says so\), and this clean cut it in time/.test(w)), shorter.c.warnings.join("\n"));
});

test("a video with no sound or no voice, asked to be cut, is refused with why it cannot be, and --length for a video names what shortens one", () => {
  const mute = numbered("mute.mp4", { seconds: 3 });
  const still = path.join(dir, "silence.wav");
  ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=3", still]);
  const silent = numbered("silent.mov", { sound: still, seconds: 3 });
  const why = /clean cuts a video by its voice, so one without speech cannot be cut here/;
  for (const file of [mute, silent]) {
    for (const more of [["--max-pause", "1"], ["--cut", "1-2"]]) refuses(file, more, why, file === mute ? 2 : 1);
    const r = run(["clean", file, "--out", freshOut()]);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, why);
  }
  refuses(film, ["--length", "10"], /is a video, and --length .*--max-pause cuts its long pauses and --cut the stretches you name/);
});

test("a fit's mix.mp4 of the voice alone can be cut as any video, with a warning that its cues.json no longer holds", () => {
  const fit = path.join(dir, "the-fit");
  const f = run([take("fit-take.wav", { seconds: 8, spans: [[0.5, 3], [4.5, 7]], noise: 0.0004 }), "--cues", "1,12", "--video", numbered("plain.mov", { sound: talk, seconds: 24 }), "--video-sound", "drop", "--out", fit]);
  assert.equal(f.status, 0, f.stderr);
  const mix = path.join(fit, "mix.mp4");
  const r = clean(mix, [...PLAIN, "--max-pause", "1"]);
  assert.equal(r.c.video.cut, true);
  assert.ok(r.c.warnings.some((w) => /^mix\.mp4 is a fit's mix \(the cues\.json next to it says so\), and this clean cut it in time, so the times that fit's cues\.json gives its lines hold for neither clean\.mp4 nor voice\.wav\./.test(w)), r.c.warnings.join("\n"));
  assert.deepEqual(clean(mix, PLAIN).c.warnings, []);
});

test("a stop while the picture is encoded, and an encoder that fails, leave nothing behind", async () => {
  const out = freshOut();
  const child = spawn(process.execPath, [CLI, "clean", film, "--out", out, ...PLAIN, "--max-pause", "1"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  let during = null;
  const code = await new Promise((resolve) => {
    child.stderr.on("data", (x) => {
      log += x;
      if (during || !/Encoding the picture anew/.test(log)) return;
      during = atWork();
      child.kill("SIGTERM");
    });
    child.on("close", (c, signal) => resolve(c === null ? signal : c));
  });
  assert.equal(during && during.length, 1, `${log}${during}`);
  assert.notEqual(code, 0);
  const left = (o) => [...atWork(), ...(fs.existsSync(o) ? [o] : [])];
  assert.deepEqual(left(out), []);
  if (process.platform === "win32") return;
  // An ffmpeg whose encoder gives up once the picture is under way.
  const real = spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const fake = path.join(dir, "ffmpeg-fails");
  fs.writeFileSync(fake, `#!/bin/sh\nfor a in "$@"; do case "$a" in *picture.mp4) echo "Error while encoding" >&2; exit 187;; esac; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const failed = freshOut();
  const r = run(["clean", film, "--out", failed, ...PLAIN, "--max-pause", "1"], { env: { ...process.env, FFMPEG_PATH: fake } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Could not cut the picture of screen\.mov/);
  assert.deepEqual(left(failed), []);
  // One that gives up as the sound goes under the finished picture, which the
  // run made and the person never saw: their own video is named.
  const last = path.join(dir, "ffmpeg-fails-last");
  fs.writeFileSync(last, `#!/bin/sh\nfor a in "$@"; do case "$a" in *clean.mp4) echo "disk: No space left on device" >&2; exit 1;; esac; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const full = freshOut();
  const m = run(["clean", film, "--out", full, ...PLAIN, "--max-pause", "1"], { env: { ...process.env, FFMPEG_PATH: last } });
  assert.equal(m.status, 1, m.stdout + m.stderr);
  assert.match(m.stderr, /Could not put the sound under screen\.mov: .*No space left on device/);
  assert.doesNotMatch(m.stderr, /picture\.mp4/);
  assert.deepEqual(left(full), []);
  // One that gives up as the sound goes under it once more, lower.
  const again = path.join(dir, "ffmpeg-fails-again");
  fs.writeFileSync(again, `#!/bin/sh\nfor a in "$@"; do case "$a" in *.first.mp4) echo "disk: No space left on device" >&2; exit 1;; esac; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const code2 = "const [, mux, ...files] = process.argv; require(mux).mux(...files, { seconds: 2, ceiling: -30 }).then(() => console.log('made'), (err) => console.log(err.message));";
  const second = spawnSync(process.execPath, ["-e", code2, path.join(__dirname, "../skills/voiceoverfit/scripts/lib/mux.js"), film, talk, path.join(dir, "lower.mp4")], { encoding: "utf8", env: { ...process.env, FFMPEG_PATH: again } });
  assert.match(second.stdout, /^Could not put the sound under screen\.mov: .*No space left on device/, second.stderr);
});

test("a video to be cut in more places than one command takes is refused before its picture is touched, with how many and what to do", () => {
  // The length of the cuts' argument as thousands of them would make it.
  const preload = path.join(dir, "many-cuts.js");
  fs.writeFileSync(preload, `const p = require(${JSON.stringify(path.join(path.dirname(CLI), "lib", "picture.js"))}); p.graphLength = () => 200000;`);
  const out = freshOut();
  const r = run(["clean", film, "--out", out, ...PLAIN, "--max-pause", "1"], { env: { ...process.env, NODE_OPTIONS: `--require=${JSON.stringify(preload)}` } });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /screen\.mov would be cut in 5 places, more than ffmpeg takes in one go here: give a longer --max-pause, or cut the video in two halves, each in a run of its own, with --cut\./);
  assert.doesNotMatch(r.stderr, /Encoding the picture/);
  assert.ok(!fs.existsSync(out));
});

test("a still picture over a recording is cut as a take, its picture as long as what stays", () => {
  const cover = path.join(dir, "cover.png");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=1:duration=1", "-frames:v", "1", cover]);
  const pod = path.join(dir, "pod.mp4");
  ffmpeg(["-i", cover, "-i", talk, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", pod]);
  const r = clean(pod, [...PLAIN, "--cut", "6.5-13"]);
  assert.deepEqual([r.c.video.still, r.c.video.cut, r.c.settings.maxPause], [true, false, 1]);
  assert.ok(r.c.cuts.some((c) => c.kind === "asked") && r.c.cuts.some((c) => c.kind === "pause"));
  assert.ok(Math.abs(probe(path.join(r.out, "clean.mp4")).duration - r.c.length.after) < 0.06);
});

test("the longest cuts to look at are those clean made by itself: a stretch asked out is none of them, and with no other cut there is no such line", () => {
  const look = (args) => {
    const out = freshOut();
    const r = run(["clean", film, "--out", out, ...PLAIN, ...args]);
    assert.equal(r.status, 0, r.stderr);
    return { said: r.stdout, md: fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), c: read(path.join(out, "clean.json")) };
  };
  // 4.2 s asked out, longer than any pause, and five cuts beside it.
  const both = look(["--max-pause", "1", "--cut", "3.3-7.5"]);
  assert.deepEqual(both.c.cuts.map((c) => c.kind), ["head", "asked", "pause", "pause", "tail"]);
  assert.match(both.said, /^  Look {4}the longest cuts clean made by itself: 0:19\.5-0:21\.5 of screen\.mov, at [\d:.]+ of clean\.mp4, 0:13\.1-0:14\.1 of screen\.mov, at [\d:.]+ of clean\.mp4 and 0:00-0:00\.6 of screen\.mov, at 0:00 of clean\.mp4; what a silent part shows is gone too, and --keep holds one$/m);
  assert.match(both.md, /^Look at these: what a silent part shows is gone too\. `--keep` holds one\.$/m);
  assert.equal(both.md.split("\n").filter((l) => /^- 0:\d\d/.test(l)).length, 4, both.md);
  assert.doesNotMatch(both.md, /^- 0:03/m);
  const asked = look(["--cut", "-0:10,22.0-"]);
  assert.deepEqual(asked.c.cuts.map((c) => c.kind), ["asked", "asked"]);
  for (const text of [asked.said, asked.md]) assert.doesNotMatch(text, /Look|shows is gone too/);
  assert.match(asked.md, /\| From \| To \| Length \| What \| Joins at \|/);
});

test("a video cut whose picture goes on past two minutes is never held whole in memory, however short its sound", () => {
  const long = numbered("long-screen.mov", { sound: talk, seconds: 130, rate: "24" });
  // The longest sound a run holds between two of its steps, in seconds.
  const note = path.join(dir, "held.txt");
  const watch = path.join(dir, "watch-raw.js");
  fs.writeFileSync(watch, `const { Sink } = require(${JSON.stringify(path.join(path.dirname(CLI), "lib", "raw.js"))}); const close = Sink.prototype.close; let most = 0; Sink.prototype.close = function () { const raw = close.call(this); if (raw.data) most = Math.max(most, raw.frames / 48000); return raw; }; process.on("exit", () => require("node:fs").writeFileSync(${JSON.stringify(note)}, String(most)));`);
  const held = (more) => {
    const r = clean(long, [...PLAIN, ...more], { env: { ...process.env, NODE_OPTIONS: `--require=${JSON.stringify(watch)}` } });
    return { r, most: Number(fs.readFileSync(note, "utf8")) };
  };
  for (const more of [["--max-pause", "1"], ["--max-pause", "1", "--cut", "3.3-7"], ["--max-pause", "1", "--keep", "24.0-"]]) {
    const { r, most } = held(more);
    assert.ok(r.c.video.cut && r.c.length.before === 130, JSON.stringify(r.c.length));
    assert.ok(most < 25, `${more.join(" ")}: ${most} s of sound in memory`);
  }
  const { r } = held(["--max-pause", "1", "--keep", "24.0-"]);
  assert.ok(r.c.length.after > 110, JSON.stringify(r.c.length));
  assert.ok(Math.abs(r.x.length / RATE - framesOf(path.join(r.out, "clean.mp4")).length / 24) < 1 / 24);
  // The words, and the silence under the rest.
  const gone = at(r.c.cuts).filter(([, to]) => to <= 14.6).reduce((t, [from, to]) => t + to - from, 0);
  assert.ok(find(decode(long), r.x, 15, 16.5, 15 - gone).like > 0.999);
  assert.ok(rms(r.x, r.x.length / RATE - 60, r.x.length / RATE - 0.1) <= -120);
});

test("cuts that take the whole of a video's picture are refused with where it ends and what holds it, those --cut names before any work on the sound", () => {
  // A title of 3 s over a talk that starts at 6 s.
  const late = take("late-talk.wav", { seconds: 14, spans: [[6, 9], [10.5, 13]], noise: 0.0004, seed: 9 });
  const intro = numbered("intro.mov", { sound: late, seconds: 3 });
  const ENDS = "intro\\.mov's picture ends at 3 s, and";
  const ALONE = "or clean its sound alone, given as an audio file\\.";
  refuses(intro, [...PLAIN, "--max-pause", "0.6"], new RegExp(`${ENDS} the cuts take all of it, so clean\\.mp4 would have no picture: hold a part of it with --keep, ${ALONE}`));
  const held = clean(intro, [...PLAIN, "--max-pause", "0.6", "--keep", "0-2.0"]);
  assert.deepEqual(framesOf(path.join(held.out, "clean.mp4")).map((f) => f.n), Array.from({ length: 60 }, (_, i) => i));
  // By --cut, alone and with a pause beside it that would go too.
  for (const more of [["--cut", "-0:04"], ["--cut", "0-1.5,1.5-3.2", "--max-pause", "0.6"]]) {
    refuses(intro, [...PLAIN, ...more], new RegExp(`${ENDS} --cut takes all of it, so clean\\.mp4 would have no picture: cut less of it, ${ALONE}`));
    const r = run(["clean", intro, "--out", freshOut(), ...PLAIN, ...more]);
    assert.doesNotMatch(r.stderr, /Taking out|Cleaning|Loudness/);
  }
  // Part of it by --cut, the rest by the pause.
  refuses(intro, [...PLAIN, "--cut", "0-1.5", "--max-pause", "0.6"], new RegExp(`${ENDS} the cuts take all of it, .*with --keep, ${ALONE}`));
});

test("a video whose clock starts again part way is not cut, with the second it does so and the way to one file, whose cut has both parts, and is cleaned as ever where nothing is cut", () => {
  const part = (k) => {
    const file = numbered(`half-${k}.ts`, { sound: take(`half-${k}.wav`, { seconds: 8, spans: [[0.6, 3], [4.6, 7]], noise: 0.0004, seed: k }), seconds: 8, rate: "25", audio: ["-c:a", "aac", "-b:a", "128k"] });
    return fs.readFileSync(file);
  };
  const joined = path.join(dir, "joined.ts");
  fs.writeFileSync(joined, Buffer.concat([part(1), part(2)]));
  const why = /joined\.ts's clock starts again at 0:08, as where two recordings were put end to end, and a cut would lose what comes after it\. Make one file of it first, as ffmpeg -i in\.ts -c copy out\.mp4 does, and clean that\./;
  refuses(joined, [...PLAIN, "--max-pause", "0.4"], why);
  refuses(joined, [...PLAIN, "--cut", "1-2"], why);
  assert.equal(framesOf(path.join(clean(joined, PLAIN).out, "clean.mp4")).length, 400);
  const whole = path.join(dir, "whole.mp4");
  ffmpeg(["-i", joined, "-c", "copy", whole]);
  const r = clean(whole, [...PLAIN, "--max-pause", "0.4"]);
  assert.ok(r.c.length.before > 15.9 && r.c.speech, JSON.stringify(r.c.length));
  // Each half has the numbers 0 to 199, and frames of both stay.
  const n = framesOf(path.join(r.out, "clean.mp4")).map((f) => f.n);
  const again = n.findIndex((k, i) => i && k < n[i - 1]);
  assert.ok(again > 100 && n.length - again > 100, `${n.length} frames, from ${again} on of the second half`);
});
