"use strict";

// Each line on its cue, ending before the next one. A line starts `lead`
// after its cue and ends `gap` before the next. One too long for that
// starts on its cue and runs to 0.1 s before the next (more with a lead
// under 0.05 s, so the next can start on its cue); if it is still too
// long its pauses are tightened (unless `tighten` is off), then it is
// played faster, up to `maxSpeed`, and if even that is not enough it runs
// over and is flagged, and the lines after it move along.

const { RATE } = require("./ffmpeg");
const { speech, highpass80, HOP, PAUSE_UNDER_VOICE, NEAR_VOICE } = require("./scan");
const { Raw } = require("./raw");
const { applyCuts, collect, tighten, tempo, mapper } = require("./edit");
const { Sink } = require("./raw");

const HEAD = 0.08; // kept before a line's first sound
const TAIL = 0.15; // and after its last, for the decay
const SPACE = 0.15; // between one line's end and the next one's start, at least

// A sound's levels every 10 ms above 80 Hz, as the scan reads a take (see
// highpass80): a DC offset or a strong low sound that --no-clean or --skip
// highpass left in the line would hide its words. The filter is started on
// a tenth of a second of the line's first sample, so that a DC offset is no
// step for it to ring on at the line's start.
const SETTLE = Math.round(0.1 * RATE);
function levelsOf(x) {
  const filter = highpass80();
  filter(new Float64Array(SETTLE).fill(x.length ? x[0] : 0));
  // A frame at a time, so a long line is not held twice.
  const frame = new Float64Array(HOP);
  const out = new Float32Array(Math.ceil(x.length / HOP));
  for (let k = 0; k < out.length; k++) {
    const part = x.subarray(k * HOP, Math.min(x.length, (k + 1) * HOP));
    const y = frame.subarray(0, part.length);
    y.set(part);
    filter(y);
    let e = 0;
    for (let i = 0; i < y.length; i++) e += y[i] * y[i];
    out[k] = Math.max(-120, 10 * Math.log10(e / Math.max(1, y.length) + 1e-30));
  }
  return out;
}

// A line's sound with its edges: where its speech starts and ends inside it,
// against its own room tone, or `room` (dB) when given: the room the line
// was cut from the take with, which a line trimmed to its words, or a
// dense line whose pauses were cut, no longer shows. A pause in it, for
// where its words start and end and for tightening, is 12 dB or more under
// its voice as well (see speech's `most`): over a loud, steady sound a few
// dB under the words, the quietest moments of the line are soft syllables,
// and a threshold over them would cut words as pauses. Over such a sound a
// pause is where the room holds (see speech's `held`), unless `held` is off,
// as for a take with music or another sound under the voice, which is no
// steady sound: its notes would read as words. With `wasNear`, such a sound
// sat under the take as it was read, and a noise reduction that took it
// down took soft words with it (see speech). Frames marked `absent` are no
// part of its sound, as the near silence a recorder leaves at a file's
// ends: neither speech nor room (see speech). `cleaned` says a noise
// reduction ran on it, which leaves the room's swings brief (see speech's
// SWING): a line over a room --skip denoise kept is read as recorded.
function measure(audio, { room = null, held = true, wasNear = false, absent = null, rise = undefined, cleaned = true } = {}) {
  const sp = speech(levelsOf(audio), { room, most: PAUSE_UNDER_VOICE, held, wasNear, absent, rise, cleaned });
  if (!sp.spans.length) return null;
  return { from: sp.spans[0].from, to: sp.spans[sp.spans.length - 1].to, pauses: sp.pauses, sp, ...(wasNear ? { wasNear } : {}) };
}

// A line taken whole: where its words start and end is not known, since
// they stand out from no sound around them (see voice-fit), so all of it
// counts as speech, or all of `span` ({ from, to } in seconds), where its
// sound is, past the digital silence and the near silence at its ends (see
// voice-fit's soundOf). `room` is the room it was cut with.
const whole = (audio, room, span = null) => ({ from: span ? span.from : 0, to: span ? span.to : audio.length / RATE, pauses: [], sp: { room }, whole: true });

// A line's edges once it plays `speed` times as fast: as measured, else as
// they were before, moved by the speed, and so is the stretch after its last
// word that stands out (`soft`, see endSooner).
const sped = (m, speed) => ({ ...m, from: m.from / speed, to: m.to / speed, pauses: m.pauses.map((p) => ({ from: p.from / speed, to: p.to / speed })), ...(m.soft ? { soft: m.soft / speed } : {}) });

// Whether a reading of a line covers half of how long its words were known
// to last (`length`, seconds) or more: over a loud steady sound, a reading
// that finds a stray syllable or two and nothing else is no reading of its
// words (see voice-fit).
const fair = (m, length) => Boolean(m) && m.to - m.from >= 0.5 * length;

// Whether a reading stands on a quiet room: its voice NEAR_VOICE dB or more
// over the room it was read against, so its threshold sits 22 dB or more
// under the voice and a soft word stands over it. Its edges are where the
// words start and end, as read, even where word times put a word earlier,
// as a speech-to-text model can into the silence before it. Over a louder
// room a soft word can sink into the sound under it, so the edges a line
// was cut by are kept (see voice-fit).
const quiet = (m) => Boolean(m) && !m.whole && m.sp.voice - m.sp.room >= NEAR_VOICE;

// Whether a reading has a voice that stands out at all, 10 dB or more over
// the room it was read against, as speech's `most` asks before it holds:
// under that, what it finds is the sound under the voice as much as the
// words, and check finds no voice there either.
const STANDS_OUT = 10;
const heard = (m) => Boolean(m) && !m.whole && m.sp.voice - m.sp.room >= STANDS_OUT;

// A reading that can stand for where a line's words are, its words known
// to last about `length` seconds: one on a quiet room, or one with a voice
// that covers half of them or more.
const usable = (m, length) => quiet(m) || (heard(m) && fair(m, length));

// A reading over a loud room, kept to `from` and `to` (seconds) at the
// least, where the split put the line's words: by their word times, or by
// the pauses the take was split at. Its edges are kept (`kept`), and move
// with the speed when the line is played faster (see fitLine).
const widen = (m, from, to) => ({ ...m, from: Math.min(m.from, from), to: Math.max(m.to, to), kept: true });

// A reading on a quiet room, reaching from its edges to `from` and `to`
// (seconds), where word times put the line's first and last words, as far
// as there is sound there: a run of 50 ms or more 10 dB or more over the
// room, as a soft word is that a noise reduction took down with the room
// under it (ffmpeg 4.4's runs over its own output can). Silence before an
// early word time, as a speech-to-text model can put the first word into
// the pause before it, adds nothing.
function reachTimed(m, audio, from, to) {
  const levels = levelsOf(audio);
  const step = HOP / RATE;
  const loud = (k) => levels[k] > m.sp.room + 10;
  const runs = [];
  const last = Math.min(levels.length, Math.ceil(to / step));
  let start = -1;
  for (let k = Math.max(0, Math.floor(from / step)); k <= last; k++) {
    const on = k < last && loud(k);
    if (on && start < 0) start = k;
    if (!on && start >= 0) {
      if (k - start >= 5) runs.push([start * step, k * step]);
      start = -1;
    }
  }
  const before = runs.filter(([a]) => a < m.from);
  const after = runs.filter(([, b]) => b > m.to);
  return { ...m, from: before.length ? Math.min(m.from, before[0][0]) : m.from, to: after.length ? Math.max(m.to, after[after.length - 1][1]) : m.to, kept: true };
}

// A reading moved through `cuts` made inside the line (see edit's mapper):
// what is left of each pause, and the edges where they land.
function through(m, cuts) {
  const at = mapper(cuts);
  return { ...m, from: at(m.from), to: at(m.to), pauses: m.pauses.map((p) => ({ from: at(p.from), to: at(p.to) })).filter((p) => p.to - p.from > 0.005) };
}

// Cut down to the speech with HEAD and TAIL around it, and faded at both
// ends so no edge clicks. With `copy` off the line is a view of `audio`,
// faded in place: the lines of one take do not overlap, so the take is
// held once, in them, rather than once more in copies.
function trim(audio, span, { copy = true } = {}) {
  const a = Math.max(0, Math.round((span.from - HEAD) * RATE));
  const b = Math.min(audio.length, Math.round((span.to + TAIL) * RATE));
  const out = copy ? Float32Array.from(audio.subarray(a, b)) : audio.subarray(a, b);
  const f = Math.min(Math.round(0.005 * RATE), Math.floor(out.length / 2));
  for (let i = 0; i < f; i++) {
    out[i] *= i / f;
    out[out.length - 1 - i] *= i / f;
  }
  return { audio: out, head: span.from - a / RATE };
}

// A line that runs on after its last word that stands out to its file's
// last sound (`m.soft`, seconds: a line file over a steady sound that stays,
// whose soft last words within about 4 dB of that sound may be there, or
// the room alone, see voice-fit), ended up to `need` seconds sooner, from
// the end of that stretch, faded out over 15 ms, its TAIL kept after where
// it now ends. Returns { audio, m, cut }, `cut` being how much of it went.
function endSooner(audio, m, need) {
  const cut = Math.max(0, Math.min(m.soft || 0, need));
  if (cut <= 0.005) return { audio, m, cut: 0 };
  const to = m.to - cut;
  const out = Float32Array.from(audio.subarray(0, Math.min(audio.length, Math.round((to + TAIL) * RATE))));
  const f = Math.min(Math.round(0.015 * RATE), out.length);
  for (let i = 0; i < f; i++) out[out.length - 1 - i] *= i / f;
  return { audio: out, m: { ...m, to, soft: m.soft - cut, pauses: m.pauses.filter((p) => p.to <= to) }, cut };
}

// `m` is the line as it was cut (see voice-fit), or as measured (see
// measure). A line too long for `available` seconds that runs on after its
// last word that stands out gives that stretch up first (see endSooner),
// before any pause is cut or the line is played faster. Then it has its
// pauses cut,
// and its edges and what is left of its pauses move with the cuts (see
// through). Played faster, a line read on a quiet room (see quiet) is
// measured again, against the room it had, since atempo's length is near
// but not exact; over a louder room, one a noise reduction took down (see
// speech's `wasNear`), laid whole, or with its edges kept where its word
// times or the split put them (see widen and reachTimed), its edges move
// with the speed instead, as measured again there a soft word at an edge
// could sink into the sound under it.
async function fitLine(line, available, m = measure(line.audio)) {
  let audio = line.audio;
  const first = m;
  const room = first.sp.room;
  let length = m.to - m.from;
  // The cuts made in the line's own time, which with the speed tell where
  // a moment of it lands once it is fitted, and what went of the stretch
  // after its last word that stands out.
  const result = { tightened: 0, speed: 1, cuts: [], endCut: 0 };
  if (length <= available) return { ...result, audio, m, length };
  if (m.soft > 0.005) {
    const e = endSooner(audio, m, length - available);
    ({ audio, m } = e);
    result.endCut = e.cut;
    length = m.to - m.from;
    if (length <= available + 0.005) return { ...result, audio, m, length };
  }
  // Pauses inside the line, down to 0.15 s each.
  const t = line.tighten === false ? { removed: 0, cuts: [] } : tighten(m.pauses, length - available, { floor: 0.15 });
  if (t.removed > 0.005) {
    audio = await (await collect(applyCuts(new Raw({ data: audio }), t.cuts, { fade: 0.015 }), new Sink({}))).all();
    m = through(m, t.cuts);
    result.tightened = t.removed;
    result.cuts = t.cuts;
    length = m.to - m.from;
  }
  if (length <= available + 0.005) return { ...result, audio, m, length };
  // Faster, measured again after where it can be; a second try makes up
  // what the first missed.
  const tightened = audio;
  const before = m;
  let factor = 1;
  for (let round = 0; round < 3 && length > available + 0.005 && factor < line.maxSpeed - 0.0005; round++) {
    factor = Math.min(line.maxSpeed, factor * (length / available) * (round ? 1.002 : 1));
    audio = await (await tempo(new Raw({ data: tightened }), factor)).all();
    m = (quiet(first) && !first.kept && !first.wasNear && measure(audio, { room })) || sped(before, factor);
    result.speed = factor;
    length = m.to - m.from;
  }
  return { ...result, audio, m, length };
}

// lines: [{ time (the cue), audio (mono, 48 kHz), ... }] in cue order.
// end: where the timeline ends (the video's length), or null. Lines whose
// cues start together (a visit and the wait after it, each with a note)
// share that moment: they play one after the other in its room, and when
// they do not fit each gets a share of it by its length.
async function place(lines, { lead = 0.2, gap = 0.3, maxSpeed = 1.1, end = null, tighten: tightenPauses = true }) {
  const groups = [];
  for (const line of lines) {
    const g = groups[groups.length - 1];
    if (g && line.time - g[0].time < 0.1) g.push(line);
    else groups.push([line]);
  }
  const out = [];
  let prevEnd = -Infinity;
  for (let k = 0; k < groups.length; k++) {
    const group = groups[k];
    const cue = group[0].time;
    const last = k + 1 === groups.length;
    const next = last ? end : groups[k + 1][0].time;
    const slotEnd = next === null ? Infinity : last ? next - 0.2 : next - gap;
    // The hard end leaves the next line room to start on its cue: lines
    // keep SPACE apart, so with a lead under 0.05 s it is that much more
    // than 0.1 s before the next cue.
    const hardEnd = next === null ? Infinity : last ? next - 0.05 : next - Math.max(0.1, SPACE - lead);
    const spaces = SPACE * (group.length - 1);
    // Each line by the reading it was cut by (`m`, see voice-fit), so it is
    // laid where its words were found, never by a second reading of the
    // trimmed line, which over a loud steady sound can start a second later
    // and leave what comes before it to play before the line's start. A
    // line given here without one is measured against the room it was cut
    // with (`room`), never against the trimmed line's own quietest moments,
    // which in a dense line are its soft words, else against its own room.
    // A line laid whole is all of it, and so is one whose reading finds a
    // stray syllable or two, as over a loud steady sound (see usable); one
    // with none at all is named.
    const measured = group.map((l) => {
      if (l.m) return l.m;
      if (l.whole) return whole(l.audio, l.room);
      const kept = l.audio.length / RATE - HEAD - TAIL;
      const readings = [Number.isFinite(l.room) ? measure(l.audio, { room: l.room }) : null, measure(l.audio)];
      const m = readings.find((x) => usable(x, kept));
      if (m) return m;
      if (!readings.some(Boolean)) throw new Error(`Line ${l.n} holds no speech that stands out from its own sound, so where its words start and end is not known`);
      return whole(l.audio, l.room);
    });
    const earliest = Math.max(cue + lead, prevEnd + SPACE);
    // A line that runs on after its last word that stands out (see
    // endSooner) gives that stretch up first, the moment's last line first,
    // so the lines start after their cue's lead and end before the next
    // cue's gap where giving it up is enough.
    const audios = group.map((l) => l.audio);
    const endCuts = group.map(() => 0);
    let excess = measured.reduce((s, m) => s + m.to - m.from, 0) + spaces - (Math.min(slotEnd, hardEnd) - earliest);
    for (let j = group.length - 1; j >= 0 && excess > 0.005; j--) {
      if (!(measured[j].soft > 0.005)) continue;
      const e = endSooner(audios[j], measured[j], excess);
      audios[j] = e.audio;
      measured[j] = e.m;
      endCuts[j] = e.cut;
      excess -= e.cut;
    }
    const lengths = measured.map((m) => m.to - m.from);
    const total = lengths.reduce((a, b) => a + b, 0);
    // Too long for its slot by the nearer of its two ends: with a gap under
    // 0.1 s the slot ends after the line's hard end, and a line that fits
    // the slot alone would run over that.
    const relaxed = total + spaces > Math.min(slotEnd, hardEnd) - earliest;
    let at = relaxed ? Math.max(cue, prevEnd + SPACE) : earliest;
    const room = hardEnd - at - spaces;
    // Lines that share a moment too short for them each have a share of its
    // room by their length, one after the other: where the next one's share
    // starts. A line that runs past the end of its share pushes the next. A
    // moment the line before ran past, so that its room is gone, is shared
    // no more: its lines play one after the other, each pushed from its cue
    // and over from the moment's end, as a line of its own is.
    const parted = relaxed && group.length > 1 && room >= 0.05 * group.length;
    let shareAt = at;
    for (let j = 0; j < group.length; j++) {
      const line = group[j];
      const share = parted ? (room * lengths[j]) / total : relaxed ? Math.max(0.05, (room * lengths[j]) / total) : Infinity;
      // Its share of the moment had it started on its cue, as it would
      // without a line before running over into it.
      const fromCue = relaxed && group.length > 1 ? Math.max(0.05, ((hardEnd - cue - spaces) * lengths[j]) / total) : null;
      let fitted = { tightened: 0, speed: 1, cuts: [], endCut: 0, audio: audios[j], m: measured[j], length: lengths[j] };
      if (relaxed) fitted = await fitLine({ ...line, audio: audios[j], maxSpeed, tighten: tightenPauses }, share, measured[j]);
      const start = at;
      const finish = start + fitted.length;
      const last = j === group.length - 1;
      const own = parted && !last ? Math.min(hardEnd, shareAt + share) : hardEnd;
      // How far it runs past where it has to end, from 5 ms on: its share's
      // end, or the moment's.
      const past = finish - (last ? hardEnd : own);
      const over = past > 0.005 ? past : 0;
      const status = over > 0.005 ? "over" : fitted.speed > 1.0005 ? "faster" : fitted.tightened > 0.005 ? "tightened" : "fits";
      out.push({
        ...line,
        audio: fitted.audio,
        head: fitted.m.from,
        start,
        end: finish,
        slot: { start: cue + lead, end: next === null ? null : slotEnd },
        // How late it starts: the first line of a moment, or any line of a
        // moment whose room is gone, after its cue's lead, pushed by the line
        // before; a later one after its share's start, pushed by the line
        // before it in that moment.
        pushed: j === 0 || !parted ? (start > cue + lead + 0.005 && prevEnd + SPACE > cue + lead ? start - (cue + lead) : 0) : start > shareAt + 0.005 ? start - shareAt : 0,
        shared: group.length > 1,
        // Its share of a moment too short for the lines that share it: where
        // it starts and where the line has to end, its length by the line's
        // length, and what that length would be had the moment started on
        // its cue (`fromCue`).
        share: parted ? { start: shareAt, end: own, length: share, fromCue } : null,
        // That share from its cue, also for a moment whose room is gone.
        fromCue,
        tightened: fitted.tightened,
        cuts: fitted.cuts,
        // What went of the stretch after its last word that stands out (see
        // fitLine), and where on the timeline that word ends, which its
        // captions end at.
        endCut: endCuts[j] + fitted.endCut,
        wordsEnd: finish - (fitted.m.soft || 0),
        speed: fitted.speed,
        fit: status,
        over,
        room: parted ? share : (last ? hardEnd : own) - start,
        pauses: fitted.m.pauses,
      });
      at = finish + SPACE;
      prevEnd = finish;
      shareAt = (parted ? Math.min(hardEnd, shareAt + share) : finish) + SPACE;
    }
  }
  return out;
}

// Where a moment `t` (seconds) of a line's sound as it was cut from the
// take lands on the timeline once the line is placed: after the cuts that
// tightened its pauses, at its speed.
function landed(line, t) {
  return line.start - line.head + mapper(line.cuts || [])(t) / line.speed;
}

// Where the last sound of the placed lines ends, their decay included.
const reach = (placed) => placed.reduce((m, l) => Math.max(m, l.start - l.head + l.audio.length / RATE), 0);

// The voice on the timeline: each line's sound laid where its speech
// starts, `seconds` long; what runs past that is left out.
function lay(placed, seconds) {
  const total = Math.round((seconds || reach(placed)) * RATE);
  const voice = new Float32Array(total);
  for (const l of placed) {
    const at = Math.round((l.start - l.head) * RATE);
    for (let i = 0; i < l.audio.length; i++) {
      const j = at + i;
      if (j >= 0 && j < total) voice[j] += l.audio[i];
    }
  }
  return voice;
}

// A reading of a line before it was trimmed to it (see trim, which keeps
// `head` seconds before its first word), in the line's own time.
const within = (m, head) => ({ ...m, from: head, to: head + (m.to - m.from), pauses: m.pauses.map((p) => ({ from: p.from - m.from + head, to: p.to - m.from + head })) });

module.exports = { place, lay, reach, measure, whole, trim, within, levelsOf, landed, fair, quiet, heard, usable, widen, reachTimed, HEAD, TAIL };
