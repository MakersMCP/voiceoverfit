"use strict";

// Each line on its cue, ending before the next one. A line starts `lead`
// after its cue and ends `gap` before the next. One too long for that
// starts on its cue and runs to 0.1 s before the next; if it is still too
// long its pauses are tightened, then it is played faster, up to
// `maxSpeed`, and if even that is not enough it runs over and is flagged,
// and the lines after it move along.

const { RATE } = require("./ffmpeg");
const { speech, HOP } = require("./scan");
const { Raw } = require("./raw");
const { applyCuts, collect, tighten, tempo } = require("./edit");
const { Sink } = require("./raw");

const HEAD = 0.08; // kept before a line's first sound
const TAIL = 0.15; // and after its last, for the decay
const SPACE = 0.15; // between one line's end and the next one's start, at least

function levelsOf(x) {
  const out = new Float32Array(Math.ceil(x.length / HOP));
  for (let k = 0; k < out.length; k++) {
    let e = 0;
    const a = k * HOP;
    const b = Math.min(x.length, a + HOP);
    for (let i = a; i < b; i++) e += x[i] * x[i];
    out[k] = Math.max(-120, 10 * Math.log10(e / Math.max(1, b - a) + 1e-30));
  }
  return out;
}

// A line's sound with its edges: where its speech starts and ends inside it.
function measure(audio) {
  const sp = speech(levelsOf(audio));
  if (!sp.spans.length) return null;
  return { from: sp.spans[0].from, to: sp.spans[sp.spans.length - 1].to, pauses: sp.pauses, sp };
}

// Cut down to the speech with HEAD and TAIL around it, and faded at both
// ends so no edge clicks.
function trim(audio, span) {
  const a = Math.max(0, Math.round((span.from - HEAD) * RATE));
  const b = Math.min(audio.length, Math.round((span.to + TAIL) * RATE));
  const out = Float32Array.from(audio.subarray(a, b));
  const f = Math.min(Math.round(0.005 * RATE), Math.floor(out.length / 2));
  for (let i = 0; i < f; i++) {
    out[i] *= i / f;
    out[out.length - 1 - i] *= i / f;
  }
  return { audio: out, head: span.from - a / RATE };
}

async function fitLine(line, available) {
  let audio = line.audio;
  let m = measure(audio);
  let length = m.to - m.from;
  const result = { tightened: 0, speed: 1 };
  if (length <= available) return { ...result, audio, m, length };
  // Pauses inside the line, down to 0.15 s each.
  const t = tighten(m.pauses, length - available, { floor: 0.15 });
  if (t.removed > 0.005) {
    audio = await (await collect(applyCuts(new Raw({ data: audio }), t.cuts, { fade: 0.015 }), new Sink({}))).all();
    m = measure(audio);
    result.tightened = t.removed;
    length = m.to - m.from;
  }
  if (length <= available + 0.005) return { ...result, audio, m, length };
  // Faster, measured again after, since atempo's length is near but not
  // exact; a second try makes up what the first missed.
  const tightened = audio;
  let factor = 1;
  for (let round = 0; round < 3 && length > available + 0.005 && factor < line.maxSpeed - 0.0005; round++) {
    factor = Math.min(line.maxSpeed, factor * (length / available) * (round ? 1.002 : 1));
    audio = await (await tempo(new Raw({ data: tightened }), factor)).all();
    m = measure(audio) || m;
    result.speed = factor;
    length = m.to - m.from;
  }
  return { ...result, audio, m, length };
}

// lines: [{ time (the cue), audio (mono, 48 kHz), ... }] in cue order.
// end: where the timeline ends (the video's length), or null.
async function place(lines, { lead = 0.2, gap = 0.3, maxSpeed = 1.1, end = null }) {
  const out = [];
  let prevEnd = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = i + 1 < lines.length ? lines[i + 1].time : end;
    const earliest = Math.max(line.time + lead, prevEnd + SPACE);
    const slotEnd = next === null ? Infinity : i + 1 < lines.length ? next - gap : next - 0.2;
    const m0 = measure(line.audio);
    const length0 = m0.to - m0.from;
    let start;
    let fitted;
    let snug = false;
    if (length0 <= slotEnd - earliest) {
      start = earliest;
      fitted = { tightened: 0, speed: 1, audio: line.audio, m: m0, length: length0 };
    } else {
      // The lead and the gap give way first.
      start = Math.max(line.time, prevEnd + SPACE);
      const tight = next === null ? Infinity : i + 1 < lines.length ? next - 0.1 : next - 0.05;
      fitted = await fitLine({ ...line, maxSpeed }, Math.max(0.05, tight - start));
      snug = true;
    }
    const finish = start + fitted.length;
    const slot = { start: line.time + lead, end: next === null ? null : i + 1 < lines.length ? next - gap : next - 0.2 };
    const hardEnd = next === null ? Infinity : i + 1 < lines.length ? next - 0.1 : next - 0.05;
    const over = Math.max(0, finish - hardEnd);
    const room = hardEnd - start;
    const status = over > 0.005 ? "over" : fitted.speed > 1.0005 ? "faster" : fitted.tightened > 0.005 ? "tightened" : "fits";
    out.push({
      ...line,
      audio: fitted.audio,
      head: fitted.m.from,
      start,
      end: finish,
      slot,
      pushed: start > line.time + lead + 0.005 && prevEnd + SPACE > line.time + lead ? start - (line.time + lead) : 0,
      early: snug && start < line.time + lead - 0.005,
      tightened: fitted.tightened,
      speed: fitted.speed,
      fit: status,
      over,
      room,
      pauses: fitted.m.pauses,
    });
    prevEnd = finish;
  }
  return out;
}

// The voice on the timeline: each line's sound laid where its speech
// starts, `seconds` long (longer when a line runs past it).
function lay(placed, seconds) {
  const last = placed.reduce((m, l) => Math.max(m, l.start - l.head + l.audio.length / RATE), 0);
  const total = Math.round(Math.max(seconds || 0, last) * RATE);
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

module.exports = { place, lay, measure, trim, levelsOf, HEAD, TAIL };
