"use strict";

// voiceoverfit clean: one recording or text-to-speech take, cleaned with
// classic filters, its long pauses cut to a maximum (and its fillers, given
// word times that keep them, and the stretches a person names), fitted to a
// length when asked, and set to a loudness. A video's sound is cleaned and put
// back under its picture; what is asked to go out of a video goes out of both.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, MARK, markTail, markRead, ffmpeg, decode, probe, writeWav, wrote, wholeFrames, frameClock } = require("./ffmpeg");
const { analyse, edgeRead, raisedBetween, levelChange, louderEnds, oneRoomAtEnds, settings, cleanRun, denoised, inLinePause, humUnlooked, humUnheard, UNHEARD, NO_PAUSE, NO_ROOM_READ, ONLY_SILENCE, fitLinesNote, STEPS } = require("./clean");
const { speech, nearRoom, spansOf, fitRoom, louderNear, ownQuiet, STEP, HOP, PAUSE_UNDER_VOICE, NEAR_VOICE } = require("./scan");
const { applyCuts, jointsOf, collect, mapper, unmapper, keptOf, unionOf, tempo, tighten } = require("./edit");
const { normalize } = require("./level");
const { Sink, CHUNK } = require("./raw");
const { readWords, isFiller, fillerOf, isEnglish } = require("./words");
const { mux, copiedNote } = require("./mux");
const { placeEdges, stepsIn, stepsAt, softEnds, heldOf, lessKept, onClock, PAST, LEAST } = require("./stretches");
const { slug, claim, defaultDir, stage, jobOf, earlierRun, NAMES: OUT_NAMES } = require("./out");
const { cleanWave } = require("./draw");
const { wordsOf } = require("./text");
const { cleanMarkdown, edgeNote, streamsLine, tracksNotes, otherTracks, tracksText, gapsNote, pictureEndNote, pictureHeldNote, clippingOf, unreadNote, r1, r2, r3, sec, dbfs, leveled, silentAsRecorded, list, linkNotes, STRETCH } = require("./report");
const { ArgumentError } = require("./errors");
const { releaseAll, GIVEN } = require("./media");
const { toJson } = require("./json");
const { writtenSumOf } = require("./cues");
const { timelineOf, madeOn, changedSince, keptNone, fromFit, laidLinesOf, primeSums, fitAbove, fitOf, madeBy, cleanMade, roomReadOf } = require("./voice-check");
const version = require("./version");

const NAMES = OUT_NAMES.clean;

// How much longer than the take --length can make voice.wav, in seconds,
// all of it silence added at the end (see planClean).
const PAD_MOST = 60;

// How long a voice a fit takes and how long a timeline it lays one on, in
// seconds, as voiceoverfit.js and voice-fit hold them: the refusal of a
// --length past PAD_MOST gives a fit as the way to a longer one only where
// a fit takes the take and lays it on a timeline that much longer.
const FIT_MOST = 30 * 60;

// The refusal of a clean --length more than PAD_MOST longer than the take
// (`take`, seconds), for the file named `name`: its length as the file
// states it for its sound (`stated`), which can be more than it holds, or
// as it decodes. Only the length it decodes to gives the most --length it
// takes: by what a file states, that most was refused once the take was
// read, where the file held less. By what it states, the refusal is held
// to that length, which a file that states less than it holds may be far
// under: "no more than a minute longer than the take" could not be
// followed where the take decodes to more. With `cut`, `take` is what --cut
// leaves of it, which no fit of the file lays on a longer timeline.
function lengthRefusal(name, take, length, { stated = false, cut = false } = {}) {
  const most = Math.floor((take + PAD_MOST) * 100) / 100;
  return `--length ${sec(length)} is more than a minute longer than ${cut ? "what --cut leaves of " : ""}${name} (${sec(take)}${stated ? " as its file states it" : ""}), and clean makes up the difference with silence at the end: give a --length ${stated ? "no more than a minute longer than the length its file states" : `of ${sec(most)} or less`}${!cut && take < FIT_MOST - PAD_MOST ? ", or lay the take on a longer timeline with a fit, whose --length goes to 30 minutes" : ""}.`;
}

// The most seconds a take may run for a clean, as VOICEOVERFIT_MAX_SECONDS
// sets it, else null: a service that runs clean for others bounds a clean by
// how long the take is, not by its bytes, where a take of a few megabytes
// holding hours of digital silence wrote a voice.wav of 4 GB in minutes. A
// value that is no number of seconds over 0, an empty one too, refuses
// every clean, rather than let a misspelt setting lift the bound, or one
// a service fills from a variable that is not set.
function maxSeconds(env = process.env) {
  const raw = env.VOICEOVERFIT_MAX_SECONDS;
  if (raw === undefined) return null;
  const n = /^\s*\d+(\.\d+)?\s*$/.test(raw) ? Number(raw) : NaN;
  if (!(n > 0)) throw new ArgumentError("VOICEOVERFIT_MAX_SECONDS is set, but not to a number of seconds over 0, like 3600.");
  return n;
}

// The refusal of a take longer than VOICEOVERFIT_MAX_SECONDS allows.
const tooLong = (name, take, most, { stated = false } = {}) => `${name} is ${sec(take)} long${stated ? " as its file states it" : ""}, longer than the ${sec(most)} VOICEOVERFIT_MAX_SECONDS allows a clean here: clean a shorter recording, or one part of it at a time.`;

// The take's length held to those bounds: before any sound is read, in the
// dry run too, as the file states it for the sound it reads (`stated`),
// and once the take is read, as it decodes (see cleanVoice), since a header
// can state more than the file holds, or less.
function heldTo(name, take, { length, most, stated = false }) {
  if (!Number.isFinite(take) || take <= 0) return;
  if (most !== null && take > most) throw new ArgumentError(tooLong(name, take, most, { stated }));
  if (length !== undefined && length > take + PAD_MOST) throw new ArgumentError(lengthRefusal(name, take, length, { stated }));
}

// The cleaning steps as the progress line names them.
function stepNames(st) {
  const names = [];
  if (st.highpass) names.push("high-pass");
  if (st.notches.length) names.push("hum notches");
  if (st.denoise) names.push("noise reduction");
  if (st.compress) names.push("compression");
  if (st.deess) names.push("de-essing");
  return names;
}

// Peaks (dBFS) and levels (dB) every 10 ms of a sound, read in chunks.
// How far the cleaned reading of a take's first word or last can reach
// past where the take reads them as recorded, seconds (see asRecordedWords).
const EDGE = 0.15;

// A clean's reading of the cleaned take (`sp`, see speech), where ffmpeg
// 4.4's runs over their own output leave the room swinging (see voice-fit's
// swingsOf): words where the take as recorded (`a.spoken`) reads them and the
// cleaned reading does too, within EDGE seconds, the cleaned reading's own
// within EDGE before the first of them, and after the last as far as it runs
// on through the soft words the runs left standing (see voice-fit's
// heldAsRecorded); the rest is pause, before the first word, between the
// words and after the last, with `asRecorded` set. As it is elsewhere. Read
// on the cleaned take alone, the bursts those runs leave of a pink room 23
// dB under the voice, a third of a second apart, chained one to the next
// from a word into the pause after it, so clean kept 1.75 to 2.7 s of a 3 s
// pause where its report gave a second; read as recorded alone, a crest of
// a room that swings in a long pause is a word, which the cleaned reading
// sets apart.
//
// So too where the cleaned reading misses a pause the take as recorded
// holds, as over a room that steps up part way (see voice-fit's lostPause),
// the cleaned reading keeping its own within EDGE of the first and last word
// as recorded: past them the louder part's room reads as speech.
function asRecordedWords(sp, a, levels, st) {
  const { swingsOf, heldAsRecorded, lostPause } = require("./voice-fit");
  const said = a.spoken && a.spoken.on;
  if (!sp.spans.length || !said) return sp;
  const swings = swingsOf(a, levels, st);
  const lost = lostPause(sp, a, levels);
  if (!swings && !lost) return sp;
  // Over a room that changed level, the louder part's room after the last
  // word stands over what the runs left of the quieter part's: no run on
  // through it (see heldAsRecorded).
  const ends = swings && !lost ? heldAsRecorded(null, a, 0, a.duration, levels) : { from: a.spoken.spans.length ? a.spoken.spans[0].from : NaN, to: a.spoken.spans.length ? a.spoken.spans[a.spoken.spans.length - 1].to : NaN };
  if (!ends || !Number.isFinite(ends.from)) return sp;
  const n = sp.on.length;
  const reach = Math.round(EDGE / STEP);
  // Frames within EDGE of one that a reading takes for a word.
  const near = (word) => {
    const out = new Uint8Array(n);
    for (let i = 0, at = -Infinity; i < n; i++) {
      if (word(i)) at = i;
      if (i - at <= reach) out[i] = 1;
    }
    for (let i = n - 1, at = Infinity; i >= 0; i--) {
      if (word(i)) at = i;
      if (at - i <= reach) out[i] = 1;
    }
    return out;
  };
  const recorded = (i) => i < said.length && Boolean(said[i]);
  const cleaned = (i) => Boolean(sp.on[i]);
  const byHeard = near(cleaned);
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) if (recorded(i)) last = first < 0 ? (first = i) : i;
  if (last < 0) return sp;
  // Before the first word as recorded the cleaned reading keeps what lies
  // within EDGE of it, and after the last what it runs on through; between
  // them a word is one both read.
  const from = Math.max(0, first - reach);
  const to = Math.min(n, Math.round((ends.to + EDGE) / STEP));
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = (recorded(i) && byHeard[i]) || (cleaned(i) && ((i >= from && i < first) || (i > last && i < to))) ? 1 : 0;
  // A gap shorter than a pause is no pause, as the reading has it.
  const gap = Math.round(0.15 / STEP);
  for (let i = 0, start = -1; i <= n; i++) {
    if (i < n && !on[i]) {
      if (start < 0) start = i;
    } else {
      if (start > 0 && i < n && i - start < gap) on.fill(1, start, i);
      start = -1;
    }
  }
  const out = spansOf(on);
  return out.spans.length ? { ...sp, ...out, asRecorded: true } : sp;
}

// A clean's reading (`sp`) with its frames before the first word, or after
// the last, where a room read at two levels (see scan's roomSteps), as
// recorded (`a.spoken.rooms`) or once cleaned (`heard.rooms`), is louder
// there, as a reading with one room has them (see clean's oneRoomAtEnds), or
// null where the room is louder at neither. That room is read so between the
// first word and the last alone: read at two levels, music 13 to 20 dB under
// the voice for 6 s before the first word, or after the last, was taken for
// the louder part of a room and cut as silence, where the kit before it kept
// it, and with only the cut of the silence there taken from the reading with
// one room, as first built, the room between that music and the words was
// in no pause and stayed whole, 2.5 to 4 s of it where that kit cut it to
// --max-pause. The reading is the one a clean made before that room was
// read at two levels: of the cleaned take (`levels`, cleaned with `st`), its
// words where the take as recorded, read with one room, has them where
// ffmpeg 4.4's runs leave the room swinging or the cleaned reading lost a
// pause the take as recorded holds (see asRecordedWords). Read on the
// cleaned take alone, the louder room after the last word of a take whose
// room steps up part way stayed, 1.1 s more than that kit kept.
function oneRoomEnds(a, heard, sp, levels, st) {
  const ends = louderEnds(sp, [a.spoken, heard]);
  if (!ends.head && !ends.tail) return null;
  const held = !a.bed && !a.underWords;
  const spoken = speech(a.map.levels, { absent: a.absent, silent: a.silence, most: PAUSE_UNDER_VOICE, held });
  const plain = speech(levels, { absent: a.absent, silent: a.silence, most: PAUSE_UNDER_VOICE, held, wasNear: nearRoom(a), cleaned: Boolean(st.denoise), brief: a.brief });
  const one = asRecordedWords(plain, { ...a, spoken }, levels, st);
  if (!one.spans.length) return null;
  return oneRoomAtEnds(sp, one, ends);
}

// Where the pauses between a words file's words fall in a take (`on`, its
// reading every 10 ms, and `upto`, its frames of speech before each frame):
// the share of the time of the pauses of GAP seconds or more between one
// word and the next that falls where the take speaks, where that is most of
// it, else null. A take's own words pause where it pauses (3 to 7 % of that
// time on its speech in the table's takes); another take's pause where it
// speaks about as often as it speaks, and in a dense take, mostly speech,
// they cover more than half of its speech as well, which lets them through
// the rule on their words alone (dense-a's words over dense-b, two takes of
// six sentences 0.6 s apart: 86 % of their 3.4 s of pauses on its speech).
// Shorter pauses, between the words of a sentence, can read as speech over
// a loud room, where a word's decay fills them (boy-drone-24's own words:
// 47 % of their pauses of a quarter of a second on its speech). Weighed only
// where those pauses add up to a second and the take itself pauses for half
// as long between its first word and its last: words that run into one
// another, or a take whose voice does not stand out from a loud room, tell
// nothing so.
//
// Every frame the take reads as speech in such a pause counts, a sound with
// quiet around it too: a filler the speech-to-text model left out of the
// words file, as many do, and a breath, so a take's own words are refused
// as another take's where such a sound sits in most of their pauses (um.wav,
// an "um" in each pause and a comma pause inside each sentence: 54 %), and
// where a breath joined to the words fills most of each pause (4 of 27
// shapes, breaths of 0.4 to 0.5 s, 20 to 26 dB under the voice's peak, in
// gaps of 0.55 to 0.65 s), the limits README's Limits state, the refusal
// saying to clean such a take without its words. Counting only the speech
// that runs into a pause from the words on either side, as the eleventh and
// twelfth fix rounds did, took those takes' words, and let another take's
// words through on real voices, whose frames of speech in such a pause it
// counts only in part: real6 took the words of a piece of another narration
// whose pauses fall 64 % on its speech, and clean cut an "um" out of words
// real6 speaks there.
const GAP = 0.5;
function pausesOn(words, on, upto) {
  const n = on.length;
  const sorted = words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end)).sort((x, y) => x.start - y.start);
  const frame = (t) => Math.max(0, Math.min(n, Math.round(t / STEP)));
  let gap = 0;
  let spoken = 0;
  for (let j = 1, end = sorted.length ? sorted[0].end : 0; j < sorted.length; j++) {
    if (sorted[j].start - end >= GAP) {
      const a0 = frame(end);
      const b0 = frame(sorted[j].start);
      gap += b0 - a0;
      spoken += upto[b0] - upto[a0];
    }
    end = Math.max(end, sorted[j].end);
  }
  let first = 0;
  while (first < n && !on[first]) first++;
  let last = n - 1;
  while (last > first && !on[last]) last--;
  const pausing = last > first ? last + 1 - first - (upto[last + 1] - upto[first]) : 0;
  return gap * STEP >= 1 && pausing >= 0.5 * gap && spoken > 0.5 * gap ? spoken / gap : null;
}

// How many of a reading's `n` frames `is` holds for before each of them, and
// before its end, so the frames of a stretch are counted in one step, whatever
// its length.
function countOf(n, is) {
  const upto = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) upto[i + 1] = upto[i] + (is(i) ? 1 : 0);
  return upto;
}

// Whether word times (`words`, { start, end } in seconds) are another
// take's, or another recording's of this one, against a take's reading
// (`on`, every 10 ms): their time falls on its speech hardly more than
// anywhere in it would, half way from that to all of it at the least, while
// they cover under half of its speech (another take's words over take-p20
// fell on its speech 63 % of their time, where 56 % of it is speech, and
// covered 42 % of that speech), or most of the pauses between them fall
// where it speaks (see pausesOn). { by: "words" or "pauses", share }, or
// null where they can be its own. Another take's words that pause where this
// one pauses too, or pause for under a second in all, and cover half or more
// of its speech, as two dense takes' can, pass both. Counted with each word's
// first and last frame and the take's frames of speech summed once, so a
// words file of many long words costs one pass over the words and one over
// the take, where a loop over each word's frames kept clean busy for minutes
// with words that overlap.
function otherTake(words, on) {
  const n = on.length;
  const upto = countOf(n, (i) => on[i]);
  const edges = new Int32Array(n + 1);
  let said = 0;
  let all = 0;
  for (const w of words) {
    const from = Math.floor(w.start / STEP);
    const to = Math.ceil(w.end / STEP);
    all += Math.max(0, to - from);
    const a0 = Math.max(0, from);
    const b0 = Math.min(n, to);
    if (!(b0 > a0)) continue;
    said += upto[b0] - upto[a0];
    edges[a0]++;
    edges[b0]--;
  }
  let speech = 0;
  let covered = 0;
  for (let i = 0, k = 0; i < n; i++) {
    k += edges[i];
    if (!on[i]) continue;
    speech++;
    if (k > 0) covered++;
  }
  const share = n ? speech / n : 0;
  if (all > 0 && speech > 0 && covered < 0.5 * speech && said < (share + 0.3 * (1 - share)) * all) return { by: "words", share: said / all };
  const gaps = pausesOn(words, on, upto);
  return gaps === null ? null : { by: "pauses", share: gaps };
}

async function measureRaw(raw) {
  const peaks = [];
  const levels = [];
  const c = raw.channels;
  let p = 0;
  let e = 0;
  let k = 0;
  for await (const chunk of raw.chunks()) {
    for (let i = 0; i < chunk.length; i += c) {
      let v = 0;
      for (let j = 0; j < c; j++) {
        const a = Math.abs(chunk[i + j]);
        if (a > p) p = a;
        v += chunk[i + j];
      }
      v /= c;
      e += v * v;
      if (++k === HOP) {
        peaks.push(p > 0 ? 20 * Math.log10(p) : -120);
        levels.push(Math.max(-120, 10 * Math.log10(e / HOP + 1e-30)));
        p = e = k = 0;
      }
    }
  }
  if (k) {
    peaks.push(p > 0 ? 20 * Math.log10(p) : -120);
    levels.push(Math.max(-120, 10 * Math.log10(e / k + 1e-30)));
  }
  return { peaks: Float32Array.from(peaks), levels: Float32Array.from(levels) };
}

// The loudest 50 ms of a stretch of the take as recorded (`a`, see
// analyse), from `from` to `to` seconds, as a level above 80 Hz in dBFS;
// null where all of it is digital silence. VOICE.md's Cuts table gives it,
// against the voice and the room, for a cut of the stretch before the first
// word or after the last, which is cut as the room is: music that stands
// only a few dB over the room, as a soft bed does, reads as the room and
// goes with it, and this shows that more than the room was there.
function loudestIn(a, from, to) {
  const levels = a.map.levels;
  const lo = Math.max(0, Math.round(from / STEP));
  const hi = Math.min(levels.length, Math.round(to / STEP));
  let top = -Infinity;
  let sound = false;
  for (let i = lo; i < hi; i++) {
    if (levels[i] > -90) sound = true;
    let p = 0;
    let c = 0;
    for (let k = Math.max(lo, i - 2); k <= Math.min(hi - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    top = Math.max(top, 10 * Math.log10(p / c + 1e-30));
  }
  return sound && Number.isFinite(top) ? top : null;
}

// The cuts that shorten every pause (and the silence at either end) to at
// most `keep` seconds, keeping half of it at each side. Head and tail keep
// their own amounts. `soft` has the pauses, the silence before the first word
// and that after the last without the soft ends of the words beside them (see
// softSides): a cut stays clear of those, and one that they shorten says how
// much of its pause it leaves (`left`).
function pauseCutsTo(sp, duration, { max, level = Infinity, head = 0.3, tail = 0.5, soft = null }) {
  const cuts = [];
  const put = (cut, place, s) => {
    const from = s && s.from > place.from ? Math.max(cut.from, s.from + PAST) : cut.from;
    const to = s && s.to < place.to ? Math.min(cut.to, s.to - PAST) : cut.to;
    if (from === cut.from && to === cut.to) cuts.push(cut);
    else if (to - from >= LEAST) cuts.push({ ...cut, from, to, left: place.to - place.from - (to - from) });
  };
  if (sp.spans.length && sp.head > head + 0.05) put({ from: 0, to: sp.head - head, kind: "head", left: head }, { from: 0, to: sp.head }, soft && soft.head);
  const keepAt = Math.min(max > 0 ? max : Infinity, level);
  sp.pauses.forEach((p, i) => {
    if (p.to - p.from > keepAt + 0.02) put({ from: p.from + keepAt / 2, to: p.to - keepAt / 2, kind: "pause" }, p, soft && soft.pauses[i]);
  });
  if (sp.spans.length && sp.tail > tail + 0.05) put({ from: duration - sp.tail + tail, to: duration, kind: "tail", left: tail }, { from: duration - sp.tail, to: duration }, soft && soft.tail);
  return cuts;
}

// Where the words beside each pause of `sp` trail off into it, and begin
// before it ends (see stretches' softEnds), by `levels`, the take's as
// recorded: { head, pauses, tail, any }, `any` whether one does. `out` are the
// fillers cut out of a pause, which are neither.
function softSides(sp, duration, levels, out = []) {
  if (!sp.spans.length) return null;
  const skip = out.length ? new Uint8Array(levels.length) : null;
  for (const f of out) skip.fill(1, Math.floor(f.from / STEP), Math.ceil(f.to / STEP));
  const of = (place, sides) => softEnds(levels, place, { skip, ...sides });
  const head = of({ from: 0, to: sp.head }, { left: false });
  const pauses = sp.pauses.map((p) => of(p));
  const tail = of({ from: duration - sp.tail, to: duration }, { right: false });
  return { head, pauses, tail, any: head.to < sp.head || tail.from > duration - sp.tail || pauses.some((s, i) => s.from > sp.pauses[i].from || s.to < sp.pauses[i].to) };
}

// The longest of a take's pauses, in seconds, 0 when it has none: taken
// one by one, as a long recording can have more of them than a spread into
// one call takes.
const longestOf = (pauses) => pauses.reduce((m, p) => Math.max(m, p.to - p.from), 0);

// Overlapping cuts become one, and so do two up to 0.03 s apart, unless a
// stretch --keep holds (`keeps`) lies between them.
function merge(cuts, keeps = []) {
  const sorted = cuts.filter((c) => c.to - c.from > 0.001).sort((a, b) => a.from - b.from);
  const out = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.from <= last.to + 0.03 && !keeps.some((k) => k.from < c.from && k.to > last.to)) {
      // Which of its edges lie beside a filler (see stretches' stepsIn).
      if (c.to > last.to && (c.near || last.near)) last.near = { from: Boolean(last.near && last.near.from), to: Boolean(c.near && c.near.to) };
      last.to = Math.max(last.to, c.to);
      if (c.kind !== last.kind) last.kind = last.kind === "filler" || c.kind === "filler" ? "filler" : last.kind;
    } else out.push({ ...c });
  }
  return out;
}

// A filler's edges moved to the quietest 10 ms within 60 ms, so the cut
// falls between sounds.
function snap(levels, t, dir) {
  const i0 = Math.round(t / STEP);
  let best = i0;
  for (let i = i0 - 6; i <= i0 + 6; i++) if (i >= 0 && i < levels.length && levels[i] < (levels[best] ?? Infinity)) best = i;
  return Math.max(0, (best + (dir > 0 ? 1 : 0)) * STEP);
}

// Whether a run asks for cuts by one of the options that cut a video:
// without them nothing is cut out of one.
const asksCuts = (options) => options.maxPause !== undefined || Boolean(options.words) || Boolean(options.cut);
const BY_ITS_VOICE = "clean cuts a video by its voice, so one without speech cannot be cut here";

// Whether a words file gives each word a time of its own, as an SRT or VTT,
// which times its captions, does not.
const ownTimes = (words) => words.words.length > 0 && !words.words.some((w) => w.estimated);

// What clean can tell before any sound is read: the recording, whether it
// is a video, the words file, and the folder. The dry run makes the same.
async function planClean(input, options) {
  const file = path.resolve(input);
  const name = path.basename(file);
  const most = maxSeconds();
  const info = await probe(file, { ...GIVEN, tracks: options.soundTracks, unheard: options.dryRun });
  if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${name}${info.video && !info.video.still && asksCuts(options) ? `: ${BY_ITS_VOICE}` : ""}${otherTracks(info)}`);
  // The track by the sum the report beside it keeps, hashed without holding
  // the main thread, before anything reads it by that report (see
  // voice-check's primeSums).
  await primeSums(file);
  // A still picture over a recording (a podcast's cover) is no timeline to
  // keep in step with: its sound is cleaned as any recording is, and
  // clean.mp4 has that picture over the clean sound.
  const still = Boolean(info.video && info.video.still);
  const isVideo = Boolean(info.video) && !still;
  // A fit's mix with music or the video's own sound under the voice, as its
  // cues.json or its mark says (see voice-check's timelineOf): a clean would
  // take that sound down wherever it is soft, as it takes down a room, and
  // check of what it made then read the music as a room 30 dB under the
  // voice. The voice in it is the fit's voice.wav, which the fit cleaned.
  // So is one changed since that fit wrote it, which still holds that sound.
  const sat = madeOn(file, info);
  // A fit given --no-clean (its cues.json's clean, or the mark's "not
  // cleaned") left its voice.wav as the take was recorded.
  if (sat && sat.by === "fit" && sat.bed) throw new ArgumentError(`${name} is a fit's mix, the voice over ${sat.bed}, which a clean would take down wherever it is soft, as it takes down a room. Its voice is that fit's voice.wav, ${sat.cleaned === false ? "the voice alone as it was recorded, since the fit cleaned nothing (--no-clean): clean voice.wav." : "which the fit cleaned: clean voice.wav, or fit again from a cleaned take."}`);
  // musicfit's fit of the music in a fit's music/, the music alone, as
  // check refuses it (see voice-check's fitAbove): a clean would cut its
  // rests as pauses and call its quiet moments a room.
  if (name === "fitted.wav" && fitAbove(file)) throw new ArgumentError("fitted.wav is musicfit's fit of the music for the fit in the folder above it: the music alone, with no voice in it. Clean that fit's voice.wav, or the take it was made from.");
  if (isVideo && options.length !== undefined) throw new ArgumentError(`${name} is a video, and --length makes a sound alone as long as asked, with a faster tempo or silence that a picture cannot follow. To make the video shorter, --max-pause cuts its long pauses and --cut the stretches you name, out of picture and sound together.`);
  // --length makes up with silence at the end what the take, its pauses
  // shortened and its tempo raised, falls short of, up to a minute more
  // than the take is long (PAD_MOST): a 15 s take given four hours wrote a
  // voice.wav of 4 GB in two minutes, more than a service that runs clean
  // for others keeps free. A fit lays a take on a longer timeline. Held to
  // the length the file states for the sound clean reads,
  // where the file's own length took a longer second stream, or a
  // Matroska Duration of four hours, for the take's; once the take is read,
  // again to the length it decodes to (see cleanVoice), as an MP3's Xing
  // header can state more frames than it holds. So is a take longer than
  // VOICEOVERFIT_MAX_SECONDS, where that is set.
  heldTo(name, info.audio.duration, { length: options.length, most, stated: true });
  // A video that is cut has silence under a picture that goes on after its
  // sound, so its picture counts too, here and once its frames are read.
  if (isVideo && asksCuts(options)) heldTo(name, info.video.end, { most, stated: true });
  const dir = options.out || defaultDir(`voiceoverfit-clean-${cleanName(file)}`, "clean");
  const words = options.words ? readWords(path.resolve(options.words), { fillers: true }) : null;
  const writes = ["voice.wav", ...(words && ownTimes(words) ? ["clean-words.json"] : []), "clean.json", "wave.png", "VOICE.md", ...(info.video ? ["clean.mp4"] : [])];
  const plan = await claim(dir, { kind: "clean", writes, inputs: [file, options.words] });
  // Words that start after the take ends are no word of it: the file is
  // another recording's, or a longer one's, and its fillers would be cut
  // where this take has speech.
  if (words && Number.isFinite(info.duration) && words.words.some((w) => w.start > info.duration + 0.5)) {
    const last = words.words.reduce((m, w) => Math.max(m, w.end), -Infinity);
    throw new ArgumentError(`${path.basename(options.words)} times its words to ${r2(last)} s${words.unit === "ms" ? " (its times read as milliseconds)" : ""} and ${name} is ${r2(info.duration)} s long: give the words file of that take.`);
  }
  // The job: the recording, where it is from the folder. A clean there of
  // another one, or a fit, is replaced, and the summary says whose.
  // With its size and a hash of all of it (`inputSum`, see cues'
  // wholeSumOf): a fit on the mix.mp4 of the fit whose voice.wav this cleans
  // takes what it makes as that fit's own voice only while that voice.wav
  // holds the same (see voice-check's fitOwnVoice).
  // Read a megabyte at a time without holding the main thread, so a stop is
  // heard meanwhile, where a take of up to 8 GiB was read in one go before
  // any work (kit-lessons 3.8).
  const sum = await writtenSumOf(file);
  const job = { input: jobOf([file], dir), ...(sum ? { inputSum: sum } : {}) };
  const replaces = earlierRun(dir, { kind: "clean", job, names: { input: name } });
  // A file given that is a link out of its own folder (see report's linkNotes).
  const links = linkNotes([file, options.words]);
  return { file, name, info, isVideo, still, dir, writes, plan, words, job, replaces, most, links };
}

// What stays in voice.wav of the louder part of a room that changes level,
// its stretches `louder` ([[from, to]] in seconds of the take), where the
// cuts (`cuts`, in the take's time) cut into it or moved it, at the tempo
// it was brought to (`tempo`), up to where voice.wav ends (`end`, seconds of
// voice.wav), what --length cut from its end past that holding none of it:
// { seconds, what stays in all; at, where in voice.wav, the pieces a cut
// joins as one place, up to three; more, where there are others; upTo,
// where those stretches take in a change the reading gives as a range, so
// that what stays is at most that much (see cleanVoice's louderLeft) }, or
// null where they did neither, its times in voice.wav the take's. Past the
// end it gave a place after the end of voice.wav, and check of that track
// said to listen there.
function louderLeftOf(louder, cuts, tempo = 1, { end = Infinity, upTo = false } = {}) {
  const kept = louder.flatMap(([from, to]) => keptOf(from, to, cuts));
  const seconds = kept.reduce((t, [from, to]) => t + to - from, 0);
  const shift = mapper(cuts);
  const placed = [];
  // What lies past the end, in seconds of voice.wav.
  let past = 0;
  for (const [from, to] of kept) {
    const at = [shift(from) / tempo, shift(to) / tempo];
    past += Math.max(0, at[1] - Math.max(at[0], end));
    if (at[0] >= end) continue;
    at[1] = Math.min(at[1], end);
    const prev = placed[placed.length - 1];
    if (prev && at[0] - prev[1] < 0.01) prev[1] = at[1];
    else placed.push(at);
  }
  const all = louder.reduce((t, [from, to]) => t + to - from, 0);
  const moved = kept.some(([from]) => Math.abs(shift(from) / tempo - from) > 0.005);
  if (!placed.length || !(all - seconds > 0.005 || moved || past > 0.005)) return null;
  return { seconds: r2(seconds / tempo - past), at: placed.slice(0, 3).map(([from]) => r2(from)), ...(placed.length > 3 ? { more: true } : {}), ...(upTo ? { upTo: true } : {}) };
}

// Names the kits give every file of one kind: a fit's voice.wav, mix.wav and
// mix.mp4, clean's voice.wav and clean.mp4, easyscreenshotkit's demo.mp4 and
// launch-film's film.mp4.
const WRITTEN = new Set(["voice.wav", "mix.wav", "mix.mp4", "clean.mp4", "demo.mp4", "film.mp4"]);

// The name clean's folder takes without --out, as voiceoverfit-clean-<name>:
// the file's name, and for one of those names, the folder it is in before
// it, without the tool's name, so the cleans of two fits' voice.wav go apart:
// voiceoverfit-clean-demo-acme.com-voice for voiceoverfit-demo-acme.com/voice.wav.
// A file in a fit's music/ is named after the fit's folder, then music:
// voiceoverfit-clean-demo-acme.com-music-mix for its music/mix.wav.
function cleanName(file) {
  const own = slug(file);
  if (!WRITTEN.has(path.basename(String(file)).toLowerCase()) && !fitAbove(String(file))) return own;
  const inMusic = Boolean(fitAbove(String(file)));
  const at = path.dirname(path.resolve(String(file)));
  const folder = wordsOf(path.basename(inMusic ? path.dirname(at) : at))
    .replace(/^(voiceoverfit-clean|voiceoverfit|easyscreenshotkit|launch-film)-(?=.)/i, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60)
    .replace(/[-.]+$/, "");
  const of = inMusic ? `music-${own}` : own;
  return folder ? `${folder}-${of}` : of;
}

// The mark a clean that keeps a fit's track on its timeline writes on what
// it made: the fit's own, kept from the track or made from the fit's
// cues.json, which says where the lines have their words, the cleaning
// steps left out on request, and whether the take had music or another
// sound under the voice or was not cleaned (see markTail), with this
// clean's steps brought into it. A step is left out when the fit left it
// out, or cleaned nothing and this clean was told to skip it, and this
// clean did not run it; and a fit given --no-clean is cleaned once this
// clean ran a step. Its timeline is said as the fit's mark says it, the
// timeline of "its video" or of "its cues", whatever the track's own mark
// named there, so no file of the user's goes into the tag this clean
// writes (see CLEAN_MARK). The steps it says were left out are the kit's
// own step names alone, in the kit's order: the track's mark and the fit's
// cues.json may come from anyone, and words of theirs went into ffmpeg's
// command line and the tag as they were, a line break with them, which
// ffprobe then printed as a line of its own (V16 of the injection audit).
function fitMark(file, info, st, sat) {
  const said = MARK.test(info.comment || "") ? markRead(info.comment) : null;
  const made = madeBy(file, info);
  const fit = fitOf(file, info);
  const cleaned = said ? said.cleaned : Boolean(made);
  const before = said ? said.skipped : made && made.by === "fit" ? made.skipped : [];
  const ran = [...(st.highpass ? ["highpass"] : []), ...(st.notches.length ? ["hum"] : []), ...(st.denoise ? ["denoise"] : []), ...(st.deess ? ["deess"] : []), ...(st.compress ? ["compress"] : [])];
  const skipped = STEPS.filter((k) => (before.includes(k) || (!cleaned && st.skipped.includes(k))) && !ran.includes(k));
  const head = `voiceoverfit fit: the voice alone, on the timeline of ${sat.video === false ? "its cues" : "its video"}`;
  return `${head}${markTail({ lines: fit && fit.lines, skipped, bed: Boolean(fit && fit.bed), cleaned: cleaned || ran.length > 0 })}`;
}

// The mark a clean writes on the sound of a video it cleaned, in voice.wav
// and clean.mp4, and on a clean's track of a video's sound it cleaned again
// keeping its timing: that it is on its video's timeline, naming no file of
// the user's, as kit-lessons 3.16 asks of every tag a kit writes, where it
// named the video, which clean.mp4 then carried wherever it went (v12
// second round, items 2, 7, 12 and 19 of the v12 first rechecks). The
// clean.json beside it names the video.
const CLEAN_MARK = "voiceoverfit clean: the sound of its video, on its timeline";
// The same on the sound of a video cut with its picture: it is on the timeline
// of the clean.mp4 beside it, and no longer on that of the video given.
const CUT_MARK = "voiceoverfit clean: the sound of clean.mp4, cut with its picture";

// A level (dB) at a gain: digital silence stays digital silence, whatever
// the gain, which would have it read as a level in a quiet take.
const atGain = (level, gain) => (level <= -100 ? level : level + gain);

// A path from the folder of the take `file`, in forward slashes, as a
// command run there takes it; null when it is on another drive.
function fromTake(file, to) {
  const rel = path.relative(path.dirname(file), path.resolve(to));
  return path.isAbsolute(rel) ? null : rel.split(path.sep).join("/") || ".";
}

// The longest argument the cuts of a picture may make: a system takes only so
// long a one, Windows some 32,000 characters for the whole command.
const GRAPH_MOST = process.platform === "win32" ? 28000 : 120000;
// How much faster a voice may play before --length takes the soft ends of the
// words beside its pauses: three in a hundred, which no one hears.
const SOFT_TEMPO = 1.03;
// What --cut has to leave of a take, in seconds: of all of it, and of speech.
const LEFT_LEAST = 1;
const SPEECH_LEAST = 0.5;

// The refusal of cuts that take every frame of a video's picture (`grid`, see
// picture's gridOf), past which its sound can run on: `what` takes them, and
// the `way` to hold some of it.
const noPicture = (name, grid, what, way) => new ArgumentError(`${name}'s picture ends at ${r2((grid.frames * grid.rate[1]) / grid.rate[0])} s, and ${what} all of it, so clean.mp4 would have no picture: ${way}, or clean its sound alone, given as an audio file.`);

// What --cut and --keep ask of a take as it was read (`a`, see analyse) that
// ends at `end` seconds: `placed`, each stretch of --cut as it goes (see
// stretches' placeEdges), `cuts`, those that meet as one, and `keeps`, the
// stretches --keep holds. The edges stand on the frames of a video's picture
// (`grid`), else on the take's samples; `words` are the words with a time of
// their own. Refused is a stretch that begins past the end, and a --cut that
// leaves too little to clean: under a second, or under half a second of
// speech, or nothing of a video's picture.
function askedOf(name, a, { cut = null, keep = null, words = null, end, grid = null }) {
  for (const [flag, asked] of [["--cut", cut], ["--keep", keep]]) {
    const past = asked && asked.stretches.find((s) => s.from >= end);
    if (past) throw new ArgumentError(`${flag} ${onClock(past)} begins after the end of ${name}, which is ${r2(end)} s long.`);
  }
  // A player shows a second until it is over: an end given without a fraction
  // is held for the `rest` of its own, up to where a stretch of --cut begins.
  const rest = (s) => (s.exact ? 0 : Math.max(0, Math.min(1, end - s.to, ...(cut ? cut.stretches : []).filter((c) => c.from >= s.to).map((c) => c.from - s.to))));
  const keeps = keep ? keep.stretches.map((s) => ({ from: s.from, to: Math.min(s.to, end), rest: rest(s) })) : [];
  if (!cut) return { placed: [], cuts: [], keeps };
  const sp = a.spoken || a.speech;
  const placed = placeEdges(cut, { sp, levels: a.map.levels, duration: end, keeps, words, rate: grid ? grid.rate : [a.info.audio.sampleRate || RATE, 1], frames: Boolean(grid) });
  const cuts = joinCuts(placed.filter((s) => s.from !== null).map(({ from, to, a: first, b }) => ({ from, to, a: first, b, kind: "asked" })));
  const left = end - lengthOf(cuts);
  if (left < 0.005) throw new ArgumentError(`--cut leaves nothing of ${name}.`);
  if (left < LEFT_LEAST) throw new ArgumentError(`--cut leaves ${r2(left)} s of ${name}, and a clean needs a second of it at the least.`);
  const gone = new Uint8Array(sp.on.length);
  for (const c of cuts) gone.fill(1, Math.round(c.from / STEP), Math.round(c.to / STEP));
  const said = sp.on.reduce((n, on, i) => n + (on && !gone[i] ? STEP : 0), 0);
  if (said < SPEECH_LEAST) throw new ArgumentError(`--cut leaves no voice in ${name}: ${said < STEP / 2 ? "none of its speech stays" : `${r2(said)} s of its speech stay`}, and a clean needs half a second of it at the least.`);
  if (grid && cuts.some((c) => c.a <= 0 && c.b >= grid.frames)) throw noPicture(name, grid, "--cut takes", "cut less of it");
  return { placed, cuts, keeps };
}

// Writes `count` samples of silence, a piece at a time: an hour of two
// channels in one array takes 1.4 GB.
function silence(sink, count) {
  for (let left = count; left > 0; left -= CHUNK) sink.write(new Float32Array(Math.min(CHUNK, left)));
}

// A mono sound with `count` samples of silence after it.
async function withSilence(raw, count, { file = null } = {}) {
  const sink = new Sink({ file });
  for await (const chunk of raw.chunks()) sink.write(chunk);
  silence(sink, count);
  return sink.close();
}

// Every cut of a run on the clock of the take as given: the stretches asked
// out (`asked`) and the kit's own (`own`), made in what those left, where a cut
// across the place one of them was takes it in. On a picture's `grid` by their
// frames. `end` is the take's.
function everyCut(asked, own, { grid = null, end }) {
  const back = unmapper(asked);
  const frame = unmapper(asked.map(({ a, b }) => ({ from: a, to: b })));
  const there = (c) => {
    if (!grid) return { ...c, from: back(c.from, { end: true }), to: back(c.to) };
    const on = { a: frame(c.a, { end: true }), b: frame(c.b) };
    return { ...c, ...on, ...stepsAt(on, grid.rate, end) };
  };
  return joinCuts([...asked, ...own.map((c) => ({ ...there(c), own: c }))]);
}

// The frames of `mask` (one for each 10 ms of a take) that the cuts leave, as
// they lie in what was made of it, up to its `to` frames: past those the take
// itself had (`from`), where a picture goes on after its sound, there is none.
function maskAfter(mask, cuts, { from, to }) {
  const out = new Uint8Array(to);
  let shift = 0;
  let next = 0;
  for (let i = 0; i < to; i++) {
    const t = (i + 0.5) * STEP;
    for (; next < cuts.length && t + shift >= cuts[next].from; next++) shift += cuts[next].to - cuts[next].from;
    const k = Math.floor((t + shift) / STEP);
    out[i] = k >= from || (mask && mask[k]) ? 1 : 0;
  }
  return out;
}

// How long cuts are together, in seconds.
const lengthOf = (cuts) => cuts.reduce((s, c) => s + (c.to - c.from), 0);

// Cuts ({ from, to } in seconds, and `a`, `b` in steps where they stand on
// some) in order, those that touch or overlap as one: of the kind asked where
// one of them is, else a filler where one is.
function joinCuts(cuts) {
  const out = [];
  for (const c of [...cuts].sort((x, y) => x.from - y.from)) {
    const last = out[out.length - 1];
    if (!last || c.from > last.to + 1e-6) {
      out.push({ ...c });
      continue;
    }
    if (c.to > last.to) Object.assign(last, { to: c.to, ...(c.b !== undefined ? { b: c.b } : {}) });
    last.kind = ["asked", "filler"].find((k) => c.kind === k || last.kind === k) || last.kind;
  }
  return out;
}

// What the cuts leave of stretches of a take ({ from, to }), where it lies
// once they are made.
function carried(stretches, cuts) {
  const there = mapper(cuts);
  return stretches.map((s) => ({ ...s, from: there(s.from), to: there(s.to) })).filter((s) => s.to - s.from > 1e-6);
}

// The longest a video's last frame is held under a sound that runs on past it, in seconds.
// More is no recorder's, but an editor's, or a time gone wrong.
const HELD_MOST = 5;

// What stays of a take once the stretches asked out are gone, as a take of its
// own: written into the work folder at the take's own rate and channels, so it
// holds the very samples the take has, and read as the take was (`a`, see
// analyse). The levels, the room, the hum, the clipping, the noise reduction
// and every pause of the clean are then of what stays, and a loud or clipped
// part that was asked out changes nothing in the voice. A video's sound is
// read on its timeline, and where the picture (`grid`) goes on after it, there
// is silence up to `end`; the frames without sound are carried along.
async function withoutAsked(a, { cuts, end, grid = null, fit = null, out }) {
  const { file, info, name } = a;
  const channels = info.audio.channels || 1;
  const rate = info.audio.sampleRate || RATE;
  const whole = end > 120 ? out.tempFile("whole.f32") : null;
  const sink = new Sink({ file: whole, channels });
  await decode(file, { channels, rate, timeline: a.timeline, asIs: channels > 2, onChunk: (x) => sink.write(x) });
  if (grid) silence(sink, (Math.round((grid.frames * grid.rate[1] * rate) / grid.rate[0]) - sink.count / channels) * channels);
  const raw = sink.close();
  const kept = out.tempFile("kept.wav");
  const stays = applyCuts(raw, cuts, { rate, ends: 0.01, at: grid ? jointsOf(cuts, grid.rate, rate, raw.frames) : null });
  await ffmpeg(["-v", "error", "-f", "f32le", "-ar", String(rate), "-ac", String(channels), "-i", "pipe:0", "-c:a", "pcm_f32le", "-rf64", "auto", "-y", kept], { input: stays });
  wrote(kept, "wav");
  if (whole) fs.rmSync(whole, { force: true });
  const duration = end - lengthOf(cuts);
  const silences = a.timeline === false ? null : carried([...a.scan.gaps, ...(end > a.duration + 1e-6 ? [{ from: a.duration, to: end }] : [])], cuts);
  return analyse(kept, {
    as: name,
    silences,
    fit: fit && fit.lines ? { ...fit, lines: carried(fit.lines, cuts) } : fit,
    // What stays is one sound, also of several tracks.
    info: { ...info, start: 0, duration, video: null, audio: { ...info.audio, several: undefined, place: 0, offset: 0, duration } },
  });
}

// The words of a words file (those with a time of their own) that stay once a
// take is cut, at their times in voice.wav. A word is gone where it is a filler
// clean cut out (`fillers`), or where more than half of its speech lies in a
// stretch asked out (`asked`), of its time where the take (`on`, its reading
// every 10 ms) has no speech there; the pauses a word's times run on into, as
// speech-to-text models give them, take no word with them. `cuts` are all of
// the run's, at `tempo`; voice.wav ends at `end` seconds. Null where every
// word is where it was.
function wordsLeft(words, { fillers, asked, cuts, on, tempo, end }) {
  const there = mapper(cuts);
  const n = on.length;
  const gone = new Uint8Array(n);
  for (const c of asked) gone.fill(1, Math.round(c.from / STEP), Math.round(c.to / STEP));
  const [speech, lostSpeech, lostTime] = [(i) => on[i], (i) => on[i] && gone[i], (i) => gone[i]].map((is) => countOf(n, is));
  const cutOut = new Set(fillers.map((f) => f.word));
  let moved = false;
  const left = [];
  for (const w of words) {
    const first = Math.max(0, Math.min(n, Math.floor(w.start / STEP)));
    const last = Math.min(n, Math.max(first + 1, Math.ceil(w.end / STEP)));
    const count = (upto) => upto[Math.max(first, last)] - upto[first];
    const said = count(speech);
    const lost = said ? count(lostSpeech) > said / 2 : count(lostTime) > (last - first) / 2;
    const at = { word: w.text, start: r3(there(w.start) / tempo), end: r3(Math.min(end, there(w.end) / tempo)) };
    if (lost || cutOut.has(w) || at.start >= end) {
      moved = true;
      continue;
    }
    if (Math.abs(at.start - w.start) > 0.0006 || Math.abs(at.end - w.end) > 0.0006) moved = true;
    left.push(at);
  }
  return moved ? left : null;
}

// The words of a words file on the clock of the video they go with, where its
// sound starts `late` seconds after its picture: every way of taking the sound
// out of a file drops that start, so words made from it are early by as much.
// Tried on both clocks, the video's own and its sound's, they are taken on the
// one where more of their time falls on the speech (`on`, the video's reading
// every 10 ms), and a note says which: { words, note }.
function onVideoClock(words, late, on, { file, video }) {
  const upto = countOf(on.length, (i) => on[i]);
  const frame = (t) => Math.max(0, Math.min(on.length, Math.round(t / STEP)));
  const share = (shift) => {
    let said = 0;
    let all = 0;
    for (const w of words.words) {
      said += upto[frame(w.end + shift)] - upto[frame(w.start + shift)];
      all += Math.max(0, w.end - w.start) / STEP;
    }
    return all > 0 ? said / all : 0;
  };
  const [own, sound] = [share(0), share(late)];
  const later = sound > own;
  const percent = (x) => `${Math.round(Math.min(1, x) * 100)} %`;
  const starts = `the ${r2(late)} s its sound starts after its picture`;
  return {
    words: later ? { ...words, words: words.words.map((w) => ({ ...w, start: w.start + late, end: w.end + late })) } : words,
    note: later ? `${file} was read with ${starts} added to its times, as words made from ${video}'s sound alone leave that out: ${percent(sound)} of their time falls on the speech so, and ${percent(own)} without it.` : `${file} was read by ${video}'s own clock: ${percent(own)} of its words' time falls on the speech there, and ${percent(sound)} with ${starts} added.`,
  };
}

// What a clean says of a video beside the notes any take gets: whether it was
// cut (`cut` its picture too, `cuts` all of the run's), what of the file goes
// into clean.mp4 (`tracks`, `streams`), and where the file has no sound: before its
// sound starts (`late` seconds in), before its picture does (`early`), and in
// between (`gaps`). Of a cut video every time is one of what was written, and
// what a cut took is not named.
function videoNotes({ name, cut, cuts, held, asked, late, early, gaps, length, tracks, streams }) {
  const stays = (seconds) => (seconds > 0 ? carried([{ from: 0, to: seconds }], cuts).reduce((t, s) => t + s.to - s.from, 0) : 0);
  const [lateLeft, earlyLeft] = [stays(late), stays(early)];
  return [
    cut
      ? `Picture and sound were cut together, so times taken from ${name} as it was given, like those of a steps.json, a film's timeline, captions or a cues.json, no longer hold for clean.mp4, and voice.wav goes with clean.mp4, not with ${name}.`
      : cuts.length
        ? `All that was cut lies past the end of ${name}'s picture, so ${held ? "that is as it was, and its last frame is held for less" : "voice.wav alone is shorter, and clean.mp4 has the picture as it was"}.`
        : asked
          ? "What was asked for cut nothing from this video: its pauses and its length stay, in step with the picture."
          : "Nothing was cut from this video: its pauses and its length stay, in step with the picture. --max-pause cuts its long pauses, --words its ums and uhs and --cut the stretches you name, out of picture and sound together.",
    ...tracks,
    streams,
    lateLeft < 0.005 ? null : cuts.length ? `${name}'s sound starts ${r2(late)} s after its picture, and ${r2(lateLeft)} s of that are left: voice.wav starts with that much silence, in step with clean.mp4.` : `The sound starts ${r2(late)} s after the picture, so voice.wav starts with ${r2(late)} s of silence and lines up with it.`,
    earlyLeft < 0.005 ? null : cut ? `${name}'s sound starts ${r2(early)} s before its picture, so the first ${r2(earlyLeft)} s of clean.mp4 show the picture's first frame.` : `The sound starts ${r2(early)} s before the picture, so voice.wav does too, and in clean.mp4 the picture starts ${r2(early)} s in, where ${name} has it.`,
    gapsNote(gaps, length, { cut: cuts.length > 0 }),
  ].filter(Boolean);
}

// A clean, whose recording, held since planClean told it, goes as it ends,
// however it ends (see media's tellFile `hold`).
async function cleanVoice(input, options) {
  try {
    return await cleaning(input, options);
  } finally {
    await releaseAll();
  }
}

async function cleaning(input, options) {
  const log = options.log || (() => {});
  const { file, name, info, isVideo, still, plan, words: given, job, most, links } = await planClean(input, options);
  const english = given ? isEnglish(given) : false;
  const skip = options.skip || [];
  // A fit's voice.wav has the silence the fit laid between its lines, which
  // is no room of the take's (see fitOf).
  const fit = fitOf(file, info);
  const whole = await analyse(file, { log, info, fit });
  // A track a voiceoverfit report beside it says changed since that run
  // wrote it, which is read as a take (see voice-check's changedSince).
  const changed = changedSince(file);
  // The take as it decodes, held to the bounds planClean held the length
  // its file states to, before anything is written: an MP3 whose Xing
  // header states more frames than it holds, or a Matroska file whose
  // stream says so, passed them, and a clean of 15 s of sound given 300
  // wrote 286 s of silence.
  heldTo(name, whole.duration, { length: options.length, most });
  if (whole.silent) {
    // What a fit or a clean made over a loud steady sound it left in, its
    // words less than 10 dB over that sound: said so, as no muted file.
    const by = fit ? "the fit" : (madeBy(file, info) || {}).by === "clean" ? "voiceoverfit clean" : null;
    const sounding = whole.scan.samplePeak.some((p) => p > -60);
    const cannot = isVideo && asksCuts(options) ? `; ${BY_ITS_VOICE}` : "";
    if (by && sounding) throw new Error(`${name} holds no voice that stands out: nothing in it rises 10 dB over its own background, as words can sit over a loud steady sound that ${by} left in, and a clean of it cannot tell them from that sound. voiceoverfit check of ${name} says what to do${cannot}`);
    // One whose sound rises over the steady sound under it in places (see
    // analyse's `faint`): a voice that does not stand out, no muted file.
    if (whole.faint) throw new Error(`${name} holds no voice that stands out: nothing in it rises 10 dB over the steady sound under it, as words can sit that near a loud fan or noise, and a clean of it cannot tell them from that sound. A quieter room, or a speech model made for it, gives words that stand out${cannot}${otherTracks(info)}`);
    throw new Error(`${name} holds no voice: it is silent, or nothing in it rises above its own background${cannot}${otherTracks(info)}`);
  }
  // A video's words on its own clock, where its sound starts after its picture
  // (see onVideoClock).
  const read = whole.spoken || whole.speech;
  const clocked = isVideo && given && given.words.length && info.audio.offset >= 0.02 - 1e-6 ? onVideoClock(given, info.audio.offset, read.on, { file: path.basename(options.words), video: name }) : { words: given, note: null };
  const words = clocked.words;
  // Word times of another take, or of another recording of this one, put
  // its fillers where this take speaks other words, and are refused (see
  // otherTake).
  if (words && words.words.length) {
    const other = otherTake(words.words, read.on);
    const named = path.basename(options.words);
    if (other && other.by === "words") throw new ArgumentError(`${named} puts its words where ${name} does not speak them: ${Math.round(other.share * 100)} % of their time falls on its speech, hardly more than anywhere in it would, so its fillers would be cut from other words. Give the words file of that take.`);
    // A take's own words read so too where a filler the words file leaves
    // out, or a breath, sits in most of those pauses (see pausesOn).
    if (other) throw new ArgumentError(`${named} puts its words where ${name} does not speak them: ${Math.round(other.share * 100)} % of the pauses between its words fall where ${name} speaks, as another take's would, so its fillers would be cut from other words. A take's own words read so too where a filler they leave out, or a breath, sits in most of those pauses. Give the words file of that take, or clean ${name} without --words, which cuts no filler.`);
  }
  // Where a video's picture ends, which can be after its sound does, and the
  // grid its frames lie on, read only where something is cut.
  const pictureEnd = isVideo ? info.video.end || info.duration : null;
  const pictures = () => require("./picture");
  let grid = null;
  let end = isVideo ? Math.max(whole.duration, pictureEnd) : whole.duration;
  const readGrid = async () => {
    grid = await pictures().gridOf(file, info, whole.duration);
    end = Math.max(whole.duration, (grid.frames * grid.rate[1]) / grid.rate[0]);
    heldTo(name, end, { most });
  };
  if (isVideo && options.cut) await readGrid();
  // The stretches asked out are placed on the take as given, and refused where
  // they leave too little, before anything is written.
  const asked = askedOf(name, whole, { cut: options.cut, keep: options.keep, words: words && ownTimes(words) ? words.words : null, end, grid });
  if (options.length !== undefined && options.length > end - lengthOf(asked.cuts) + PAD_MOST) throw new ArgumentError(lengthRefusal(name, end - lengthOf(asked.cuts), options.length, { cut: true }));
  const out = stage(plan);
  try {
    // They go first, and the rest of the run is on what stays (see
    // withoutAsked), whose clock `back` brings a time back to the take's from.
    let a = whole;
    if (asked.cuts.length) {
      log(`Taking out ${asked.cuts.length === 1 ? "the stretch" : `the ${asked.cuts.length} stretches`} asked for (${r2(lengthOf(asked.cuts))} s), and reading what stays`);
      a = await withoutAsked(whole, { cuts: asked.cuts, end, grid, fit, out });
      if (a.silent) throw new ArgumentError(`--cut leaves no voice in ${name}: nothing in what stays rises above its own background.`);
    }
    const back = asked.cuts.length ? unmapper(asked.cuts) : (t) => t;
    const keeps = carried(asked.keeps, asked.cuts);
    const st = settings(a, { skip, given: back });
    // Past two minutes the take goes through the work folder at each step,
    // so it is never held whole, as a fit does with a long timeline.
    let long = a.duration > 120;
    const named = stepNames(st);
    log(`Cleaning: ${named.length ? named.join(", ") : st.skipped.length ? `nothing, with ${list(st.skipped)} left out` : "nothing needed"}`);
    // A noise reduction that left a loud room as it was is left out (see
    // cleanRun), so the pauses are read where soft words keep their level.
    const cleaned = await cleanRun(a, st, { file: long ? out.tempFile("clean.f32") : null });
    if (a !== whole) fs.rmSync(a.file, { force: true });
    // A video's sound is on the video's timeline, with silence where the
    // file has none; those frames are not the room, nor is digital silence
    // in a take that has a room (see silenceIn).
    const absent = a.absent;
    // Where the voice speaks in the cleaned take, as it was read before: a
    // fit's voice.wav against the room its lines hold (see fitRoom). A pause
    // is 12 dB or more under the voice, and over a loud steady sound it is
    // where that sound holds, as a fit reads a line's (see place's measure):
    // there the threshold sits near the voice, and a soft word under it
    // would be cut as a pause. So it is where the noise reduction took such
    // a sound down, and soft words with it (see nearRoom).
    const inLines = a.lines ? fitRoom(cleaned.levels, a.fit.lines, { absent, given: a.fit.room }) : null;
    // A noise reduction widens a room's swing, and ffmpeg 4.4's runs over
    // their own output leave it swinging 10 to 17 dB, which a reading held at
    // 4 dB took for words in the pauses and the room at either end: the
    // reading sets that swing apart from the words and rises over it (see
    // speech), and clean.json keeps how far, for check of what clean made.
    // A click or a keystroke the take as recorded holds over the room for
    // under 40 ms, away from its words, is no word here either, however the
    // noise reduction spread it (see speech's `brief`).
    // Over a room the take as recorded shows changing level part way, its
    // pauses are read against the room there (see scan's roomSteps), where
    // what the noise reduction left of it changes level too.
    const heard = speech(cleaned.levels, { absent, silent: a.silence, room: inLines && inLines.known ? inLines.room : null, most: PAUSE_UNDER_VOICE, held: !a.bed && !a.underWords, wasNear: nearRoom(a), cleaned: Boolean(st.denoise), brief: a.brief, steps: !a.bed && !a.underWords && Boolean(a.spoken && a.spoken.changes) });
    // Where those runs leave a room 20 to 30 dB under the voice in bursts a
    // third of a second apart (see voice-fit's swingsOf), one burst after
    // another reads as a word next to the next, from the first word back to
    // the take's start, on from its last to its end and through the pauses
    // between, and the room there was never cut: the take speaks and pauses
    // where it reads as recorded, its end run on through the soft words the
    // runs left standing over what they took the room down to (see
    // voice-fit's heldAsRecorded), within EDGE seconds of which the cleaned
    // reading keeps its own (see asRecordedWords).
    const sp = a.bed || a.underWords || a.lines ? heard : asRecordedWords(heard, a, cleaned.levels, st);
    // Where a room read at two levels is louder before the first word or
    // after the last, the take is read there as a reading with one room
    // reads it, so an intro or an outro stays and the room between it and
    // the words is a pause, cut as any other and counted in the longest
    // pause before and after (see oneRoomEnds).
    const atEnds = (a.bed || a.underWords || a.lines ? null : oneRoomEnds(a, heard, sp, cleaned.levels, st)) || sp;
    // A voice that rises under 12 dB over the sound under it once cleaned, as
    // over a loud steady sound the noise reduction left: its soft words
    // cannot be told from that sound, so no pause is cut.
    const unclear = sp.spans.length > 0 && sp.voice - sp.room < PAUSE_UNDER_VOICE;
    // Where the voice speaks and pauses for the longest pause before and
    // after: as it was cleaned, or where no pause can be told in it, as
    // check reads the take (see analyse's `spoken`), whose pauses it keeps.
    // Where it read the take's words as recorded, its pauses are where check
    // reads them in the take (see asRecordedWords).
    const told = unclear ? a.spoken : atEnds;
    // A steady sound within NEAR_VOICE dB of the voice that stays under the
    // words once cleaned, as --skip denoise, a noise reduction left out (see
    // cleanRun) or ffmpeg 4.4's leave it: words within about 4 dB of it
    // cannot be told from it, and a cut can take them with a pause.
    const stays = nearRoom(a) && !a.bed && !a.underWords && sp.voice - sp.room < NEAR_VOICE;
    // The room tone after, read as before (and as check reads it) in the
    // same stretches of the cleaned take, before anything is cut (see
    // clean's roomAfter); it is brought to the new loudness once that is
    // set. Quiet stretches that hold music or another sound under the voice
    // are no room, and no room tone is given, as check gives none.
    const measured = a.roomKnown && !a.bed;
    // A fit's track whose lines hold no pause to read the room in, where
    // the fit read it as digital silence in its take or its line files.
    // Digital silence by the take's own reading, as the fit's cues.json keeps
    // it (`before.roomRecorded`), not a quiet room the loudness asked for
    // brought under -100 dBFS (D25 of the v11 decisions).
    const silentByFit = !measured && !a.bed && Boolean(a.lines) && Boolean(a.fit) && a.fit.by === "cues.json" && Number.isFinite(a.fit.room) && a.fit.room <= -100 && !(Number.isFinite(a.fit.recorded) && a.fit.recorded > -100);
    // The silence a voiceoverfit fit laid between its lines, read as the
    // room: of a track known to come from a fit (see voice-check's
    // fromFit), read as a take, as one changed since is, where its room
    // reads as digital silence, or its only pauses are, or where the fit
    // that made the track read such silence in its own take as the take's
    // room. VOICE.md says so once, plainly, and clean.json keeps it
    // (`room.fitSilence`), so check of what this clean made passes no such
    // room, where a fit's voice.wav turned up 0.5 dB in place, over lines
    // that hold a room 26 dB under the voice, was cleaned with "The room
    // tone is the digital silence between the words", and check of what
    // that clean made passed it (D11).
    // Read in a fit's lines whose take was an earlier fit's track, as that
    // fit's cues.json keeps it (see voice-check's fitOf): the digital
    // silence in them can be the one the earlier fit laid, where a fit on
    // fewer cues laid two of its lines and the silence between them in one.
    const laidInLines = Boolean(a.lines) && measured && a.noise <= -100 && Boolean(a.fit) && ["laid", "named"].includes(a.fit.fitSilence);
    const fitOwn = !a.lines && !a.bed && ((measured && a.noise <= -100) || a.onlySilence) ? fromFit(file, info) : null;
    const fitSilence = fitOwn || (silentByFit && a.fit.fitSilence) || (laidInLines ? a.fit.fitSilence : null) || null;
    // How many lines the fit that laid that silence laid, as a report the
    // kit wrote that still vouches for the track gives them, never the
    // fit's mark alone (see voice-check's laidLinesOf, D26 of the v11
    // decisions): of the take's own fit, or of the earlier fit the fit that
    // made the take read it of, from its cues.json (`before.laidLines`). The reports say the silence
    // between its lines is that fit's only where it laid more than one
    // (D22 of the v10 decisions), and check of what this clean made reads
    // it here (`room.laidLines`).
    const laidLines = fitOwn ? laidLinesOf(file, info) : fitSilence ? a.fit.laidLines || null : null;
    // Of a fit of line files, which had no take: its VOICE.md, and check of
    // what this clean made, say its line files held that silence (v8 round).
    const laid = fitSilence ? { fitSilence, ...(changed ? { changedSince: changed, ...(keptNone(file, changed) ? { keptNoSum: true } : {}) } : {}), ...(laidInLines && !silentByFit ? { inLines: true, ...(a.fit.files ? { fitFiles: true } : {}) } : {}), ...(Number.isInteger(laidLines) ? { laidLines } : {}) } : {};
    const roomFloor = measured ? cleaned.roomFloor : null;
    // Each step's sound in the work folder goes once the next one is
    // written, so a long take is on the disk at most twice over.
    const next = (made, from) => {
      if (from && from.file && made !== from && made.file !== from.file) fs.rmSync(from.file, { force: true });
      return made;
    };
    // A take known to hold an earlier fit's lines whose only pauses are
    // digital silence has that said in place of the note on digital silence
    // and its advice for a recording, as a report or mark the kit wrote says
    // so and the take does not (D22 of the v10 decisions; see fromFit).
    const notes = st.notes.map((n) => (n === ONLY_SILENCE && a.onlySilence && fitSilence ? fitLinesNote("The take", fitSilence === "laid") : n));
    // A take whose room was read nowhere, with a pause of 0.25 s or more in
    // its longest pause row: the note says no more than that its room tone
    // is not measured, as its room sentence does beside that row (see
    // clean's NO_ROOM_READ).
    const noPause = notes.indexOf(NO_PAUSE);
    if (noPause >= 0 && r2(longestOf(told.pauses)) >= STRETCH) notes[noPause] = NO_ROOM_READ;
    const warnings = [];
    notes.push(...links);
    if (a.map.note) notes.push(a.map.note);
    // A room read at the take's edges, in the quiet stretch before the first
    // word or after the last, or with its level taken from such a stretch
    // (see clean's edgeRead): a note on every clean that read it there says
    // so, with one way out, a condition the run does not claim, which
    // VOICE.md's room sentence gives. In a video that stretch goes out of
    // picture and sound together (--cut), or off its sound alone, cleaned on
    // its own: trimmed under its picture, it would move against it.
    const edge = measured ? edgeRead(a, st) : null;
    if (edge) notes.push(edgeNote({ video: isVideo }));
    // A take no hum search listened in: said (see clean's humUnlooked).
    if (humUnheard(a, skip)) notes.push(humUnlooked(a));

    // The kit's own cuts in time, on the clock of what is read here: of a
    // video's sound only where they were asked for.
    let cuts = [];
    let fillers = [];
    // How many ums and uhs the run would cut, with none held by --keep.
    let ums = 0;
    let tempoFactor = 1;
    // The pauses between the words that the cuts are made in, fillers out.
    let between = told.pauses;
    // Where it speaks once fillers are out, for where clean read its words
    // as recorded (see asRecordedWords).
    let saying = atEnds.spans;
    // Whether the tempo stopped at --max-speed short of the length asked.
    let held = false;
    let padded = 0;
    let trimmed = 0;
    // What --length brought the pauses down to, under --max-pause, and whether
    // the soft ends of the words beside them went for it.
    let fitPauses = null;
    let softCut = false;
    const maxPause = options.maxPause !== undefined ? options.maxPause : isVideo ? null : 1;
    const wanted = !skip.includes("pauses") && (maxPause > 0 || options.length !== undefined);
    const cutPauses = !skip.includes("pauses") && maxPause > 0 && !unclear;
    // Said once --length has done what it does (see below).
    const unclearNote = unclear && wanted ? `The voice rises ${sp.voice - sp.room >= 10 ? `only ${Math.round(sp.voice - sp.room)} dB` : "less than 10 dB"} over the steady sound under it once cleaned, too little to tell its soft words from that sound, so no pause was cut, nor what comes before the first word or after the last` : null;
    if (unclearNote) notes.push(unclearNote);
    // Over a room that changes level part way whose louder part sits within
    // about 12 dB of the voice once cleaned, or as recorded where the cleaned
    // take shows no such change, a pause there cannot be told from the words
    // (see scan's louderNear).
    const loudRead = !cutPauses || a.bed || a.underWords || !(a.spoken && a.spoken.changes) ? null : heard.rooms ? (louderNear(heard) ? heard : null) : louderNear(a.spoken) ? a.spoken : null;
    // What the notes on a video say depends on what is cut out of it, and is
    // put here once that is known (see videoNotes).
    const videoNotesAt = notes.length;
    const tracks = tracksNotes(info, info.video ? "clean.mp4 has" : "voice.wav has");
    const streams = info.video ? streamsLine(name, info, "clean.mp4") : null;
    if (!isVideo) notes.push(...tracks, ...(streams ? [streams] : []));
    if (still) notes.push(`${name}'s picture is a still (${info.video.frames === 1 ? "one frame" : "a single image"}), so its sound was cleaned as a recording, its pauses cut as for any take, and clean.mp4 has that picture over the clean sound, as long as voice.wav.`);
    // A start a few milliseconds late is a codec's priming (Opus in WebM or
    // MKV skips 7 ms), not worth a note: one frame of the picture is, or 20 ms.
    const frame = info.video && info.video.fps > 0 ? 1 / info.video.fps : 0.04;
    const late = isVideo && info.audio.offset >= Math.max(0.02, frame) - 1e-6 ? info.audio.offset : 0;
    const gaps = isVideo ? whole.scan.gaps.filter((g) => g.from > 0) : [];
    // A sound that starts before the picture starts the timeline, and the
    // picture keeps its place after it in clean.mp4.
    const early = isVideo && info.video.offset >= Math.max(0.02, frame) - 1e-6 ? info.video.offset : 0;
    if (clocked.note) notes.push(clocked.note);
    if (words && !english) {
      notes.push(`${path.basename(options.words)} ${words.language ? `says the take is in ${words.language}` : "does not read as English"}, so no filler was cut: um and er are words in German and Portuguese, and er in Danish and Norwegian. Only an English take has its fillers cut.`);
    } else if (words) {
      const found = words.words.filter(isFiller);
      // An SRT or VTT has a time for each caption, not each word: where a
      // filler is inside one is a guess, and cutting there cuts speech.
      const guessed = found.length && found.some((w) => w.estimated);
      if (guessed) notes.push(`${path.basename(options.words)} is ${words.source === "vtt" ? "a VTT" : "an SRT"} file, which gives a time for each caption and not for each word, so where its ${found.length === 1 ? "filler" : `${found.length} fillers`} (${list([...new Set(found.map((w) => fillerOf(w.text)))])}) ${found.length === 1 ? "falls" : "fall"} is not known and none was cut. A JSON words file with a start and an end for each word, from a speech-to-text model that keeps fillers, is needed for that.`);
      else {
        // One in a stretch that was asked out is gone with it, and one that
        // touches a stretch --keep holds stays whole.
        const there = mapper(asked.cuts);
        const stays = found.filter((w) => !asked.cuts.some((c) => c.from <= w.start && c.to >= w.end));
        ums = stays.length;
        fillers = lessKept(stays.map((w) => ({ from: snap(cleaned.levels, there(w.start), -1), to: snap(cleaned.levels, there(w.end), 1), kind: "filler", text: w.text, word: w, near: { from: true, to: true } })), keeps);
      }
      if (!found.length) notes.push(`${path.basename(options.words)} has no um or uh in it, so no filler was cut. Many speech-to-text models leave them out; one that keeps them is needed.`);
    }
    if (!isVideo || cutPauses || fillers.length) {
      // Fillers out first, so the pauses on either side of one join up.
      const out = (r) => {
        if (!fillers.length) return r;
        const on = Uint8Array.from(r.on);
        for (const f of fillers) for (let i = Math.floor(f.from / STEP); i < Math.ceil(f.to / STEP) && i < on.length; i++) on[i] = 0;
        return { ...r, ...spansOf(on) };
      };
      const spoken = out(atEnds);
      saying = spoken.spans;
      // Where no pause can be told, the pauses kept are those check reads.
      between = unclear ? out(told).pauses : spoken.pauses;
      // What comes after a video's last word counts to the later of the ends
      // of its picture and its sound; what --cut left holds both already.
      const till = asked.cuts.length ? a.duration : end;
      const joined = till > a.duration ? { ...spoken, tail: spoken.tail + till - a.duration } : spoken;
      // The soft ends of the words beside each pause, and what --keep holds,
      // stay out of what the kit cuts by itself.
      let soft = softSides(joined, till, a.map.levels, fillers);
      const made = (how) => merge([...lessKept(pauseCutsTo(joined, till, { ...how, soft }), keeps), ...fillers], keeps);
      cuts = cutPauses ? made({ max: maxPause }) : merge(fillers, keeps);
      let length = till - lengthOf(cuts);
      if (options.length !== undefined && length > options.length) {
        // Shorter pauses first, down to a quarter of a second each.
        const shorter = unclear ? [] : joined.pauses.map((p) => ({ ...p, to: p.from + Math.min(p.to - p.from, cutPauses ? maxPause : Infinity) }));
        const t = tighten(shorter, length - options.length, { floor: 0.25 });
        // What the pauses, at a quarter of a second each, still leave the
        // take over --length is cut from the silence before the first word,
        // down to 0.15 s of it, then after the last, down to 0.25 s, and no
        // more: cut whole, with --max-pause 0 they took 2.6 s where 0.03 s
        // was needed, and the rest was added back as silence at the end.
        const kept = (ends, keep) => (ends > keep + 0.05 ? keep : ends);
        const head0 = cutPauses ? kept(joined.head, 0.3) : joined.head;
        const tail0 = cutPauses ? kept(joined.tail, 0.5) : joined.tail;
        let left = unclear ? 0 : length - options.length - t.removed;
        const fromHead = left > 0.005 ? Math.max(0, Math.min(left, head0 - 0.15)) : 0;
        left -= fromHead;
        const fromTail = left > 0.005 ? Math.max(0, Math.min(left, tail0 - 0.25)) : 0;
        const fastest = options.maxSpeed || 1.1;
        // What of the pauses and the two ends --keep held back, by kind.
        let holds = [];
        if (t.removed > 0 || fromHead > 0 || left > 0.005) {
          let how = { max: cutPauses ? maxPause : 0, level: t.removed > 0 ? t.level : Infinity, head: cutPauses || fromHead > 0 ? head0 - fromHead : Infinity, tail: cutPauses || fromTail > 0 ? tail0 - fromTail : Infinity };
          cuts = made(how);
          // Soft ends and kept stretches leave more of a pause than that
          // counts on: the pauses come down further, and then the two ends,
          // by what the cuts at each level really take.
          if (till - lengthOf(cuts) > options.length + 0.0005 && ((soft && soft.any) || keeps.length)) {
            const enough = (x) => till - lengthOf(made({ ...how, ...x })) <= options.length;
            const down = (key, lowest, from) => {
              if (!(from > lowest)) return;
              let lo = lowest;
              if (enough({ [key]: lo })) for (let hi = from, i = 0; i < 40; i++) {
                const mid = (lo + hi) / 2;
                if (enough({ [key]: mid })) lo = mid;
                else hi = mid;
              }
              how = { ...how, [key]: lo };
            };
            const lower = () => {
              down("level", 0.25, Math.min(how.level, longestOf(shorter)));
              if (!enough({})) down("head", 0.15, Math.min(how.head, head0));
              if (!enough({})) down("tail", 0.25, Math.min(how.tail, tail0));
            };
            lower();
            // Still over by more than a tempo no one hears makes up for: the
            // soft ends go before the voice is hurried, and so before a word
            // at the end of the take does.
            const was = lengthOf(made(how));
            if (soft && soft.any && till - was > (options.length + 0.005) * Math.min(fastest, SOFT_TEMPO)) {
              soft = null;
              how = { ...how, level: Infinity, head: cutPauses ? head0 : Infinity, tail: cutPauses ? tail0 : Infinity };
              lower();
              softCut = lengthOf(made(how)) > was + 0.0005;
            }
            cuts = made(how);
          }
          const short = pauseCutsTo(joined, till, { ...how, soft });
          if (how.level < Infinity && merge(lessKept(short, keeps), keeps).some((c) => c.kind === "pause")) fitPauses = how.level;
          holds = short.filter((c) => heldOf(keeps).some((k) => k.from < c.to && k.to > c.from)).map((c) => c.kind);
          length = till - lengthOf(cuts);
        }
        if (length > options.length + 0.005) {
          const want = length / options.length;
          tempoFactor = Math.min(fastest, want);
          if (want > tempoFactor + 0.001) {
            held = true;
            const each = cutPauses && maxPause < 0.25 ? `${maxPause} s` : "a quarter of a second";
            const pauses = unclear ? "with its pauses kept, since none can be told from the sound under the words" : `with every pause${holds.includes("pause") ? " outside of what --keep holds" : ""} at ${each}`;
            const faster = tempoFactor > 1.0005 ? `${unclear ? "," : ""} and the tempo up by ${Math.round((tempoFactor - 1) * 100)} %` : "";
            const ways = [...(holds.length ? ["hold less with --keep"] : []), ...(fastest > 1 && fastest < 1.25 - 1e-9 ? ["allow more with --max-speed (up to 1.25)"] : [])];
            warnings.push(`It does not fit in ${r2(options.length)} s: ${pauses}${faster}, it is ${r2(length / tempoFactor)} s. Take a stretch out with --cut${ways.map((w, i) => `, ${i === ways.length - 1 ? "or " : ""}${w}`).join("")}.`);
          }
        }
      }
    }
    // A video's are made on its picture's frames: this list of them is the
    // one word for picture and sound, and nothing joins or moves a cut after
    // it. One with no whole frame in it goes.
    if (isVideo && cuts.length) {
      if (!grid) {
        const was = end;
        await readGrid();
        cuts = cuts.map((c) => (c.to >= was - 1e-6 ? { ...c, to: end } : c)).filter((c) => c.to > c.from);
      }
      const till = asked.cuts.length ? a.duration : end;
      // A picture that goes on past two minutes has silence laid under it to
      // its end before the cuts, however short its sound is.
      long = long || till > 120;
      cuts = joinCuts(cuts.map((c) => ({ ...c, ...stepsIn(c, grid.rate, till) })).filter((c) => c.b > c.a).map((c) => ({ ...c, ...stepsAt(c, grid.rate, till) })));
      fillers = fillers.filter((f) => cuts.some((c) => c.from <= (f.from + f.to) / 2 && c.to >= (f.from + f.to) / 2));
    }
    // Every cut of the run on the take's own clock, the stretches asked out
    // and the kit's own, those that meet as one.
    const all = everyCut(asked.cuts, cuts, { grid, end });
    // The frames that go out of a video's picture: none where all that is cut
    // lies past its end, in a sound that runs on.
    const gone = isVideo ? all.map(({ a: first, b }) => [Math.min(first, grid.frames), Math.min(b, grid.frames)]).filter(([from, to]) => to > from) : [];
    const cutVideo = gone.length > 0;
    if (cutVideo && gone.reduce((n, [from, to]) => n + to - from, 0) >= grid.frames) throw noPicture(name, grid, "the cuts take", "hold a part of it with --keep");
    if (cutVideo && pictures().graphLength(gone, grid, info) > GRAPH_MOST) throw new ArgumentError(`${name} would be cut in ${gone.length} places, more than ffmpeg takes in one go here: give a longer --max-pause, or cut the video in two halves, each in a run of its own, with --cut.`);
    // A stretch to keep where the run cuts nothing by itself holds nothing.
    if (options.keep && !cutPauses && options.length === undefined && !ums) notes.push(`--keep holds stretches out of what clean cuts by itself, and this run cuts ${unclear && wanted ? "no pause" : isVideo ? "nothing by itself: a video's pauses are cut with --max-pause and its ums and uhs with --words" : "no pause and no filler"}, so it changed nothing.`);
    // Where a pause there was kept whole, VOICE.md gives the longest pause
    // after as a second all the same, and a note names it: one of the room's
    // own quiet stretches in that part (see scan's ownQuiet), of that reading
    // and between the first word and the last, over a second and a quarter,
    // of which the cuts took under a quarter of a second (a note that said so
    // where every pause of that part was cut misled).
    if (loudRead) {
      const lv = loudRead === heard ? cleaned.levels : a.map.levels;
      const louder = (t) => loudRead.rooms[Math.max(0, Math.min(loudRead.rooms.length - 1, Math.round(t / STEP)))] >= loudRead.room + 3;
      const taken = (p) => cuts.reduce((t, c) => t + Math.max(0, Math.min(c.to, p.to) - Math.max(c.from, p.from)), 0);
      // Between the first word and the last: music before the first word or
      // after the last, which can read as the louder part of such a room
      // there, is no pause, and stays (see oneRoomEnds).
      const first = sp.spans.length ? sp.spans[0].from : 0;
      const last = sp.spans.length ? sp.spans[sp.spans.length - 1].to : a.duration;
      const kept = ownQuiet(lv, loudRead.voice - 6, { absent, silent: a.silence }).some((q) => q.from > Math.max(0.05, first) && q.to < Math.min(a.duration - 0.05, last) && louder((q.from + q.to) / 2) && q.to - q.from > maxPause + 0.25 && taken(q) < 0.25);
      if (kept) notes.push("The room changes level part way, as when an air conditioner comes on, and in its louder part it sits within about 12 dB of the voice, where a pause cannot be told from the words, so the pauses there were kept, and the longest pause, before and after, is that of the rest of the take.");
    }
    let raw = cleaned.raw;
    if (cuts.length) {
      log(`Cutting ${cuts.length} ${cuts.length === 1 ? "stretch" : "stretches"} (${r2(lengthOf(cuts))} s)`);
      // A picture that goes on after its sound has silence under it to its end.
      const missing = grid && !asked.cuts.length ? Math.round((grid.frames * grid.rate[1] * RATE) / grid.rate[0]) - raw.frames : 0;
      if (missing > 0) raw = next(await withSilence(raw, missing, { file: long ? out.tempFile("whole.f32") : null }), raw);
      raw = next(await collect(applyCuts(raw, cuts, { at: grid ? jointsOf(cuts, grid.rate, RATE, raw.frames) : null }), new Sink({ file: long ? out.tempFile("cut.f32") : null })), raw);
    }
    if (tempoFactor > 1.0005) {
      log(`Tempo up ${((tempoFactor - 1) * 100).toFixed(1)} %`);
      raw = next(await tempo(raw, tempoFactor, { file: long ? out.tempFile("tempo.f32") : null }), raw);
    }
    if (options.length !== undefined) {
      const want = Math.round(options.length * RATE);
      const have = raw.frames;
      if (have < want) {
        padded = (want - have) / RATE;
        raw = next(await withSilence(raw, want - have, { file: long ? out.tempFile("padded.f32") : null }), raw);
      } else if (have > want + RATE * 0.005) {
        // Over by what could not be fitted: the end is cut with a short fade.
        const sink = new Sink({ file: long ? out.tempFile("trimmed.f32") : null });
        const fade = Math.min(want, Math.round(0.05 * RATE));
        let at = 0;
        for await (const chunk of raw.chunks()) {
          const piece = chunk.subarray(0, Math.max(0, Math.min(chunk.length, want - at)));
          const copy = Float32Array.from(piece);
          for (let i = 0; i < copy.length; i++) {
            const left = want - (at + i);
            if (left < fade) copy[i] *= left / fade;
          }
          sink.write(copy);
          at += chunk.length;
          if (at >= want) break;
        }
        raw = next(sink.close(), raw);
        trimmed = (have - want) / RATE;
        // Speech past the length is lost; the silence kept after the last
        // word, or the few milliseconds atempo's length is off by, is not.
        const lastWord = sp.spans.length ? mapper(cuts)(sp.spans[sp.spans.length - 1].to) / tempoFactor : 0;
        // A stretch --keep holds that lies there goes with it, silent or not.
        const over = keeps.filter((k) => mapper(cuts)(k.to + (k.rest || 0)) / tempoFactor > options.length + 0.005).map((k) => onClock({ from: back(k.from), to: back(k.to, { end: true }) }));
        if (held || lastWord > options.length + 0.005 || over.length) warnings.push(`voice.wav was cut at ${r2(options.length)} s, so its last ${r2(trimmed)} s are missing${over.length ? `, with what lies there of ${over.length > 3 ? `${over.length} stretches` : list(over)} that --keep names` : ""}.`);
      }
    }
    // What --length did, said with the note on a voice that does not stand
    // out, whose pauses it kept.
    if (unclearNote && options.length !== undefined) {
      const did = [...(tempoFactor > 1.0005 ? [`the tempo went up by ${Math.round((tempoFactor - 1) * 100)} %`] : []), ...(padded > 0.005 ? [`${r2(padded)} s of silence was added at its end`] : []), ...(trimmed > 0.005 ? [`${r2(trimmed)} s was cut from its end`] : [])];
      notes[notes.indexOf(unclearNote)] = `${unclearNote}${did.length ? `; to fit the length, ${list(did)}` : ""}.`;
    } else if (unclearNote) notes[notes.indexOf(unclearNote)] = `${unclearNote}.`;
    // Over a steady sound that stays, a cut can take a soft word with a
    // pause, or with the silence cut before the first word or after the
    // last; --max-pause 0 keeps both, unless --length tightens the pauses,
    // as it does with --max-pause 0 too where the take is longer than it.
    const kinds = new Set(cuts.filter((c) => c.kind !== "filler").map((c) => c.kind));
    // A room that swings past 6 dB under the words, as read where it was set
    // apart from them (see speech): words within that of it cannot be told
    // from it, and a cut can take them.
    if (kinds.size && sp.held && sp.rise > 6) notes.push(`The room left under the words swings ${Math.round(sp.rise)} dB over its quietest moments, as a room that varies does, or as ffmpeg 4.4's runs of the noise reduction leave one, so words said within that of it cannot be told from it, and a cut can take them: listen at the cuts in wave.png, or clean again with --max-pause 0${options.length !== undefined && (fitPauses !== null || a.duration > options.length + 0.005) ? " and no --length" : ""}, which keeps ${kinds.has("pause") ? "every pause" : "the silence before the first word and after the last"}.`);
    if (stays && kinds.size) {
      const how = kinds.has("pause") ? "a cut can take them with a pause" : "the cut of the silence at its start or end can take them with it";
      const tightens = options.length !== undefined && (fitPauses !== null || a.duration > options.length + 0.005);
      notes.push(`Words within about 4 dB of the steady sound under this take cannot be told from it, and ${how}: listen at the cuts in wave.png, or clean again with --max-pause 0${tightens ? " and no --length" : ""}, which keeps ${kinds.has("pause") ? "every pause" : "that silence"}.`);
    }
    log(`Loudness to ${options.lufs} LUFS`);
    const level = await normalize(raw, { lufs: options.lufs, peak: -1, file: long ? out.tempFile("level.f32") : null });
    raw = next(level.raw, raw);
    // A video's sound stays on its timeline; the mark tells check so,
    // wherever the file is copied. A track that sat on a timeline already
    // (a fit's voice.wav, the sound clean took from a video) keeps its mark
    // when nothing was cut from it in time, so check still knows its gaps
    // are where its lines go; cut, it is off that timeline, and says so.
    const sat = isVideo ? null : timelineOf(file, info);
    const timed = !all.length && tempoFactor <= 1.0005 && options.length === undefined;
    const kept = sat && timed ? (sat.by === "fit" ? fitMark(file, info, st, sat) : sat.cut ? CUT_MARK : CLEAN_MARK) : "";
    // A fit without a video put the voice on the timeline of its cues alone.
    const on = sat && sat.by === "fit" && sat.video === false ? "the timeline of its cues" : "a video's timeline";
    if (sat && !timed) warnings.push(`${name} sat on ${on} (${sat.report ? `the ${sat.report} next to it` : "the mark voiceoverfit wrote on it"} says so), and this clean cut it in time, so what comes after each cut has moved off its cue. --max-pause 0 without --cut, --length or --words keeps its timing.`);
    // A fit's track cut in time keeps what is left of the silence that fit
    // laid between its lines, and no fit's mark to say so: clean.json keeps
    // it (`room.fitGaps`), so check of what this clean made, which reads it
    // as a take, passes no such silence as its room (see voice-check's
    // fromFit), where a fit's voice.wav over a room 26 dB under the voice,
    // cleaned with the default --max-pause, passed as digital silence
    // between the words.
    // So too a fit's mix.mp4 of the voice alone read as that fit's track
    // (its lines, by that fit's cues.json or mark): what this clean makes of
    // it keeps the video's timeline and a clean's mark, so check of its
    // clean.mp4 and voice.wav reads it as a video's cleaned sound and knows
    // no fit's lines, where it passed the silence that fit laid between them
    // as the room after a check of the mix failed a room 26 dB under the
    // voice (D20 of the v9 decisions).
    const fitGaps = Boolean(sat && sat.by === "fit" && !timed) || Boolean(isVideo && a.lines);
    // A fit's mix.mp4 of the voice alone is cut as any video is, and comes off
    // the timeline of that fit's lines with it.
    const mixed = cutVideo ? timelineOf(file, info) : null;
    if (mixed && mixed.by === "fit") warnings.push(`${name} is a fit's mix (${mixed.report ? `the ${mixed.report} next to it` : "the mark voiceoverfit wrote on it"} says so), and this clean cut it in time, so the times that fit's cues.json gives its lines hold for neither clean.mp4 nor voice.wav. Without --max-pause, --words and --cut it keeps its timing.`);
    const mark = isVideo ? (cutVideo ? CUT_MARK : CLEAN_MARK) : kept;
    await writeWav(raw.data || raw.file, out.file("voice.wav"), { channels: 1, stereo: true, comment: mark });
    // What it wrote, its size and a hash of all of it (`outputSum`, see
    // cues' wholeSumOf): a fit on the mix.mp4 of the fit whose voice.wav
    // this cleans takes this voice.wav as that fit's own voice only while it
    // holds the same (see voice-check's fitOwnVoice). Read without holding
    // the main thread, so a stop is heard meanwhile (see cues' writtenSumOf).
    const outputSum = await writtenSumOf(out.file("voice.wav"));
    let picture = null;
    // Where clean.mp4 ends: with the picture, or for a still, with the clean
    // sound. A sound that runs on past the picture for up to HELD_MOST seconds is in
    // it whole, over the picture's last frame: a browser writes a frame a second of a
    // screen that stands still, and a voice speaks on after the last one. One that
    // runs on for longer is in voice.wav whole, and said so.
    // A cut video's picture ends sooner by the frames that went out of it, and
    // what its notes say of voice.wav is where the cuts left it.
    const cutFrames = gone.reduce((n, [from, to]) => n + to - from, 0);
    const pictureTo = cutVideo ? ((grid.frames - cutFrames) * grid.rate[1]) / grid.rate[0] : pictureEnd;
    const soundTo = isVideo && all.length ? raw.frames / RATE : a.duration;
    const past = isVideo && soundTo > pictureTo + Math.max(0.1, frame);
    const lastHeld = past && soundTo <= pictureTo + HELD_MOST;
    const beyond = past && !lastHeld ? pictureTo : null;
    const filmTo = still ? raw.frames / RATE : lastHeld ? soundTo : pictureTo;
    if (isVideo) {
      const after = carried(gaps, all).filter((g) => g.to - g.from > STEP / 2);
      if (beyond !== null) notes.push(pictureEndNote(beyond, soundTo, after, { cut: all.length > 0 }));
      notes.splice(videoNotesAt, 0, ...videoNotes({ name, cut: cutVideo, cuts: all, held: lastHeld, asked: asksCuts(options), late, early, gaps: after, length: soundTo, tracks, streams }));
    }
    // A still's chapters mark times in the recording: once something is cut
    // before the end, or the tempo is raised, they no longer hold, and
    // clean.mp4 leaves them out, as it does those of a video that is cut. One
    // that is not keeps its timeline, and its chapters with it.
    const cutBefore = all.some((c) => c.to < end - 1e-6);
    const faster = tempoFactor > 1.0005;
    const chapters = !(info.chapters > 0 && (cutVideo || (still && (cutBefore || faster))));
    if (!chapters) notes.push(`clean.mp4 leaves out ${name}'s ${info.chapters === 1 ? "chapter, since" : `${info.chapters} chapters, since`} ${cutVideo ? "the video was cut" : `${cutBefore && faster ? "the cuts and the faster tempo" : cutBefore ? "the cuts" : "the faster tempo"} moved what ${info.chapters === 1 ? "it marks" : "they mark"}`}.`);
    let encoded = null;
    if (info.video) {
      // A cut picture is encoded anew without sound first, on a clock of its
      // own that starts at 0, and goes once the sound is under it.
      const from = cutVideo ? out.tempFile("picture.mp4") : file;
      if (cutVideo) encoded = await pictures().cutPicture(file, info, { cuts: gone, grid, out: from, work: out.temp, log });
      log("Putting the clean sound back under the picture");
      picture = await mux(from, out.file("voice.wav"), out.file("clean.mp4"), { name, seconds: filmTo, until: lastHeld || (info.video.open && !cutVideo) ? filmTo : null, comment: mark, ceiling: -1, chapters, codec: cutVideo ? "" : info.video.codec, ...(still || cutVideo ? {} : { start: info.start, pictureAt: info.video.offset, over: info.video.over, untimed: !cutVideo && info.video.untimed, whole: () => wholeFrames(file, info), times: () => frameClock(file, info) }) });
      if (lastHeld) notes.push(pictureHeldNote(pictureTo, soundTo, picture.held, { cut: all.length > 0 }));
      if (cutVideo) fs.rmSync(from, { force: true });
      else notes.push(...(await copiedNote("clean.mp4", out.file("clean.mp4"), picture, info, filmTo, lastHeld)));
    }
    // The room tone after, at the level it was brought to, as this clean
    // reads it in the same stretches of the cleaned take, before any cut;
    // digital silence stays that at any loudness. Its denoise step goes by
    // it; what it gives of voice.wav is check's reading of it, once that is
    // written (see below).
    const roomAfter = roomFloor === null ? null : atGain(roomFloor, level.gain);
    // The room as recorded, at the new loudness, to compare with after; the
    // denoise step says how far it came down, as measured, to the tenth
    // clean.json keeps, which check of what it made rounds as this step
    // does: rounded from the figure as measured, the step gave 5 dB where
    // check gave 6.
    const gainOf = Number.isFinite(a.original.integrated) && Number.isFinite(level.after.integrated) ? level.after.integrated - a.original.integrated : level.gain;
    const roomBefore = measured ? atGain(a.noise, gainOf) : null;
    const roomDown = roomBefore !== null && roomAfter !== null ? r1(roomBefore - roomAfter) : null;
    st.done = denoised(st, roomDown, { edge: Boolean(edge), number: false });
    // The note on a loud room, as that says what became of it.
    if (st.loud) notes[st.loud.at] = st.notes[st.loud.at];
    // A room the take as recorded shows changing level part way between its
    // first word and its last (see clean's levelChange): the Room row gives
    // the part the noise was learned in, and the noise reduction leaves the
    // other at another level, which check of voice.wav can read as the
    // room, the louder part where it holds most of the take; check's fix
    // then says the drop VOICE.md gives is the learned part's (`changesAt`
    // in clean.json, the first time its level changes, and `changes`, each
    // change, in seconds of the take, and `learnedIn`), the Room row and the
    // summary say so, and check of voice.wav says so beside its room tone,
    // with the louder part's room as recorded, at the new loudness
    // (`louder`), where the room it reads is the part the noise was learned
    // in.
    const change = measured ? levelChange(a, st) : null;
    const changesAt = change ? change.at : null;
    // A louder part that lay inside pauses the cuts took out, too little of
    // it left in voice.wav to hear (`louderCut`, see clean's UNHEARD), as
    // where an air conditioner ran only while the reader waited and that
    // pause was cut to a second: voice.wav holds none of it, and the reports
    // say so, where they said the louder part came down less and check of
    // voice.wav warned of a part it does not hold. Where the cuts cut into
    // what stays of it, or moved it, the reports say how long what stays is,
    // at any length, and where it is in voice.wav (`louderLeft`), mapped
    // through the cuts and at the tempo, the pieces a cut joins as one place,
    // up to three places (`more` where there are others), where the take's
    // times lead elsewhere: 0.26 s of a real voice's louder room stayed at
    // 54.02 s of voice.wav while the reports gave 59.02 s of the take, which
    // falls on other words there, and gave voice.wav's place only where
    // under a quarter of a second stayed.
    // A change the reading gives as a range, as where the room changed
    // under a sentence, says no more than that it changed in it: the louder
    // part can reach across all of it, so what stays is counted with the
    // range and said as at most that much (`upTo`), where 7.64 s was given
    // as what stayed, counted from a point the reading's line crossed inside
    // the sentence the room stepped up at the end of. What --length cut from
    // the end of voice.wav holds none of it, and what lay there is not
    // counted, where the reports gave a place past the end of voice.wav and
    // check said to listen there; all of it there or in pauses the cuts took
    // out is said so (`louderEnd`).
    const ranges = change ? change.changes.filter((c) => c.till !== undefined).map((c) => [c.at, c.till]) : [];
    const louderAll = change ? unionOf([...change.louder, ...ranges]).map(([from, to]) => [back(from), back(to, { end: true })]) : [];
    const written = trimmed > 0 ? options.length : Infinity;
    const keptParts = louderAll.flatMap(([from, to]) => keptOf(from, to, all));
    const keptFor = keptParts.reduce((t, [from, to]) => t + to - from, 0);
    const inVoice = mapper(all);
    // Where a cut joins in voice.wav: nowhere (null) where that lies in the
    // end --length cut off, but for a cut that goes to the take's own end.
    const joinOf = (c) => {
      const t = inVoice(c.from) / tempoFactor;
      return t > written - 0.0005 && c.to < end - 0.0005 ? null : t;
    };
    const keptBefore = keptParts.reduce((t, [from, to]) => t + Math.max(0, Math.min(to - from, (written - inVoice(from) / tempoFactor) * tempoFactor)), 0);
    const louderCut = change !== null && keptBefore < UNHEARD;
    const louderEnd = louderCut && keptFor >= UNHEARD;
    const louderLeft = change !== null && !louderCut ? louderLeftOf(louderAll, all, tempoFactor, { end: written, upTo: ranges.length > 0 }) : null;
    const changedLevel = change ? { changesAt: r2(back(changesAt)), changes: change.changes.map((c) => ({ up: c.up, at: r2(back(c.at)), ...(c.till !== undefined ? { till: r2(back(c.till, { end: true })) } : {}) })), learnedIn: change.learnedIn, ...(Number.isFinite(change.level) ? { louder: r1(atGain(change.level, gainOf)) } : {}), ...(louderCut ? { louderCut: true, ...(louderEnd ? { louderEnd: true } : {}) } : {}), ...(louderLeft ? { louderLeft } : {}) } : {};
    // The numbers after, read from what was written.
    const after = await measureRaw(raw);
    // Cut, the take's frames have moved: its digital silence is found again.
    const silentAfter = a.silence ? Uint8Array.from(after.levels, (v) => (v <= -90 ? 1 : 0)) : null;
    const spAfter = speech(after.levels, { absent: isVideo && cuts.length ? maskAfter(absent, cuts, { from: a.map.levels.length, to: after.levels.length }) : isVideo ? absent : null, silent: silentAfter });
    // Each pause as the cuts left it, at the tempo it was brought to: read
    // again from what was written, a pause over a loud steady sound would be
    // read in the shorter stretches of that sound the cuts left around it,
    // and a reader's soft words there could pass for pause.
    const left = between.map((p) => ({ from: 0, to: (p.to - p.from - cuts.reduce((t, c) => t + Math.max(0, Math.min(c.to, p.to) - Math.max(c.from, p.from)), 0)) / tempoFactor }));
    const removed = lengthOf(all);
    // Where clean read the take's words as recorded (see asRecordedWords),
    // where they are in voice.wav, after the cuts and at its tempo, so check
    // of what clean made reads its speech and pauses there: on the cleaned
    // take the bursts ffmpeg 4.4's runs leave of the room read as words. So
    // too over a room that changes level part way (`roomChanges`), whose
    // shortened pauses no longer show what clean read the room's change by
    // (see scan's roomSteps).
    const shifted = mapper(cuts);
    const ends = raw.frames / RATE;
    const changes = !sp.asRecorded && !a.bed && !a.underWords && !a.lines && Boolean(a.spoken && a.spoken.changes);
    // So too where its reading took a click or a keystroke the take as
    // recorded holds for no word (`a.brief`, see speech), which a reading of
    // what it made, where the noise reduction spread it, would take for one
    // in a pause clean kept, where VOICE.md gives that pause whole.
    const clicks = !sp.asRecorded && !changes && !a.bed && !a.underWords && !a.lines && Boolean(a.brief);
    const wordsKept = sp.asRecorded || changes || clicks ? saying.map((x) => ({ from: shifted(x.from) / tempoFactor, to: shifted(x.to) / tempoFactor })).filter((x) => x.to - x.from > 0.005 && x.from < ends).map((x) => [r3(x.from), r3(Math.min(ends, x.to))]) : null;
    // The words that stay, at their times in voice.wav, where a cut or the
    // tempo took or moved one. A words file that times captions has no word's
    // own time to give.
    const timedWords = words && ownTimes(words) ? wordsLeft(words.words, { fillers, asked: asked.cuts, cuts: all, on: read.on, tempo: tempoFactor, end: ends }) : null;
    if (timedWords) fs.writeFileSync(out.file("clean-words.json"), `${toJson({ ...(words.language || english ? { language: words.language || "en" } : {}), words: timedWords }, 1)}\n`);
    const result = {
      voiceoverfit: version,
      kind: "clean",
      input: name,
      // Where the recording is, as a hash (see jobOf): a later clean in this
      // folder tells by it whether it is of the same recording.
      job: { ...job, ...(outputSum ? { outputSum } : {}) },
      file: "voice.wav",
      files: ["voice.wav", ...(timedWords ? ["clean-words.json"] : []), "clean.json", "wave.png", "VOICE.md", ...(info.video ? ["clean.mp4"] : [])],
      ...(timedWords ? { words: "clean-words.json" } : {}),
      video: info.video ? { file: "clean.mp4", cut: cutVideo, ...(cutVideo ? { rate: encoded.rate, encoder: encoded.encoder, ...(encoded.hdr ? { hdr: encoded.hdr } : {}) } : {}), picture: cutVideo ? encoded.encoder : picture.picture, lowered: picture.lowered, ...(Number.isFinite(picture.truePeak) ? { truePeak: picture.truePeak } : {}), ...(picture.over ? { over: true } : {}), ...(still ? { still: true } : {}), ...(beyond !== null ? { ends: r3(beyond) } : {}), ...(lastHeld ? { held: r3(pictureTo) } : {}) } : null,
      length: { before: r3(cutVideo ? end : whole.duration), after: r3(raw.frames / RATE) },
      channels: { input: a.info.audio.channels, sampleRate: a.info.audio.sampleRate, used: a.map.kind },
      loudness: {
        target: options.lufs,
        before: { integrated: r1(a.original.integrated), truePeak: r1(a.original.truePeak), range: r1(a.original.range) },
        after: { integrated: r1(level.after.integrated), truePeak: r1(level.after.truePeak), range: r1(level.after.range) },
        limited: level.limited,
        // A take under 0.4 s has no integrated loudness: it was leveled by
        // its power, to about this.
        ...(level.estimated ? { estimated: { before: r1(level.estimated.before), after: r1(level.estimated.after) } } : {}),
      },
      // The room tone as recorded, and as it would sound at the new loudness
      // had nothing but the level changed, to compare with after.
      // With music or another sound under the voice, `bed` is how far (dB)
      // the quietest of its quiet stretches is under the room tone.
      // A fit's track whose lines hold no steady pause has the room the fit
      // read where that is digital silence, as text to speech leaves it,
      // which no gain brings to a level, as check gives it.
      // Read between the words with its level taken from a stretch before
      // the first word or after the last, `levelFrom` says so (see clean's
      // edgeFloor).
      room: { ...(measured ? { recorded: r1(a.noise), before: r1(roomBefore), cleanedTake: roomAfter === null ? null : r1(roomAfter), after: null, where: a.roomWhere, ...(a.edgeFloor ? { levelFrom: "edges" } : {}), ...changedLevel, ...(a.underWords ? { underWords: a.underWords.level } : {}), ...(nearRoom(a) ? { near: true } : {}), ...(sp.held && sp.rise > 4.05 ? { rise: r1(sp.rise) } : {}), ...laid } : silentByFit ? { recorded: -120, before: -120, cleanedTake: -120, after: null, where: "lines", byFit: a.fit.files ? "line files" : "take", ...laid } : { recorded: null, before: null, after: null, ...(a.bed ? { bed: a.bed.below } : {}), ...(a.onlySilence ? { onlySilence: true } : {}), ...laid }), ...(fitGaps ? { fitGaps: true, ...(!fitSilence && Number.isInteger(laidLinesOf(file, info)) ? { laidLines: laidLinesOf(file, info) } : {}) } : {}) },
      voiceLevel: r1(a.speech.voice),
      hum: a.hum.found ? { hz: a.hum.hz, base: a.hum.base, lines: a.hum.harmonics, before: a.hum.level, after: null, notched: st.notches, ...(a.hum.part ? { part: { ...a.hum.part, from: r2(back(a.hum.part.from)), to: r2(back(a.hum.part.to, { end: true })) } } : {}) } : null,
      sibilance: a.sibilance,
      clipping: { ...clippingOf(a.scan.clips, a.info.audio.channels), first: a.scan.clips.slice(0, 5).map((c) => r3(back(c.time))) },
      steps: st.done,
      skipped: st.skipped,
      // A noise reduction left out for leaving a loud room as it was (see
      // cleanRun) keeps what it was and how far it took the room down.
      // Learned in a stretch before the first word or after the last, where
      // the room was read (see clean's edgeRead), `atEdge`, for check's fix of
      // what it made.
      denoise: st.denoise ? { nr: st.denoise.nr, learnedFrom: st.denoise.sample ? [r3(back(st.denoise.sample.from)), r3(back(st.denoise.sample.to, { end: true }))] : null, bands: st.denoise.bands || null, passes: st.denoise.passes || 1, roomDown: r1(roomDown), ...(edge && edge.reduced ? { atEdge: true } : {}) } : st.left ? { nr: st.left.nr, learnedFrom: [r3(back(st.left.sample.from)), r3(back(st.left.sample.to, { end: true }))], bands: st.left.bands || null, passes: st.left.passes || 1, roomDown: r1(st.left.drop), left: true } : null,
      ...(st.uneven ? { uneven: true } : {}),
      deess: st.deess,
      // The silence a cut of a take's ends leaves before the first word or
      // after the last (`left`), for VOICE.md to say how much went where a
      // --length took only part of it.
      // A cut of the stretch before the first word or after the last says
      // how far under the voice its loudest moment sat as recorded
      // (`under`, see loudestIn) and, where the room was measured in sound,
      // how far over the room tone, or under it (`overRoom`), or that it was
      // digital silence. Where a hum was found, that moment is read with
      // the hum's lines in it, so it is held to the room as read with them
      // (`withHum`): held to the room under the hum, read through its
      // notches, the room and its hum alone at the ends sat 10 dB over it.
      // Each says where it joins in voice.wav (`at`, see joinOf), and one of
      // a cut video that lies past its picture's end that nothing of it was
      // shown (`shown`): it joins in voice.wav alone, or under the last frame
      // where that is held.
      cuts: all.map((c) => {
        const join = joinOf(c);
        const own = c.kind === "head" || c.kind === "tail" ? c.own : null;
        const top = own ? loudestIn(a, own.from, own.to) : null;
        const heard = own && a.roomHeard && (a.roomHeard.from === undefined || (own.from < a.roomHeard.to && own.to > a.roomHeard.from)) ? a.roomHeard.level : null;
        const room = heard !== null ? heard : a.noise;
        const level = !own ? {} : top === null ? { silent: true } : { under: r1(a.speech.voice - top), ...(measured && a.noise > -100 ? { overRoom: r1(top - room), ...(heard !== null ? { withHum: true } : {}) } : {}) };
        return { from: r3(c.from), to: r3(c.to), seconds: r3(c.to - c.from), kind: c.kind, at: join === null ? null : r3(Math.min(ends, join)), ...(cutVideo && c.a >= grid.frames ? { shown: false } : {}), ...(own && Number.isFinite(own.left) ? { left: r3(own.left) } : {}), ...level };
      }),
      // Each stretch --cut asked out, as asked and as cut, in the take's time:
      // the edges no pause was found near, with the words beside one where a
      // words file gave them, and the nearest pauses where nothing of it was
      // left to cut.
      asked: asked.placed.map((s) => ({ asked: s.asked, from: s.from === null ? null : r3(s.from), to: s.to === null ? null : r3(s.to), edges: s.edges, ...(s.words ? { words: s.words } : {}), ...(s.near ? { near: s.near.map((p) => ({ from: r3(p.from), to: r3(p.to) })) } : {}) })),
      pauses: { max: cutPauses ? maxPause : null, longestBefore: r2(longestOf(told.pauses)), longestAfter: r2(longestOf(left)), removed: r2(removed), ...(unclear ? { asChecked: true } : {}) },
      fillers: words ? { file: path.basename(options.words), language: words.language, english, timed: words.words.some((w) => w.estimated) ? "per caption" : "per word", found: english ? words.words.filter(isFiller).length : 0, cut: fillers.map((f) => ({ text: f.text, from: r3(back(f.from)), to: r3(back(f.to, { end: true })) })) } : null,
      fit: options.length !== undefined ? { asked: options.length, pauses: fitPauses === null ? null : r2(fitPauses), ...(softCut ? { softEnds: "cut" } : {}), tempo: Math.round(tempoFactor * 1000) / 1000, padded: r2(padded), trimmed: r2(trimmed), ...(warnings.some((w) => /^voice\.wav was cut at/.test(w)) ? { lost: true } : {}) } : null,
      speech: { share: Math.round((wordsKept ? wordsKept.reduce((t, x) => t + x[1] - x[0], 0) / Math.max(ends, 1e-9) : spAfter.share) * 100) / 100, ...(wordsKept ? { spans: wordsKept, ...(changes ? { roomChanges: true } : clicks ? { clicks: true } : { asRecorded: true }) } : {}) },
      // The run's settings, as its flags give them, so CHECK.md can give the
      // same clean again with one step put back or one pause bound changed,
      // to be run where the take is: the words file and this folder as paths
      // from the take's folder, which name no home folder (none for one on
      // another drive).
      settings: { lufs: options.lufs, maxPause, length: options.length !== undefined ? options.length : null, maxSpeed: options.maxSpeed || 1.1, words: options.words ? fromTake(file, options.words) : null, cut: options.cut ? options.cut.text : null, keep: options.keep ? options.keep.text : null, out: fromTake(file, out.dir), skip: [...skip], ...(options.soundTracks ? { soundTracks: tracksText(options.soundTracks) } : {}) },
      warnings,
      notes,
    };
    // What this clean says of the voice.wav it wrote, its room tone and its
    // hum after, in VOICE.md, its summary, its picture and clean.json, is
    // what check's reading of that voice.wav gives, by check's own code and
    // bounds, with this clean.json beside it: digital silence, a level, or
    // not measured (D23 of the v10 decisions). Its own reading of the same
    // stretches of the cleaned take, before any cut, which its denoise step
    // goes by, stays in clean.json for check's reading to go by
    // (`cleanedTake`, see voice-check's readOptions and roomOf), but is
    // given nowhere as the room of voice.wav: a take with a hum under its
    // room had -71 dBFS after there while check of the same voice.wav,
    // nothing cut from it, read -89 dBFS, and a bound of its own, -85 dBFS,
    // gave digital silence after where check read a room at -91 dBFS and
    // passed it.
    const said = await roomReadOf(out.file("voice.wav"), { made: cleanMade(JSON.parse(JSON.stringify(result))), fit: (written) => fitOf(out.file("voice.wav"), written) });
    // An ffmpeg or ffprobe that will not open the voice.wav this clean
    // wrote, as one kept to formats without WAV, gives check of it nothing
    // to read: the room tone and the hum after are not measured, and a note
    // says why, naming the program that refused it (v12 fifth round, item 0
    // of the v12 fourth rechecks; v12 sixth round, item 4 of the v12 fifth).
    if (said.unread) notes.push(unreadNote({ hum: Boolean(result.hum), tool: said.unread }));
    const roomRead = said.room === null ? null : said.room <= -100 ? -120 : said.room;
    result.room.after = roomRead === null ? null : r1(roomRead);
    // Where check hears a hum after on the other base than the one this
    // clean notched, that base is kept with it (`afterBase`), so VOICE.md
    // and the summary say whose level it is, where a take over a 50 Hz hum
    // and a quieter 60 Hz one gave check's 60 Hz hum after as the 50 Hz
    // hum's level (v11 round, beside item 0 of its first rechecks).
    if (result.hum) {
      result.hum.after = said.hum.found ? said.hum.level : null;
      if (said.hum.found && said.hum.base !== result.hum.base) result.hum.afterBase = said.hum.base;
      if (!said.hum.found && !said.hum.measured) result.hum.afterNotMeasured = true;
    }
    // VOICE.md and the summary show check's reading of the room rounded
    // once, as check's row shows it, clean.json keeping it to the tenth:
    // rounded from that tenth, a room check read at -58.53 dBFS read -58
    // there beside check's -59 (v11 round, item 2 of its first rechecks).
    // The room as recorded is the take's own reading, which check of the
    // take reads too, rounded once as well, where it read -39 dBFS from
    // clean.json's -39.5 beside check's -40 (v12 round, item 3 of the v11
    // second rechecks).
    fs.writeFileSync(out.file("VOICE.md"), cleanMarkdown(result, { inLine: inLinePause(a), after: roomRead, unread: Boolean(said.unread), recorded: Number.isFinite(result.room.recorded) && Number.isFinite(a.noise) && result.room.recorded === r1(a.noise) ? a.noise : undefined }));
    const joints = all.map(joinOf).filter((t) => t !== null).map((t) => Math.min(t, written));
    // The picture's header in the words the summary and VOICE.md use.
    const est = result.loudness.estimated && result.loudness.after.integrated === null ? result.loudness.estimated : null;
    const loudness = `${Number.isFinite(a.original.integrated) ? `${r1(a.original.integrated)}` : est ? "TOO SHORT TO MEASURE" : "SILENT"} -> ${est ? `ABOUT ${Math.round(est.after)} LUFS BY ITS POWER` : `${r1(level.after.integrated)} LUFS`}`;
    // "Not heard" only where no room is heard after either, where it opened a
    // header whose after check of the same voice.wav passed as a room (D23).
    // Before as the take's own reading gave it (see report's leveled, D25 of
    // the v11 decisions).
    const before = leveled(result.room.before, result.room.recorded).toUpperCase();
    const room = !(measured && roomRead !== null) ? (a.bed ? "   ROOM NOT MEASURED, A SOUND UNDER THE VOICE" : "") : silentAsRecorded(result.room.before, result.room.recorded) ? (roomRead <= -100 ? "   ROOM NOT HEARD: DIGITAL SILENCE, BEFORE AND AFTER" : `   ROOM DIGITAL SILENCE BEFORE, ${dbfs(roomRead).toUpperCase()} AFTER`) : roomRead <= -100 ? `   ROOM ${before} BEFORE, DIGITAL SILENCE AFTER` : `   ROOM ${before} -> ${dbfs(roomRead).toUpperCase()} AT THE NEW LOUDNESS`;
    const info1 = `${loudness}${room}${a.hum.found && st.notches.length ? `   ${a.hum.base} HZ HUM NOTCHED` : ""}${all.length ? `   ${r2(removed)} S CUT` : ""}`;
    // Where a cut video's picture goes on after its sound, so does the strip,
    // silent, with the cuts that lie there.
    const silent = cutVideo ? Math.max(0, Math.round(end / STEP) - whole.scan.peak.length) : 0;
    const peaks = silent ? new Float32Array(whole.scan.peak.length + silent).fill(-120) : whole.scan.peak;
    if (silent) peaks.set(whole.scan.peak);
    fs.writeFileSync(
      out.file("wave.png"),
      cleanWave({
        name,
        title: isVideo ? "SOUND CLEANED" : "CLEANED",
        info: info1,
        before: { peaks, seconds: silent ? end : whole.duration, room: measured ? result.room.recorded : null },
        after: { peaks: after.peaks, seconds: raw.frames / RATE, room: measured ? roomRead : null, joints },
        cuts: all,
      }),
    );
    // clean.json last, with the size and a hash of every file the clean
    // wrote and of itself (see out's writeReport).
    await out.report("clean.json", result, result.files);
    // Whose fit or clean this one replaces is told as the files go in, so
    // one that ended there while this clean worked is named too.
    const folder = await out.finish({ kind: "clean", job, names: { input: name } });
    return { dir: out.dir, result, folder, roomAfter: roomRead };
  } catch (err) {
    // The recording goes first, so its descriptor is free for the removal
    // of the work folder (kit-lessons 5.25).
    await releaseAll();
    out.abort();
    throw err;
  }
}

module.exports = { cleanVoice, planClean, cleanName, measureRaw, merge, pauseCutsTo, stepNames, otherTake, louderLeftOf, lengthRefusal, maxSeconds, NAMES, PAD_MOST };
