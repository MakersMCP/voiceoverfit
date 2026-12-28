"use strict";

// clean's --length on takes whose words end softly and on takes --keep holds
// a part of: what goes before the end does, and what is said where it goes.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const synth = require("./synth");
const { dir, decode, rms, pngPixels } = require("./helpers");
const { RATE, PLAIN, clean, at, find } = require("./cuts");
const { analyse } = require("../skills/voiceoverfit/scripts/lib/clean");
const { softEnds } = require("../skills/voiceoverfit/scripts/lib/stretches");
const { pauseCutsTo } = require("../skills/voiceoverfit/scripts/lib/voice-clean");

// Five phrases with 1.2 s between them, each with an f and a t after it, 30 dB
// under the voice, the t over 0.24 s after the phrase.
const softly = path.join(dir, "softly.wav");
const PHRASES = [[0.4, 2.2], [3.4, 5.2], [6.4, 8.2], [9.4, 11.2], [12.4, 14.2]];
const SOFT = PHRASES.map(([, end]) => [end, end + 0.24]);
{
  const voice = synth.voice(15, PHRASES, { seed: 13, esses: 0 });
  const level = 10 ** (rms(voice, 0.5, 2.1) / 20) * 10 ** (-30 / 20);
  const x = synth.addNoise(voice, { level: 0.0002 });
  let s = 77;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [f, t] of SOFT) for (const [from, to] of [[f, f + 0.1], [t - 0.04, t]]) for (let i = Math.round(from * RATE); i < to * RATE; i++) x[i] += rnd() * level * Math.sqrt(3);
  synth.wav(softly, [x]);
  // The same with next to nothing before the first word and after the last.
  synth.wav(path.join(dir, "bare.wav"), [x.slice(Math.round(0.3 * RATE), Math.round(14.3 * RATE))]);
}
const lengthOf = (cuts) => cuts.reduce((t, c) => t + c.to - c.from, 0);
// What is left of the take with every pause at a quarter of a second and its
// two ends as short as --length takes them: [with the soft ends in it, without].
let least = null;
const shortest = async () => {
  if (least) return least;
  const a = await analyse(softly);
  const { pauses, tail } = a.spoken;
  assert.equal(pauses.length, 4, JSON.stringify(pauses));
  const soft = { head: null, pauses: pauses.map((p) => softEnds(a.map.levels, p)), tail: softEnds(a.map.levels, { from: a.duration - tail, to: a.duration }, { right: false }) };
  least = [soft, null].map((s) => a.duration - lengthOf(pauseCutsTo(a.spoken, a.duration, { max: 1, level: 0.25, head: 0.15, tail: 0.25, soft: s })));
  assert.ok(least[0] > least[1] + 0.7, JSON.stringify(least));
  return least;
};
// The cuts that take something of an f or a t.
const intoSoft = (c) => at(c.cuts).filter(([from, to]) => SOFT.some(([f, t]) => from < t && to > f));

test("a --length the pauses meet only without the soft ends of the words beside them loses no word: the soft ends go before the end of the take does, by the pauses alone and with the tempo at its highest", async () => {
  const [, plain] = await shortest();
  for (const [length, more, most] of [[plain + 0.04, ["--max-speed", "1"], 1], [plain / 1.1 + 0.03, [], 1.1]]) {
    const r = clean(softly, [...PLAIN, "--length", length.toFixed(2), ...more]);
    assert.deepEqual(r.c.warnings, []);
    assert.ok(r.c.fit.trimmed <= 0.005 && r.c.fit.padded < 0.05, JSON.stringify(r.c.fit));
    assert.ok(r.c.fit.tempo <= most, JSON.stringify(r.c.fit));
    assert.ok(r.c.fit.pauses >= 0.25 && r.c.fit.pauses < 0.28, JSON.stringify(r.c.fit));
    assert.ok(intoSoft(r.c).length >= 4, JSON.stringify(at(r.c.cuts)));
    // Said so, where it said the soft ends kept the pauses longer.
    assert.equal(r.c.fit.softEnds, "cut");
    assert.match(r.md, /\. Shortened 4 pauses to 0\.2\d s and the soft ends of the words beside them with them, to fit [\d.]+ s, keeping half/);
  }
});

test("the soft ends go before the take has to play more than 3 % faster, so a --length the pauses can give is not met by a faster tempo", async () => {
  const [soft, plain] = await shortest();
  for (const length of [plain + 0.04, soft / 1.04]) {
    assert.ok(length > plain + 0.02 && length < soft / 1.03, `${length} beside ${plain} and ${soft}`);
    const { c } = clean(softly, [...PLAIN, "--length", length.toFixed(2)]);
    assert.deepEqual(c.warnings, []);
    assert.deepEqual([c.fit.tempo, c.fit.softEnds], [1, "cut"], JSON.stringify(c.fit));
    assert.ok(c.fit.trimmed <= 0.005 && c.fit.padded < 0.05, JSON.stringify(c.fit));
  }
});

test("the soft ends stay where --length can be met with them, by shorter pauses alone or by a tempo no one hears", async () => {
  const [soft] = await shortest();
  for (const [length, more] of [[soft + 0.04, ["--max-speed", "1"]], [soft / 1.03 + 0.03, []]]) {
    const r = clean(softly, [...PLAIN, "--length", length.toFixed(2), ...more]);
    assert.deepEqual(r.c.warnings, []);
    assert.ok(r.c.fit.trimmed <= 0.005, JSON.stringify(r.c.fit));
    assert.deepEqual(intoSoft(r.c), [], JSON.stringify(at(r.c.cuts)));
    assert.equal(r.c.fit.softEnds, undefined);
    assert.match(r.md, /\. Shortened 4 pauses to 0\.2\d s, or as near to it as the soft end of a word beside one lets it come, to fit /);
    // Heard to the end of its t.
    if (more.length) assert.ok(find(decode(softly), r.x, 1.9, SOFT[0][1] + 0.02, 1.9 - lengthOf(r.c.cuts.filter((c) => c.to < 1.9))).like > 0.999);
  }
});

test("so where --max-pause asks for less than a quarter of a second and nothing before the first word or after the last can go", async () => {
  const bare = path.join(dir, "bare.wav");
  const a = await analyse(bare);
  const plain = a.duration - lengthOf(pauseCutsTo(a.spoken, a.duration, { max: 0.25 }));
  const free = clean(bare, [...PLAIN, "--max-pause", "0.25"]);
  assert.ok(free.c.length.after > plain + 0.5, `${free.c.length.after} beside ${plain}`);
  const r = clean(bare, [...PLAIN, "--max-pause", "0.25", "--length", (plain + 0.04).toFixed(2), "--max-speed", "1"]);
  assert.deepEqual(r.c.warnings, []);
  assert.ok(r.c.fit.trimmed <= 0.005 && r.c.fit.padded < 0.05, JSON.stringify(r.c.fit));
});

const held = (c) => c.warnings.find((w) => /^It does not fit in/.test(w));

test("where a --length is not met, the warning names the pauses as they were left and what makes it fit: a stretch taken out, less to keep where --keep held some, and a faster tempo where the run may still go up to one", () => {
  const left = "with every pause at a quarter of a second";
  const apart = "with every pause outside of what --keep holds at a quarter of a second";
  const cases = [
    [[], left, " and the tempo up by 10 %", ", or allow more with --max-speed (up to 1.25)"],
    [["--max-speed", "1"], left, "", ""],
    [["--max-speed", "1.25"], left, " and the tempo up by 25 %", ""],
    // All of it kept, one pause, one that is held by the second the end of a
    // stretch shows, the silence after the last word alone, and a stretch in a
    // phrase, which holds none.
    [["--keep", "0-"], apart, " and the tempo up by 10 %", ", hold less with --keep, or allow more with --max-speed (up to 1.25)"],
    [["--keep", "5.0-6.5", "--max-speed", "1"], apart, "", ", or hold less with --keep"],
    [["--keep", "0:04-0:05"], apart, " and the tempo up by 10 %", ", hold less with --keep, or allow more with --max-speed (up to 1.25)"],
    [["--keep", "14.6-"], left, " and the tempo up by 10 %", ", hold less with --keep, or allow more with --max-speed (up to 1.25)"],
    [["--keep", "3.7-4.9"], left, " and the tempo up by 10 %", ", or allow more with --max-speed (up to 1.25)"],
    [["--max-pause", "0.2"], "with every pause at 0.2 s", " and the tempo up by 10 %", ", or allow more with --max-speed (up to 1.25)"],
  ];
  for (const [more, pauses, tempo, ways] of cases) {
    const { c, md } = clean(softly, [...PLAIN, "--length", "6", ...more]);
    const seconds = (c.length.after + c.fit.trimmed).toFixed(2);
    const said = held(c).replace(/it is ([\d.]+) s/, (all, n) => (Math.abs(n - seconds) <= 0.03 ? "it is SECONDS s" : all));
    assert.equal(said, `It does not fit in 6 s: ${pauses}${tempo}, it is SECONDS s. Take a stretch out with --cut${ways}.`, more.join(" "));
    // Where every pause is held none was shortened, and the report says none;
    // where --max-pause has them shorter already --length shortened none.
    const none = more[1] === "0-";
    const own = more[0] === "--max-pause";
    assert.equal(c.fit.pauses, none || own ? null : 0.25, more.join(" "));
    if (own) assert.match(md, /\. Shortened 4 pauses to 0\.2 s and the soft ends of the words beside them with them, to fit 6\.00 s, keeping half /);
    if (none) assert.deepEqual([c.cuts, c.fit.softEnds], [[], undefined]);
    // What holds a pause longer is what --keep holds alone by then.
    if (more[1] === "5.0-6.5") assert.match(md, /\. Shortened 3 pauses to 0\.25 s, or as near to it as a stretch to keep lets it come, and the soft ends of the words beside them with them, to fit 6\.00 s, /);
  }
});

test("the end that --length cuts off is said to hold what --keep names where only the last second of that lies in it", () => {
  // Six seconds end in the third phrase, a moment after 0:08 as recorded.
  for (const [keep, there] of [["0:07-0:08", ", with what lies there of 0:07-0:08 that --keep names"], ["7.0-8.0", ""]]) {
    const { c } = clean(softly, [...PLAIN, "--length", "6", "--max-speed", "1", "--keep", keep]);
    const said = c.warnings.find((w) => /^voice\.wav was cut at 6 s/.test(w));
    assert.equal(said.replace(/last [\d.]+ s/, "last SECONDS s"), `voice.wav was cut at 6 s, so its last SECONDS s are missing${there}.`, keep);
  }
});

test("a cut whose join lies in the end that --length cut off has none: no time in clean.json, no tick in wave.png, and VOICE.md says where it was; the take's own end stays", () => {
  const { c, out, md } = clean(softly, [...PLAIN, "--length", "6", "--max-speed", "1"]);
  assert.ok(c.fit.trimmed > 3, JSON.stringify(c.fit));
  assert.deepEqual(c.cuts.map((x) => x.kind), ["head", "pause", "pause", "pause", "pause", "tail"]);
  const joins = c.cuts.map((x) => x.at);
  assert.ok(joins[1] < joins[2] && joins[2] < 6, JSON.stringify(joins));
  // The third pause and the fourth went with the end, the take's own end
  // is the end of voice.wav.
  assert.deepEqual(joins.slice(3), [null, null, 6]);
  const last = md.split("\n").filter((l) => /^\| [\d.]+ s \| [\d.]+ s \|/.test(l)).map((l) => l.split(" | ").pop());
  assert.equal(last.length, 6, md);
  last.forEach((said, i) => assert.ok(joins[i] === null ? said === "in the end that was cut off |" : Math.abs(parseFloat(said) - joins[i]) < 0.0051, `${said} for ${joins[i]}`));
  const png = pngPixels(path.join(out, "wave.png"));
  const ticks = [];
  for (let x = 32; x < 1568; x++) if (png.at(x, 452).join() === "255,106,61") ticks.push((x - 32) / (1536 / 15));
  assert.ok(ticks.some((t) => Math.abs(t - joins[2]) < 0.02) && ticks.every((t) => t < 6.02), JSON.stringify(ticks));
});
