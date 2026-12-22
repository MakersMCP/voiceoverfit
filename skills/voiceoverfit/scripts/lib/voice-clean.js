"use strict";

// voiceoverfit clean: one recording or text-to-speech take, cleaned with
// classic filters, its long pauses cut to a maximum (and its fillers, given
// word times that keep them), fitted to a length when asked, and set to a
// loudness. A video's sound is cleaned in place and put back under it.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, MARK, markTail, markRead, probe, writeWav } = require("./ffmpeg");
const { analyse, edgeRead, raisedBetween, levelChange, louderEnds, oneRoomAtEnds, settings, cleanRun, denoised, inLinePause, humUnlooked, humUnheard, UNHEARD, NO_PAUSE, NO_ROOM_READ, ONLY_SILENCE, fitLinesNote, STEPS } = require("./clean");
const { speech, nearRoom, spansOf, fitRoom, louderNear, ownQuiet, STEP, HOP, PAUSE_UNDER_VOICE, NEAR_VOICE } = require("./scan");
const { applyCuts, collect, mapper, keptOf, unionOf, tempo, tighten } = require("./edit");
const { normalize } = require("./level");
const { Sink } = require("./raw");
const { readWords, isFiller, fillerOf, isEnglish } = require("./words");
const { mux } = require("./mux");
const { slug, claim, defaultDir, stage, jobOf, earlierRun, NAMES: OUT_NAMES } = require("./out");
const { cleanWave } = require("./draw");
const { wordsOf } = require("./text");
const { cleanMarkdown, edgeNote, streamsLine, gapsNote, pictureEndNote, clippingOf, unreadNote, r1, r2, r3, sec, dbfs, leveled, silentAsRecorded, list, linkNotes, STRETCH } = require("./report");
const { ArgumentError } = require("./errors");
const { releaseAll, GIVEN } = require("./media");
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
// followed where the take decodes to more.
function lengthRefusal(name, take, length, { stated = false } = {}) {
  const most = Math.floor((take + PAD_MOST) * 100) / 100;
  return `--length ${sec(length)} is more than a minute longer than ${name} (${sec(take)}${stated ? " as its file states it" : ""}), and clean makes up the difference with silence at the end: give a --length ${stated ? "no more than a minute longer than the length its file states" : `of ${sec(most)} or less`}${take < FIT_MOST - PAD_MOST ? ", or lay the take on a longer timeline with a fit, whose --length goes to 30 minutes" : ""}.`;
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
// dry run too, as the file states it for its first sound stream (`stated`),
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
  const upto = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) upto[i + 1] = upto[i] + (on[i] ? 1 : 0);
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
// their own amounts.
function pauseCutsTo(sp, duration, { max, level = Infinity, head = 0.3, tail = 0.5 }) {
  const cuts = [];
  if (sp.spans.length && sp.head > head + 0.05) cuts.push({ from: 0, to: sp.head - head, kind: "head", left: head });
  const keepAt = Math.min(max > 0 ? max : Infinity, level);
  for (const p of sp.pauses) {
    if (p.to - p.from > keepAt + 0.02) cuts.push({ from: p.from + keepAt / 2, to: p.to - keepAt / 2, kind: "pause" });
  }
  if (sp.spans.length && sp.tail > tail + 0.05) cuts.push({ from: duration - sp.tail + tail, to: duration, kind: "tail", left: tail });
  return cuts;
}

// The longest of a take's pauses, in seconds, 0 when it has none: taken
// one by one, as a long recording can have more of them than a spread into
// one call takes.
const longestOf = (pauses) => pauses.reduce((m, p) => Math.max(m, p.to - p.from), 0);

// Overlapping cuts become one.
function merge(cuts) {
  const sorted = cuts.filter((c) => c.to - c.from > 0.001).sort((a, b) => a.from - b.from);
  const out = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.from <= last.to + 0.03) {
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

// What clean can tell before any sound is read: the recording, whether it
// is a video, the words file, and the folder. The dry run makes the same.
async function planClean(input, options) {
  const file = path.resolve(input);
  const name = path.basename(file);
  const most = maxSeconds();
  const info = await probe(file, GIVEN);
  if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${name}`);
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
  if (isVideo && options.length !== undefined) throw new ArgumentError(`${name} is a video: cutting its sound to --length would leave the picture out of step. Give the sound alone as an audio file.`);
  // --length makes up with silence at the end what the take, its pauses
  // shortened and its tempo raised, falls short of, up to a minute more
  // than the take is long (PAD_MOST): a 15 s take given four hours wrote a
  // voice.wav of 4 GB in two minutes, more than a service that runs clean
  // for others keeps free. A fit lays a take on a longer timeline. Held to
  // the length the file states for its first sound stream, which clean
  // reads, where the file's own length took a longer second stream, or a
  // Matroska Duration of four hours, for the take's; once the take is read,
  // again to the length it decodes to (see cleanVoice), as an MP3's Xing
  // header can state more frames than it holds. So is a take longer than
  // VOICEOVERFIT_MAX_SECONDS, where that is set.
  heldTo(name, info.audio.duration, { length: options.length, most, stated: true });
  if (isVideo && options.words) throw new ArgumentError(`${name} is a video: cutting fillers out of its sound would leave the picture out of step. Give the sound alone as an audio file.`);
  const dir = options.out || defaultDir(`voiceoverfit-clean-${cleanName(file)}`, "clean");
  const writes = ["voice.wav", "clean.json", "wave.png", "VOICE.md", ...(info.video ? ["clean.mp4"] : [])];
  const plan = await claim(dir, { kind: "clean", writes, inputs: [file, options.words] });
  const words = options.words ? readWords(path.resolve(options.words), { fillers: true }) : null;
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

// A level (dB) at a gain: digital silence stays digital silence, whatever
// the gain, which would have it read as a level in a quiet take.
const atGain = (level, gain) => (level <= -100 ? level : level + gain);

// A path from the folder of the take `file`, in forward slashes, as a
// command run there takes it; null when it is on another drive.
function fromTake(file, to) {
  const rel = path.relative(path.dirname(file), path.resolve(to));
  return path.isAbsolute(rel) ? null : rel.split(path.sep).join("/") || ".";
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
  const { file, name, info, isVideo, still, plan, words, job, most, links } = await planClean(input, options);
  const english = words ? isEnglish(words) : false;
  const skip = options.skip || [];
  // A fit's voice.wav has the silence the fit laid between its lines, which
  // is no room of the take's (see fitOf).
  const a = await analyse(file, { log, info, fit: fitOf(file, info) });
  // A track a voiceoverfit report beside it says changed since that run
  // wrote it, which is read as a take (see voice-check's changedSince).
  const changed = changedSince(file);
  // The take as it decodes, held to the bounds planClean held the length
  // its file states to, before anything is written: an MP3 whose Xing
  // header states more frames than it holds, or a Matroska file whose
  // stream says so, passed them, and a clean of 15 s of sound given 300
  // wrote 286 s of silence.
  heldTo(name, a.duration, { length: options.length, most });
  if (a.silent) {
    // What a fit or a clean made over a loud steady sound it left in, its
    // words less than 10 dB over that sound: said so, as no muted file.
    const by = fitOf(file, info) ? "the fit" : (madeBy(file, info) || {}).by === "clean" ? "voiceoverfit clean" : null;
    const sounding = a.scan.samplePeak.some((p) => p > -60);
    if (by && sounding) throw new Error(`${name} holds no voice that stands out: nothing in it rises 10 dB over its own background, as words can sit over a loud steady sound that ${by} left in, and a clean of it cannot tell them from that sound. voiceoverfit check of ${name} says what to do`);
    // One whose sound rises over the steady sound under it in places (see
    // analyse's `faint`): a voice that does not stand out, no muted file.
    if (a.faint) throw new Error(`${name} holds no voice that stands out: nothing in it rises 10 dB over the steady sound under it, as words can sit that near a loud fan or noise, and a clean of it cannot tell them from that sound. A quieter room, or a speech model made for it, gives words that stand out`);
    throw new Error(`${name} holds no voice: it is silent, or nothing in it rises above its own background`);
  }
  // Word times of another take, or of another recording of this one, put
  // its fillers where this take speaks other words, and are refused (see
  // otherTake).
  if (words && words.words.length) {
    const other = otherTake(words.words, (a.spoken || a.speech).on);
    const named = path.basename(options.words);
    if (other && other.by === "words") throw new ArgumentError(`${named} puts its words where ${name} does not speak them: ${Math.round(other.share * 100)} % of their time falls on its speech, hardly more than anywhere in it would, so its fillers would be cut from other words. Give the words file of that take.`);
    // A take's own words read so too where a filler the words file leaves
    // out, or a breath, sits in most of those pauses (see pausesOn).
    if (other) throw new ArgumentError(`${named} puts its words where ${name} does not speak them: ${Math.round(other.share * 100)} % of the pauses between its words fall where ${name} speaks, as another take's would, so its fillers would be cut from other words. A take's own words read so too where a filler they leave out, or a breath, sits in most of those pauses. Give the words file of that take, or clean ${name} without --words, which cuts no filler.`);
  }
  const st = settings(a, { skip });
  const out = stage(plan);
  try {
    // Past two minutes the take goes through the work folder at each step,
    // so it is never held whole, as a fit does with a long timeline.
    const long = a.duration > 120;
    const named = stepNames(st);
    log(`Cleaning: ${named.length ? named.join(", ") : st.skipped.length ? `nothing, with ${list(st.skipped)} left out` : "nothing needed"}`);
    // A noise reduction that left a loud room as it was is left out (see
    // cleanRun), so the pauses are read where soft words keep their level.
    const cleaned = await cleanRun(a, st, { file: long ? out.tempFile("clean.f32") : null });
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
    // VOICE.md's room sentence gives. A video's sound keeps the picture's
    // timeline, so its way out trims the video itself, picture and sound
    // together, or its sound alone, cleaned on its own: trimmed alone, it
    // would move against the picture.
    const edge = measured ? edgeRead(a, st) : null;
    if (edge) notes.push(edgeNote({ video: isVideo }));
    // A take no hum search listened in: said (see clean's humUnlooked).
    if (humUnheard(a, skip)) notes.push(humUnlooked(a));

    // Cuts in time, never in a video's sound.
    let cuts = [];
    let fillers = [];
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
    // What --length brought the pauses down to, under --max-pause.
    let fitPauses = null;
    const maxPause = options.maxPause !== undefined ? options.maxPause : 1;
    const asked = !isVideo && !skip.includes("pauses") && (maxPause > 0 || options.length !== undefined);
    const cutPauses = !isVideo && !skip.includes("pauses") && maxPause > 0 && !unclear;
    // Said once --length has done what it does (see below).
    const unclearNote = unclear && asked ? `The voice rises ${sp.voice - sp.room >= 10 ? `only ${Math.round(sp.voice - sp.room)} dB` : "less than 10 dB"} over the steady sound under it once cleaned, too little to tell its soft words from that sound, so no pause was cut, nor what comes before the first word or after the last` : null;
    if (unclearNote) notes.push(unclearNote);
    // Over a room that changes level part way whose louder part sits within
    // about 12 dB of the voice once cleaned, or as recorded where the cleaned
    // take shows no such change, a pause there cannot be told from the words
    // (see scan's louderNear).
    const loudRead = !cutPauses || a.bed || a.underWords || !(a.spoken && a.spoken.changes) ? null : heard.rooms ? (louderNear(heard) ? heard : null) : louderNear(a.spoken) ? a.spoken : null;
    if (isVideo) notes.push("The sound belongs to a video, so nothing was cut from it: its pauses and its length stay, in step with the picture.");
    const streams = streamsLine(name, info, info.video ? "clean.mp4" : null);
    if (streams) notes.push(streams);
    if (still) notes.push(`${name}'s picture is a still (${info.video.frames === 1 ? "one frame" : "a single image"}), so its sound was cleaned as a recording, its pauses cut as for any take, and clean.mp4 has that picture over the clean sound, as long as voice.wav.`);
    // A start a few milliseconds late is a codec's priming (Opus in WebM or
    // MKV skips 7 ms), not worth a note: one frame of the picture is, or 20 ms.
    const frame = info.video && info.video.fps > 0 ? 1 / info.video.fps : 0.04;
    const late = isVideo && a.info.audio.offset >= Math.max(0.02, frame) - 1e-6 ? a.info.audio.offset : 0;
    const gaps = isVideo ? a.scan.gaps.filter((g) => g.from > 0) : [];
    if (late) notes.push(`The sound starts ${r2(late)} s after the picture, so voice.wav starts with ${r2(late)} s of silence and lines up with it.`);
    // A sound that starts before the picture starts the timeline, and the
    // picture keeps its place after it in clean.mp4.
    const early = isVideo && info.video.offset >= Math.max(0.02, frame) - 1e-6 ? info.video.offset : 0;
    if (early) notes.push(`The sound starts ${r2(early)} s before the picture, so voice.wav does too, and in clean.mp4 the picture starts ${r2(early)} s in, where ${name} has it.`);
    if (gaps.length) notes.push(gapsNote(gaps, a.duration));
    if (words && !english) {
      notes.push(`${path.basename(options.words)} ${words.language ? `says the take is in ${words.language}` : "does not read as English"}, so no filler was cut: um and er are words in German and Portuguese, and er in Danish and Norwegian. Only an English take has its fillers cut.`);
    } else if (words) {
      const found = words.words.filter(isFiller);
      // An SRT or VTT has a time for each caption, not each word: where a
      // filler is inside one is a guess, and cutting there cuts speech.
      const guessed = found.length && found.some((w) => w.estimated);
      if (guessed) notes.push(`${path.basename(options.words)} is ${words.source === "vtt" ? "a VTT" : "an SRT"} file, which gives a time for each caption and not for each word, so where its ${found.length === 1 ? "filler" : `${found.length} fillers`} (${list([...new Set(found.map((w) => fillerOf(w.text)))])}) ${found.length === 1 ? "falls" : "fall"} is not known and none was cut. A JSON words file with a start and an end for each word, from a speech-to-text model that keeps fillers, is needed for that.`);
      else fillers = found.map((w) => ({ from: snap(cleaned.levels, w.start, -1), to: snap(cleaned.levels, w.end, 1), kind: "filler", text: w.text }));
      if (!found.length) notes.push(`${path.basename(options.words)} has no um or uh in it, so no filler was cut. Many speech-to-text models leave them out; one that keeps them is needed.`);
    }
    if (!isVideo) {
      // Fillers out first, so the pauses on either side of one join up.
      const out = (r) => {
        if (!fillers.length) return r;
        const on = Uint8Array.from(r.on);
        for (const f of fillers) for (let i = Math.floor(f.from / STEP); i < Math.ceil(f.to / STEP) && i < on.length; i++) on[i] = 0;
        return { ...r, ...spansOf(on) };
      };
      const joined = out(atEnds);
      saying = joined.spans;
      // Where no pause can be told, the pauses kept are those check reads.
      between = unclear ? out(told).pauses : joined.pauses;
      cuts = merge([...(cutPauses ? pauseCutsTo(joined, a.duration, { max: maxPause }) : []), ...fillers]);
      let length = a.duration - cuts.reduce((s, c) => s + (c.to - c.from), 0);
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
        if (t.removed > 0 || fromHead > 0 || fromTail > 0) {
          if (t.removed > 0) fitPauses = t.level;
          cuts = merge([...pauseCutsTo(joined, a.duration, { max: cutPauses ? maxPause : 0, level: t.removed > 0 ? t.level : Infinity, head: cutPauses || fromHead > 0 ? head0 - fromHead : Infinity, tail: cutPauses || fromTail > 0 ? tail0 - fromTail : Infinity }), ...fillers]);
          length = a.duration - cuts.reduce((s, c) => s + (c.to - c.from), 0);
        }
        if (length > options.length + 0.005) {
          const want = length / options.length;
          tempoFactor = Math.min(options.maxSpeed || 1.1, want);
          if (want > tempoFactor + 0.001) {
            held = true;
            const more = tempoFactor < 1.25 - 1e-9 ? ", or allow more with --max-speed (up to 1.25)" : "";
            const pauses = unclear ? "with its pauses kept, since none can be told from the sound under the words," : "with every pause at a quarter of a second";
            warnings.push(`It does not fit in ${r2(options.length)} s: ${pauses} and the tempo up by ${Math.round((tempoFactor - 1) * 100)} %, it is ${r2(length / tempoFactor)} s. Make the take shorter${more}.`);
          }
        }
      }
    }
    // Where a pause there was kept whole, VOICE.md gives the longest pause
    // after as a second all the same, and a note names it: one of the room's
    // own quiet stretches in that part (see scan's ownQuiet), of that reading
    // and between the first word and the last, over a second and a quarter,
    // of which the cuts took under a quarter of a second (a note that said so
    // where every pause of that part was cut misled).
    if (loudRead && !isVideo) {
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
      log(`Cutting ${cuts.length} ${cuts.length === 1 ? "stretch" : "stretches"} (${r2(cuts.reduce((s, c) => s + c.to - c.from, 0))} s)`);
      raw = next(await collect(applyCuts(raw, cuts), new Sink({ file: long ? out.tempFile("cut.f32") : null })), raw);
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
        const sink = new Sink({ file: long ? out.tempFile("padded.f32") : null });
        for await (const chunk of raw.chunks()) sink.write(chunk);
        sink.write(new Float32Array(want - have));
        raw = next(sink.close(), raw);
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
        if (held || lastWord > options.length + 0.005) warnings.push(`voice.wav was cut at ${r2(options.length)} s, so its last ${r2(trimmed)} s are missing.`);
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
    const timed = !cuts.length && tempoFactor <= 1.0005 && options.length === undefined;
    const kept = sat && timed ? (sat.by === "fit" ? fitMark(file, info, st, sat) : CLEAN_MARK) : "";
    // A fit without a video put the voice on the timeline of its cues alone.
    const on = sat && sat.by === "fit" && sat.video === false ? "the timeline of its cues" : "a video's timeline";
    if (sat && !timed) warnings.push(`${name} sat on ${on} (${sat.report ? `the ${sat.report} next to it` : "the mark voiceoverfit wrote on it"} says so), and this clean cut it in time, so what comes after each cut has moved off its cue. --max-pause 0 without --length or --words keeps its timing.`);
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
    const mark = isVideo ? CLEAN_MARK : kept;
    await writeWav(raw.data || raw.file, out.file("voice.wav"), { channels: 1, stereo: true, comment: mark });
    // What it wrote, its size and a hash of all of it (`outputSum`, see
    // cues' wholeSumOf): a fit on the mix.mp4 of the fit whose voice.wav
    // this cleans takes this voice.wav as that fit's own voice only while it
    // holds the same (see voice-check's fitOwnVoice). Read without holding
    // the main thread, so a stop is heard meanwhile (see cues' writtenSumOf).
    const outputSum = await writtenSumOf(out.file("voice.wav"));
    let picture = null;
    // Where clean.mp4 ends: with the picture, whatever the length of its
    // sound, or for a still, with the clean sound. A sound that runs on past
    // the picture is in voice.wav whole, and said so.
    const pictureEnd = isVideo ? info.video.end || info.duration : null;
    const beyond = isVideo && a.duration > pictureEnd + Math.max(0.1, frame) ? pictureEnd : null;
    if (beyond !== null) notes.push(pictureEndNote(beyond, a.duration, gaps));
    // A still's chapters mark times in the recording: once something is cut
    // before the end, or the tempo is raised, they no longer hold, and
    // clean.mp4 leaves them out. A video's sound keeps its timeline, and
    // its chapters with it.
    const cutBefore = cuts.some((c) => c.kind !== "tail");
    const faster = tempoFactor > 1.0005;
    const chapters = !(still && info.chapters > 0 && (cutBefore || faster));
    if (!chapters) notes.push(`clean.mp4 leaves out ${name}'s ${info.chapters === 1 ? "chapter, since" : `${info.chapters} chapters, since`} ${cutBefore && faster ? "the cuts and the faster tempo" : cutBefore ? "the cuts" : "the faster tempo"} moved what ${info.chapters === 1 ? "it marks" : "they mark"}.`);
    if (info.video) {
      log("Putting the clean sound back under the picture");
      picture = await mux(file, out.file("voice.wav"), out.file("clean.mp4"), { seconds: still ? raw.frames / RATE : pictureEnd, comment: mark, ceiling: -1, chapters, ...(still ? {} : { start: info.start, pictureAt: info.video.offset }) });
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
    const louderAll = change ? unionOf([...change.louder, ...ranges]) : [];
    const written = trimmed > 0 ? options.length : Infinity;
    const keptParts = louderAll.flatMap(([from, to]) => keptOf(from, to, cuts));
    const keptFor = keptParts.reduce((t, [from, to]) => t + to - from, 0);
    const inVoice = mapper(cuts);
    const keptBefore = keptParts.reduce((t, [from, to]) => t + Math.max(0, Math.min(to - from, (written - inVoice(from) / tempoFactor) * tempoFactor)), 0);
    const louderCut = change !== null && keptBefore < UNHEARD;
    const louderEnd = louderCut && keptFor >= UNHEARD;
    const louderLeft = change !== null && !louderCut ? louderLeftOf(louderAll, cuts, tempoFactor, { end: written, upTo: ranges.length > 0 }) : null;
    const changedLevel = change ? { changesAt: r2(changesAt), changes: change.changes.map((c) => ({ up: c.up, at: r2(c.at), ...(c.till !== undefined ? { till: r2(c.till) } : {}) })), learnedIn: change.learnedIn, ...(Number.isFinite(change.level) ? { louder: r1(atGain(change.level, gainOf)) } : {}), ...(louderCut ? { louderCut: true, ...(louderEnd ? { louderEnd: true } : {}) } : {}), ...(louderLeft ? { louderLeft } : {}) } : {};
    // The numbers after, read from what was written.
    const after = await measureRaw(raw);
    // Cut, the take's frames have moved: its digital silence is found again.
    const silentAfter = a.silence ? Uint8Array.from(after.levels, (v) => (v <= -90 ? 1 : 0)) : null;
    const spAfter = speech(after.levels, { absent: isVideo ? absent : null, silent: silentAfter });
    // Each pause as the cuts left it, at the tempo it was brought to: read
    // again from what was written, a pause over a loud steady sound would be
    // read in the shorter stretches of that sound the cuts left around it,
    // and a reader's soft words there could pass for pause.
    const left = between.map((p) => ({ from: 0, to: (p.to - p.from - cuts.reduce((t, c) => t + Math.max(0, Math.min(c.to, p.to) - Math.max(c.from, p.from)), 0)) / tempoFactor }));
    const removed = cuts.reduce((s, c) => s + (c.to - c.from), 0);
    // Where clean read the take's words as recorded (see asRecordedWords),
    // where they are in voice.wav, after the cuts and at its tempo, so check
    // of what clean made reads its speech and pauses there: on the cleaned
    // take the bursts ffmpeg 4.4's runs leave of the room read as words. So
    // too over a room that changes level part way (`roomChanges`), whose
    // shortened pauses no longer show what clean read the room's change by
    // (see scan's roomSteps).
    const shifted = mapper(cuts);
    const end = raw.frames / RATE;
    const changes = !sp.asRecorded && !a.bed && !a.underWords && !a.lines && Boolean(a.spoken && a.spoken.changes);
    // So too where its reading took a click or a keystroke the take as
    // recorded holds for no word (`a.brief`, see speech), which a reading of
    // what it made, where the noise reduction spread it, would take for one
    // in a pause clean kept, where VOICE.md gives that pause whole.
    const clicks = !sp.asRecorded && !changes && !a.bed && !a.underWords && !a.lines && Boolean(a.brief);
    // A video's sound is cut nowhere, so its words are where the reading
    // has them, in its own time (the time of voice.wav and clean.mp4).
    const wordsKept = sp.asRecorded || changes || clicks ? saying.map((x) => ({ from: shifted(x.from) / tempoFactor, to: shifted(x.to) / tempoFactor })).filter((x) => x.to - x.from > 0.005 && x.from < end).map((x) => [r3(x.from), r3(Math.min(end, x.to))]) : null;
    const result = {
      voiceoverfit: version,
      kind: "clean",
      input: name,
      // Where the recording is, as a hash (see jobOf): a later clean in this
      // folder tells by it whether it is of the same recording.
      job: { ...job, ...(outputSum ? { outputSum } : {}) },
      file: "voice.wav",
      files: ["voice.wav", "clean.json", "wave.png", "VOICE.md", ...(info.video ? ["clean.mp4"] : [])],
      video: info.video ? { file: "clean.mp4", picture: picture.picture, lowered: picture.lowered, ...(Number.isFinite(picture.truePeak) ? { truePeak: picture.truePeak } : {}), ...(picture.over ? { over: true } : {}), ...(still ? { still: true } : {}), ...(beyond !== null ? { ends: r3(beyond) } : {}) } : null,
      length: { before: r3(a.duration), after: r3(raw.frames / RATE) },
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
      hum: a.hum.found ? { hz: a.hum.hz, base: a.hum.base, lines: a.hum.harmonics, before: a.hum.level, after: null, notched: st.notches, ...(a.hum.part ? { part: a.hum.part } : {}) } : null,
      sibilance: a.sibilance,
      clipping: { ...clippingOf(a.scan.clips, a.info.audio.channels), first: a.scan.clips.slice(0, 5).map((c) => r3(c.time)) },
      steps: st.done,
      skipped: st.skipped,
      // A noise reduction left out for leaving a loud room as it was (see
      // cleanRun) keeps what it was and how far it took the room down.
      // Learned in a stretch before the first word or after the last, where
      // the room was read (see clean's edgeRead), `atEdge`, for check's fix of
      // what it made.
      denoise: st.denoise ? { nr: st.denoise.nr, learnedFrom: st.denoise.sample ? [r3(st.denoise.sample.from), r3(st.denoise.sample.to)] : null, bands: st.denoise.bands || null, passes: st.denoise.passes || 1, roomDown: r1(roomDown), ...(edge && edge.reduced ? { atEdge: true } : {}) } : st.left ? { nr: st.left.nr, learnedFrom: [r3(st.left.sample.from), r3(st.left.sample.to)], bands: st.left.bands || null, passes: st.left.passes || 1, roomDown: r1(st.left.drop), left: true } : null,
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
      cuts: cuts.map((c) => {
        const end = c.kind === "head" || c.kind === "tail";
        const top = end ? loudestIn(a, c.from, c.to) : null;
        const heard = a.roomHeard && (a.roomHeard.from === undefined || (c.from < a.roomHeard.to && c.to > a.roomHeard.from)) ? a.roomHeard.level : null;
        const room = heard !== null ? heard : a.noise;
        const level = !end ? {} : top === null ? { silent: true } : { under: r1(a.speech.voice - top), ...(measured && a.noise > -100 ? { overRoom: r1(top - room), ...(heard !== null ? { withHum: true } : {}) } : {}) };
        return { from: r3(c.from), to: r3(c.to), seconds: r3(c.to - c.from), kind: c.kind, ...(end && Number.isFinite(c.left) ? { left: r3(c.left) } : {}), ...level };
      }),
      pauses: { max: cutPauses ? maxPause : null, longestBefore: r2(longestOf(told.pauses)), longestAfter: r2(longestOf(left)), removed: r2(removed), ...(unclear ? { asChecked: true } : {}) },
      fillers: words ? { file: path.basename(options.words), language: words.language, english, timed: words.words.some((w) => w.estimated) ? "per caption" : "per word", found: english ? words.words.filter(isFiller).length : 0, cut: fillers.map((f) => ({ text: f.text, from: r3(f.from), to: r3(f.to) })) } : null,
      fit: options.length !== undefined ? { asked: options.length, pauses: fitPauses === null ? null : r2(fitPauses), tempo: Math.round(tempoFactor * 1000) / 1000, padded: r2(padded), trimmed: r2(trimmed), ...(warnings.some((w) => /^voice\.wav was cut at/.test(w)) ? { lost: true } : {}) } : null,
      speech: { share: Math.round((wordsKept ? wordsKept.reduce((t, x) => t + x[1] - x[0], 0) / Math.max(end, 1e-9) : spAfter.share) * 100) / 100, ...(wordsKept ? { spans: wordsKept, ...(changes ? { roomChanges: true } : clicks ? { clicks: true } : { asRecorded: true }) } : {}) },
      // The run's settings, as its flags give them, so CHECK.md can give the
      // same clean again with one step put back or one pause bound changed,
      // to be run where the take is: the words file and this folder as paths
      // from the take's folder, which name no home folder (none for one on
      // another drive).
      settings: { lufs: options.lufs, maxPause, length: options.length !== undefined ? options.length : null, maxSpeed: options.maxSpeed || 1.1, words: options.words ? fromTake(file, options.words) : null, out: fromTake(file, out.dir), skip: [...skip] },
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
    const joints = [];
    let shift = 0;
    for (const c of cuts) {
      joints.push((c.from - shift) / tempoFactor);
      shift += c.to - c.from;
    }
    // The picture's header in the words the summary and VOICE.md use.
    const est = result.loudness.estimated && result.loudness.after.integrated === null ? result.loudness.estimated : null;
    const loudness = `${Number.isFinite(a.original.integrated) ? `${r1(a.original.integrated)}` : est ? "TOO SHORT TO MEASURE" : "SILENT"} -> ${est ? `ABOUT ${Math.round(est.after)} LUFS BY ITS POWER` : `${r1(level.after.integrated)} LUFS`}`;
    // "Not heard" only where no room is heard after either, where it opened a
    // header whose after check of the same voice.wav passed as a room (D23).
    // Before as the take's own reading gave it (see report's leveled, D25 of
    // the v11 decisions).
    const before = leveled(result.room.before, result.room.recorded).toUpperCase();
    const room = !(measured && roomRead !== null) ? (a.bed ? "   ROOM NOT MEASURED, A SOUND UNDER THE VOICE" : "") : silentAsRecorded(result.room.before, result.room.recorded) ? (roomRead <= -100 ? "   ROOM NOT HEARD: DIGITAL SILENCE, BEFORE AND AFTER" : `   ROOM DIGITAL SILENCE BEFORE, ${dbfs(roomRead).toUpperCase()} AFTER`) : roomRead <= -100 ? `   ROOM ${before} BEFORE, DIGITAL SILENCE AFTER` : `   ROOM ${before} -> ${dbfs(roomRead).toUpperCase()} AT THE NEW LOUDNESS`;
    const info1 = `${loudness}${room}${a.hum.found && st.notches.length ? `   ${a.hum.base} HZ HUM NOTCHED` : ""}${cuts.length ? `   ${r2(removed)} S CUT` : ""}`;
    fs.writeFileSync(
      out.file("wave.png"),
      cleanWave({
        name,
        title: isVideo ? "SOUND CLEANED" : "CLEANED",
        info: info1,
        before: { peaks: a.scan.peak, seconds: a.duration, room: measured ? result.room.recorded : null },
        after: { peaks: after.peaks, seconds: raw.frames / RATE, room: measured ? roomRead : null, joints },
        cuts,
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
