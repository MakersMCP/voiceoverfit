"use strict";

// Reading a recording without changing it. One pass over the sound, chunk
// by chunk, keeps a few numbers for every 10 ms: the level of each channel
// above 80 Hz, of their sum and their difference, of the sibilant band above
// 4.5 kHz, the peaks, and where the sound sits flat on full scale. From those
// come which channel holds the voice, where it speaks and pauses, the room
// tone, and the quiet stretches the hum and noise are measured in.

const { RATE, decode, decodeAll, soundGaps } = require("./ffmpeg");

// What a read of a file takes as `timeline` (see soundFrom): for a video,
// the start of its clock, else false. A still picture over a recording is
// no timeline to keep: its sound is read as a recording's, from its first
// sample. Read on the clock of a Matroska file of one frame, a seek near
// its start found no sound at all.
const clockOf = (info) => (info.video && !info.video.still ? Number(info.start) || 0 : false);
const { biquad, powerSpectrum, db, percentile, median } = require("./dsp");
const { ArgumentError } = require("./errors");

const HOP = 480; // 10 ms at 48 kHz
const STEP = HOP / RATE;
const FLOOR = -120;
const CLIP = 0.999;
// How far under a line's voice a pause lies, at the least (see speech's
// `most`), in a fit's lines and in a track made of them.
const PAUSE_UNDER_VOICE = 12;

// A growing array of 32-bit floats.
function series(expected) {
  let data = new Float32Array(Math.max(1024, expected));
  let n = 0;
  return {
    push(v) {
      if (n === data.length) {
        const more = new Float32Array(data.length * 2);
        more.set(data);
        data = more;
      }
      data[n++] = v;
    },
    done: () => data.subarray(0, n),
  };
}

const level = (sumSquares, count) => Math.max(FLOOR, 10 * Math.log10(sumSquares / Math.max(1, count) + 1e-30));

// Codecs that give back the samples as they were recorded.
const LOSSLESS = /^(pcm_|flac$|alac$|wavpack$|tta$|ape$|tak$)/;

// Where a recording was clipped, fed one frame at a time: runs of three or
// more samples at full scale, and runs of four or more of the same value at
// the track's very peak. A recording clipped and then turned down sits flat
// a little under full scale; four equal samples are rare in sound that was
// never clipped, and never at its peak.
//
// Runs that start within 5 ms of the run before are one place, joined as
// they are found, so a long take clipped all the way through is held as a
// few places rather than a run for every clipped wave.
function clipFinder(channels, rate) {
  const runs = [0, 0];
  const last = [NaN, NaN];
  const same = [0, 0];
  const peaks = [0, 0];
  const places = [];
  const flats = [];
  let at = 0;
  const join = (list, p) => {
    const q = list[list.length - 1];
    if (q && p.time - q.last <= 0.005) {
      // A run on the other channel may have started a moment before.
      q.time = Math.min(q.time, p.time);
      q.last = Math.max(q.last, p.last);
      q.samples += p.samples;
    } else list.push(p);
  };
  const endRun = (c) => {
    if (runs[c] >= 3) {
      const time = (at - runs[c]) / rate;
      join(places, { time, last: time, samples: runs[c], channel: c });
    }
    runs[c] = 0;
  };
  const flat = (c, v) => {
    if (v === last[c] && Math.abs(v) > 0.05) same[c]++;
    else {
      if (same[c] >= 3 && flats.length < 200000) flats.push({ time: (at - same[c] - 1) / rate, samples: same[c] + 1, value: Math.abs(last[c]), channel: c });
      same[c] = 0;
      last[c] = v;
    }
  };
  const one = (c, v) => {
    const a = Math.abs(v);
    if (a > peaks[c]) peaks[c] = a;
    if (a >= CLIP) runs[c]++;
    else if (runs[c]) endRun(c);
    flat(c, v);
  };
  return {
    frame(l, r) {
      one(0, l);
      if (channels === 2) one(1, r);
      at++;
    },
    done() {
      endRun(0);
      endRun(1);
      flat(0, NaN);
      flat(1, NaN);
      const top = Math.max(...peaks.slice(0, channels));
      // The flat tops at the track's peak join the places; a clip on both
      // channels at once is one place.
      const all = [...places, ...flats.filter((f) => f.samples >= 4 && f.value >= 0.97 * top).map((f) => ({ ...f, last: f.time }))].sort((a, b) => a.time - b.time);
      const out = [];
      for (const p of all) join(out, { ...p });
      return out.map(({ last, ...p }) => p);
    },
  };
}

// Samples that are not numbers (NaN, or infinite), counted as they come,
// with the time of the first: one poisons every filter and meter after it.
function badCounter(rate) {
  const bad = { count: 0, first: null };
  return {
    bad,
    frame(at, ...values) {
      for (const v of values) {
        if (v < Infinity && v > -Infinity) continue;
        if (bad.first === null) bad.first = at / rate;
        bad.count++;
      }
    },
  };
}

// The clipped places in the samples as recorded, at the file's own rate:
// resampling to 48 kHz rounds off the flat tops a clipped take has. The
// samples that are not numbers are counted there too, one for one.
async function clipsAtOwnRate(file, channels, rate, timeline) {
  const finder = clipFinder(channels, rate);
  const bad = badCounter(rate);
  let at = 0;
  await decode(file, {
    channels,
    rate,
    timeline,
    onChunk: (x) => {
      const n = x.length / channels;
      for (let i = 0; i < n; i++, at++) {
        const l = x[i * channels];
        const r = channels === 2 ? x[i * channels + 1] : 0;
        if (!(l < Infinity && l > -Infinity && r < Infinity && r > -Infinity)) bad.frame(at, l, ...(channels === 2 ? [r] : []));
        finder.frame(l, r);
      }
    },
  });
  return { places: finder.done(), bad: bad.bad };
}

// Which 10 ms frames fall where the file has no sound, from its gaps.
function absentFrames(gaps, frames) {
  if (!gaps.length) return null;
  const absent = new Uint8Array(frames);
  for (const g of gaps) for (let k = Math.max(0, Math.floor(g.from / STEP)); k < Math.min(frames, Math.ceil(g.to / STEP)); k++) if ((k + 0.5) * STEP > g.from && (k + 0.5) * STEP < g.to) absent[k] = 1;
  return absent;
}

// One pass over the sound. A video's sound is read on the video's
// timeline, so every time here is a time in the picture: where its sound
// starts late or has a gap, the timeline has silence, and `absent` marks
// those frames, which are not the room. Any other file is read from its
// first sample.
async function scan(file, info) {
  const timeline = clockOf(info);
  const channels = Math.min(2, Math.max(1, info.audio.channels || 1));
  const rate = info.audio.sampleRate;
  const own = LOSSLESS.test(info.audio.codec || "") && rate > 0 && rate !== RATE;
  const finder = own ? null : clipFinder(channels, RATE);
  const expected = Math.ceil(((info.audio.duration || info.duration || 60) / STEP) * 1.05) + 16;
  const out = { L: series(expected), R: series(expected), sum: series(expected), diff: series(expected), high: series(expected), peak: series(expected) };
  const hp = [biquad("highpass", 80, Math.SQRT1_2, RATE), biquad("highpass", 80, Math.SQRT1_2, RATE)];
  const hf = [biquad("highpass", 4500, Math.SQRT1_2, RATE), biquad("highpass", 4500, Math.SQRT1_2, RATE)];
  const acc = { l: 0, r: 0, s: 0, d: 0, h: 0, p: 0, n: 0 };
  const corr = { lr: 0, ll: 0, rr: 0 };
  const peaks = [0, 0];
  const dc = [0, 0];
  const bad = badCounter(RATE);
  let samples = 0;
  const flush = () => {
    out.L.push(level(acc.l, acc.n));
    out.R.push(level(channels === 2 ? acc.r : acc.l, acc.n));
    out.sum.push(level(acc.s, acc.n));
    out.diff.push(level(acc.d, acc.n));
    out.high.push(level(acc.h, acc.n));
    out.peak.push(acc.p > 0 ? 20 * Math.log10(acc.p) : FLOOR);
    acc.l = acc.r = acc.s = acc.d = acc.h = acc.p = acc.n = 0;
  };
  await decode(file, {
    channels,
    timeline,
    onChunk: (x) => {
      const n = x.length / channels;
      for (let i = 0; i < n; i++) {
        const l = x[i * channels];
        const r = channels === 2 ? x[i * channels + 1] : l;
        if (!(l < Infinity && l > -Infinity && r < Infinity && r > -Infinity)) bad.frame(samples, l, ...(channels === 2 ? [r] : []));
        const hl = hp[0](l);
        const hr = channels === 2 ? hp[1](r) : hl;
        const s = (hl + hr) / 2;
        const d = (hl - hr) / 2;
        const h = hf[1](hf[0]((l + r) / 2));
        acc.l += hl * hl;
        acc.r += hr * hr;
        acc.s += s * s;
        acc.d += d * d;
        acc.h += h * h;
        const al = Math.abs(l);
        const ar = Math.abs(r);
        if (al > acc.p) acc.p = al;
        if (ar > acc.p) acc.p = ar;
        if (al > peaks[0]) peaks[0] = al;
        if (ar > peaks[1]) peaks[1] = ar;
        dc[0] += l;
        dc[1] += r;
        corr.lr += hl * hr;
        corr.ll += hl * hl;
        corr.rr += hr * hr;
        if (finder) finder.frame(l, r);
        samples++;
        if (++acc.n === HOP) flush();
      }
    },
  });
  if (acc.n) flush();
  const name = require("node:path").basename(info.file);
  if (!samples) throw new ArgumentError(`${name} has no sound`);
  const atOwn = finder ? null : await clipsAtOwnRate(file, channels, rate, timeline);
  const places = finder ? finder.done() : atOwn.places;
  // Counted at the file's own rate where it was read so, since resampling
  // spreads one such sample over many.
  const broken = atOwn && (atOwn.bad.count || !bad.bad.count) ? atOwn.bad : bad.bad;
  if (broken.count) throw new ArgumentError(`${name} holds ${broken.count} ${broken.count === 1 ? "sample that is not a number" : "samples that are not numbers"} (NaN or infinite), the first at ${broken.first.toFixed(2)} s, and no filter or meter reads past one. Make the file again: a text-to-speech model run at half precision, or a plug-in that failed, writes such samples.`);
  const gaps = timeline !== false ? await soundGaps(file, info) : [];
  return {
    channels,
    samples,
    duration: samples / RATE,
    gaps,
    absent: absentFrames(gaps, out.L.done().length),
    levels: { L: out.L.done(), R: out.R.done(), sum: out.sum.done(), diff: out.diff.done() },
    high: out.high.done(),
    peak: out.peak.done(),
    samplePeak: peaks.slice(0, channels).map((p) => (p > 0 ? 20 * Math.log10(p) : -Infinity)),
    dc: dc.slice(0, channels).map((v) => v / samples),
    correlation: corr.ll > 0 && corr.rr > 0 ? corr.lr / Math.sqrt(corr.ll * corr.rr) : 1,
    clips: places,
  };
}

// Which channel carries the voice. A channel more than 20 dB quieter than
// the other while the voice speaks is left out; two channels that cancel
// when added (one wired backwards) are taken as their difference. `found`
// says what was heard, `note` also what the cleaning did about it.
function channelMap(s) {
  if (s.channels === 1) return { kind: "mono", pan: "", levels: s.levels.sum, found: null, note: null };
  const loud = (v) => percentile(s.absent ? v.filter((_, i) => !s.absent[i]) : v, 0.95);
  const l = loud(s.levels.L);
  const r = loud(s.levels.R);
  if (r < l - 20) {
    const found = `Only the left channel carries the voice (the right one is ${Math.round(l - r)} dB quieter).`;
    return { kind: "left", pan: "pan=mono|c0=c0", levels: s.levels.L, found, note: found.replace(/\.$/, ", so the left one was used alone.") };
  }
  if (l < r - 20) {
    const found = `Only the right channel carries the voice (the left one is ${Math.round(r - l)} dB quieter).`;
    return { kind: "right", pan: "pan=mono|c0=c1", levels: s.levels.R, found, note: found.replace(/\.$/, ", so the right one was used alone.") };
  }
  if (s.correlation < -0.5) {
    const found = "The two channels cancel each other when mixed (one is wired backwards).";
    return { kind: "difference", pan: "pan=mono|c0=0.5*c0-0.5*c1", levels: s.levels.diff, found, note: found.replace(/\.$/, ", so they were mixed with one turned over.") };
  }
  return { kind: "both", pan: "pan=mono|c0=0.5*c0+0.5*c1", levels: s.levels.sum, found: null, note: null };
}

// Where a voice speaks, from its levels every 10 ms. The room tone is the
// quietest 5 % of 50 ms stretches, unless it is given (`room`, as a fit's
// voice.wav has it read in its lines, see fitRoom); the voice's level is the
// loud end of the frames well above it. A frame is quiet below the louder
// of: 8 dB over the room tone, or 30 dB under the voice, and with `most`
// (dB) never less than that far under the voice: a line cut from a take
// over a loud, steady sound, a few dB under its words, shows its words
// whole rather than its soft syllables as pauses (see place.js). Quiet runs
// shorter than 0.15 s (gaps between words, the hold of a p or a t) count as
// speech; louder runs shorter than 40 ms in a pause (a click) do not. Frames
// marked `absent` (where a video's file has no sound) count neither as
// speech nor as the room; frames marked `silent` (digital silence in a take
// that has a room, see silenceIn) are no room either, but are part of the
// take.
function speech(levels, { minPause = 0.15, absent = null, silent = null, room: given = null, most = null } = {}) {
  const n = levels.length;
  const present = (i) => !absent || !absent[i];
  const roomy = (i) => present(i) && !(silent && silent[i]);
  const smooth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    let c = 0;
    // A frame of the room is smoothed with the room around it alone: the
    // frames that are none would pull it down where it meets them.
    const own = (absent || silent) && roomy(i);
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      if (own && !roomy(k)) continue;
      p += 10 ** (levels[k] / 10);
      c++;
    }
    smooth[i] = 10 * Math.log10(p / c + 1e-30);
  }
  const heard = absent || silent ? smooth.filter((_, i) => roomy(i)) : smooth;
  const room = Number.isFinite(given) ? Math.max(FLOOR, given) : Math.max(FLOOR, heard.length ? percentile(heard, 0.05) : FLOOR);
  // The voice's level from the frames well above the room only, so a few
  // words in a long silence still give it.
  const active = [];
  for (let i = 0; i < n; i++) if (present(i) && levels[i] > room + 10) active.push(levels[i]);
  const voice = active.length >= 5 ? percentile(active, 0.9) : room;
  // `most` holds only where a voice stands out: a sound with none, all of
  // it near its own room, shows no speech.
  const threshold = Math.min(Math.max(room + 8, voice - 30, -90), Number.isFinite(most) && voice > room + 10 ? voice - most : Infinity);
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = present(i) && levels[i] > threshold ? 1 : 0;
  // Clicks out, gaps between words in.
  const runsOf = (value) => {
    const out = [];
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const v = i < n ? on[i] : 1 - value;
      if (v === value && start < 0) start = i;
      if (v !== value && start >= 0) {
        out.push([start, i]);
        start = -1;
      }
    }
    return out;
  };
  for (const [a, b] of runsOf(1)) if ((b - a) * STEP < 0.04) for (let i = a; i < b; i++) on[i] = 0;
  const gap = Math.round(minPause / STEP);
  for (const [a, b] of runsOf(0)) if (a > 0 && b < n && b - a < gap) for (let i = a; i < b; i++) on[i] = 1;
  const sp = spansOf(on);
  // The share of the sound there is, not of the timeline.
  if (absent) {
    let there = 0;
    for (let i = 0; i < n; i++) there += present(i) ? 1 : 0;
    let spoken = 0;
    for (let i = 0; i < n; i++) spoken += on[i];
    sp.share = there ? spoken / there : 0;
  }
  return { room, voice, threshold, ...sp };
}

// Spans of speech and the pauses between them, from a frame-by-frame
// on/off list.
function spansOf(on) {
  const n = on.length;
  const spans = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const v = i < n ? on[i] : 0;
    if (v && start < 0) start = i;
    if (!v && start >= 0) {
      spans.push({ from: start * STEP, to: i * STEP });
      start = -1;
    }
  }
  const pauses = [];
  for (let i = 1; i < spans.length; i++) pauses.push({ from: spans[i - 1].to, to: spans[i].from });
  let spoken = 0;
  for (let i = 0; i < n; i++) spoken += on[i] ? 1 : 0;
  return {
    on,
    spans,
    pauses,
    share: n ? spoken / n : 0,
    head: spans.length ? spans[0].from : n * STEP,
    tail: spans.length ? n * STEP - spans[spans.length - 1].to : 0,
  };
}

// The quiet stretches (frames within 4 dB of the room tone), longest first,
// as [from, to] seconds, each at least `min` long. Where the file has no
// sound is not quiet: it is not the room, and nor is digital silence in a
// take that has a room (`silent`, see silenceIn).
function quietRuns(levels, room, { min = 0.25, absent = null, silent = null } = {}) {
  const runs = [];
  let start = -1;
  for (let i = 0; i <= levels.length; i++) {
    const quiet = i < levels.length && levels[i] <= room + 4 && !(absent && absent[i]) && !(silent && silent[i]);
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      if ((i - start) * STEP >= min) runs.push({ from: start * STEP, to: i * STEP });
      start = -1;
    }
  }
  return runs.sort((a, b) => b.to - b.from - (a.to - a.from));
}

// Digital silence, or near it (-90 dBFS or under), is no room: a moment of
// it before the first word, as a screen recording often starts with, or an
// edit left silent, sits next to the room's own sound in one quiet stretch,
// and the room would be read from it as silence. So those frames are marked
// (a mask over the levels, else null) and the room is read without them,
// between the words, in a take that holds a sound above them there.
// Silence that lies only before the first word or after the last is no
// room, and the room is read between the words, or not at all, as in the
// same take without it; unless it lies at both ends of the take and the
// sound above it holds no quiet stretch (see quietRuns), no floor of its
// own, as a line of text to speech has it: that take keeps the silence as
// its room. Silence between the words is no room either when the take's
// quiet stretches at the room tone there, with that silence left out, last
// a second or more in all, or longer than the silence there, or one of them
// 0.3 s or more, which a noise gate or text to speech never leaves. A take
// a text-to-speech model or a noise gate left silent between its words
// keeps that silence as its room. The silence a fit lays between its lines
// is the fit's (see fitRoom).
function silenceIn(levels, absent = null) {
  const n = levels.length;
  const silent = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    if (levels[i] <= -90 && !(absent && absent[i])) {
      silent[i] = 1;
      any = true;
    }
  }
  if (!any) return null;
  const sp = speech(levels, { absent, silent });
  if (!sp.spans.length || !(sp.voice > sp.room + 10) || !(sp.room > -90)) return null;
  const first = Math.floor(sp.spans[0].from / STEP);
  const last = Math.ceil(sp.spans[sp.spans.length - 1].to / STEP);
  let between = 0;
  for (let i = first; i < Math.min(n, last); i++) if (silent[i]) between++;
  const runs = quietRuns(levels, sp.room, { absent, silent });
  if (!between) {
    // Whether the file's first frame of sound and its last are silence.
    const edge = (from, by) => {
      for (let i = from; i >= 0 && i < n; i += by) if (!(absent && absent[i])) return silent[i] === 1;
      return false;
    };
    return runs.length || !(edge(0, 1) && edge(n - 1, -1)) ? silent : null;
  }
  const inside = runs.filter((r) => r.to > sp.spans[0].from && r.from < sp.spans[sp.spans.length - 1].to);
  const room = inside.reduce((s, r) => s + r.to - r.from, 0);
  return room >= 1 || (inside.length && room > between * STEP) || inside.some((r) => r.to - r.from >= 0.3) ? silent : null;
}

// The room of a fit's voice.wav, or of a track made of one with its timing
// kept: the take's lines laid on the timeline, digital silence between them.
// That silence is the fit's and no room. The take's room is in the lines
// alone: in the margins the fit keeps before a line's first word and after
// its last (see place.js), and in the line's own pauses of 0.25 s or more,
// past each word's decay (50 ms at each side). The take's pauses between
// its lines are gone and a line's own may be tightened to 0.15 s, so the
// room can be a small part of the sound, and the quietest 5 % of all of it
// a breath or a soft syllable. So it is read in those places alone, as the
// quietest tenth of their 50 ms stretches (a breath or a word's decay there
// is louder), and heard in those within 4 dB of it: under half a second of
// them is too little to tell (`known` false).
//
// `lines` are where the lines have their words, [{ from, to }] in seconds,
// from the fit's cues.json; without them, each stretch of sound between two
// of digital silence is a line, its margins at its edges. Digital silence
// among a line's words is the take's own: as in a take (see silenceIn), it
// is the room, as text to speech leaves it, unless the room heard around it
// lasts a second, or longer than it, or 0.3 s at a time. Returns { silent (a
// mask of the frames that are no room), room (dB, or null), known, seconds
// (how much of the room was heard), runs (the quiet stretches inside the
// lines, for a hum and the noise to be learned in), words (where the lines
// have their words, for a hum under them) }.
function fitRoom(levels, lines = null, { absent = null } = {}) {
  const n = levels.length;
  const silentAt = (i) => levels[i] <= -90 && !(absent && absent[i]);
  const spans = lines ? framesOf(lines, n) : soundsOf(n, silentAt);
  const words = new Uint8Array(n);
  for (const s of spans) for (let i = s.a; i < s.b; i++) words[i] = 1;
  // The take's own silence is counted 20 ms or more inside a line's words,
  // clear of where a time rounded to a frame may put the fit's.
  const deep = new Uint8Array(n);
  for (const s of spans) for (let i = s.a + 2; i < s.b - 2; i++) deep[i] = 1;
  const all = new Uint8Array(n);
  let own = 0;
  for (let i = 0; i < n; i++) {
    if (!silentAt(i)) continue;
    all[i] = 1;
    if (deep[i]) own++;
  }
  // The voice's pauses, with all of that silence no room.
  const sp = speech(levels, { absent, silent: all });
  // Whole frames of the take's sound: not one a line's fade shares with the
  // silence next to it.
  const whole = (i) => i > 0 && i < n - 1 && !all[i - 1] && !all[i] && !all[i + 1] && !(absent && absent[i]);
  const place = new Uint8Array(n);
  for (const s of spans) {
    for (let i = s.a - 6; i < s.a - 1; i++) if (whole(i)) place[i] = 1;
    for (let i = s.b + 5; i < s.b + 11; i++) if (whole(i)) place[i] = 1;
  }
  for (const p of sp.pauses) {
    if (p.to - p.from < 0.25) continue;
    const a = Math.round((p.from + 0.05) / STEP);
    const b = Math.round((p.to - 0.05) / STEP);
    if (!spans.some((s) => a >= s.a && b <= s.b)) continue;
    for (let i = a; i < b; i++) if (whole(i)) place[i] = 1;
  }
  // Each of those frames over the 50 ms around it, of the frames of sound.
  const heard = [];
  for (let i = 0; i < n; i++) {
    if (!place[i]) continue;
    let e = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      if (all[k]) continue;
      e += 10 ** (levels[k] / 10);
      c++;
    }
    heard.push(10 * Math.log10(e / c + 1e-30));
  }
  const tenth = heard.length ? percentile(heard, 0.1) : null;
  let seconds = 0;
  for (const v of heard) if (v <= tenth + 4) seconds += STEP;
  // The quiet stretches inside the lines' words, none at a line's edge.
  const inside = (r) => spans.some((s) => r.from >= s.a * STEP - 1e-9 && r.to <= s.b * STEP + 1e-9);
  const runs = tenth === null ? [] : quietRuns(levels, tenth, { absent, silent: all }).filter(inside);
  const out = { words: spans.map((s) => ({ from: s.a * STEP, to: s.b * STEP })) };
  // Silence among the words with too little of the room around it is the
  // take's room.
  if (own && !(seconds >= 1 || seconds > own * STEP || runs.some((r) => r.to - r.from >= 0.3))) {
    const silent = Uint8Array.from(all, (v, i) => (v && !words[i] ? 1 : 0));
    return { ...out, silent, room: FLOOR, known: true, seconds: own * STEP, runs: [] };
  }
  const known = seconds >= 0.5 - 1e-9;
  return { ...out, silent: all, room: known ? tenth : null, known, seconds, runs: known ? runs : [] };
}

// A fit's lines, [{ from, to }] in seconds, as frames [a, b) of `n`, in order.
function framesOf(lines, n) {
  return lines
    .filter((l) => Number.isFinite(l.from) && Number.isFinite(l.to) && l.to >= l.from)
    .map((l) => ({ a: Math.max(0, Math.min(n, Math.floor(l.from / STEP))), b: Math.max(0, Math.min(n, Math.ceil(l.to / STEP))) }))
    .sort((x, y) => x.a - y.a);
}

// The lines of a fit's track not known from its cues.json: each stretch of
// sound between two of digital silence (30 ms of it or more), its words
// taken to start 80 ms in and end 150 ms before its end, as the fit cuts a
// line (see place.js), the middle of one shorter than that.
function soundsOf(n, silentAt) {
  const spans = [];
  let start = -1;
  let quiet = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && !silentAt(i)) {
      if (start < 0) start = i;
      quiet = 0;
      continue;
    }
    if (start < 0) continue;
    quiet++;
    if (quiet < 3 && i < n) continue;
    const end = i - quiet + 1;
    const a = start + Math.round(HEAD_KEPT / STEP);
    const b = end - Math.round(TAIL_KEPT / STEP);
    const mid = Math.floor((start + end) / 2);
    spans.push(a <= b ? { a, b } : { a: mid, b: mid });
    start = -1;
  }
  return spans;
}

// What a fit keeps of the take before a line's first word and after its
// last (see place.js HEAD and TAIL), a little less in a line played faster.
const HEAD_KEPT = 0.08;
const TAIL_KEPT = 0.15;

// Mains hum: the averaged spectrum of the quiet stretches, searched for
// peaks at whole multiples of 50 or 60 Hz that stand out from the bins
// around them. Also gives the broadband noise floor without the hum. The
// sound is a file, or one channel of raw floats at 48 kHz (a Raw), such as
// a take once it is cleaned. With `timeline` (a video's sound, the start of
// its clock) a file is read on the video's timeline, where the times are.
//
// A hum's lines are whole multiples of one frequency, the mains' own, to a
// tenth of a percent, and they hold through every pause: the notes of
// music, or a voice's own lines, found near such multiples sit each a
// little off them in its own way, and come and go. So the lines kept are
// those that hold from one quiet stretch to the next (see steady) and sit
// on one fundamental within 1 % of 50 or 60 Hz (see onOne), and a hum needs
// two of them at least, or the fundamental alone standing out clearly.
//
// With no pauses to listen in, it is looked for under the speech: in the
// middle of the file, or where `under` says the voice speaks ([{ from, to }]
// in seconds, a fit's lines, between which the fit's silence holds no hum).
async function hum(file, map, runs, duration, { timeline = false, under = null } = {}) {
  const picked = [];
  let total = 0;
  for (const r of runs) {
    if (total >= 6) break;
    // 50 ms off each end, away from the speech around it.
    const from = r.from + 0.05;
    const to = Math.min(r.to - 0.05, from + 6 - total);
    if (to - from < 0.2) continue;
    picked.push({ from, to });
    total += to - from;
  }
  // No pause to listen in: the middle of the file, where hum still shows as
  // sharp lines under the speech. Under 4 s of it, the voice's own lines
  // have no time to move and pass for hum, so none is looked for.
  const fromPauses = picked.length > 0 && total >= 0.6;
  // Up to 8 s of the speech `under` gives, from the middle of the file out.
  const spoken = under ? speechFrom(under, duration) : null;
  const length = spoken ? spoken.reduce((s, p) => s + p.to - p.from, 0) : duration;
  if (!fromPauses && !(length >= 4)) return { found: false, seconds: 0, noise: null, fromPauses: false };
  if (!fromPauses) {
    const mid = Math.max(0, duration / 2 - 4);
    picked.length = 0;
    if (spoken) picked.push(...spoken);
    else picked.push({ from: mid, to: Math.min(duration, mid + 8) });
  }
  const pieces = [];
  for (const p of picked) {
    if (typeof file !== "string") pieces.push(file.read(Math.round(p.from * RATE), Math.round((p.to - p.from) * RATE)));
    else pieces.push(await decodeAll(file, { channels: 1, seek: p.from, length: p.to - p.from, filter: (map && map.pan) || "", timeline }));
  }
  const seconds = pieces.reduce((s, p) => s + p.length, 0) / RATE;
  // The longest window that pieces holding half of what was picked, or 1.4
  // s of it, and two windows' length at least, are each as long as: a
  // window laid over two pieces joined end to end would hear the join,
  // which smears a hum's lines off their place.
  const held = (n) => pieces.filter((p) => p.length >= n).reduce((s, p) => s + p.length, 0) / RATE;
  const size = [32768, 16384, 8192].find((n) => held(n) >= Math.max((2 * n) / RATE, Math.min(1.4, seconds / 2))) || 8192;
  const usable = pieces.filter((p) => p.length >= size);
  const power = powerSpectrum(usable.length ? usable : [padTo(pieces, size)], size);
  if (!power) return { found: false, seconds, noise: null };
  const binHz = RATE / size;
  const at = (hz) => Math.round(hz / binHz);
  const prominence = (hz) => {
    const center = at(hz);
    const reach = Math.max(1, Math.round(Math.max(1, hz * 0.006) / binHz));
    let best = center;
    for (let k = center - reach; k <= center + reach; k++) if (power[k] > power[best]) best = k;
    const ring = [];
    const inner = Math.round(4 / binHz) + reach;
    const outer = Math.round(20 / binHz) + reach;
    for (let k = best - outer; k <= best + outer; k++) if (k > 0 && k < power.length && Math.abs(k - best) > inner) ring.push(power[k]);
    // The peak's own power, its neighbours in the window's main lobe added.
    const peak = power[best - 1] + power[best] + power[best + 1];
    const floor = median(ring) * 3;
    // Where the peak really is, between bins.
    const a = db(power[best - 1]);
    const b = db(power[best]);
    const c = db(power[best + 1]);
    const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
    return { hz: (best + Math.max(-0.5, Math.min(0.5, shift))) * binHz, rise: db(peak) - db(floor), power: peak };
  };
  // The pieces in parts of a quarter to half a second, to hear whether a
  // line holds from one to the next.
  const parts = [];
  for (const p of pieces) {
    const n = Math.max(1, Math.floor(p.length / (0.5 * RATE)));
    const step = Math.floor(p.length / n);
    for (let k = 0; k < n; k++) parts.push(p.subarray(k * step, (k + 1) * step));
  }
  const tries = [50, 60].map((base) => {
    const lines = [];
    for (let k = 1; k * base <= 1000; k++) {
      const p = prominence(k * base);
      if (p.rise >= 8 && steady(parts, p.hz)) lines.push({ k, ...p });
    }
    const { harmonics, hz } = onOne(lines, base, binHz);
    const strong = harmonics.filter((h) => h.rise >= 12);
    return { base, hz, harmonics, score: harmonics.reduce((s, h) => s + h.rise, 0), strong: strong.length };
  });
  tries.sort((a, b) => b.score - a.score);
  const best = tries[0];
  const first = best.harmonics.find((h) => h.k === 1);
  // Heard in pauses, two lines on one fundamental are hum when two of them,
  // or the fundamental, stand out clearly, or when there are four; under
  // speech only two clear lines are, since a voice has lines of its own. A
  // hum heard at its fundamental alone is one too, in the pauses: that line
  // on 50 or 60 Hz itself, within 1 %, 15 dB or more over the sound around
  // it, holding through four parts of the pauses or more. No note of music
  // sits that near (G1 is 49.0 Hz, A#1 58.3 Hz and B1 61.7 Hz).
  const lone = fromPauses && parts.length >= 4 && best.harmonics.length === 1 && Boolean(first) && first.rise >= 15;
  const clear = lone || (best.harmonics.length >= 2 && (fromPauses ? best.strong >= 2 || (first && first.rise >= 15) || best.harmonics.length >= 4 : best.strong >= 2));
  const humPowerAll = best.harmonics.reduce((s, h) => s + h.power, 0);
  const found = Boolean(clear) && db(humPowerAll / 3) > -80;
  // The broadband floor: everything from 100 Hz up, without the hum's lines.
  let broadband = 0;
  const skip = new Set();
  if (found) for (const h of best.harmonics) for (let k = at(h.hz) - 2; k <= at(h.hz) + 2; k++) skip.add(k);
  for (let k = at(100); k < power.length; k++) if (!skip.has(k)) broadband += power[k];
  const humPower = found ? humPowerAll : 0;
  return {
    found: Boolean(found),
    base: found ? best.base : null,
    // The fundamental as this recording has it, which its lines sit on.
    hz: found ? Math.round(best.hz * 1000) / 1000 : null,
    harmonics: found ? best.harmonics.map((h) => ({ k: h.k, hz: Math.round(h.hz * 10) / 10, rise: Math.round(h.rise) })) : [],
    level: found ? Math.round(db(humPower / 3) * 10) / 10 : null,
    noise: Math.round(db(broadband / 3) * 10) / 10,
    seconds: Math.round(seconds * 100) / 100,
    fromPauses,
  };
}

// Up to 8 s of the stretches `spans` gives ([{ from, to }] in seconds), the
// ones nearest the middle of the file first, each 0.2 s or longer, in order.
function speechFrom(spans, duration) {
  const mid = duration / 2;
  const near = spans.filter((s) => s.to - s.from >= 0.2).sort((a, b) => Math.abs((a.from + a.to) / 2 - mid) - Math.abs((b.from + b.to) / 2 - mid));
  const out = [];
  let total = 0;
  for (const s of near) {
    if (total >= 8) break;
    const to = Math.min(s.to, s.from + 8 - total);
    if (to - s.from < 0.2) continue;
    out.push({ from: s.from, to });
    total += to - s.from;
  }
  return out.sort((a, b) => a.from - b.from);
}

// Whether a line at `hz` holds through the parts of the quiet stretches, as
// a hum does: put in order of the line's power in each, the middle part has
// a tenth of its mean power at least. A note of music sounds in some of
// them and not in the rest, so the middle one has little of it. Four parts
// at least are needed to tell; with fewer, every line holds.
function steady(parts, hz) {
  if (parts.length < 4) return true;
  const power = parts.map((x) => tone(x, hz)).sort((a, b) => a - b);
  const mean = power.reduce((s, v) => s + v, 0) / power.length;
  return power[Math.floor(power.length / 2)] >= mean / 10;
}

// The power of a stretch at one frequency, through a Hann window, as
// powerSpectrum scales it: the window and the tone turn by a rotation each
// sample, so no sine is taken in the loop.
function tone(x, hz) {
  const n = x.length;
  if (n < 2) return 0;
  const w = (2 * Math.PI * hz) / RATE;
  const v = (2 * Math.PI) / (n - 1);
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const cv = Math.cos(v);
  const sv = Math.sin(v);
  let tc = 1;
  let ts = 0;
  let hc = 1;
  let hs = 0;
  let re = 0;
  let im = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const win = 0.5 - 0.5 * hc;
    sum += win;
    re += x[i] * win * tc;
    im -= x[i] * win * ts;
    const t = tc * cw - ts * sw;
    ts = ts * cw + tc * sw;
    tc = t;
    const h = hc * cv - hs * sv;
    hs = hs * cv + hc * sv;
    hc = h;
  }
  return sum > 0 ? (4 * (re * re + im * im)) / (sum * sum) : 0;
}

// The lines found near whole multiples of `base` that sit on one
// fundamental, and that fundamental: { harmonics, hz }. Each line's own
// frequency divided by its number is a fundamental it would have; the one
// most lines sit on (within 0.3 %, or half a hertz, or a tenth of a bin of
// the spectrum, whichever is most) is taken, fitted to them by least
// squares, and the lines on it kept: those within a tenth of a percent of
// their multiple of it, or a quarter of a hertz, as a hum's own lines sit,
// one of them its first, second or third. A fundamental more than 1 % off
// 50 or 60 Hz is no mains frequency, and keeps none. Steady notes of music
// fitted to a fundamental near 50 Hz sit each up to a few tenths of a
// percent off their multiples of it, high up, with none of them that low.
function onOne(lines, base, binHz) {
  const near = (h, f) => Math.abs(h.hz - h.k * f) <= Math.max(0.5, 0.003 * h.k * f, 0.1 * binHz);
  const on = (h, f) => Math.abs(h.hz - h.k * f) <= Math.max(0.25, 0.001 * h.k * f);
  const fit = (set) => set.reduce((s, h) => s + h.k * h.hz, 0) / set.reduce((s, h) => s + h.k * h.k, 0);
  const rise = (set) => set.reduce((s, h) => s + h.rise, 0);
  let best = [];
  for (const h of lines) {
    const set = lines.filter((x) => near(x, h.hz / h.k));
    if (set.length > best.length || (set.length === best.length && rise(set) > rise(best))) best = set;
  }
  if (!best.length) return { harmonics: [], hz: null };
  // Fitted to its lines, then the lines on that fitted fundamental.
  let hz = fit(best);
  const kept = lines.filter((x) => near(x, hz));
  if (kept.length) hz = fit(kept);
  if (!(Math.abs(hz - base) <= 0.01 * base)) return { harmonics: [], hz: null };
  // Fitted again to the lines that sit on it, as a hum's do.
  let held = kept.filter((x) => on(x, hz));
  if (held.length) {
    hz = fit(held);
    held = kept.filter((x) => on(x, hz));
  }
  if (!held.some((x) => x.k <= 3) || !(Math.abs(hz - base) <= 0.01 * base)) return { harmonics: [], hz: null };
  return { harmonics: held, hz };
}

function padTo(pieces, size) {
  const out = new Float32Array(size);
  let at = 0;
  for (const p of pieces) {
    const take = Math.min(p.length, size - at);
    out.set(p.subarray(0, take), at);
    at += take;
    if (at >= size) break;
  }
  return out;
}

// How sharp the esses are: the loud end of the band above 4.5 kHz while the
// voice speaks, against the voice's own level, in dB. Around -12 is a plain
// voice; -6 and up is hissing.
function sibilance(high, sp) {
  const values = [];
  for (let i = 0; i < high.length; i++) if (sp.on[i]) values.push(high[i]);
  if (values.length < 20) return null;
  return Math.round((percentile(values, 0.98) - sp.voice) * 10) / 10;
}

module.exports = { HOP, STEP, PAUSE_UNDER_VOICE, scan, clipFinder, channelMap, speech, spansOf, quietRuns, silenceIn, fitRoom, hum, sibilance, clockOf };
