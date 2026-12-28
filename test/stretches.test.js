"use strict";

// --cut and --keep: how a stretch is written and read, where its edges go,
// what comes out of a take, and what the reports say of it.

const assert = require("node:assert/strict");
const test = require("node:test");
const { dir, run, runParams } = require("./helpers");
const { parse, build, readObject } = require("../skills/voiceoverfit/scripts/voiceoverfit");
const { readStretches } = require("../skills/voiceoverfit/scripts/lib/stretches");

const read = (...given) => readStretches("--cut", given);
const pairs = (r) => r.stretches.map((s) => [s.from, s.to]);
const refused = (given, words, name = "--cut") => assert.throws(() => readStretches(name, Array.isArray(given) ? given : [given]), (err) => {
  for (const w of [words].flat()) assert.match(err.message, w);
  return true;
}, JSON.stringify(given).slice(0, 100));

// The forms section by section: a text, a list, objects.
test("a stretch is written as two times with a dash between them: seconds, m:ss or h:mm:ss, each with a fraction or without, open at one end, several with commas", () => {
  assert.deepEqual(pairs(read("1:05-1:12,2:10-2:13.5")), [[65, 72], [130, 133.5]]);
  assert.deepEqual(pairs(read("65-72")), [[65, 72]]);
  assert.deepEqual(pairs(read("65.25-1:12.5")), [[65.25, 72.5]]);
  assert.deepEqual(pairs(read("1:01:05-1:01:12.125")), [[3665, 3672.125]]);
  assert.deepEqual(pairs(read("1:05-")), [[65, Infinity]]);
  assert.deepEqual(pairs(read("-0:12")), [[0, 12]]);
  assert.deepEqual(pairs(read(" 0:05 - 0:07 , 0:20-0:22 ")), [[5, 7], [20, 22]]);
  // An en dash, an em dash and a minus sign stand for the hyphen, as a text
  // editor and a person's keyboard write them.
  for (const dash of ["\u2013", "\u2014", "\u2212"]) assert.deepEqual(pairs(read(`1:05${dash}1:12,${dash}0:12,2:10${dash}`)), [[0, 12], [65, 72], [130, Infinity]], JSON.stringify(dash));
  // To the thousandth, so the text a report keeps gives the same stretch.
  assert.deepEqual(pairs(read("1.23456-2.99999")), [[1.235, 3]]);
});

test("a stretch in the parameters is a text of the same form or an object with from, to or both, each a number of seconds or a text", () => {
  assert.deepEqual(pairs(read({ from: 65, to: 72.5 })), [[65, 72.5]]);
  assert.deepEqual(pairs(read({ from: "1:05", to: "1:12.5" })), [[65, 72.5]]);
  assert.deepEqual(pairs(read({ from: 130 })), [[130, Infinity]]);
  assert.deepEqual(pairs(read({ to: "0:12" })), [[0, 12]]);
  assert.deepEqual(pairs(read({ from: 0, to: 12 })), [[0, 12]]);
  assert.deepEqual(pairs(read("1:05-1:12,2:10-", { from: 3, to: 4 }, "0:20-0:22")), [[3, 4], [20, 22], [65, 72], [130, Infinity]]);
});

test("stretches of one option that overlap or touch are one", () => {
  assert.deepEqual(pairs(read("10-20,15-30")), [[10, 30]]);
  assert.deepEqual(pairs(read("20-30,10-20")), [[10, 30]]);
  assert.deepEqual(pairs(read("10-40,15-30")), [[10, 40]]);
  assert.deepEqual(pairs(read("10-,15-30")), [[10, Infinity]]);
  assert.deepEqual(pairs(read("10-20,20.001-30")), [[10, 20], [20.001, 30]]);
});

test("a stretch is exact where one of its own two times has a fraction or is written with a point, whatever the ones beside it have", () => {
  const exact = (...given) => read(...given).stretches.map((s) => s.exact);
  assert.deepEqual(exact("65-72,2:10-"), [false, false]);
  assert.deepEqual(exact("65-72,2:10.5-"), [false, true]);
  assert.deepEqual(exact("12-15.3,20-22"), [true, false]);
  assert.deepEqual(exact("65.0-72,2:10-,3:00-"), [true, false]);
  assert.deepEqual(exact({ from: 65, to: 72 }, { from: 130.5 }), [false, true]);
  assert.deepEqual(exact({ from: "65.0", to: 72 }, "80-90"), [true, false]);
  // Two that meet are one, as exact as the more exact of them.
  assert.deepEqual(exact("10-20.5,15-30,40-50"), [true, false]);
  assert.deepEqual(exact("10-20,15.0-18"), [true]);
});

test("the text kept for a report is one --cut takes, and reads back as the same stretches, as exact as they were given", () => {
  const text = (...given) => read(...given).text;
  assert.equal(text("1:05-1:12,2:10-"), "65-72,130-");
  assert.equal(text("-0:12"), "0-12");
  assert.equal(text({ from: "1:05.5", to: 72 }), "65.5-72");
  // Exact as written, though no time has a fraction, or the one that had it
  // is inside another stretch.
  assert.equal(text("65.0-72"), "65.0-72");
  assert.equal(text("10-20.5,15-30"), "10.0-30");
  assert.equal(text("999999999.999-"), "999999999.999-");
  // Each exact one has a point of its own, and none that is rough has any.
  assert.equal(text("65.0-72,2:10-"), "65.0-72,130-");
  assert.equal(text("65-72,2:10.5-"), "65-72,130.5-");
  assert.equal(text("10-20.5,15-30,40-50,1:00-1:10.0"), "10.0-30,40-50,60.0-70");
  assert.equal(text("0-5.0004,8-9"), "0.0-5,8-9");
  for (const given of ["1:05-1:12,2:10-", "-0:12", "65.0-72", "10-20.5,15-30", "0.001-0.002,7-", "1.23456-2.99999", "1:01:05-1:01:12.125", "65.0-72,2:10-", "1-2,3.0-4,5-6.5,7-", "-0:12.0,20-30", "0-5.0004,8-9"]) {
    const r = read(given);
    assert.deepEqual(read(r.text), r, given);
  }
});

test("a piece with no dash, a dash alone, frames, an empty text, an empty list, a time that is none and one from late to early are refused, each showing how a stretch is written", () => {
  const form = /^--cut takes stretches like 1:05-1:12/;
  for (const bad of ["65", "1:05", "-", "\u2013", " - ", "", "   ", ",", "1:05-1:12,", ",1:05-1:12", "1:05-1:12,,2:10-2:13", "1-2-3", "1:05--1:12", "375f-400f", "375f-", "a-b", "1:75-1:80", "1:05:75-", "$(id)-5", "-5-", "1e3-2e3", "0x10-0x20", "Infinity-", "NaN-5", ".5-1", "1;2", "+5-6"]) refused(bad, form);
  // The words that did not read are given, the rest of a long text is not.
  refused("1:05-1:12,2:1x,3:00-3:05", [form, /not 2:1x$/]);
  refused("375f-400f", [form, /not 375f-400f$/]);
  refused(["1:05-1:12", "x".repeat(500)], [form, /not x{60}\.\.\.$/]);
  refused([], /^--cut takes stretches like 1:05-1:12/);
  refused("1:12-1:05", /^--cut takes a stretch from an earlier time to a later one, like 1:05-1:12, not 1:12-1:05$/);
  refused("5-5", /from an earlier time to a later one/);
  refused("1.0001-1.0002", /from an earlier time to a later one/);
  refused({ from: 72, to: 65 }, [/from an earlier time to a later one/, /not \{"from":72,"to":65\}$/]);
  refused("0-0", /from an earlier time to a later one/);
  refused("-0", /from an earlier time to a later one/);
  refused("1:05-1:12,65", form, "--cut");
  assert.throws(() => readStretches("--keep", ["65"]), /^Error: --keep takes stretches like 1:05-1:12|^ArgumentError: --keep takes stretches like 1:05-1:12/);
});

test("where a comma split a decimal, the refusal says a fraction takes a point", () => {
  const point = /not 65; a fraction takes a point, like 65\.5, since a comma begins the next stretch$/;
  refused("65,5-72,5", point);
  refused("65-72,5", /not 5; a fraction takes a point, like 65\.5, since a comma begins the next stretch$/);
  refused("1:05,5-1:12", /not 1:05; a fraction takes a point/);
  // No comma, or a piece that is no number: only the form.
  refused("65", /not 65$/);
  refused("a,5-72", /not a$/);
  refused("5-72,", /not $|not an empty one$/);
});

test("a stretch given as an object is refused by the name of what is wrong in it", () => {
  refused({}, [/^--cut takes a stretch with from, to or both/, /not \{\}$/]);
  refused({ from: 65, to: 72, at: 3 }, [/^--cut takes a stretch with from, to or both/, /"at"/]);
  refused({ start: 65, end: 72 }, /"start"/);
  refused({ from: null, to: 72 }, [/^--cut/, /from/, /null/]);
  refused({ from: 65, to: null }, [/\bto\b/, /null/]);
  for (const bad of [true, false, [], [65], {}, "", "x", "375f", "1:05-1:12", -1, -0.001, 1e10, "9".repeat(400), " "]) {
    refused({ from: bad, to: 72 }, [/^--cut takes for from a number of seconds or a time like 1:05/]);
    refused({ from: 1, to: bad }, [/^--cut takes for to a number of seconds or a time like 1:05/]);
  }
  // An item of a list that is neither a text nor such an object.
  for (const bad of [65, null, true, ["1:05-1:12"], [65, 72]]) refused([bad], [/^--cut takes in its list texts like 1:05-1:12 or objects like \{"from": 65, "to": 72\}, not /]);
  refused(["1:05-1:12", 72], /not 72$/);
  // Names JavaScript gives every object are members like any other.
  refused(JSON.parse('{"__proto__": 1, "from": 2}'), /"__proto__"/);
  refused(JSON.parse('{"constructor": 1, "from": 2}'), /"constructor"/);
});

test("1,000 stretches and 64 KB of text are taken for each option, one more is refused by its count or its size", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `${2 * i}-${2 * i + 1}`);
  assert.equal(read(many(1000).join(",")).stretches.length, 1000);
  assert.equal(read(...many(1000)).stretches.length, 1000);
  assert.equal(read(...many(1000).map((t) => ({ from: Number(t.split("-")[0]), to: Number(t.split("-")[1]) }))).stretches.length, 1000);
  for (const over of [[many(1001).join(",")], many(1001), [many(600).join(","), many(401).join(",")], many(1001).map((t) => ({ from: t.split("-")[0], to: t.split("-")[1] }))]) refused(over, /^--cut holds 1001 stretches, more than the 1000 it takes/);
  const wide = (bytes) => `1-2${" ".repeat(bytes - 3)}`;
  assert.deepEqual(pairs(read(wide(65536))), [[1, 2]]);
  refused(wide(65537), /^--cut is 65 KB of text, more than the 64 KB it takes/);
  refused([wide(40000), wide(40000)], /^--cut is 79 KB of text/);
  refused({ from: wide(70000).slice(3), to: 5 }, /KB of text/);
});

// Through the two ways a run is asked: the command line and the parameters.
const cleaned = (more) => build(readObject({ command: "clean", voice: "talk.wav", ...more }));
const said = (call, words) => assert.throws(call, (err) => {
  for (const w of [words].flat()) assert.match(err.message, w);
  return true;
});

test("each --cut and each --keep on the command line adds to the ones before it, and the parameters take a text or a list", () => {
  const o = parse(["clean", "talk.wav", "--cut", "1:05-1:12", "--keep=20-22", "--cut", "2:10-", "--cut", "-0:12", "--keep", "0:30-0:31"]);
  assert.deepEqual(pairs(o.cut), [[0, 12], [65, 72], [130, Infinity]]);
  assert.deepEqual(pairs(o.keep), [[20, 22], [30, 31]]);
  assert.equal(o.cut.text, "0-12,65-72,130-");
  assert.deepEqual(cleaned({ cut: "1:05-1:12,-0:12,2:10-", keep: ["20-22", { from: 30, to: 31 }] }).cut, o.cut);
  assert.deepEqual(cleaned({ cut: "1:05-1:12,-0:12,2:10-", keep: ["20-22", { from: 30, to: 31 }] }).keep, o.keep);
  // Another option given twice keeps the last one, as it did.
  assert.equal(parse(["clean", "talk.wav", "--max-pause", "1", "--max-pause", "2"]).maxPause, 2);
  assert.equal(cleaned({}).cut, undefined);
  assert.equal(cleaned({}).keep, undefined);
});

test("--cut and --keep are refused in the parameters for a value of another kind, an empty one and an empty list, before any file is looked at", () => {
  for (const name of ["cut", "keep"]) {
    for (const bad of [65, 65.5, true, false, null, {}, { from: 1, to: 2 }]) said(() => cleaned({ [name]: bad }), [new RegExp(`^--${name} takes a text like 1:05-1:12 or a list of stretches, not `)]);
    said(() => cleaned({ [name]: "" }), new RegExp(`^--${name} needs a value$`));
    said(() => cleaned({ [name]: [] }), new RegExp(`^--${name} needs a value$`));
    said(() => cleaned({ [name]: "1-2\0" }), new RegExp(`^--${name} holds a NUL character`));
    said(() => cleaned({ [name]: ["1-2\0"] }), new RegExp(`^--${name} holds a NUL character`));
    said(() => cleaned({ [name]: [{ from: "1\0" }] }), new RegExp(`^--${name} `));
    said(() => cleaned({ [name]: [["1-2"]] }), new RegExp(`^--${name} takes in its list `));
  }
  assert.throws(() => parse(["clean", "talk.wav", "--cut"]), /--cut needs a value/);
  assert.throws(() => parse(["clean", "talk.wav", "--cut="]), /--cut needs a value/);
  assert.throws(() => parse(["clean", "talk.wav", "--cut", "--json"]), /--cut needs a value/);
});

test("a --cut over a moment --keep holds is refused by both, by the times as asked; two that only touch are fine", () => {
  const both = (cut, keep) => cleaned({ cut, keep });
  said(() => both("1:05-1:12", "1:10-1:20"), /^--cut 1:05-1:12 and --keep 1:10-1:20 both hold 1:10 to 1:12: /);
  said(() => both("10-", "1:01:00-1:01:05.5"), /^--cut 0:10- and --keep 1:01:00-1:01:05\.5 both hold 1:01:00 to 1:01:05\.5: /);
  said(() => both("5-6", "0-"), /^--cut 0:05-0:06 and --keep 0:00- both hold 0:05 to 0:06: /);
  said(() => both("5-", "7-"), /both hold 0:07 to the end: /);
  assert.deepEqual(pairs(both("1:05-1:12", "1:12-1:20,1:00-1:05").keep), [[60, 65], [72, 80]]);
  // Joined first: two stretches of --keep around one of --cut that only
  // touch it are fine as well.
  said(() => both("1-2,2-3", "2.5-2.6"), /^--cut 0:01-0:03 and --keep 0:02\.5-0:02\.6/);
});

test("fit and check do not take --cut and --keep, and say so", () => {
  for (const name of ["cut", "keep"]) {
    said(() => build(readObject({ voice: "talk.wav", cues: "0,4", [name]: "1-2" })), new RegExp(`^--${name} is not an option of fitting lines to a video`));
    said(() => build(readObject({ command: "check", voice: "talk.wav", [name]: "1-2" })), new RegExp(`^--${name} is not an option of voiceoverfit check`));
    assert.throws(() => parse(["check", "talk.wav", `--${name}`, "1-2"]), new RegExp(`--${name} is not an option of voiceoverfit check`));
  }
});

test("a wrong --cut ends the run with 2 before any sound is read, on the command line and in the parameters, and its words reach the terminal as one line", () => {
  const typed = run(["clean", "no-talk.wav", "--cut", "65,5-72"]);
  assert.equal(typed.status, 2);
  assert.match(typed.stderr, /^voiceoverfit: --cut takes stretches like 1:05-1:12[^\n]*not 65; a fraction takes a point/);
  const given = runParams({ command: "clean", voice: "no-talk.wav", cut: [{ from: "1\u001b]2;x\u0007\nzq" }], json: true });
  assert.equal(given.status, 2);
  assert.doesNotMatch(given.stderr, /[\u0000-\u0009\u000b-\u001f]/);
  assert.equal(given.stderr.trimEnd().split("\n").length, 1);
  const out = JSON.parse(given.stdout);
  assert.equal(out.ok, false);
  assert.match(out.error, /^--cut takes for from a number of seconds/);
  assert.ok(dir);
});

// Where the edges go, on a reading drawn frame by frame: words at -20 dBFS
// in a room at -70, with what a word trails off into at its own level.
const { softEnds, placeEdges, lessKept } = require("../skills/voiceoverfit/scripts/lib/stretches");
const { spansOf, STEP } = require("../skills/voiceoverfit/scripts/lib/scan");

test("the frames the edges are placed by are the ones a take is read in", () => assert.equal(require("../skills/voiceoverfit/scripts/lib/stretches").STEP, STEP));

function drawn(seconds, spans, { soft = [], room = -70 } = {}) {
  const n = Math.round(seconds / STEP);
  const levels = new Float32Array(n).fill(room);
  const on = new Uint8Array(n);
  const fill = (into, from, to, v) => into.fill(v, Math.round(from / STEP), Math.round(to / STEP));
  for (const [from, to] of spans) {
    fill(levels, from, to, -20);
    fill(on, from, to, 1);
  }
  for (const [from, to, level] of soft) fill(levels, from, to, level);
  return { sp: spansOf(on), levels, duration: seconds };
}
const near = (a, b, text) => assert.ok(a !== null && Math.abs(a - b) < 1e-6, `${text || ""} ${a} is not ${b}`);
const edges = (asked, reading, more = {}) => placeEdges(readStretches("--cut", [asked].flat()), { ...reading, ...more });
const one = (asked, reading, more) => {
  const placed = edges(asked, reading, more);
  assert.equal(placed.length, 1);
  return placed[0];
};
// Pauses between words at the seconds named.
const talk = (...pauses) => {
  const spans = [];
  let at = 0.4;
  for (const [from, to] of pauses) {
    spans.push([at, from]);
    at = to;
  }
  spans.push([at, 39.3]);
  return drawn(40, spans);
};

test("a time that lies in a pause stays where it is, one near a pause goes in as far as it must, 0.15 s from the words", () => {
  const t = talk([10, 12], [19.5, 20.4], [30.2, 31]);
  const a = one("11-20", t);
  near(a.from, 11);
  near(a.to, 20);
  assert.deepEqual(a.edges, {});
  assert.deepEqual(a.asked, { from: 11, to: 20 });
  // 30 as a player shows it: the pause that begins 0.2 s on, and 0.15 s in.
  near(one("11-30", t).to, 30.35);
  // At the edge of the pause itself, still 0.15 s from the word.
  near(one("12-20", t).from, 11.85);
  near(one("10-20", t).from, 10.15);
});

test("rough times look from half a second before to a second after for the pause nearest to a quarter of a second after them, exact ones a tenth of a second around", () => {
  // Pauses at both sides of 20: 0.4 s before and 0.5 s after it.
  const both = talk([10, 12], [19.2, 19.6], [20.5, 21]);
  near(one("11-20", both).to, 20.65);
  // One that ends half a second before a rough time is in reach, and one that
  // begins a second after it; a hair further they are not.
  near(one("11-20", talk([10, 12], [19.1, 19.5])).to, 19.35);
  near(one("11-20", talk([10, 12], [21, 21.5])).to, 21.15);
  assert.deepEqual(one("11-20", talk([10, 12], [19, 19.48])).edges, { to: "no pause" });
  assert.deepEqual(one("11-20", talk([10, 12], [21.02, 21.5])).edges, { to: "no pause" });
  // One time with a fraction and both of its stretch are exact.
  near(one("11.0-20", talk([10, 12], [20.1, 20.6])).to, 20.25);
  assert.deepEqual(one("11.0-20", talk([10, 12], [20.12, 20.6])).edges, { to: "no pause" });
  // The stretch beside it is as it was given.
  const [rough, exact] = edges("11-20,30.5-31", talk([10, 12], [20.3, 20.6], [30, 31.5]));
  near(rough.to, 20.45);
  assert.deepEqual(rough.edges, {});
  near(exact.from, 30.5);
  near(exact.to, 31);
});

test("in a pause under 0.3 s an edge goes to its middle, and a word's soft end counts as word", () => {
  near(one("11-20", talk([10, 12], [20, 20.2])).to, 20.1);
  // An f and a t 30 dB under the voice, to 20.25, and the frame after them
  // whose level over 30 ms holds some of the t: the edge stands 0.15 s after
  // that, not after the vowel.
  const t = drawn(40, [[0.4, 10], [12, 20], [21, 39.3]], { soft: [[20.02, 20.08, -50], [20.18, 20.25, -50]] });
  near(one("11-20", t).to, 20.41);
  near(one("11-20", talk([10, 12], [20, 21])).to, 20.15);
});

test("an edge with no pause in reach stays where it was asked, but for 0.02 s to the quietest moment, and is named", () => {
  const t = talk([10, 12]);
  const a = one("11-20", t);
  assert.deepEqual(a.edges, { to: "no pause" });
  assert.ok(Math.abs(a.to - 20) <= 0.0201, a.to);
  t.levels[2001] = -35;
  near(one("11-20", t).to, 20.015);
  // Further off than 0.02 s, a quieter moment is left alone.
  t.levels[2001] = -20;
  t.levels[2003] = -60;
  assert.ok(Math.abs(one("11-20", t).to - 20) <= 0.0201);
  // A stretch whose two edges find none names both.
  assert.deepEqual(one("15-20", talk([10, 12])).edges, { from: "no pause", to: "no pause" });
});

test("0 is the start and a time within a second of the end, with no word after it, is the end: they do not move, and no silence stays outside of them", () => {
  const t = talk([10, 12], [30, 31]);
  const start = one("0-11", t);
  assert.equal(start.from, 0);
  near(start.to, 11);
  assert.equal(one("-11", t).from, 0);
  assert.deepEqual(one("-11", t).asked, { from: 0, to: 11 });
  // The last word ends at 39.3 of 40 s.
  assert.equal(one("30.5-39.4", t).to, 40);
  assert.equal(one("30-", t).to, 40);
  assert.deepEqual(one("30-", t).asked, { from: 30, to: null });
  // An end past the take's end is the end.
  assert.equal(one("30-70", t).to, 40);
  // A word after the time: an edge like any other.
  assert.deepEqual(one("30.5-39.1", t).edges, { to: "no pause" });
  near(one("31-39", t).to, 39.45);
  // A start near the end is an edge as well, not the end.
  near(edges("0-11,39.6-", t)[1].from, 39.6);
});

test("where no pause lies between two stretches an edge goes no further than half way to the next time asked, and what is said between them stays", () => {
  // Between 20 and 21 a word from 20.4 to 20.6: the first stretch does not go
  // on to the pause after it, nor the second back to the one before it.
  const [a, b] = edges("11-20,21-30", drawn(40, [[0.4, 10], [12, 20.1], [20.4, 20.6], [21.2, 39.3]]));
  near(a.to, 20.25);
  near(b.from, 21);
  // Said too soon after the first for a pause: that one's end stays where it
  // was asked, though it would go on to the pause after the word alone.
  const soon = drawn(40, [[0.4, 10], [12, 20.1], [20.2, 20.7], [21.2, 39.3]]);
  near(one("11-20", soon).to, 20.85);
  const [c, d] = edges("11-20,21-30", soon);
  assert.ok(c.to <= 20.2, String(c.to));
  assert.deepEqual(c.edges, { to: "no pause" });
  near(d.from, 21);
  // A word in the very second the first one ends in is that one's own last:
  // it goes with it, as it does alone.
  const last = drawn(40, [[0.4, 10], [12, 19.9], [20.05, 20.25], [21.2, 39.3]]);
  near(edges("11-20,21-30", last)[0].to, one("11-20", last).to);
  // Two times 0.4 s apart never pass one another.
  const close = edges("11.0-20.0,20.4-30", drawn(40, [[0.4, 10], [12, 20.1], [20.3, 39.3]]));
  near(close[0].to, 20.2);
  near(close[1].from, 20.2);
});

test("a rough end never lands in the pause its own start stands in where that is over before the time asked: it is placed past it", () => {
  // A sentence from 20.57 to 21.98 s, as a player shows it 0:20 to 0:21: the
  // pause before it lies nearer to 0:21 than the one after it.
  const t = talk([10, 12], [20.28, 20.57], [21.98, 22.4]);
  const a = one("20-21", t);
  near(a.from, 20.425);
  near(a.to, 22.13);
  assert.deepEqual(a.edges, {});
  // From the take's start on, over the silence before the first word.
  near(one("0-1", drawn(20, [[0.6, 1.9], [2.4, 19]])).to, 2.05);
  // With no other pause in reach the end stays where it was asked, and is named.
  const b = one("20-21", talk([10, 12], [20.28, 20.57]));
  assert.ok(Math.abs(b.to - 21) <= 0.0201, String(b.to));
  assert.deepEqual(b.edges, { to: "no pause" });
  // A pause that is not over by then holds them both: a silence asked out.
  near(one("20-21", talk([10, 12], [19.7, 21.1])).to, 20.95);
  // And so does one that takes a second or more of the stretch, which a clock
  // never shows before a word: a silence whose end was rounded up.
  const silence = one("20-24", talk([10, 12], [20.2, 23.6]));
  near(silence.from, 20.35);
  near(silence.to, 23.45);
  assert.deepEqual(silence.edges, {});
  // From the start of the take it names all up to its end, the first word too,
  // as far as a pause after that word is there to end in.
  near(one("0-2", drawn(20, [[1.6, 2.95], [3.4, 19]])).to, 3.1);
  // With none in reach it is the silence before the first word that was asked
  // out, a second or more of it, its end rounded up: no word goes.
  for (const [asked, voice] of [["0-6", 5.7], ["-6", 5.7], ["0-2", 1.7], ["0-1:00", 59.6]]) {
    const head = one(asked, drawn(80, [[voice, 79]]));
    near(head.to, voice - 0.15, asked);
    assert.deepEqual(head.edges, {}, asked);
  }
  // Under a second of silence a clock's 0:01 lies past it all the same.
  const word = one("0-1", drawn(20, [[0.6, 19]]));
  assert.ok(Math.abs(word.to - 1) <= 0.0201, String(word.to));
  assert.deepEqual(word.edges, { to: "no pause" });
});

test("stretches named one after the other reach the pause between them, as each does alone", () => {
  // Three sentences as a player shows them, 0:06 to 0:09, 0:10 to 0:16 and
  // 0:17 to 0:20: the first ends at 9.79 s and the second at 16.74.
  const t = drawn(24, [[0.4, 5.82], [6.09, 9.79], [10.66, 16.74], [17.61, 20.1], [20.4, 23.3]]);
  const [a, b, c] = edges("6-9,10-16,17-20", t);
  near(a.to, 9.94);
  near(b.from, 10);
  near(b.to, 16.89);
  near(c.from, 17);
  assert.deepEqual([a, b, c].map((s) => s.edges), [{}, {}, {}]);
  // Where the pause begins a moment before the next time asked, both end in
  // it: the first as far in as it has to, the second not before it.
  const [p, q] = edges("6-9,10-16", drawn(24, [[0.4, 5.82], [6.09, 9.97], [10.66, 16.74], [17.61, 23.3]]));
  near(p.to, 10.12);
  near(q.from, 10.12);
  // By a picture's frames as well.
  const [v, w] = edges("6-9,10-16", t, { rate: [30, 1], frames: true });
  assert.deepEqual([v.b, w.a], [298, 300]);
});

test("only the last stretch takes the end of the take, and one beside a very short one leaves half of that", () => {
  const [a, b] = edges("39.5-39.6,39.7-39.9", talk([10, 12]));
  near(a.to, 39.6);
  near(b.from, 39.7);
  assert.equal(b.to, 40);
  // The first ends in the pause that begins within the second.
  const [c, d] = edges("17-20,20.1-20.3", talk([10, 12], [20.02, 20.6]));
  near(c.to, 20.17);
  near(d.from, 20.17);
  near(d.to, 20.3);
});

test("in any take, with or without words, sound or frames, the edges stand in order and on whole steps, out of what --keep holds, and no further than the pause beside the next one", () => {
  let seed = 41;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a, b) => Math.round((a + rnd() * (b - a)) * 1000) / 1000;
  const hundredth = (t) => Math.round(t * 100) / 100;
  let cut = 0;
  for (let k = 0; k < 3000; k++) {
    const spans = [];
    const words = [];
    const seconds = hundredth(between(3, 30));
    for (let at = hundredth(between(0, 1.5)); at < seconds - 0.2; ) {
      const to = Math.min(seconds, hundredth(at + between(0.05, rnd() < 0.3 ? 0.4 : 4)));
      spans.push([at, to]);
      // Each word runs on to the next, ends early or is not in the file.
      for (let w = at; w < to - 0.05; ) {
        const end = Math.min(to, w + between(0.08, 0.7));
        if (rnd() < 0.8) words.push({ text: `w${words.length}`, start: w, end: rnd() < 0.5 ? end : end + between(0, 1) });
        w = end;
      }
      at = hundredth(to + between(0.03, rnd() < 0.4 ? 0.3 : 2));
    }
    const reading = drawn(seconds, spans);
    const [cuts, kept] = [[], []];
    for (let at = rnd() < 0.2 ? 0 : between(0, seconds / 2), n = 0; at < seconds - 0.05 && n < 6; n++) {
      const rough = rnd() < 0.5;
      const from = rough ? Math.ceil(at) : at;
      const to = rough ? from + 1 + Math.floor(rnd() * 4) : Math.round((from + between(0.01, 3)) * 1000) / 1000;
      if (from >= seconds) break;
      (rnd() < 0.75 ? cuts : kept).push(rough ? `${from}-${to}` : `${from.toFixed(3)}-${to.toFixed(3)}`);
      at = to + (rnd() < 0.3 ? 0 : between(0, rnd() < 0.5 ? 0.4 : 3));
    }
    if (!cuts.length) continue;
    const asked = readStretches("--cut", cuts);
    const keeps = kept.length ? readStretches("--keep", kept).stretches.map((s) => ({ from: s.from, to: Math.min(s.to, seconds), rest: s.exact ? 0 : Math.max(0, Math.min(1, seconds - s.to, ...asked.stretches.filter((c) => c.from >= s.to).map((c) => c.from - s.to))) })) : [];
    const rate = [[48000, 1], [44100, 1], [30, 1], [24000, 1001]][k % 4];
    const got = placeEdges(asked, { ...reading, keeps, words: k % 3 && words.length ? words : null, rate, frames: k % 4 > 1 });
    const what = `${k}: ${cuts.join(",")}, kept ${kept.join(",")}`;
    const step = rate[1] / rate[0];
    assert.equal(got.length, asked.stretches.length, what);
    let last = 0;
    got.forEach((s, i) => {
      if (s.from === null) return assert.equal(s.to, null, what);
      cut++;
      assert.ok(s.from >= last - 1e-9 && s.to > s.from && s.to <= seconds, `${what}: ${JSON.stringify([last, s.from, s.to])}`);
      for (const [t, on] of [[s.from, s.a], [s.to, s.b]]) assert.ok(Number.isInteger(on) && Math.abs(t - Math.min(seconds, on * step)) < 1e-9, `${what}: ${t} on ${on}`);
      for (const h of keeps) assert.ok(Math.min(s.to, h.to + h.rest) - Math.max(s.from, h.from) < 1e-6, `${what}: ${JSON.stringify([s.from, s.to, h])}`);
      const next = asked.stretches[i + 1];
      if (next) {
        const to = Math.min(asked.stretches[i].to, seconds);
        const quiet = [...reading.sp.pauses.filter((p) => p.to - p.from > 0.1499), { from: spans[spans.length - 1][1], to: seconds }];
        const pause = quiet.filter((p) => p.to > to && p.from < next.from + 0.25).pop();
        assert.ok(s.to <= Math.max((to + next.from) / 2, pause ? pause.to : 0) + step + 1e-6, `${what}: ${s.to} towards ${next.from}`);
      }
      last = s.to;
    });
  }
  assert.ok(cut > 5000, `${cut} stretches cut`);
});

test("two stretches with only silence between them can come to touch, and one with nothing left of it is not cut", () => {
  // Both edges go to the middle of a pause of 0.2 s.
  const [a, b] = edges("11.0-20.02,20.18-30.5", talk([10, 12], [20, 20.2], [30, 31]));
  near(a.to, 20.1);
  near(b.from, 20.1);
  // A stretch all of it in a short pause, or whose edges meet.
  const gone = one("20.05-20.15", talk([10, 12], [20, 20.2]));
  assert.equal(gone.from, null);
  assert.equal(gone.to, null);
  assert.deepEqual(gone.asked, { from: 20.05, to: 20.15 });
  assert.deepEqual(gone.near.map((p) => [Math.round(p.from * 100) / 100, Math.round(p.to * 100) / 100]), [[20, 20.2], [10, 12]]);
});

test("a stretch in one pause is cut as it was asked", () => {
  const t = talk([10, 25]);
  const a = one("12-22", t);
  near(a.from, 12);
  near(a.to, 22);
  assert.deepEqual(a.edges, {});
  // Up to the words on both sides: 0.15 s from them.
  const b = one("10-25", t);
  near(b.from, 10.15);
  near(b.to, 24.85);
});

test("an edge never moves into a kept stretch, it stops at its border", () => {
  const t = talk([10, 12], [20.1, 21]);
  const keeps = [{ from: 20.2, to: 30 }];
  near(one("11-20", t, { keeps }).to, 20.2);
  // Where the border is not in the pause, the edge stays at its time.
  const before = [{ from: 20.05, to: 30 }];
  assert.deepEqual(one("11-20", t, { keeps: before }).edges, { to: "no pause" });
  assert.ok(one("11-20", t, { keeps: before }).to <= 20.0201);
  // A border on the time itself.
  near(one("12-20", t, { keeps: [{ from: 5, to: 12 }] }).from, 12);
  // One given by a clock is held for the rest of the second it ends in.
  near(one("12-20", t, { keeps: [{ from: 5, to: 11, rest: 0.9 }] }).from, 11.9);
});

// Words with their own times, as a speech-to-text model gives them.
const timed = (...list) => list.map(([text, start, end]) => ({ text, start, end }));

test("exact times with words go to the file's nearest gap and then to the pause the sound has there", () => {
  const t = drawn(20, [[1, 2], [2.4, 4], [4.6, 6], [6.1, 8], [8.4, 19]]);
  // The second word's times run over the pauses on both sides of it, as
  // models give them; its start and end name the word alone.
  const words = timed(["one", 1, 2.35], ["two", 2.35, 4.55], ["three", 4.55, 6.05], ["four", 6.05, 8.4], ["five", 8.4, 19]);
  const two = one("2.35-4.55", t, { words });
  near(two.from, 2.25, "the pause from 2 to 2.4 s:");
  near(two.to, 4.45);
  assert.deepEqual(two.edges, {});
  // A time half a second inside a word goes to that word's nearer end.
  near(one("4.9-8.4", t, { words }).from, 4.45);
  // Between three and four the sound has no pause: the file's own boundary,
  // named with the words at both sides of it.
  const three = one("4.55-6.05", t, { words });
  near(three.to, 6.05);
  assert.deepEqual(three.edges, { to: "no pause" });
  assert.deepEqual(three.words, { to: ["three", "four"] });
});

test("an exact time that lies in a pause stays in it whatever the words file says, and one beside a pause goes to the nearer of the two, the pause or the file's gap", () => {
  // Each word runs on to the next, here over a pause much longer than itself.
  const t = drawn(13, [[1, 2], [2.4, 2.8], [6, 8], [8.5, 12]]);
  const runOn = timed(["one", 1, 2.4], ["two", 2.4, 6], ["three", 6, 8.5], ["four", 8.5, 12]);
  const three = one("3.0-8.2", t, { words: runOn });
  near(three.from, 3);
  near(three.to, 8.2);
  assert.deepEqual(three.edges, {});
  // A moment before the word is over by the sound, and well inside of it but
  // nearer to its end: after it, not back at its start.
  near(one("1.0-2.75", t, { words: runOn }).to, 2.95);
  near(one("2.65-8.2", t, { words: runOn }).from, 2.95);
  // Each word begins where the one before it ended.
  const early = timed(["one", 1, 2], ["two", 2, 2.8], ["three", 2.8, 8], ["four", 8, 12]);
  near(one("1.0-2.4", t, { words: early }).to, 2.25);
  near(one("2.45-7.9", t, { words: early }).from, 2.25);
  // A pause inside of a word, before a p, is none between two of them.
  const inner = drawn(12, [[1, 4], [4.4, 5], [6, 11]]);
  near(one("2.0-3.6", inner, { words: timed(["one", 1, 3.6], ["pipes", 3.6, 6], ["two", 6, 11]) }).to, 3.6);
});

test("a stretch asked beside others is cut where it is cut alone, with a words file and without", () => {
  // Three runs of fluent speech, the words in them with no pause between.
  const t = drawn(20, [[1, 5], [5.6, 11], [11.8, 19]]);
  const words = timed(["one", 1, 2], ["two", 2, 3], ["three", 3, 5], ["four", 5.6, 7], ["five", 7, 8], ["six", 8, 9.5], ["seven", 9.5, 11], ["eight", 11.8, 13], ["nine", 13, 15], ["ten", 15, 19]);
  for (const more of [{ words }, {}, { words, rate: [30, 1], frames: true }, { rate: [24000, 1001], frames: true }]) {
    const both = edges("1.0-2.0,9.5-13.0", t, more);
    assert.deepEqual(both, [one("1.0-2.0", t, more), one("9.5-13.0", t, more)]);
  }
  const [a, b] = edges("1.0-2.0,9.5-13.0", t, { words });
  near(a.to, 2);
  near(b.from, 9.5);
  assert.deepEqual(b.words, { from: ["six", "seven"], to: ["eight", "nine"] });
});

test("a word the file misses goes or stays as its exact times ask, and a file that misses a whole passage sends no edge away", () => {
  // So, um, the: one breath, and the um from 1.35 to 1.8 s is not in the file.
  const t = drawn(12, [[0.4, 3], [3.4, 11]]);
  const asked = (s, from, to) => assert.ok(Math.abs(s.from - from) <= 0.0201 && Math.abs(s.to - to) <= 0.0201, JSON.stringify([s.from, s.to]));
  const um = one("1.32-1.82", t, { words: timed(["so", 0.4, 1.3], ["the", 1.85, 2.2], ["plan", 2.2, 3], ["is", 3.4, 11]) });
  asked(um, 1.32, 1.82);
  assert.deepEqual(um.edges, { from: "no pause", to: "no pause" });
  assert.deepEqual(um.words, { from: ["so", "the"], to: ["so", "the"] });
  // One end of it by the file: after the word it names, not in the um.
  asked(one("0.4-1.3", t, { words: timed(["so", 0.4, 1.3], ["the", 1.85, 11]) }), 0.25, 1.3);
  // The middle of a gap too short to hold a word.
  asked(one("0.4-1.3", t, { words: timed(["so", 0.4, 1.3], ["the", 1.4, 11]) }), 0.25, 1.35);
  // Nothing in the file from 1.3 to 9 s, or a word that runs on over all of it.
  asked(one("5.0-7.0", t, { words: timed(["so", 0.4, 1.3], ["end", 9, 11]) }), 5, 7);
  const over = one("5.0-7.0", t, { words: timed(["so", 0.4, 9], ["end", 9, 11]) });
  asked(over, 5, 7);
  assert.equal(over.words, undefined);
  asked(one("5-7", t, { words: timed(["so", 0.4, 9], ["end", 9, 11]) }), 5, 7);
});

test("exact times with a words file that misses a word cut to the pause beside the word named, not across the missing one", () => {
  // An um from 6 to 6.5 s that the file does not have.
  const t = drawn(20, [[1, 5], [6, 6.5], [7.5, 19]]);
  const words = timed(["so", 1, 5], ["we", 7.45, 19]);
  near(one("7.45-19.5", t, { words }).from, 7.35);
  near(one("1.0-5.0", t, { words }).to, 5.15);
});

test("rough times take a pause in reach with a words file too, and the file's gap only where none is", () => {
  const t = drawn(20, [[1, 5], [5.7, 10], [10.02, 19]]);
  const words = timed(["so", 1, 5.6], ["we", 5.6, 10.01], ["go", 10.01, 19]);
  near(one("5-10", t, { words }).from, 5.15);
  const b = one("5-10", t, { words });
  near(b.to, 10.01);
  assert.deepEqual(b.words, { to: ["we", "go"] });
  // An end that would land in its own start's pause goes to the nearest gap
  // past that, though the pause lies nearer.
  const own = one("20-21", talk([10, 12], [20.28, 20.57]), { words: timed(["so", 12, 20.57], ["a", 20.57, 20.75], ["leaking", 20.75, 21.8], ["pipe", 21.8, 30]) });
  near(own.to, 20.75);
  assert.deepEqual(own.words, { to: ["a", "leaking"] });
});

test("a soft end is what stands 5 dB over the quietest fifth of its pause, with holes of up to 0.16 s, for up to 0.4 s, and never what is under -70 dBFS", () => {
  const at = (soft, room = -70) => {
    const t = drawn(5, [[0, 1], [3, 5]], { soft, room });
    const q = softEnds(t.levels, { from: 1, to: 3 });
    return [Math.round(q.from * 100) / 100, Math.round(q.to * 100) / 100];
  };
  assert.deepEqual(at([]), [1, 3]);
  assert.deepEqual(at([[1, 1.2, -50]]), [1.21, 3]);
  assert.deepEqual(at([[1.1, 1.2, -50]]), [1.21, 3]);
  assert.deepEqual(at([[2.8, 2.9, -50]]), [1, 2.79]);
  // A hole of more than 0.16 s: what is after it is another sound's.
  assert.deepEqual(at([[1.25, 1.3, -50]]), [1, 3]);
  // No further than 0.4 s.
  assert.deepEqual(at([[1, 1.9, -50]]), [1.4, 3]);
  // 4 dB over the room is the room; under -70 dBFS nothing is heard.
  assert.deepEqual(at([[1, 1.2, -66]]), [1, 3]);
  assert.deepEqual(at([[1, 1.2, -72]], -90), [1, 3]);
  assert.deepEqual(at([[1, 1.2, -65]], -90), [1.21, 3]);
  // The two sides never pass one another.
  const t = drawn(3, [[0, 1], [1.3, 3]], { soft: [[1, 1.3, -40]], room: -70 });
  t.levels.fill(-70, 120, 128);
  const q = softEnds(t.levels, { from: 1, to: 1.3 });
  assert.ok(q.from <= q.to, JSON.stringify(q));
});

test("of the kit's own cuts what --keep holds is given back: a pause keeps what lies in it, an um it touches stays whole", () => {
  const cuts = [{ from: 1, to: 2, kind: "head" }, { from: 5, to: 8, kind: "pause" }, { from: 10, to: 10.4, kind: "filler" }, { from: 12, to: 12.4, kind: "filler" }, { from: 15, to: 16, kind: "tail" }];
  const kept = lessKept(cuts, [{ from: 0, to: 1.5 }, { from: 6, to: 7 }, { from: 10.3, to: 11 }, { from: 12.4, to: 13 }, { from: 15.5, to: Infinity }]);
  assert.deepEqual(kept.map((c) => [c.from, c.to, c.kind]), [[1.5, 2, "head"], [5, 6, "pause"], [7, 8, "pause"], [12, 12.4, "filler"], [15, 15.5, "tail"]]);
  assert.deepEqual(lessKept(cuts, []), cuts);
  // For the rest of a second too, where a clock gave the end.
  const rest = lessKept(cuts, [{ from: 6, to: 7, rest: 0.5 }, { from: 9, to: 9.5, rest: 0.6 }]);
  assert.deepEqual(rest.map((c) => [c.from, c.to, c.kind]), [[1, 2, "head"], [5, 6, "pause"], [7.5, 8, "pause"], [12, 12.4, "filler"], [15, 16, "tail"]]);
});

test("on a picture's frames an edge in a pause goes inward to a whole frame and one in speech to the nearest, a stretch with no whole frame is not cut, and the end is the end", () => {
  const t = talk([10, 12], [20, 21]);
  const rate = [30000, 1001]; // 33.37 ms a frame
  const at = (k) => (k * 1001) / 30000;
  const a = one("11-20", t, { rate, frames: true });
  // 11 s is 329.67 frames in, 20.15 s 603.9.
  assert.deepEqual([a.a, a.b], [330, 603]);
  near(a.from, at(330));
  near(a.to, at(603));
  // A time on a frame stays on it, though a third of a frame a second is no
  // number a computer holds.
  const on = one(`${at(330).toFixed(3)}-${at(600).toFixed(3)}`, talk([10, 25]), { rate, frames: true });
  assert.deepEqual([on.a, on.b], [330, 600]);
  const said = one("11-15", t, { rate, frames: true });
  assert.deepEqual(said.edges, { to: "no pause" });
  // 449.55 frames, but for the 0.02 s to the quietest moment.
  assert.ok(Math.abs(said.b - 449.55) < 1, said.b);
  // Two frames' time holding one whole frame, and one that holds none.
  assert.deepEqual(((x) => [x.a, x.b])(one("11.000-11.060", t, { rate, frames: true })), [330, 331]);
  assert.equal(one("11.012-11.040", t, { rate, frames: true }).from, null);
  // The take ends inside a frame of the grid: its last frame goes too.
  const end = one("30-", t, { rate, frames: true });
  assert.equal(end.to, 40);
  assert.equal(end.b, Math.ceil((40 * 30000) / 1001));
});

test("two edges that meet, or leave under 0.02 s of silence between them, are on one frame", () => {
  const rate = [30, 1];
  const t = talk([10, 12], [20, 20.2], [30, 31]);
  const [a, b] = edges("11.0-20.02,20.18-30.5", t, { rate, frames: true });
  assert.equal(a.b, b.a);
  assert.equal(a.to, b.from);
  // A pause of 0.31 s: 0.15 s from the words leaves 0.01 s.
  const [c, d] = edges("11.0-20.02,20.29-30.5", talk([10, 12], [20, 20.31], [30, 31]), { rate, frames: true });
  assert.equal(c.b, d.a);
  const [e, f] = edges("11.0-20.02,20.29-30.5", talk([10, 12], [20, 20.31], [30, 31]));
  assert.equal(e.to, f.from);
  // A kept stretch between them stays, however short.
  const [g, h] = edges("11.0-20.02,20.29-30.5", talk([10, 12], [20, 20.31], [30, 31]), { keeps: [{ from: 20.15, to: 20.16 }] });
  assert.ok(g.to <= 20.15 + 1e-9 && h.from >= 20.16 - 1e-9, JSON.stringify([g.to, h.from]));
});

test("no frame of a kept stretch goes with an edge beside it", () => {
  const rate = [25, 1];
  const t = talk([10, 12]);
  // Both ends in speech: the nearest frame to 20.03 is 20.04, that to 15.99
  // is 16.
  const a = one("16.03-20.03", t, { rate, frames: true, keeps: [{ from: 20.03, to: 30 }, { from: 12.5, to: 16.03 }] });
  assert.equal(a.b, 500);
  assert.equal(a.a, 401);
});

test("a take's edges stand on whole samples, so what is cut is as long as it says", () => {
  const a = one("11.003-20", talk([10, 12], [20, 21]), { rate: [44100, 1] });
  near(a.from * 44100, Math.round(a.from * 44100));
  near(a.to * 44100, Math.round(a.to * 44100));
  assert.ok(Math.abs(a.from - 11.003) < 1 / 44100);
});

test("the sound's joints of a cut on a picture's frames begin each run at its first frame's sample and keep the runs together as long as their frames", () => {
  const { jointsOf, mapper, unmapper } = require("../skills/voiceoverfit/scripts/lib/edit");
  const rate = [30000, 1001];
  const frames = [];
  for (let k = 7; k < 30000; k += 11) frames.push({ a: k, b: k + 4 });
  const total = Math.round((30000 * 1001 * 44100) / 30000);
  const joints = jointsOf(frames, rate, 44100, total);
  let from = 0;
  let stayed = 0;
  let kept = 0;
  joints.forEach((j, i) => {
    kept += j.a - from;
    stayed += frames[i].a - (i ? frames[i - 1].b : 0);
    assert.equal(kept, Math.round((stayed * 1001 * 44100) / 30000));
    assert.equal(j.b, Math.round((frames[i].b * 1001 * 44100) / 30000));
    from = j.b;
  });
  // One that runs past the end of the sound ends with it.
  assert.deepEqual(jointsOf([{ a: 30, b: 90 }], [30, 1], 48000, 100000), [{ a: 48000, b: 100000 }]);
  // The way back from the cut clock to the take's.
  const cuts = [{ from: 2, to: 3 }, { from: 5, to: 7 }];
  const there = mapper(cuts);
  const back = unmapper(cuts);
  for (const t of [0, 1, 1.99, 3.01, 4, 4.9, 7.1, 20]) near(back(there(t)), t);
  // At a joint: the start of what comes after, or the end of what came before.
  near(back(2), 3);
  near(back(2, { end: true }), 2);
  near(back(4), 7);
  near(back(4, { end: true }), 5);
});
