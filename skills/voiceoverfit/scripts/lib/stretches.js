"use strict";

// The stretches of a take a person names, to cut (--cut) or to keep whole
// (--keep): how they are written and read, and where the edges of a cut go
// in the sound, so none falls inside a word where a pause is near. And how
// far the soft end of a word reaches into the pause beside it, which every
// cut of a pause stays clear of.

const { ArgumentError } = require("./errors");
const { cut, cutJson } = require("./params");
const { parseTime } = require("./cues");

// The seconds one frame of a take's levels covers, scan's STEP: not taken
// from there, as the options are read, which this does too, before anything
// that reads sound is loaded.
const STEP = 0.01;

const MOST = 1000; // stretches for one option
const TEXT_MOST = 65536; // bytes of text for one option
// The latest time a stretch can name, in seconds: past any take, and short
// of the numbers JavaScript writes with an exponent, which no reader of a
// time takes back.
const LATEST = 1e9;
// The dash between two times: the hyphen, the hyphens and dashes a text
// editor puts in its place, and the minus sign.
const DASHES = /[-\u2010-\u2014\u2212]/g;

const FORM = "takes stretches like 1:05-1:12 or 65-72.5, several with a comma between them, 1:05- to the end and -0:12 from the start";
const POINT = "; a fraction takes a point, like 65.5, since a comma begins the next stretch";

// A time to the thousandth of a second, as a report writes it, so the text a
// report keeps gives the same stretch again.
const thousandth = (t) => Math.round(t * 1000) / 1000;

// Seconds from a text such as 65, 65.5, 1:05 or 1:30:00 (see cues'
// parseTime, the one reading of a time), or NaN. Frames (375f) are none
// here: a take has no frame rate.
function timeOf(text) {
  try {
    const t = parseTime("a stretch", text, NaN);
    return t <= LATEST ? thousandth(t) : NaN;
  } catch {
    return NaN;
  }
}

// One end of a stretch given as an object: { t, exact }.
function endOf(name, item, key) {
  const value = item[key];
  const t = typeof value === "number" ? (value >= 0 && value <= LATEST ? thousandth(value) : NaN) : typeof value === "string" ? timeOf(value) : NaN;
  if (Number.isFinite(t)) return { t, exact: typeof value === "number" ? !Number.isInteger(value) : value.includes(".") };
  throw new ArgumentError(`${name} takes for ${key} a number of seconds or a time like 1:05, not ${cutJson(value, 60)}`);
}

// The stretches of --cut or --keep (`name`) from what a run was given: a
// list of texts, each of one stretch or of several with commas, and, from the
// parameters, of objects { from, to } with one of the two or both. Returns
// { stretches: [{ from, to, exact }], text }: in order and apart, those that
// overlap or touch as one, `to` Infinity for one that runs to the end and
// `exact` whether one of its own times was given to a fraction of a second
// (see ROUGH); and the text --cut takes that gives the same again, for the
// reports.
function readStretches(name, given) {
  const bytes = given.reduce((n, item) => n + (typeof item === "string" ? Buffer.byteLength(item) : item !== null && typeof item === "object" ? [item.from, item.to].reduce((m, v) => m + (typeof v === "string" ? Buffer.byteLength(v) : 0), 0) : 0), 0);
  if (bytes > TEXT_MOST) throw new ArgumentError(`${name} is ${Math.ceil(bytes / 1024)} KB of text, more than the ${TEXT_MOST / 1024} KB it takes`);
  const items = given.flatMap((item) => (typeof item === "string" ? item.split(",").map((piece, i, all) => ({ piece, split: all.length > 1 })) : [{ item }]));
  if (!items.length) throw new ArgumentError(`${name} ${FORM}, not an empty list`);
  if (items.length > MOST) throw new ArgumentError(`${name} holds ${items.length} stretches, more than the ${MOST} it takes: give fewer, longer ones`);
  const read = items.map(({ piece, split, item }) => {
    let from = 0;
    let to = Infinity;
    let exact;
    if (piece !== undefined) {
      const ends = piece.split(DASHES).map((s) => s.trim());
      const times = ends.map((s) => (s ? timeOf(s) : null));
      if (ends.length !== 2 || !(ends[0] || ends[1]) || times.some((t) => Number.isNaN(t))) throw new ArgumentError(`${name} ${FORM}, not ${piece.trim() ? cut(piece.trim(), 60) : "an empty one"}${split && /^[\d.:\s]+$/.test(piece) && /\d/.test(piece) ? POINT : ""}`);
      if (times[0] !== null) from = times[0];
      if (times[1] !== null) to = times[1];
      exact = piece.includes(".");
    } else {
      if (item === null || typeof item !== "object" || Array.isArray(item)) throw new ArgumentError(`${name} takes in its list texts like 1:05-1:12 or objects like {"from": 65, "to": 72}, not ${cutJson(item, 60)}`);
      const keys = Object.keys(item);
      const other = keys.find((k) => k !== "from" && k !== "to");
      if (other !== undefined || !keys.length) throw new ArgumentError(`${name} takes a stretch with from, to or both, like {"from": 65, "to": 72}, ${other === undefined ? "not {}" : `and one has ${cutJson(other, 60)}`}`);
      const ends = { from: keys.includes("from") ? endOf(name, item, "from") : null, to: keys.includes("to") ? endOf(name, item, "to") : null };
      if (ends.from) from = ends.from.t;
      if (ends.to) to = ends.to.t;
      exact = Boolean((ends.from && ends.from.exact) || (ends.to && ends.to.exact));
    }
    if (!(from < to)) throw new ArgumentError(`${name} takes a stretch from an earlier time to a later one, like 1:05-1:12, not ${piece !== undefined ? cut(piece.trim(), 60) : cutJson(item, 60)}`);
    return { from, to, exact };
  });
  const stretches = [];
  for (const s of read.sort((x, y) => x.from - y.from)) {
    const last = stretches[stretches.length - 1];
    if (last && s.from <= last.to) {
      last.to = Math.max(last.to, s.to);
      last.exact = last.exact || s.exact;
    } else stretches.push(s);
  }
  return { stretches, text: textOf(stretches) };
}

// The text --cut takes for these stretches: seconds, "65-72,130-", with a
// point on the first time of each that was given exactly and has no fraction
// in either, as "65.0-72,130-".
function textOf(stretches) {
  const one = ({ from, to, exact }) => {
    const text = `${from}-${to === Infinity ? "" : to}`;
    return exact && !text.includes(".") ? text.replace("-", ".0-") : text;
  };
  return stretches.map(one).join(",");
}

// A time as a player's clock shows it, with a fraction where it has one:
// 1:05, 1:05.5, 1:30:00.
function clock(t) {
  const ms = Math.round(t * 1000);
  const two = (n) => String(n).padStart(2, "0");
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  return `${h ? `${h}:${two(m)}` : m}:${two(Math.floor(ms / 1000) % 60)}${ms % 1000 ? `.${String(ms % 1000).padStart(3, "0").replace(/0+$/, "")}` : ""}`;
}
// A stretch on that clock: 1:05-1:12, and 1:05- for one that runs to the end.
const onClock = (s) => `${clock(s.from)}-${s.to === Infinity ? "" : clock(s.to)}`;

// Refuses a run asked to cut a moment it was asked to keep, by the times as
// they were asked. Two stretches that only touch hold no moment together.
function refuseBoth(cuts, keeps) {
  for (const c of cuts.stretches) {
    const k = keeps.stretches.find((x) => Math.min(c.to, x.to) > Math.max(c.from, x.from));
    if (!k) continue;
    const to = Math.min(c.to, k.to);
    throw new ArgumentError(`--cut ${onClock(c)} and --keep ${onClock(k)} both hold ${clock(Math.max(c.from, k.from))} to ${to === Infinity ? "the end" : clock(to)}: end one of them where the other begins`);
  }
}

// A word's soft end: what trails off after the frames read as speech, an f
// or a t some 30 dB under the vowels, up to `reach` into the pause. Its
// frames stand `over` dB over the quietest `share` of the pause by their
// level over 30 ms, that quietest part never counted under `floor` dBFS, and
// no more than `hole` lies between two of them. Counts are 10 ms frames.
const SOFT = { over: 5, share: 0.2, floor: -75, hole: 16, reach: 40 };
// How far past a soft end a cut of the pause begins, and before a soft start
// it ends, in seconds.
const PAST = 0.05;

// The pause from `from` to `to` (seconds) without the soft end of the word
// before it and the soft start of the word after it, each looked for unless
// that side is the take's own start or end (`left`, `right` false). `levels`
// are the take's as recorded, one for each 10 ms (see scan). `skip` marks
// frames that hold neither, an um that is cut out of the pause.
function softEnds(levels, { from, to }, { left = true, right = true, skip = null } = {}) {
  const i0 = Math.max(0, Math.round(from / STEP));
  const i1 = Math.min(levels.length, Math.round(to / STEP));
  const inside = [];
  const level = new Float64Array(Math.max(0, i1 - i0)).fill(-Infinity);
  for (let i = i0; i < i1; i++) {
    if (skip && skip[i]) continue;
    let power = 0;
    let n = 0;
    for (let k = Math.max(i0, i - 1); k <= Math.min(i1 - 1, i + 1); k++) {
      if (skip && skip[k]) continue;
      power += 10 ** (levels[k] / 10);
      n++;
    }
    level[i - i0] = 10 * Math.log10(power / n + 1e-12);
    inside.push(level[i - i0]);
  }
  if (!inside.length) return { from, to };
  inside.sort((x, y) => x - y);
  const line = Math.max(SOFT.floor, inside[Math.floor(inside.length * SOFT.share)]) + SOFT.over;
  // How many frames of the pause, from one of its ends on, the word holds.
  const walk = (at, step, most) => {
    let last = 0;
    for (let k = 0; k < most && k - last < SOFT.hole; k++) if (level[at + step * k] >= line) last = k + 1;
    return last;
  };
  const before = left ? walk(0, 1, Math.min(SOFT.reach, level.length)) : 0;
  const after = right ? walk(level.length - 1, -1, Math.min(SOFT.reach, level.length - before)) : 0;
  return { from: before ? from + before * STEP : from, to: after ? to - after * STEP : to };
}

// How far a time that is not in a pause looks for one (seconds before it and
// after it), and the moment the nearest is taken by. A player's clock drops
// the fraction, so a time without one is up to a second early: both times of
// a stretch are rough where neither has a fraction, and exact where one has.
// With a words file, which knows where a word ends, an exact one looks as far
// as a long word's middle lies from its ends; past that the file misses words.
const ROUGH = { back: 0.5, ahead: 1, aim: 0.25 };
const EXACT = { back: 0.1, ahead: 0.1, aim: 0 };
const WORDED = { back: 0.5, ahead: 0.5 };
const PAUSE = 0.15; // the shortest pause an edge is put in, seconds
const APART = 0.15; // how far from the words at a pause's ends an edge stands
const OFF = 0.2; // how far a words file's gap lies off the pause it stands for, seconds
const NUDGE = 0.02; // how far an edge with no pause goes to a quieter moment
const LEAST = 0.02; // the shortest stretch that is cut
const AT_END = 1; // a time this near the take's end is its end
const HAIR = 1e-6;

// How far past a frame's edge a time may lie and still be on it, in frames: a
// third of a second is no number a computer holds.
const PLAY = 1e-6;

const clamp = (t, lo, hi) => Math.min(hi, Math.max(lo, t));
const apartFrom = (t, { from, to }) => Math.max(from - t, t - to, 0);

// Where in the stretch from `from` to `to`, quiet but for the soft ends of
// the words beside it (`soft`), an edge can stand: 0.15 s from them, in the
// middle of one under 0.3 s, and up to the take's own start and end.
function roomIn({ from, to, soft = { from, to }, start = false, end = false }) {
  const mid = (soft.from + soft.to) / 2;
  let lo = start ? from : soft.from + APART;
  let hi = end ? to : soft.to - APART;
  if (lo > hi) [lo, hi] = start === end ? [mid, mid] : start ? [from, from] : [to, to];
  return { from, to, soft, lo, hi };
}

// The pauses of a take as read (`sp`, see scan's speech), and the silence
// before its first word and after its last.
function quietPlaces(sp, levels, duration) {
  if (!sp.spans.length) return [roomIn({ from: 0, to: duration, start: true, end: true })];
  const first = sp.spans[0].from;
  const last = Math.min(duration, sp.spans[sp.spans.length - 1].to);
  const put = (from, to, side = {}) => roomIn({ from, to, soft: softEnds(levels, { from, to }, { left: !side.start, right: !side.end }), ...side });
  return [...(first > 0 ? [put(0, first, { start: true })] : []), ...sp.pauses.filter((p) => p.to - p.from >= PAUSE - HAIR).map((p) => put(p.from, p.to)), ...(last < duration ? [put(last, duration, { end: true })] : [])];
}

const middle = (w) => (w.start + w.end) / 2;

// The gap between two words nearest to `t` by a words file's own times
// (`words`, in order), before the first and after the last too: { from, to,
// before, after, far }, `far` its distance. Two words whose times meet, or
// overlap, have a gap of no length there. Of a sound that is over at `past`
// only what comes after its next word counts, null where the file has none.
function gapAt(t, words, duration, past = 0) {
  const first = past ? words.findIndex((w) => middle(w) > past) : -1;
  if (past && first < 0) return null;
  let best = null;
  for (let i = first + 1; i <= words.length; i++) {
    const before = words[i - 1] || null;
    const after = words[i] || null;
    let from = before ? before.end : 0;
    let to = after ? after.start : Math.max(duration, from);
    if (from > to) from = to = (from + to) / 2;
    const far = apartFrom(t, { from, to });
    if (!best || far < best.far) best = { from, to, before, after, far };
  }
  return best;
}

// The steps of a grid of `rate` ([n, d] a second: a picture's frames, a
// sound's samples) that a cut takes: { a, b }, the first that goes and the
// first after it that stays. An edge in a pause goes inward, so only steps
// that lie whole within the cut go; one that `near` names, which is in speech
// or beside an um, goes to the nearest. A cut that runs to the end of the
// take, at `end` seconds, takes the last step whole.
function stepsIn({ from, to, near = {} }, [n, d], end) {
  const at = (t) => (t * n) / d;
  const a = near.from ? Math.round(at(from)) : Math.ceil(at(from) - PLAY);
  const b = to >= end - HAIR ? Math.ceil(at(end) - PLAY) : near.to ? Math.round(at(to)) : Math.floor(at(to) + PLAY);
  return { a, b: Math.max(a, b) };
}
// Where such steps lie in the take, in seconds.
const stepsAt = ({ a, b }, [n, d], end) => ({ from: Math.min(end, (a * d) / n), to: Math.min(end, (b * d) / n) });

// Where the edges of the stretches a person asked out (`asked`, see
// readStretches) go in a take: `sp` its reading and `levels` its levels as
// recorded, `duration` its length, `keeps` the stretches --keep holds (see
// heldOf), and `words` the words with a time each, where a words file gave
// them. With `rate` ([n, d]) they stand on whole steps of it, the take's
// samples or, with `frames`, a picture's frames, of which one is enough to
// cut. Returns one for each stretch, in order: `asked` as it was asked (`to`
// null for one that runs to the end), `from` and `to` as it is cut, both null
// where nothing is left of it, with the two pauses nearest to it (`near`), `a`
// and `b`, the steps that go (see stepsIn), `edges` naming each edge that
// found no pause ("no pause"), with the words at both sides of it where a file
// gives them (`words`), and `quiet`, whether each edge stands in a pause.
function placeEdges(asked, { sp, levels, duration, keeps: kept = [], words = null, rate = null, frames = false }) {
  const keeps = heldOf(kept);
  const places = quietPlaces(sp, levels, duration);
  const list = asked.stretches.map((s) => ({ from: s.from, to: Math.min(s.to, duration), open: s.to === Infinity, how: s.exact ? EXACT : ROUGH }));
  const lastWord = sp.spans.length ? sp.spans[sp.spans.length - 1].to : 0;

  // The edge nearest to `t` in one of `among` that it can take: within
  // `bounds`, and still in the pause where those end nearer to a word.
  const into = (t, among, bounds) => {
    for (const p of among) {
      const at = clamp(clamp(t, p.lo, p.hi), bounds.lo, bounds.hi);
      if (at >= p.soft.from - HAIR && at <= p.soft.to + HAIR) return at;
    }
    return null;
  };
  const nearest = (t, among) => among.map((p) => ({ p, far: apartFrom(t, p) })).sort((x, y) => x.far - y.far).map((x) => x.p);
  const quietAt = (t) => places.some((p) => t >= p.from - HAIR && t <= p.to + HAIR);

  // The pauses of the sound a gap of the words file stands for, beside `t`:
  // between the middles of its two words, and no further off than a model's
  // times are, as the lips close within a word too.
  const pausesOf = (gap, t) => {
    const after = gap.before ? middle(gap.before) : -Infinity;
    const before = gap.after ? middle(gap.after) : Infinity;
    const there = clamp(t, gap.from, gap.to);
    return places.filter((p) => (p.from + p.to) / 2 > after && (p.from + p.to) / 2 < before && apartFrom(there, p) <= OFF + HAIR);
  };
  // The edge for the time `t`, `past` a pause that is over by then: in the
  // nearest pause in reach, or where the words file has its nearest gap. An
  // exact time takes the nearer of the two: a model's word can run on over the
  // pause after it, or begin where the one before it ended, so its gap can lie
  // far from the pause the time is in. With no pause there the edge goes to the
  // middle of that gap; one as long as a pause, in which the sound speaks, is a
  // word the file misses, and in it the edge stays at the time asked. From
  // there it goes to the quietest moment beside it.
  const place = (t, how, bounds, past = 0) => {
    const aim = t + how.aim;
    const { back, ahead } = words && how === EXACT ? WORDED : how;
    const inReach = ({ from, to }) => to >= t - back - HAIR && from <= t + ahead + HAIR;
    let gap = words ? gapAt(aim, words, duration, past) : null;
    if (gap && !inReach(gap)) gap = null;
    const near = places.filter((p) => p.from >= past && inReach(p) && !(gap && how === EXACT && apartFrom(t, p) > gap.far + HAIR));
    const paused = into(t, [...nearest(aim, near), ...(gap ? nearest(t, pausesOf(gap, t)) : [])], bounds);
    if (paused !== null) return { at: paused, quiet: true };
    const { from, to } = gap || { from: 0, to: duration };
    const there = clamp(to - from < PAUSE ? (from + to) / 2 : clamp(t, from, to), bounds.lo, bounds.hi);
    let best = there;
    for (let i = Math.floor((there - NUDGE) / STEP), low = Infinity; i <= (there + NUDGE) / STEP && i < levels.length; i++) {
      const mid = (i + 0.5) * STEP;
      if (i < 0 || Math.abs(mid - there) > NUDGE + HAIR || mid < Math.max(from, bounds.lo) || mid > Math.min(to, bounds.hi)) continue;
      if (levels[i] < low || (levels[i] === low && Math.abs(mid - there) < Math.abs(best - there))) [low, best] = [levels[i], mid];
    }
    if (!gap) return { at: best, none: true };
    return quietAt(best) ? { at: best, quiet: true } : { at: best, none: true, words: [gap.before, gap.after].map((w) => (w ? w.text : null)) };
  };
  // What is said between two stretches and stays whole: the runs of speech
  // with at least half of each between the moments their edges aim at. The run
  // an edge stands in is none of them: that edge goes to its own words.
  const between = (x, y) => {
    const [from, to] = [x.to + x.how.aim, y.from + y.how.aim];
    return sp.spans.filter((r) => r.from >= x.to - HAIR && r.to <= y.from + HAIR && Math.min(r.to, to) - Math.max(r.from, from) > (r.to - r.from) / 2);
  };

  const placed = [];
  list.forEach((s, i) => {
    const prev = list[i - 1];
    const next = list[i + 1];
    const last = placed[i - 1];
    const half = (s.from + s.to) / 2;
    // An edge goes no further towards the stretch beside it than the pause
    // between the two, in which both can end, nor past the middle of that one,
    // and where there is none than half way to the time asked there. The later
    // edge never passes the one before it.
    let lo = 0;
    if (prev) lo = places.some((p) => p.from < s.from && p.to > last.to) ? last.to : Math.max(last.to, (prev.to + s.from) / 2);
    let hi = duration;
    if (next) {
      const pause = places.findLast((p) => p.from < next.from + next.how.aim && p.to > s.to);
      hi = pause ? Math.min(pause.to, (next.from + next.to) / 2) : (s.to + next.from) / 2;
    }
    // Nor does it go past the middle of its own, or into a kept stretch.
    const starts = { lo: Math.max(lo, ...keeps.filter((k) => k.to <= s.from + HAIR).map((k) => k.to)), hi: Math.min(half, ...keeps.filter((k) => k.from >= s.from - HAIR).map((k) => k.from)) };
    const ends = { lo: Math.max(half, ...keeps.filter((k) => k.to <= s.to + HAIR).map((k) => k.to)), hi: Math.min(hi, ...keeps.filter((k) => k.from >= s.to - HAIR).map((k) => k.from)) };
    const ahead = prev ? between(prev, s) : [];
    const behind = next ? between(s, next) : [];
    if (ahead.length) starts.lo = Math.max(starts.lo, Math.min(starts.hi, ahead[ahead.length - 1].to));
    if (behind.length) ends.hi = Math.min(ends.hi, Math.max(ends.lo, behind[0].from));
    const from = s.from === 0 ? { at: 0, quiet: true } : place(s.from, s.how, starts);
    const atEnd = s.open || s.to >= duration || (!next && duration - s.to <= AT_END + HAIR && lastWord <= s.to + 0.05 && !keeps.some((k) => k.to > s.to + HAIR));
    let to = atEnd ? { at: duration, quiet: true } : place(s.to, s.how, ends);
    // A player's clock never makes an end too late, so one that fell back into
    // the pause its own start stands in, over before the time asked, goes on
    // past that. But that clock is under a second early: a stretch that holds a
    // second or more of the pause names the silence, with its end rounded up.
    // One that begins with the take may name what is said after it too, so it
    // goes on to a pause in reach, and with none it is the silence.
    if (!atEnd && s.how === ROUGH && from.quiet && to.quiet) {
      const own = places.find((p) => from.at >= p.from - HAIR && from.at <= p.to + HAIR);
      const silence = own && own.to - Math.max(own.from, s.from) >= 1;
      if (own && !(silence && s.from > 0) && own.to < s.to - HAIR && to.at <= own.to + HAIR) {
        const on = place(s.to, s.how, { ...ends, lo: Math.max(ends.lo, own.to) }, own.to);
        if (on.quiet || !silence) to = on;
      }
    }
    const out = { asked: { from: s.from, to: s.open ? null : asked.stretches[i].to }, from: from.at, to: to.at, edges: { ...(from.none ? { from: "no pause" } : {}), ...(to.none ? { to: "no pause" } : {}) }, quiet: { from: Boolean(from.quiet), to: Boolean(to.quiet) } };
    if (from.words || to.words) out.words = { ...(from.words ? { from: from.words } : {}), ...(to.words ? { to: to.words } : {}) };
    placed.push(out);
  });
  // Two edges with next to nothing but silence between them meet in it.
  for (let i = 1; i < placed.length; i++) {
    const [p, q] = [placed[i - 1], placed[i]];
    if (q.from - p.to < LEAST - HAIR && p.quiet.to && q.quiet.from && !keeps.some((k) => k.from < q.from && k.to > p.to)) p.to = q.from = (p.to + q.from) / 2;
  }
  if (!rate) return placed.map((s) => (s.to - s.from >= LEAST - HAIR ? s : gone(s, places)));
  const steps = placed.map((s, i) => {
    const near = { from: !s.quiet.from || (i > 0 && placed[i - 1].to === s.from), to: !s.quiet.to || (i + 1 < placed.length && placed[i + 1].from === s.to) };
    const on = stepsIn({ ...s, near }, rate, duration);
    // The nearest frame can lie in a kept stretch that begins or ends there.
    for (const k of keeps) {
      if (k.to <= s.from + HAIR) on.a = Math.max(on.a, Math.ceil((k.to * rate[0]) / rate[1] - PLAY));
      if (k.from >= s.to - HAIR) on.b = Math.min(on.b, Math.floor((k.from * rate[0]) / rate[1] + PLAY));
    }
    return on;
  });
  return placed.map((s, i) => {
    const on = { ...steps[i], ...stepsAt(steps[i], rate, duration) };
    return on.b > on.a && (frames || on.to - on.from >= LEAST - HAIR) ? { ...s, ...on } : gone(s, places);
  });
}

// A stretch with nothing left of it to cut, and the two pauses nearest to
// the times it was asked by.
function gone(s, places) {
  const mid = (s.asked.from + (s.asked.to === null ? s.asked.from : s.asked.to)) / 2;
  const near = places.map((p) => ({ from: p.from, to: p.to, far: apartFrom(mid, p) })).sort((x, y) => x.far - y.far).slice(0, 2);
  return { asked: s.asked, from: null, to: null, edges: {}, near: near.map(({ from, to }) => ({ from, to })) };
}

// What the stretches of --keep hold (`keeps`): each to where it was asked to
// end, and on for the `rest` of that second where it was given by a clock,
// which drops the fraction. It is told apart from the end that was asked, by
// which every report names the stretch.
const heldOf = (keeps) => keeps.map((k) => ({ from: k.from, to: k.to + (k.rest || 0) }));

// The kit's own cuts without what --keep holds: of a pause, the silence
// before the first word or after the last, only what lies outside of a kept
// stretch goes, and an um that touches one stays whole. A cut that says how
// much it leaves (`left`) leaves as much more.
function lessKept(cuts, keeps) {
  if (!keeps.length) return cuts;
  const all = heldOf(keeps);
  const held = (c) => all.filter((k) => k.from < c.to && k.to > c.from);
  return cuts.flatMap((c) => {
    const by = held(c);
    if (!by.length) return [c];
    if (c.kind === "filler") return [];
    let at = c.from;
    const out = [];
    for (const k of [...by, { from: c.to, to: c.to }]) {
      if (k.from > at) out.push({ ...c, from: at, to: Math.min(k.from, c.to) });
      at = Math.max(at, k.to);
    }
    const pieces = out.filter((x) => x.to > x.from);
    const more = c.to - c.from - pieces.reduce((s, x) => s + x.to - x.from, 0);
    return Number.isFinite(c.left) ? pieces.map((x) => ({ ...x, left: c.left + more })) : pieces;
  });
}

module.exports = { readStretches, refuseBoth, clock, onClock, softEnds, placeEdges, stepsIn, stepsAt, heldOf, lessKept, STEP, PAST, LEAST };
