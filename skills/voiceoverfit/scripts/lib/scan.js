"use strict";

// Reading a recording without changing it. One pass over the sound, chunk
// by chunk, keeps a few numbers for every 10 ms: the level of each channel
// above 80 Hz, of their sum and their difference, of the sibilant band above
// 4.5 kHz, the peaks of the samples as decoded, and where the sound sits
// flat on full scale. From those come which channel holds the voice, where
// it speaks and pauses, the room tone, and the quiet stretches the hum and
// noise are measured in.

const { RATE, decode, decodeAll, soundGaps, toStereo, averaged } = require("./ffmpeg");

// What a read of a file takes as `timeline` (see soundFrom): for a video,
// the start of its clock, else false. A still picture over a recording is
// no timeline to keep: its sound is read as a recording's, from its first
// sample. Read on the clock of a Matroska file of one frame, a seek near
// its start found no sound at all.
const clockOf = (info) => (info.video && !info.video.still ? Number(info.start) || 0 : false);
const { biquad, sections, powerSpectrum, db, percentile, median } = require("./dsp");
const { ArgumentError } = require("./errors");

const HOP = 480; // 10 ms at 48 kHz
const STEP = HOP / RATE;
const FLOOR = -120;
const CLIP = 0.999;
// How far under a line's voice a pause lies, at the least (see speech's
// `most`), in a fit's lines and in a track made of them.
const PAUSE_UNDER_VOICE = 12;
// A room within this many dB of the voice is a loud, steady sound under the
// words, as an air conditioner or a drone the noise reduction left is (see
// speech's `held`): the threshold, 8 dB over the room, sits within 22 dB of
// the voice there, and a word said 15 dB softer than the rest, as a reader
// lets the end of a sentence fall, can sink under it.
const NEAR_VOICE = 30;

// The levels are read above 80 Hz through an eighth-order Butterworth
// high-pass, four second-order sections, 48 dB an octave: a rumble under
// 50 Hz, a building's or a handling noise's, falls far enough under it not
// to fill the pauses the room is read in, where a 12 dB slope let it. It
// filters an array in place, best a Float64Array, and keeps its state from
// one call to the next, so a take is fed to it chunk by chunk. clean's own
// cut stays ffmpeg's highpass=f=80.
const BUTTERWORTH8 = [0.5098, 0.6013, 0.9, 2.5629];
const highpass80 = () => sections(BUTTERWORTH8.map((q) => ["highpass", 80, q]), RATE);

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
  const runs = new Array(channels).fill(0);
  const last = new Array(channels).fill(NaN);
  const same = new Array(channels).fill(0);
  const peaks = new Array(channels).fill(0);
  const places = [];
  const flats = [];
  let at = 0;
  // Each place holds the channels it is in (`channels`, from 0).
  const join = (list, p) => {
    const q = list[list.length - 1];
    if (q && p.time - q.last <= 0.005) {
      // A run on another channel may have started a moment before.
      q.time = Math.min(q.time, p.time);
      q.last = Math.max(q.last, p.last);
      q.samples += p.samples;
      for (const c of p.channels) if (!q.channels.includes(c)) q.channels.push(c);
    } else list.push({ ...p, channels: [...p.channels] });
  };
  const endRun = (c) => {
    if (runs[c] >= 3) {
      const time = (at - runs[c]) / rate;
      join(places, { time, last: time, samples: runs[c], channels: [c] });
    }
    runs[c] = 0;
  };
  const flat = (c, v) => {
    if (v === last[c] && Math.abs(v) > 0.05) same[c]++;
    else {
      if (same[c] >= 3 && flats.length < 200000) flats.push({ time: (at - same[c] - 1) / rate, samples: same[c] + 1, value: Math.abs(last[c]), channels: [c] });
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
    // A frame of any number of channels, `x` holding them from `i` on.
    frameOf(x, i) {
      for (let c = 0; c < channels; c++) one(c, x[i + c]);
      at++;
    },
    // Each channel's peak, as a fraction of full scale.
    peaks: () => peaks.slice(),
    done() {
      for (let c = 0; c < channels; c++) {
        endRun(c);
        flat(c, NaN);
      }
      const top = Math.max(...peaks);
      // The flat tops at the track's peak join the places; a clip on two
      // channels at once is one place, which names both.
      const all = [...places, ...flats.filter((f) => f.samples >= 4 && f.value >= 0.97 * top).map((f) => ({ ...f, last: f.time }))].sort((a, b) => a.time - b.time);
      const out = [];
      for (const p of all) join(out, p);
      return out.map(({ last, value, ...p }) => ({ ...p, channels: p.channels.sort((x, y) => x - y) }));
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
// samples that are not numbers are counted there too, one for one. A file
// of more than two channels is read with all of them as recorded, before
// any downmix, so a clip in one of them is found where the others hold
// something else, and each place names the channels it is in; with `peaks`
// set, each channel's peak comes back too. With `until` (seconds), the
// sound is read no further.
async function clipsAtOwnRate(file, channels, rate, timeline, stereo = "", until = null, only = null) {
  const finder = clipFinder(channels, rate);
  const bad = badCounter(rate);
  let at = 0;
  await decode(file, {
    channels,
    rate,
    timeline,
    filter: stereo,
    asIs: channels > 2,
    until,
    only,
    onChunk: (x) => {
      const n = x.length / channels;
      for (let i = 0; i < n; i++, at++) {
        const k = i * channels;
        let ok = true;
        for (let c = 0; c < channels; c++) if (!(x[k + c] < Infinity && x[k + c] > -Infinity)) ok = false;
        if (!ok) bad.frame(at, ...x.subarray(k, k + channels));
        finder.frameOf(x, k);
      }
    },
  });
  return { places: finder.done(), bad: bad.bad, peaks: finder.peaks() };
}

// The rate a sound is read at so: its own where it is kept as it was recorded
// at another than RATE.
const ownRate = ({ codec, sampleRate }) => (LOSSLESS.test(codec || "") && sampleRate > 0 && sampleRate !== RATE ? sampleRate : RATE);

// The same of a file whose sound is several tracks heard as one, each read by
// itself: added up they can go over full scale where none of them was clipped,
// and nothing is lost there, as they are added in floats. Each place names its
// track, from 1. Off any timeline a track read by itself starts at its own
// first sample, and 0 is where the first of them starts.
async function clipsOfEach(file, info, until = null) {
  const timeline = clockOf(info);
  const places = [];
  const bad = { count: 0, first: null };
  for (const track of info.audio.several) {
    // Nothing is heard of one that begins after all that is read.
    if (track.from >= Math.min(track.to, until === null ? Infinity : until)) continue;
    const one = await clipsAtOwnRate(file, Math.max(1, track.channels), ownRate(track), timeline, "", until, [track.place]);
    const late = timeline === false ? track.from - info.audio.offset : 0;
    places.push(...one.places.map((p) => ({ ...p, time: p.time + late, track: track.place + 1 })));
    if (!one.bad.count) continue;
    bad.first = Math.min(bad.first === null ? Infinity : bad.first, one.bad.first + late);
    bad.count += one.bad.count;
  }
  return { places: places.sort((a, b) => a.time - b.time), bad };
}

// The downmix to two a file of more than two channels is read through, as
// scan reads it (see toStereo): by the layout ffprobe gives it, or all of
// its channels averaged where it has none voiceoverfit mixes down, with the
// peaks of its channels read first where scan has not read them and that
// mixdown takes them, and kept with its facts. "" for one or two channels.
// A fit reads a video's own sound so: on the video's timeline it goes
// through Matroska, which keeps no layout, and the second ffmpeg then took
// three channels for 2.1, six for 5.1 and seven for 6.1, so the channel
// that landed on the LFE, as a 3.0's centre, was left out of the mix (v12
// sixth round, items 0 and 9 of the v12 fifth rechecks). With `until`
// (seconds), the peaks are read no further, as a fit reads a video's own
// sound only as far as the picture goes and the ten seconds past it a
// stretch of the voice is looked for in: read to the end of that sound,
// a sound that ran on past the picture was all decoded, and a timestamp
// that jumps far on, as in a damaged file, had ffmpeg fill the jump with
// silence, over a gigabyte for ten minutes of it (v12 seventh round, item
// 4 of the v12 sixth rechecks).
async function downmixOf(file, info, until = null) {
  if (!info.audio || !(info.audio.channels > 2)) return "";
  if (!averaged(info.audio) && !Array.isArray(info.audio.peaks)) {
    info.audio.peaks = (await clipsAtOwnRate(file, info.audio.channels, ownRate(info.audio), clockOf(info), "", until, info.audio.only)).peaks;
  }
  return toStereo(info.audio);
}

// What check says of a file whose sound holds samples that are not numbers
// (see scan), `broken` their count and the time of the first, and `more`
// after it. With `picture` (seconds), they were counted only up to the end
// of the file's picture there, as a fit counts those of a video's own sound
// in the part it mixes (see notNumbers).
function notNumbersError(name, broken, more = "", picture = null) {
  return new ArgumentError(`${name} holds ${broken.count} ${broken.count === 1 ? "sample that is not a number" : "samples that are not numbers"} (NaN or infinite)${picture === null ? "" : ` up to the end of its picture at ${picture.toFixed(2)} s`}, the first at ${broken.first.toFixed(2)} s, and no filter or meter reads past one. Make the file again: a text-to-speech model run at half precision, or a plug-in that failed, writes such samples.${more ? ` ${more}` : ""}`);
}

// The samples that are not numbers in a file's sound, as scan counts them:
// every channel of more than two as recorded, else the one or two it reads,
// at the file's own rate where it reads it so, else at 48 kHz. With `until`
// (seconds), the sound is read no further, as a fit counts those of a
// video's own sound only in the part it mixes, up to the end of the
// picture: read to the end of that sound, a timestamp that jumps far on had
// ffmpeg fill the jump with silence, about 2 MB a second of it, and a
// video's sound that held such samples past its picture was counted whole
// (v12 eighth round, items 1 and 5 of the v12 seventh rechecks).
async function notNumbers(file, info, until = null) {
  if (info.audio.several) return (await clipsOfEach(file, info, until)).bad;
  const many = info.audio.channels > 2;
  const channels = many ? info.audio.channels : Math.min(2, Math.max(1, info.audio.channels || 1));
  return (await clipsAtOwnRate(file, channels, ownRate(info.audio), clockOf(info), "", until)).bad;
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
// first sample. `silences` are those gaps where they are known, of a sound
// cut out of a video's (see voice-clean's withoutAsked).
async function scan(file, info, { silences = null } = {}) {
  const timeline = clockOf(info);
  const channels = Math.min(2, Math.max(1, info.audio.channels || 1));
  const rate = ownRate(info.audio);
  // A file of more channels has its clipping read on each of them as
  // recorded first, and their peaks set the headroom of the downmix to two
  // that every reading then takes (see toStereo), kept with the file's
  // other facts, so a downmix of channels none of which is clipped never
  // reaches full scale itself.
  const many = info.audio.channels > 2;
  const each = many ? await clipsAtOwnRate(file, info.audio.channels, rate, timeline) : null;
  if (each) info.audio.peaks = each.peaks;
  const stereo = toStereo(info.audio);
  const finder = rate !== RATE || many || info.audio.several ? null : clipFinder(channels, RATE);
  const expected = Math.ceil(((info.audio.duration || info.duration || 60) / STEP) * 1.05) + 16;
  const out = { L: series(expected), R: series(expected), sum: series(expected), diff: series(expected), high: series(expected), peak: series(expected) };
  const hp = [highpass80(), highpass80()];
  const hf = [biquad("highpass", 4500, Math.SQRT1_2, RATE), biquad("highpass", 4500, Math.SQRT1_2, RATE)];
  const acc = { l: 0, r: 0, s: 0, d: 0, h: 0, p: 0, n: 0 };
  const corr = { lr: 0, ll: 0, rr: 0 };
  const peaks = [0, 0];
  const dc = [0, 0];
  const bad = badCounter(RATE);
  let samples = 0;
  // Each chunk's channels apart, high-passed as arrays.
  let left = new Float64Array(0);
  let right = new Float64Array(0);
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
    filter: stereo,
    onChunk: (x) => {
      const n = x.length / channels;
      if (left.length < n) {
        left = new Float64Array(n);
        right = new Float64Array(n);
      }
      const L = left.subarray(0, n);
      const R = right.subarray(0, n);
      for (let i = 0; i < n; i++) {
        L[i] = x[i * channels];
        if (channels === 2) R[i] = x[i * channels + 1];
      }
      hp[0](L);
      if (channels === 2) hp[1](R);
      for (let i = 0; i < n; i++) {
        const l = x[i * channels];
        const r = channels === 2 ? x[i * channels + 1] : l;
        if (!(l < Infinity && l > -Infinity && r < Infinity && r > -Infinity)) bad.frame(samples, l, ...(channels === 2 ? [r] : []));
        const hl = L[i];
        const hr = channels === 2 ? R[i] : hl;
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
  const atOwn = finder ? null : info.audio.several ? await clipsOfEach(file, info) : each || (await clipsAtOwnRate(file, channels, rate, timeline, stereo));
  const places = finder ? finder.done() : atOwn.places;
  // Counted at the file's own rate where it was read so, since resampling
  // spreads one such sample over many.
  const broken = atOwn && (atOwn.bad.count || !bad.bad.count) ? atOwn.bad : bad.bad;
  if (broken.count) throw notNumbersError(name, broken);
  const gaps = silences || (timeline !== false ? await soundGaps(file, info) : []);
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
    stereo,
    // A file of more than two channels with no layout to say which is
    // which, all of them read as one (see toStereo): how many, and whether
    // it has a layout, one voiceoverfit has no mixdown for.
    ...(averaged(info.audio) ? { summed: info.audio.channels, ...(info.audio.layout ? { unmixed: true } : {}) } : {}),
  };
}

// Which channel carries the voice. A channel more than 20 dB quieter than
// the other while the voice speaks is left out; two channels that cancel
// when added (one wired backwards) are taken as their difference. `found`
// says what was heard, `note` also what the cleaning did about it.
function channelMap(s) {
  if (s.channels === 1) return { kind: "mono", pan: "", levels: s.levels.sum, found: null, note: null };
  const stereo = s.stereo || "aformat=channel_layouts=stereo";
  if (s.summed) {
    // A layout ffprobe gives that voiceoverfit has no mixdown for, as a 5.1
    // in the order a MOV can keep it, is a layout all the same, where the
    // note said the file had none (v12 fourth round, items 2 and 14 of the
    // v12 third rechecks).
    const found = s.unmixed ? `The file has ${s.summed} channels in a layout voiceoverfit has no mixdown for, so all of them were read as one.` : `The file has ${s.summed} channels and no layout that says which is which, so all of them were read as one.`;
    return { kind: "both", pan: "pan=mono|c0=0.5*c0+0.5*c1", stereo, levels: s.levels.sum, found, note: found, summed: s.summed, ...(s.unmixed ? { unmixed: true } : {}) };
  }
  const loud = (v) => percentile(s.absent ? v.filter((_, i) => !s.absent[i]) : v, 0.95);
  const l = loud(s.levels.L);
  const r = loud(s.levels.R);
  if (r < l - 20) {
    const found = `Only the left channel carries the voice (the right one is ${Math.round(l - r)} dB quieter).`;
    return { kind: "left", pan: "pan=mono|c0=c0", stereo, levels: s.levels.L, found, note: found.replace(/\.$/, ", so the left one was used alone.") };
  }
  if (l < r - 20) {
    const found = `Only the right channel carries the voice (the left one is ${Math.round(r - l)} dB quieter).`;
    return { kind: "right", pan: "pan=mono|c0=c1", stereo, levels: s.levels.R, found, note: found.replace(/\.$/, ", so the right one was used alone.") };
  }
  if (s.correlation < -0.5) {
    const found = "The two channels cancel each other when mixed (one is wired backwards).";
    return { kind: "difference", pan: "pan=mono|c0=0.5*c0-0.5*c1", stereo, levels: s.levels.diff, found, note: found.replace(/\.$/, ", so they were mixed with one turned over.") };
  }
  return { kind: "both", pan: "pan=mono|c0=0.5*c0+0.5*c1", stereo, levels: s.levels.sum, found: null, note: null };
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
//
// With `held`, over a room within NEAR_VOICE dB of the voice, a pause is
// where the room holds, not where the level falls under the threshold: a
// reader lets a word fall at the end of a line or a sentence, a few dB over
// a steady sound under the voice and under a threshold that sits within 16
// dB of the voice there. So a frame whose 50 ms level stands RISE dB or more
// over the room around it is speech too (see roomsAround), which a room that
// rises over a long take, as a drone or an air conditioner can, keeps to the
// level it has there. A room's own 50 ms levels keep within about 3.5 dB of
// its room tone: pink noise, a drone, and the rooms of the case table's
// takes; a rumble heavy just above 80 Hz swings more, and a pause in it may
// then read as shorter than it is. A room that swings more, as traffic or a
// fan that varies does, or as a noise reduction leaves one (one run of
// ffmpeg 8's turns a swing of 5 dB into 8, ffmpeg 4.4's runs over their own
// output leave 10 to 17 dB), raises that rise to its own swing, read where
// the reading sets that swing apart from the words (see speech), or to the
// rise a reading of the take it came from was made at (`rise`), never under
// RISE.
const RISE = 4;

// How far the room heard apart from the words has to stand over its
// quietest moments for half of its frames, dB, for the stretches set apart
// from the words to tell its swing (see speech): a steady room's 50 ms
// levels sit within about half a dB of the quietest 5 % around them for half
// of the time, a breath, a rustle or a click on its own leaving that so, while
// a pink room swinging 3 to 6 dB at a quarter or half a hertz sits 1 to 4 dB
// over it, and what one run of a noise reduction leaves of it 0.9 to 7 dB.
// SWAY_FRAMES is how much of that room, in 10 ms frames, it takes to tell.
const SWAY = 0.8;
const SWAY_FRAMES = 50;

// How far the room's swing can raise the rise, dB: a room swings 3 to 6 dB
// as recorded (traffic, a fan that varies), and what a noise reduction
// leaves of it up to about 17 dB (one run of ffmpeg 8's over a pink room
// swinging 6 dB, or ffmpeg 4.4's runs over a steady one). A stretch set apart
// that stands further over it is some other sound.
const MOST_SWING = 8;
const MOST_SWING_CLEANED = 18;

// How far under the rise the level a stretch holds for 40 ms can sit, dB,
// for it to hold over the room (see holds in speech): a soft word's 10 ms
// levels hold within about a dB of its 50 ms level.
const HOLD_SLACK = 1.5;

// How far from a stretch of speech that has a frame over the plain
// threshold (the louder of the room plus 8 dB and the voice less 30 dB) a
// stretch the held reading alone finds can lie and still be speech, seconds:
// a reader's soft word, at a sentence's end or start or after a short
// pause, lies next to louder words, while a swing of the room that stands
// RISE dB over its quietest moments, before the first word or after the
// last, lies apart from them (a pink room swinging 5 dB at half a hertz had
// a line file laid from a second and a half before its first word). After
// the first word a syllable reaches twice as far (SYLLABLE): a reader's
// last soft syllable can follow the one before it after most of a second,
// a few dB over a steady drone, where the crests of a room that swings,
// and what a noise reduction leaves of it, stand out further on. A
// syllable is shorter than
// SWING as recorded, a crest of a room's slow swing staying over its
// quietest moments for a third of a second and more at a time (traffic, a
// fan that varies); in a take a noise reduction cleaned (`cleaned`), whose
// swings ffmpeg 4.4's runs leave brief and frequent, shorter than LONE.
// From LONE on, such a stretch apart from the words tells how far the room
// swings (see speech); a click or a keystroke, which holds over the room for
// under 40 ms, is no stretch at all.
const ATTACH = 0.5;
const SYLLABLE = 1;
const LONE = 0.1;
const SWING = 0.25;

// The room around each frame, for `held` (see speech): the quietest 5 % of
// the 50 ms levels (`smooth`) within AROUND seconds of it, read every
// second on a histogram slid along them, never under `room`, the room of
// all of them. Returns the room at frame i.
const AROUND = 3;
function roomsAround(smooth, room, roomy) {
  const n = smooth.length;
  const reach = Math.round(AROUND / STEP);
  const every = Math.round(1 / STEP);
  const BIN = 0.25;
  const LOW = -120;
  const bins = new Int32Array(Math.round(-LOW / BIN) + 1);
  const bin = (v) => Math.max(0, Math.min(bins.length - 1, Math.round((v - LOW) / BIN)));
  const marks = new Float32Array(Math.ceil(n / every));
  let count = 0;
  let a = 0;
  let b = 0;
  for (let m = 0; m < marks.length; m++) {
    const at = m * every;
    for (const end = Math.min(n, at + reach); b < end; b++) if (roomy(b)) bins[bin(smooth[b])]++, count++;
    for (const start = Math.max(0, at - reach); a < start; a++) if (roomy(a)) bins[bin(smooth[a])]--, count--;
    let k = 0;
    if (count) for (let seen = 0, want = Math.floor(0.05 * (count - 1)); k < bins.length; k++) if ((seen += bins[k]) > want) break;
    marks[m] = count ? Math.max(room, LOW + k * BIN) : room;
  }
  return (i) => marks[Math.min(marks.length - 1, Math.round(i / every))];
}
// A room that changes level part way, as an air conditioner coming on or
// going off does: the take's own quiet (see ownQuiet), stretches of 0.25 s
// or more held within 6 dB and more than 6 dB under the voice, sits at its
// room (`room`, within 4 dB of it) and, a second or more of each, STEP_UP
// dB or more over it, and those at each lie together in time: all of one
// before all of the other, or one between two stretches of the other, as a
// room that steps up or down, ramps, or comes on and goes off again leaves
// them. A reader's soft phrases and held vowels lie among the pauses, at
// the room, instead (take-p20, t-u12-s10, boy-drone-28, long 4min and the
// swinging rooms of the table hold none so). Read with the plain threshold,
// 8 dB over the take's quietest 5 %, the louder part's room reads as speech
// from a step of about 8 dB, and held to the room around each frame from
// one of 6 dB near the step, so its pauses are lost.
//
// Returns the room at each of the n frames, or null: the take's quietest
// 5 % (`room`) where it sits at its room, and where it sits louder each
// louder stretch's level as far under its middle as the room's stretches
// sit over `room`, from the middle of one stretch to the next in a straight
// line, so a room that ramps up is followed; a stretch that stands over those
// within STEP_REACH seconds on both sides of it, or 3 dB or more over the
// next one on a side that has none so near, is taken down to them, as a soft
// phrase in the louder part would be (a soft last word of 0.6 s, the next
// louder stretch 7 s before it, raised the room there 6 dB and read as a
// pause). Between the last stretch at one
// level and the first at the other, each level goes on, frame by frame, as
// far as the room stays nearer it than the other, as where the room rises
// in a pause, also into the stretches at the other level where it rose
// slowly, and a straight line runs over the rest, as over a sentence the
// room rose under. `smooth` is the 50 ms levels, `voice` the voice's level
// (dB).
const STEP_UP = 6;
const CHANGE_UP = 4;
const STEP_REACH = 3;
const VOICE_BODY = 3;
const UP_HOLD = 0.5;
const UP_SLOPE = 2;
function roomSteps(levels, smooth, { room, voice, absent = null, silent = null, up: stepUp = STEP_UP }) {
  const n = levels.length;
  if (!(voice > room + 10)) return null;
  const quiet = ownQuiet(levels, voice - 6, { absent, silent });
  const seconds = (xs) => xs.reduce((t, q) => t + q.to - q.from, 0);
  const frame = (t) => Math.max(0, Math.min(n, Math.round(t / STEP)));
  // A louder stretch is a pause of the louder room where it lasts UP_HOLD
  // seconds and holds level, the middle of its first third within UP_SLOPE dB
  // of its last third's: a dense take's soft syllables hold a quarter of a
  // second at a time at scattered levels, and the voice or music fading
  // out at a take's end falls through them.
  const steady = (q) => {
    const a = frame(q.from);
    const z = frame(q.to);
    const third = Math.max(1, Math.floor((z - a) / 3));
    return Math.abs(percentile(Array.from(smooth.subarray(a, a + third)), 0.5) - percentile(Array.from(smooth.subarray(z - third, z)), 0.5)) <= UP_SLOPE;
  };
  const marks = quiet
    .filter((q) => Math.abs(q.level - room) <= stepUp - 2 || (q.level >= room + stepUp && q.to - q.from >= UP_HOLD && steady(q)))
    .map((q) => ({ ...q, up: q.level >= room + stepUp }))
    .sort((x, y) => x.from - y.from);
  // The runs of one level after the other, in time: two, or three.
  const blocks = [];
  for (const q of marks) {
    const b = blocks[blocks.length - 1];
    if (b && b.up === q.up) b.items.push(q);
    else blocks.push({ up: q.up, items: [q] });
  }
  // A louder block of under a second between two at the room is a breath or
  // a held syllable among the pauses, as a room that changes level leaves
  // none, and the blocks on either side of it are one: on a real voice over
  // an air conditioner that came on in the third pause, a held breath of
  // 0.6 s at 18 dB over the room in the first sentence left the louder
  // part's pauses read as speech. A short stretch at the room between two
  // louder ones is the room going off for a while, and stays.
  for (let k = 1; k + 1 < blocks.length; ) {
    if (blocks[k].up && seconds(blocks[k].items) < 1) blocks.splice(k - 1, 3, { up: false, items: [...blocks[k - 1].items, ...blocks[k + 1].items] });
    else k++;
  }
  if (blocks.length < 2 || blocks.length > 3 || blocks.some((b) => seconds(b.items) < 1)) return null;
  // The louder part's quiet is the louder room's: half or more of the take's
  // own quiet over the stretch of the take it spans, as a room's pauses
  // fill it. A long take over a drone held some 5 dB more of its quiet over
  // it in one part, short of the louder level for most of it.
  for (const b of blocks.filter((x) => x.up)) {
    const from = b.items[0].from;
    const to = b.items[b.items.length - 1].to;
    if (seconds(b.items) < 0.5 * seconds(quiet.filter((q) => q.to > from && q.from < to))) return null;
  }
  // How far the room's own stretches sit over its quietest 5 %, as their
  // middle: each louder stretch stands for the room that far under its own.
  const lows = blocks.filter((b) => !b.up).flatMap((b) => b.items.map((q) => q.level - room));
  const over = Math.max(0, Math.min(3, percentile(lows, 0.5)));
  for (const b of blocks.filter((x) => x.up)) {
    b.items.forEach((q, k) => {
      const near = (side) => {
        const there = b.items.filter((x, j) => (side < 0 ? j < k : j > k));
        const close = there.filter((x) => (side < 0 ? x.to >= q.from - STEP_REACH : x.from <= q.to + STEP_REACH));
        if (close.length) return close.reduce((m, x) => Math.min(m, x.level), Infinity);
        // The next one further off, where this one stands 3 dB or more over it.
        const next = there[side < 0 ? there.length - 1 : 0];
        return next && next.level + 3 <= q.level ? next.level : Infinity;
      };
      const both = Math.max(near(-1), near(1));
      q.at = Math.max(room + stepUp - over, (Number.isFinite(both) ? Math.min(q.level, both) : q.level) - over);
      q.mid = frame((q.from + q.to) / 2);
    });
  }
  const out = new Float32Array(n).fill(room);
  for (const b of blocks.filter((x) => x.up)) {
    const first = b.items[0];
    const last = b.items[b.items.length - 1];
    for (let i = frame(first.from); i < Math.min(n, first.mid); i++) out[i] = first.at;
    b.items.forEach((q, k) => {
      const next = b.items[k + 1];
      if (next) for (let i = q.mid, z = next.mid; i < z; i++) out[i] = q.at + ((next.at - q.at) * (i - q.mid)) / Math.max(1, z - q.mid);
    });
    for (let i = last.mid; i < frame(last.to); i++) out[i] = last.at;
  }
  // From one block to the next: each level goes on as far as the room
  // holds nearer it than the other, three frames in a row out of it ending
  // that, and short of a word; a straight line runs over what is left.
  for (let k = 0; k + 1 < blocks.length; k++) {
    const b = blocks[k];
    const c = blocks[k + 1];
    const last = b.items[b.items.length - 1];
    const first = c.items[0];
    const was = b.up ? last.at : room;
    const will = c.up ? first.at : room;
    const mid = (last.level + first.level) / 2;
    const top = Math.max(last.level, first.level) + 6;
    // Within 3 dB of a level, on its side of the other: a room that ramps
    // from one to the other leaves it on the way.
    const nearer = (i, level) => (level > mid ? smooth[i] > Math.max(mid, level - 3) : smooth[i] < Math.min(mid, level + 3)) && smooth[i] < top;
    let z = frame(first.from);
    for (let miss = 0, i = z - 1; i >= frame(last.from) + 1; i--) {
      miss = nearer(i, first.level) ? 0 : miss + 1;
      if (miss >= 3) break;
      if (!miss) z = i;
    }
    let a = Math.min(frame(last.to), z);
    for (let miss = 0, i = a; i < z; i++) {
      miss = nearer(i, last.level) ? 0 : miss + 1;
      if (miss >= 3) break;
      if (!miss) a = i + 1;
    }
    for (let i = frame(last.to); i < a; i++) out[i] = was;
    for (let i = z; i < frame(first.from); i++) out[i] = will;
    // Through the room's own stretches between the two levels on the way,
    // as a room that ramps up over a pause leaves them.
    const lowLevel = Math.min(last.level, first.level);
    const highLevel = Math.max(last.level, first.level);
    const points = [{ i: a, v: was }, ...quiet.filter((q) => frame(q.from) >= a && frame(q.to) <= z && q.level > lowLevel + 1 && q.level < highLevel - 1).map((q) => ({ i: frame((q.from + q.to) / 2), v: Math.max(room, q.level - over) })), { i: z, v: will }];
    for (let k = 0; k + 1 < points.length; k++) {
      const p = points[k];
      const q = points[k + 1];
      for (let i = p.i; i < q.i; i++) out[i] = p.v + ((q.v - p.v) * (i - p.i + 0.5)) / Math.max(1, q.i - p.i);
    }
  }
  // A louder block at either end of the take goes on to that end.
  if (blocks[0].up) for (let i = 0; i < frame(blocks[0].items[0].from); i++) out[i] = blocks[0].items[0].at;
  const end = blocks[blocks.length - 1];
  if (end.up) for (let i = frame(end.items[end.items.length - 1].to); i < n; i++) out[i] = end.items[end.items.length - 1].at;
  for (let i = 0; i < n; i++) out[i] = Math.max(room, out[i]);
  // Each frame's room is the highest within 20 ms of it: the 50 ms levels a
  // held reading compares with it rise 20 ms ahead of a step, and at a step
  // in a pause that the noise reduction smeared over 40 ms, a straight line
  // through the smear read as a word of 40 ms parting that pause in two.
  const wide = Float32Array.from(out);
  for (let i = 0; i < n; i++) for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) wide[i] = Math.max(wide[i], out[k]);
  return wide;
}

function speech(levels, { minPause = 0.15, absent = null, silent = null, room: given = null, most = null, held = false, wasNear = false, rise = RISE, cleaned = false, brief = null, steps = false, rooms: map = null } = {}) {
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
  const cap = Number.isFinite(most) && voice > room + 10 ? voice - most : Infinity;
  const threshold = Math.min(Math.max(room + 8, voice - 30, -90), cap);
  // Over a room that changes level part way (see roomSteps), with `steps`,
  // the room at each frame stands for the take's quietest 5 % there: its
  // threshold and the room a held reading rises over, so the louder part's
  // pauses read as pauses. A stretch of a take is read by the take's own
  // (`rooms`, at each of its frames), which more of the take tells.
  const rooms = map && map.length ? Float32Array.from({ length: n }, (_, i) => Math.max(room, map[Math.min(map.length - 1, i)])) : steps && !Number.isFinite(given) ? roomSteps(levels, smooth, { room, voice, absent, silent }) : null;
  // Whether the room changes level by CHANGE_UP dB or more as this reading
  // has it, short of the step it reads by: what a noise reduction learned in
  // one part leaves of the other can stand further over the rest once
  // cleaned (a room that rose 4 dB as recorded stood 6 dB and more over the
  // rest once ffmpeg 8 cleaned it), so a reading of the cleaned take reads
  // it against the room there too (see voice-clean and voice-fit).
  const changes = Boolean(rooms) || (steps && !Number.isFinite(given) && Boolean(roomSteps(levels, smooth, { room, voice, absent, silent, up: CHANGE_UP })));
  // The room there raises the threshold no further than VOICE_BODY dB under
  // the voice: a louder room nearer it reads as speech, where a threshold
  // over the voice read the words there as pauses and a split went by them.
  const ceiling = Math.max(threshold, voice - VOICE_BODY);
  const above = rooms ? (i) => Math.min(Math.max(rooms[i] + 8, voice - 30, -90), cap, ceiling) : () => threshold;
  // Held where the room around a frame sits within NEAR_VOICE dB of the
  // voice and 10 dB or more under it, or anywhere 10 dB or more under it
  // where the room sat that near as the take was read (`wasNear`): a noise
  // reduction that took that room down took soft words a few dB over it
  // down with it, and they stand over what it left about as they stood
  // over the room.
  const nearby = held && voice > room + 10 ? roomsAround(smooth, room, roomy) : null;
  const around = nearby && rooms ? (i) => Math.max(nearby(i), rooms[i]) : nearby;
  const roomAt = around || (rooms ? (i) => rooms[i] : () => room);
  const close = (r) => voice > r + 10 && (wasNear || voice - r < NEAR_VOICE);
  let near = false;
  const on = new Uint8Array(n);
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
  const gap = Math.round(minPause / STEP);
  const loud = (a, b) => {
    for (let i = a, run = 0; i < b; i++) if ((run = present(i) && levels[i] > above(i) ? run + 1 : 0) >= 4) return true;
    return false;
  };
  const reach = Math.round(ATTACH / STEP);
  const further = Math.round(SYLLABLE / STEP);
  // The level a stretch holds for 40 ms or more at frame i: the middle of
  // the 10 ms levels within 30 ms of it, so a click or a keystroke, a frame
  // or three over the room, leaves the room's own level there. A soft word
  // holds within about a dB of its 50 ms level (HOLD_SLACK).
  const holds = (i) => {
    const w = [];
    for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) if (present(k)) w.push(levels[k]);
    w.sort((x, y) => x - y);
    return w.length ? w[Math.floor(w.length / 2)] : FLOOR;
  };
  // One reading at a rise, the stretches it set apart as the room's own
  // swings returned, how far each stood over the room around it at the most,
  // with how far the room heard apart from the words stands over its
  // quietest moments for half of its frames (`sway`, null with too little
  // of it to tell): before the first word and after the last, and anywhere
  // in a cleaned take, half a second or more from any word.
  const readAt = (over) => {
    const swings = [];
    const clicks = [];
    let sway = null;
    for (let i = 0; i < n; i++) {
      const r = roomAt(i);
      const by = Boolean(around) && roomy(i) && close(r);
      near = near || by;
      on[i] = present(i) && (levels[i] > above(i) || (by && smooth[i] > r + over)) ? 1 : 0;
    }
    for (const [a, b] of runsOf(1)) if ((b - a) * STEP < 0.04) for (let i = a; i < b; i++) on[i] = 0;
    for (const [a, b] of runsOf(0)) if (a > 0 && b < n && b - a < gap) for (let i = a; i < b; i++) on[i] = 1;
    // A stretch with no 40 ms over the plain threshold in it that holds over
    // the room around it for under 40 ms (see holds), as a click or a
    // keystroke does, is no word wherever it lies: smoothed over 50 ms, two
    // clicks of a mouse 90 ms apart stood 7 dB over a drone for 0.14 s, a
    // soft word between two others in a pause as recorded and, before the
    // first word, the room's swing.
    if (near) {
      const heldOver = (a, b) => {
        for (let i = a; i < b; i++) if (present(i) && holds(i) >= roomAt(i) + over - HOLD_SLACK) return true;
        return false;
      };
      for (const [a, b] of runsOf(1)) {
        if (loud(a, b) || heldOver(a, b)) continue;
        for (let i = a; i < b; i++) on[i] = 0;
        clicks.push([a, b]);
      }
    }
    // Where the take as recorded holds such a click or keystroke, the frames
    // a noise reduction spreads it over (`brief`, see briefMask) are no word
    // and no swing of the room in a reading of the cleaned take either, and
    // what is left of a stretch that lay on them goes with them, but for a
    // word, with 40 ms over the plain threshold in it: on ffmpeg 8 a click
    // of 15 ms in each pause of a take over a loud room read as a word, so
    // clean kept every pause as two of a second around it, and on ffmpeg 4.4
    // a double click before the words set the room's swing at 18 dB. A
    // word's frames are not among them (see briefMask), so a stretch of the
    // cleaned reading that runs from a word into a click's spread loses the
    // spread alone: kept whole for the word in it, keystrokes 0.6 s before a
    // sentence over a loud room started a line with them, 1.2 s before its
    // words.
    if (brief) {
      const lay = new Uint8Array(n);
      for (const [a, b] of runsOf(1)) {
        let touches = false;
        for (let i = a; i < b && !touches; i++) touches = Boolean(brief[i]);
        if (touches) lay.fill(1, a, b);
      }
      for (let i = 0; i < n; i++) if (brief[i]) on[i] = 0;
      for (const [c, d] of runsOf(1)) {
        let was = false;
        for (let i = c; i < d && !was; i++) was = Boolean(lay[i]);
        if (was && !loud(c, d)) for (let i = c; i < d; i++) on[i] = 0;
      }
    }
    // A stretch the held reading alone finds, with no 40 ms over the plain
    // threshold in it, is speech next to one that has them, or next to
    // such a stretch that is, as a reader's soft words follow one another
    // at the end of a sentence (see ATTACH and SYLLABLE). Before the first
    // word, apart from it, the room alone has been, and after the last a
    // stretch apart from the words is the room's, its swing where it lasts
    // LONE. As recorded, one between the first word and the last is a soft
    // word too, however long: a phrase a reader says 10 dB softer, a few dB
    // over a drone that never swings, has no frame over the plain threshold
    // for two seconds and more (drone220's second sentence); a swing in a
    // long pause stays under the rise the room's swings before and after
    // the words set (see below). In a cleaned take, where a noise
    // reduction leaves the room's swings brief and a soft word it left
    // standing stands well over them, one apart from the words is a swing
    // anywhere where it lasts LONE, and a syllable reaches SYLLABLE under
    // LONE.
    if (near) {
      const spans = runsOf(1);
      const anchored = spans.map(([a, b]) => loud(a, b));
      const kept = anchored.slice();
      for (let grew = true; grew; ) {
        grew = false;
        spans.forEach(([a, b], k) => {
          if (kept[k]) return;
          if (spans.some(([c, d], j) => kept[j] && c - b <= reach && a - d <= reach)) kept[k] = grew = true;
        });
      }
      const first = anchored.indexOf(true);
      const last = anchored.lastIndexOf(true);
      // A syllable after the first word reaches SYLLABLE from a stretch kept
      // so, but no stretch reaches on from it: one after another, brief
      // swings of a room a noise reduction left would carry a line through
      // a long pause.
      const syllable = spans.map(([a, b], k) => !kept[k] && first >= 0 && k > first && (b - a) * STEP < (cleaned ? LONE : SWING) && spans.some(([c, d], j) => kept[j] && c - b <= further && a - d <= further));
      syllable.forEach((v, k) => {
        if (v) kept[k] = true;
      });
      spans.forEach(([a, b], k) => {
        if (kept[k]) return;
        if (!cleaned && first >= 0 && k > first && k < last) return;
        for (let i = a; i < b; i++) on[i] = 0;
        // Long enough to be no stray frame, and apart from the words: the
        // room's own swing, unless it lies on a click or a keystroke the take
        // as recorded holds over the room for under 40 ms (`brief`), however
        // far ffmpeg 4.4's runs over their own output spread it.
        let click = false;
        if (brief) for (let i = a; i < b && !click; i++) click = Boolean(brief[i]);
        if ((b - a) * STEP >= LONE && !click) {
          let top = -Infinity;
          for (let i = a; i < b; i++) top = Math.max(top, smooth[i] - roomAt(i));
          swings.push(top);
        }
      });
      // The room heard apart from the words: as recorded before the first
      // word and after the last, in a cleaned take anywhere, half a second
      // or more from any word.
      const lead = first >= 0 ? spans[first][0] - reach : n;
      const tail = last >= 0 ? spans[last][1] + reach : 0;
      const away = new Int32Array(n);
      for (let i = 0, at = -n; i < n; i++) away[i] = i - (at = on[i] ? i : at);
      for (let i = n - 1, at = 2 * n; i >= 0; i--) away[i] = Math.min(away[i], (at = on[i] ? i : at) - i);
      const apart = [];
      // A click's or a keystroke's frames are none of it (see `brief`): on
      // ffmpeg 4.4 a double click a second before a line file's first word
      // read as the room swinging 10 dB.
      for (let i = 0; i < n; i++) if (roomy(i) && !on[i] && !(brief && brief[i]) && away[i] > reach && (cleaned || i < lead || i >= tail)) apart.push(smooth[i] - roomAt(i));
      if (apart.length >= SWAY_FRAMES) sway = percentile(apart, 0.5);
    }
    return { swings, sway, clicks };
  };
  // A room that swings past the rise shows it in the stretches set apart
  // as its own swings: read again with the rise at the highest of them, so
  // that a crest of it next to the words is no word either (a line file
  // over pink noise swinging 6 dB at a quarter of a hertz ran on 0.7 s past
  // its last word). Soft words within that rise of such a room cannot be
  // told from its swing. A room heard apart from the words that holds for
  // half of its frames does not swing, and a stretch set apart in it is a
  // sound of its own, a breath or a rustle, which raises nothing: one before
  // the first word of a take over a drone, or what a noise reduction left of
  // one in a pause while it took the drone down, read as that room's swing,
  // took a reader's soft words for the room in all of the take. The rise
  // goes no further than a room swings (MOST_SWING).
  const asked = Math.max(RISE, Number.isFinite(rise) ? rise : RISE);
  const first = readAt(asked);
  const { swings, sway } = first;
  const swung = near && sway !== null && sway >= SWAY;
  const top = swung && swings.length ? Math.min(Math.max(...swings) + 0.5, cleaned ? MOST_SWING_CLEANED : MOST_SWING) : -Infinity;
  const used = top > asked ? top : asked;
  const { clicks } = used > asked ? readAt(used) : first;
  const sp = spansOf(on);
  // The share of the sound there is, not of the timeline.
  if (absent) {
    let there = 0;
    for (let i = 0; i < n; i++) there += present(i) ? 1 : 0;
    let spoken = 0;
    for (let i = 0; i < n; i++) spoken += on[i];
    sp.share = there ? spoken / there : 0;
  }
  return { room, voice, threshold, ...sp, ...(near ? { held: true, rise: used, clicks } : {}), ...(rooms ? { rooms } : {}), ...(changes ? { changes } : {}) };
}

// The frames, of `n`, around each click or keystroke the take's reading as
// recorded took for no word (`sp.clicks`, see speech), as a mask for a
// reading of the cleaned take to take those for no word and no swing (see
// speech's `brief`): a noise reduction spreads a click, mostly on after it
// (ffmpeg 8's one run left a click of 15 ms reading as 0.22 s, four
// keystrokes over 0.44 s as 0.58 s, and ffmpeg 4.4's two runs a click of 15
// ms as 0.36 s), so each is widened by BRIEF_BEFORE seconds before it and
// BRIEF_AFTER after, but for the frames within BRIEF_SPARE seconds of a
// word, a burst of typing read as one stretch as a click is. A click
// within half a second of a word, masked only where it lay half a second or
// more from all of them, read as part of that word once spread, so a line
// started with keystrokes 0.6 s before its words and clean kept a pause
// whole around typing 0.4 s after a sentence. Null where there are none.
const BRIEF_BEFORE = 0.06;
const BRIEF_AFTER = 0.4;
// How near a word as recorded a frame can be and still be masked, seconds:
// a noise reduction can leave a word's soft onset or decay standing a little
// past where the take as recorded reads it (see voice-clean's EDGE).
const BRIEF_SPARE = 0.15;
function briefMask(sp, n) {
  if (!sp || !sp.clicks || !sp.clicks.length || !sp.on) return null;
  const before = Math.round(BRIEF_BEFORE / STEP);
  const after = Math.round(BRIEF_AFTER / STEP);
  const spare = Math.round(BRIEF_SPARE / STEP);
  // How far each frame is from the nearest word.
  const away = new Int32Array(n);
  for (let i = 0, at = -2 * n; i < n; i++) away[i] = i - (at = i < sp.on.length && sp.on[i] ? i : at);
  for (let i = n - 1, at = 3 * n; i >= 0; i--) away[i] = Math.min(away[i], (at = i < sp.on.length && sp.on[i] ? i : at) - i);
  const mask = new Uint8Array(n);
  let any = false;
  for (const [a, b] of sp.clicks) {
    for (let i = Math.max(0, a - before); i < Math.min(n, b + after); i++) {
      if (away[i] <= spare) continue;
      mask[i] = 1;
      any = true;
    }
  }
  return any ? mask : null;
}

// Whether a reading over a room that changes level part way (`sp.rooms`,
// see roomSteps) has its louder part within PAUSE_UNDER_VOICE dB of the
// voice, its quietest moments within two more: its pauses read as speech
// there, as over any room that near.
function louderNear(sp) {
  if (!sp || !sp.rooms) return false;
  let top = -Infinity;
  for (const v of sp.rooms) top = Math.max(top, v);
  return top >= sp.voice - PAUSE_UNDER_VOICE - 2;
}

// Whether a take's room, as clean's analyse read it in the take's pauses
// before it was cleaned (`a.noise`, where `a.roomWhere` says it was read),
// sat within NEAR_VOICE dB of its voice: its pauses are held to that room
// once cleaned too, where a noise reduction took it down, and a reader's
// soft words a few dB over it with it (see speech's `wasNear`). A take whose
// pauses hold no room, digital silence only, has none: the quietest 5 % of
// the rest of it is its own soft speech.
const nearRoom = (a) => a.roomWhere !== null && a.roomWhere !== undefined && a.noise > -100 && a.speech.voice - a.noise < NEAR_VOICE;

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

// Digital silence, -90 dBFS or under, as an editor, a noise gate, a
// text-to-speech model or a fit leaves it: stretches of it 0.15 s long or
// more, and all of it at the file's start and end, as a mask over the
// levels, else null. A quiet room whose 10 ms levels dip under -90 dBFS now
// and then keeps those frames as its own. Where the file has no sound
// (`absent`) is neither. Read on the `peaks` as decoded as well, given them
// (see scan): the high-pass the levels go through rings on for some 60 ms
// into zeros, which would lengthen the quiet stretch before them.
const SILENT_RUN = Math.round(0.15 / STEP);
function silenceMask(levels, absent = null, peaks = null) {
  const n = levels.length;
  const gone = (i) => Boolean(absent && absent[i]);
  const at = (i) => (levels[i] <= -90 || (peaks !== null && peaks[i] <= -90)) && !gone(i);
  const silent = new Uint8Array(n);
  let any = false;
  const mark = (a, b) => {
    for (let i = a; i < b; i++) {
      if (gone(i)) continue;
      silent[i] = 1;
      any = true;
    }
  };
  let a = 0;
  while (a < n && (at(a) || gone(a))) a++;
  mark(0, a);
  let b = n;
  while (b > a && (at(b - 1) || gone(b - 1))) b--;
  mark(b, n);
  for (let k = a; k < b; ) {
    if (!at(k)) {
      k++;
      continue;
    }
    let e = k;
    while (e < b && at(e)) e++;
    if (e - k >= SILENT_RUN) mark(k, e);
    k = e;
  }
  return any ? silent : null;
}

// The stretches of digital silence, 0.15 s or more, the mask `silent` holds
// from frame `a` to frame `b`, as [{ a, b }] in frames.
function silentStretches(silent, a, b) {
  const out = [];
  let run = 0;
  for (let i = a; i <= b; i++) {
    if (i < b && silent[i]) run++;
    else {
      if (run >= SILENT_RUN) out.push({ a: i - run, b: i });
      run = 0;
    }
  }
  return out;
}

// Whether digital silence is the room of a track, from how many of its
// pauses hold a stretch of it (`silent`) and how many a quiet stretch of
// sound (`sound`), counted pause by pause, not in seconds: it holds in more
// of them, and in at most two of them, or a third, does a sound hold, as a
// gate lets none through but a pause or two. A take whose pauses hold its
// room stays a recording however many dropouts cut stretches out of its
// words. Twenty stretches of it are a gate's whatever else is so, and so
// are six with no quiet stretch of sound at all beside them. Fewer an edit
// can have left, so they are the room only where the voice falls away
// toward them (`fallsAway`, see fallsToSilence), as it does where a gate
// shuts or a model's words fade, while a mute cuts through what is there,
// words as a rule. With no quiet stretch of sound to weigh them against,
// it takes three such stretches, as a gate leaves them, or one a voice
// fades into, as a model's do, or a voice with no floor, that dips toward
// silence between its sounds as a recording over a room never does (see
// dipsBetween).
const SILENT_MANY = 20;
const SILENT_ALONE = 6;
const silentRoom = (silent, sound, modelLike, fallsAway) => {
  if (sound && !(silent > sound && (sound <= 2 || sound * 3 <= silent))) return false;
  if (silent >= (sound ? SILENT_MANY : SILENT_ALONE)) return true;
  return sound ? fallsAway() : (silent >= 3 && fallsAway()) || modelLike();
};

// Whether the voice falls away toward a track's stretches of digital
// silence (`stretches`, in frames): the quieter of the 30 ms of sound on
// the two sides of nine in ten of them 15 dB or more under the voice's
// peaks (`voice`, dB). Under six of them a quiet stretch of sound half a
// second or more long that is not fading (`runs`, seconds, read in
// `levels`) says otherwise: a recording running with its room before the
// first word, a stray mute or two later. Six or more with no such edge to
// them are a gate's whatever it let through, as a long open stretch.
function fallsToSilence(peaks, stretches, voice, runs, levels) {
  if (voice === null) return false;
  if (stretches.length < 6 && runs.some((r) => r.to - r.from >= 0.5 && !fading(levels, r))) return false;
  return stretches.filter((s) => quieterSide(peaks, s) <= voice - 15).length >= 0.9 * stretches.length;
}

// The loudest peak of the 30 ms of sound on each side of the digital
// silence `stretch`, the quieter of the two, in dB (see fadesInto).
function quieterSide(peaks, stretch) {
  const near = (from, by) => {
    let m = FLOOR;
    for (let k = 0, i = from; k < 3 && i >= 0 && i < peaks.length; k++, i += by) m = Math.max(m, peaks[i]);
    return m;
  };
  return Math.min(near(stretch.a - 1, -1), near(stretch.b, 1));
}

// How far the sound next to digital silence is under the voice's peaks when
// the voice fades into it: 55 dB, or down to -85 dBFS in a take that quiet.
const fadedTo = (voice) => Math.max(voice - 55, -85);

// Digital silence is no room where the source made a sound of its own
// around it: before the first word or after the last, as a recorder or an
// editor leaves it (a second of it at the start of a screen recording), or
// an edit left silent in a take that holds a room. There the room is read
// without it, between the words, as in the same take without it. Silence
// between the words is the room, as a noise gate or text to speech leaves
// it, when its pauses say so (see silentRoom): every quiet stretch of the
// take counted against the silent ones, those before the first word and
// after the last too, so one long edit, or a mute in a take that starts
// with its room, is still an edit.
//
// Silence that lies only before the first word and after the last is no
// room either, but for a take with no quiet stretch of its own whose voice
// fades into that silence and dips toward it between its sounds, as a line
// of text to speech does (see fadesInto and dipsBetween). A recorded line
// padded with zeros sits on its room up to them, and one an editor faded
// into them still sits on its room between its words.
//
// The levels are read above 80 Hz and `peaks` are the 10 ms peaks of the
// samples as decoded (see scan), which no filter rings into the zeros.
// Returns { silent, room }: `silent` the mask of the frames that are no
// room (null when there are none), `room` where the take's digital silence
// is its room ("between" the words, or at both "ends"), else null, and
// `only` when digital silence is all the take has for pauses and that
// cannot be told to be a room or an edit.
function silenceIn(levels, absent = null, peaks = null) {
  const none = { silent: null, room: null };
  const silent = silenceMask(levels, absent, peaks);
  if (!silent) return none;
  const sp = speech(levels, { absent, silent });
  if (!sp.spans.length || !(sp.voice > sp.room + 10) || !(sp.room > -90)) return none;
  const first = Math.floor(sp.spans[0].from / STEP);
  const last = Math.min(levels.length, Math.ceil(sp.spans[sp.spans.length - 1].to / STEP));
  const runs = quietRuns(levels, sp.room, { absent, silent });
  const between = silentStretches(silent, first, last);
  if (!between.length) {
    const faded = !runs.length && peaks && fadesInto(peaks, sp, absent) && dipsBetween(peaks, first, last, absent);
    return faded ? { silent: null, room: "ends" } : { silent, room: null };
  }
  const voice = peaks ? voicePeak(peaks, sp, absent) : null;
  const modelLike = () => voice !== null && (between.some((s) => quieterSide(peaks, s) <= fadedTo(voice)) || dipsBetween(peaks, first, last, absent));
  // Without the peaks the voice cannot be followed down: as a gate's.
  const fallsAway = () => !peaks || fallsToSilence(peaks, between, voice, runs, levels);
  if (silentRoom(between.length, runs.length, modelLike, fallsAway)) return { silent: null, room: "between", ...(modelLike() ? { model: true } : {}) };
  // No quiet stretch of sound and one or two silent ones the voice does not
  // fade into: an edit or a line of text to speech, which nothing here tells
  // apart, and the room is not known either way (`only`).
  return { silent, room: null, ...(runs.length ? {} : { only: true }) };
}

// Whether a take's voice fades into the digital silence at both of its
// ends, as a line of text to speech does: five frames of it or more at
// each end, and the loudest peak of the 30 ms of sound next to one of them
// 55 dB or more under the voice's peaks (the 90th percentile of the peaks
// while it speaks, `sp`), or at -85 dBFS or under in a take that quiet (see
// fadedTo). A recorded line padded with zeros has its room right up to
// them, 10 to 50 dB under its words. Read on the peaks as decoded: the
// high-pass the levels go through rings on into the zeros.
function fadesInto(peaks, sp, absent = null) {
  const n = peaks.length;
  const gone = (i) => Boolean(absent && absent[i]);
  let a = 0;
  let lead = 0;
  while (a < n && (gone(a) || peaks[a] <= -90)) {
    if (!gone(a)) lead++;
    a++;
  }
  let b = n - 1;
  let trail = 0;
  while (b >= a && (gone(b) || peaks[b] <= -90)) {
    if (!gone(b)) trail++;
    b--;
  }
  if (lead < 5 || trail < 5 || a > b) return false;
  const voice = voicePeak(peaks, sp, absent);
  if (voice === null) return false;
  const near = (from, by) => {
    let m = FLOOR;
    for (let k = 0, i = from; k < 3 && i >= 0 && i < n; k++, i += by) m = Math.max(m, peaks[i]);
    return m;
  };
  return Math.min(near(a, 1), near(b, -1)) <= fadedTo(voice);
}

// The voice's peaks while it speaks (`sp`): their 90th percentile, in dB, or
// null under 20 frames of it.
function voicePeak(peaks, sp, absent = null) {
  const loud = [];
  for (let i = 0; i < peaks.length; i++) if (sp.on[i] && !(absent && absent[i])) loud.push(peaks[i]);
  return loud.length < 20 ? null : percentile(loud, 0.9);
}

// Whether the sound between the first word (frame `first`) and the last
// (`last`) dips toward silence, as a model's words do and a room never lets
// them: the 1st percentile of its 10 ms peaks 12 dB or more under their 5th.
function dipsBetween(peaks, first, last, absent = null) {
  const v = [];
  for (let i = first; i < Math.min(peaks.length, last); i++) if (peaks[i] > -90 && !(absent && absent[i])) v.push(peaks[i]);
  if (v.length < 50) return false;
  return percentile(v, 0.01) <= percentile(v, 0.05) - 12;
}

// A take's room, read in its quiet stretches (see quietRuns, at `sp.room`,
// the quietest 5 % of its sound): in those between its first word and its
// last when there are any, else in those before the first word or after
// the last that are not fading, as a second of the room recorded before
// the first word is not: a fade, of music or of a room's own sound, is no
// room (see fading). Its level is the middle of those stretches' own 10 ms
// levels: where they are a small part of the take, its quietest 5 % lands
// on their edges, a word's onset smoothed into them, and reads them louder
// than they are. A stretch after the last word that clean cuts down, a
// fade-out say, is no room the cleaned take still has, so before and after
// are read where both have it. `roomAt` says where the clean that made this
// track read the room ("edges" or "between", from its clean.json, or null):
// a clean that read it in the second of room before the first word leaves
// 0.3 s of that, and a pause between the words of what it made may hold a
// soft sound, so the track keeps being read where its clean read it, in
// what that clean kept there (see keptEdges), near the level it read there
// (`roomNear`, dB, from its clean.json).
// The near silence a recorder or a codec leaves before the room starts or
// after it stops, a little over digital silence, is no stretch of the room
// either (see nearSilence): in a short file with no pause of its own it can
// be all the quiet there is, and read as the room it passed a drone under
// every word as a room 66 dB under the voice.
// Returns { known, level (dB, or null), runs, all, where }: `runs` those
// the room is read in first (`between` set on them), then the others of a
// steady edge, longest first in each, for the hum and the noise to be
// learned in; `all` every quiet stretch, for the music test (see
// soundUnder); `where` the room was read ("between" the words, or at the
// "edges"). A take whose quietest 5 % is digital silence has it as its room.
function takeRoom(levels, sp, { absent = null, silent = null, roomAt = null, roomNear = null, peaks = null } = {}) {
  const all = quietRuns(levels, sp.room, { absent, silent });
  const digital = sp.room <= -100;
  const unknown = { known: digital, level: digital ? sp.room : null, runs: all, all, where: digital ? silenceWhere(levels, sp) : null };
  // Where a clean read the room at the edges, what it kept of them, whole:
  // before the first word, else after the last, where the room it read
  // lay there, as a recorder's near silence after the last word: read
  // before the first word alone, that stretch was refused and the room not
  // measured, the reason given that no pause was long enough. Where neither
  // is read so, the levels of those it kept say why for the reports
  // (`edgeTried`, none where it kept too little of them).
  const tried = [];
  if (roomAt === "edges" && sp.spans.length && !digital) {
    for (const edge of keptEdges(levels, sp, { absent, silent })) {
      const level = edgeLevel(levels, edge, roomNear);
      if (level !== null && level <= sp.voice - 15 && !(Number.isFinite(roomNear) && level > roomNear + 12)) return { known: true, level, runs: [{ ...edge, between: true }], all, where: "edges" };
      if (level !== null) tried.push(level);
    }
    unknown.edgeTried = tried;
  }
  if (!sp.spans.length || !all.length) return unknown;
  const first = sp.spans[0].from;
  const last = sp.spans[sp.spans.length - 1].to;
  const inside = (r) => r.from >= first - 0.015 && r.to <= last + 0.015;
  const between = all.filter(inside);
  const floor = nearSilence(levels, sp, { absent, silent, peaks });
  const edges = all.filter((r) => !inside(r) && !fading(levels, r) && !(floor !== null && levelIn(levels, [r]) <= floor));
  if (!between.length && !edges.length) return unknown;
  // The stretches the room is read in, and the others of a steady edge.
  const read = roomAt === "edges" && edges.length ? edges : between.length ? between : edges;
  const rest = read === between ? edges : [];
  const level = levelIn(levels, read);
  // A clean read the room at the edges and they are gone: a stretch far
  // over what it read there holds soft speech, not the room.
  if (roomAt === "edges" && Number.isFinite(roomNear) && level > roomNear + 12) return unknown;
  return { known: true, level, runs: [...read.map((r) => ({ ...r, between: true })), ...rest], all, where: read === between ? "between" : "edges" };
}

// How far under the quietest moments between a take's first word and its
// last a stretch at its start or end sits to be no part of its sound, dB:
// the near silence a recorder or a codec leaves before the room starts or
// after it stops, a little over digital silence. No word is that far under
// the sound it was said over, nor is a room under the words that far under
// the quiet between them.
const UNDER_ROOM = 20;

// How loud that near silence is at the most, dBFS, where it sits UNDER_ROOM
// to FAR_UNDER_ROOM dB under those quietest moments: a little over digital
// silence's -90. A quiet room recorded before the first word of a dense take
// with no pause can sit 20 dB under its quietest syllables too, at -72 dBFS
// say, and is the room.
const NEAR_SILENT = -80;

// How far under those quietest moments a stretch at a take's start or end
// is that near silence at any level, dB: a recorder's noise before the room
// starts can sit a few dB over NEAR_SILENT, as white noise at -77 dBFS 48 dB
// under a drone at -28 did, which check passed as the room 58 dB under the
// voice, while a quiet room before a dense loud take sits 32 to 36 dB under
// its quietest syllables (eleven-room-lead, live-dense) and is its room.
const FAR_UNDER_ROOM = 40;

// The level at or under which a stretch at a take's start or end is that
// near silence (see UNDER_ROOM): UNDER_ROOM dB under the quietest 5 % of
// the 10 ms levels between its first word and its last (`sp`), digital
// silence and missing sound left out, and NEAR_SILENT at the most, or with
// `far`, FAR_UNDER_ROOM dB under them at any level. Null with under 20 of
// those levels, and where the voice dips toward silence between its sounds,
// as a model's does (see dipsBetween, on the 10 ms peaks `peaks`): a
// model's floor at its ends is the room it has.
function nearSilence(levels, sp, { absent = null, silent = null, peaks = null, far = false } = {}) {
  if (!sp.spans.length) return null;
  const first = Math.floor(sp.spans[0].from / STEP);
  const last = Math.min(levels.length, Math.ceil(sp.spans[sp.spans.length - 1].to / STEP));
  const v = [];
  for (let i = first; i < last; i++) if (!(absent && absent[i]) && !(silent && silent[i]) && levels[i] > -90) v.push(levels[i]);
  if (v.length < 20) return null;
  if (peaks && dipsBetween(peaks, first, last, absent)) return null;
  const quiet = percentile(v, 0.05);
  return far ? Math.max(Math.min(NEAR_SILENT, quiet - UNDER_ROOM), quiet - FAR_UNDER_ROOM) : Math.min(NEAR_SILENT, quiet - UNDER_ROOM);
}

// How near one level the 10 ms levels of near silence over NEAR_SILENT hold,
// from their tenth percentile to their ninetieth, dB: a recorder's or a
// codec's noise holds within a dB or two, a fade falls through more.
const STEADY = 3;

// The frames at a file's start and end that are that near silence (see
// nearSilence), as a mask over the 10 ms levels, else null: walked in from
// each end over frames at or under its level, the digital silence and
// missing sound among them passed over and left to what marks them (see
// silenceMask), past NEAR_SILENT only where they hold steady (STEADY), as a
// recorder's noise does and a fade does not. Read against the quietest
// moments between the first word and the last as a plain reading finds
// them, which with that near silence over a twentieth of the file takes it
// for the room, its threshold 30 dB under the voice, and reads the room and
// the pauses as words: 0.3 s of noise at -85 dBFS at each end of a line file
// with a second and a half of its room before and after its words had check
// pass its room as not measured, and clean and a fit run no noise
// reduction. Marked as absent, those frames are neither speech nor room in
// any reading (see speech).
function nearEdges(levels, { absent = null, peaks = null } = {}) {
  const sp = speech(levels, { absent });
  const n = levels.length;
  const passed = (i) => Boolean(absent && absent[i]) || levels[i] <= -90 || (peaks !== null && peaks[i] <= -90);
  const far = nearSilence(levels, sp, { absent, peaks, far: true });
  if (far === null) return null;
  const close = nearSilence(levels, sp, { absent, peaks });
  const mask = new Uint8Array(n);
  // From one end (`by` +1 from the start, -1 from the end) to the frame
  // `stop`, over frames at or under `bound`: the frames over NEAR_SILENT
  // among them, and where the walk stopped.
  const walk = (from, by, bound, stop) => {
    const over = [];
    let i = from;
    for (; i !== stop && (passed(i) || levels[i] <= bound); i += by) if (!passed(i) && levels[i] > NEAR_SILENT) over.push(levels[i]);
    return { over, at: i };
  };
  let start = 0;
  for (const [from, by] of [[0, 1], [n - 1, -1]]) {
    const stop = by > 0 ? n : start - 1;
    let w = walk(from, by, far, stop);
    if (w.over.length >= 5 && percentile(w.over, 0.9) - percentile(w.over, 0.1) > STEADY) w = walk(from, by, close, stop);
    for (let i = from; i !== w.at; i += by) if (!passed(i)) mask[i] = 1;
    if (by > 0) start = w.at;
  }
  return mask.some(Boolean) ? mask : null;
}

// What a clean that read the room at a take's edges kept of them (see
// takeRoom): the stretch before the first word without its last 50 ms,
// where the word's onset sits, and the one after the last word without
// its first 150 ms, where the word's decay does, each 0.15 s long or more
// and holding none of the digital silence or missing sound around it, in
// that order.
function keptEdges(levels, sp, { absent = null, silent = null } = {}) {
  const none = (i) => Boolean((absent && absent[i]) || (silent && silent[i]));
  const lead = { a: 0, b: Math.round((sp.spans[0].from - 0.05) / STEP) };
  const tail = { a: Math.round((sp.spans[sp.spans.length - 1].to + 0.15) / STEP), b: levels.length };
  const out = [];
  for (const e of [lead, tail]) {
    let { a, b } = e;
    while (a < b && none(a)) a++;
    while (b > a && none(b - 1)) b--;
    if ((b - a) * STEP >= 0.15) out.push({ from: a * STEP, to: b * STEP });
  }
  return out;
}

// The level of a stretch a clean kept at a take's edge: the middle of its
// 10 ms levels, or of those within 6 dB of the level its clean read there
// (`near`, dB), given five of them: what clean keeps is 0.3 s, and a breath
// before the first word may be most of it. Soft words read as such a lead
// by a speech reading that sits on them stand 15 dB under the voice at the
// most, and a stretch 12 dB over what its clean read there holds something
// else; neither is the room (see takeRoom).
function edgeLevel(levels, edge, near) {
  const f = Array.from(levels.subarray(Math.round(edge.from / STEP), Math.round(edge.to / STEP)));
  const held = Number.isFinite(near) ? f.filter((v) => Math.abs(v - near) <= 6) : [];
  return f.length ? Math.max(FLOOR, percentile(held.length >= 5 ? held : f, 0.5)) : null;
}

// Where a take's digital silence lies when its quietest 5 % is that: a
// stretch of it between its first word and its last, or null when it lies
// only at its ends.
function silenceWhere(levels, sp) {
  if (!sp.spans.length) return null;
  const first = Math.floor(sp.spans[0].from / STEP);
  const last = Math.min(levels.length, Math.ceil(sp.spans[sp.spans.length - 1].to / STEP));
  for (let i = first, run = 0; i < last; i++) {
    run = levels[i] <= -90 ? run + 1 : 0;
    if (run >= SILENT_RUN) return "between";
  }
  return null;
}

// The frames of a quiet stretch a room is held to (see heldSteady): its 10
// ms levels, the first and last 30 ms left out, where a word decays into
// it or the next one starts.
const heldFrames = (levels, r) => Array.from(levels.subarray(Math.round(r.from / STEP) + 3, Math.round(r.to / STEP) - 3));

// Whether a quiet stretch `r` is steady, as a room's sound is: its 10 ms
// levels (see heldFrames) within 6 dB from the tenth percentile to the
// ninetieth. A word's decay, a breath or a soft syllable falls or swells
// through more, and so does a pause a strong hum fills, whose lines make
// every other 10 ms level swing.
function heldSteady(levels, r) {
  const f = heldFrames(levels, r);
  return f.length >= 19 && percentile(f, 0.9) - percentile(f, 0.1) <= 6;
}

// Whether a quiet stretch `r` at a take's edge is falling or rising, as a
// fade of music or of a room's own sound is: its first third of 10 ms
// levels 6 dB or more from its last. A room at an edge may swing about its
// level as any room's does, and goes neither way.
function fading(levels, r) {
  const f = heldFrames(levels, r);
  if (f.length < 3) return false;
  const third = Math.floor(f.length / 3);
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  return Math.abs(mean(f.slice(0, third)) - mean(f.slice(-third))) >= 6;
}

// The level of a room in its quiet stretches `runs` ([{ from, to }] in
// seconds): the middle of their 10 ms levels, or null with none.
function levelIn(levels, runs) {
  const at = [];
  for (const r of runs) for (let i = Math.max(0, Math.round(r.from / STEP)); i < Math.min(levels.length, Math.round(r.to / STEP)); i++) at.push(levels[i]);
  return at.length ? Math.max(FLOOR, percentile(at, 0.5)) : null;
}

// The room of a fit's voice.wav, or of a track made of one with its timing
// kept: the take's lines laid on the timeline, digital silence between
// them. That silence is the fit's and no room, and nor are the margins the
// fit keeps before a line's first word and after its last (see place.js),
// where a breath or a word's decay sits. The take's pauses between its
// lines are gone and a line's own may be tightened to 0.15 s, so the room
// can be a small part of the sound, and the quietest 5 % of all of it a
// breath or a soft syllable. So the room is read in the lines' own steady
// pauses alone (see heldIn), and where they hold none it is not known.
//
// `lines` are where the lines have their words, [{ from, to }] in seconds,
// from the fit's cues.json or its mark; without them, each stretch of sound
// between two of digital silence is a line, its margins at its edges.
// Digital silence among a line's words is the take's own: as in a take
// (see silenceIn), it is the room, as text to speech leaves it, when its
// lines' stretches of it and their steady pauses of sound say so (see
// silentRoom), and never where the fit read the room in its take in dBFS
// (`given`, from its cues.json, dB at the new loudness, or null): that room
// is the fit's reading, and the silence an edit left in the take.
// Returns { silent (a mask of the frames that are no room), room (dB, or
// null), known, runs (the steady pauses, for a hum and the noise to be
// learned in), words (where the lines have their words, for a hum under
// them) }.
function fitRoom(levels, lines = null, { absent = null, peaks = null, given = null } = {}) {
  const n = levels.length;
  const silentAt = (i) => (levels[i] <= -90 || (peaks !== null && peaks[i] <= -90)) && !(absent && absent[i]);
  const spans = lines ? framesOf(lines, n) : soundsOf(n, silentAt);
  const words = spans.map((s) => ({ from: s.a * STEP, to: s.b * STEP }));
  const all = silenceMask(levels, absent, peaks) || new Uint8Array(n);
  const heard = heldIn(levels, spans, { absent, silent: all });
  // The take's own silence, 20 ms or more inside a line's words, clear of
  // where a time rounded to a frame may put the fit's.
  const own = [];
  for (const s of spans) own.push(...silentStretches(all, s.a + 2, Math.max(s.a + 2, s.b - 2)));
  const sound = [];
  for (const s of spans) for (let i = s.a; i < s.b; i++) if (!all[i] && !(absent && absent[i])) sound.push(i);
  const roomy = peaks && sound.length >= 20 ? percentile(sound.map((i) => peaks[i]), 0.9) : null;
  const modelLike = () => roomy !== null && (own.some((s) => quieterSide(peaks, s) <= fadedTo(roomy)) || dipsBetween(peaks, spans[0].a, spans[spans.length - 1].b, absent));
  const fallsAway = () => !peaks || fallsToSilence(peaks, own, roomy, heard.runs, levels);
  const room = Number.isFinite(given) ? given <= -100 : silentRoom(own.length, heard.runs.length, modelLike, fallsAway);
  if (own.length > heard.runs.length && room) {
    const silent = new Uint8Array(n);
    const inside = new Uint8Array(n);
    for (const s of spans) for (let i = s.a + 2; i < s.b - 2; i++) inside[i] = 1;
    for (let i = 0; i < n; i++) silent[i] = all[i] && !inside[i] ? 1 : 0;
    return { words, silent, room: FLOOR, known: true, runs: [] };
  }
  return { words, silent: all, room: heard.runs.length ? heard.room : null, known: heard.runs.length > 0, runs: heard.runs };
}

// The room in a fit's lines (`regions`, [{ a, b }] in frames): their quiet
// stretches of 0.25 s or more (see quietRuns) at the quietest 1 % of the
// lines' 50 ms levels, else at the quietest 2 %, that are steady, as a
// room's sound is (see heldSteady). A pause a strong hum fills is not: the
// hum fills the lines then (see analyse). The room's level is the middle
// of those stretches' 10 ms levels. Returns { room (dB, or null), runs }.
function heldIn(levels, regions, { absent = null, silent = null } = {}) {
  const n = levels.length;
  const inside = new Uint8Array(n);
  for (const r of regions) for (let i = Math.max(0, r.a); i < Math.min(n, r.b); i++) inside[i] = 1;
  const roomy = (i) => inside[i] === 1 && !(absent && absent[i]) && !(silent && silent[i]);
  const heard = [];
  for (let i = 0; i < n; i++) {
    if (!roomy(i)) continue;
    let e = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      if (!roomy(k)) continue;
      e += 10 ** (levels[k] / 10);
      c++;
    }
    heard.push(10 * Math.log10(e / c + 1e-30));
  }
  if (!heard.length) return { room: null, runs: [] };
  const outside = Uint8Array.from(inside, (v, i) => (v && !(absent && absent[i]) ? 0 : 1));
  for (const share of [0.01, 0.02]) {
    const at = Math.max(FLOOR, percentile(heard, share));
    const runs = quietRuns(levels, at, { absent: outside, silent }).filter((r) => heldSteady(levels, r));
    if (runs.length) return { room: Math.max(FLOOR, percentile(runs.flatMap((r) => heldFrames(levels, r)), 0.5)), runs };
  }
  return { room: null, runs: [] };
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
// two of them at least, or the fundamental alone standing out clearly (see
// humPieces).
//
// It is looked for in the pauses when they hold 0.6 s or more. With 0.2 s
// of them or more that held no hum it is looked for both ways (see
// bothWays): the line on 50 or 60 Hz standing out under the speech and in
// those pauses alike is a hum, as a lone line in a take too short to give
// four parts of pause is. Else it is looked for under the speech: where `under` says the voice
// speaks ([{ from, to }] in seconds, a take's or a fit's lines', between
// which a gate's or the fit's silence holds no hum), from the middle of
// the take out; given none, in the middle of the file. Under 4 s of it the
// voice's own lines have no time to move and pass for hum, so none is
// looked for there, and `seconds` is 0. With `pausesOnly` it is looked for
// in 0.6 s of pauses or not at all, for the floor of a cleaned take's
// pauses. Found in the pauses, the room under it is the lower of the
// spectrum's floor there, which a hum's skirts can lift, and the middle of
// their levels through a notch on each of its lines (see roomUnderHum),
// which a line a little off them can, and `spans` says where. A hum found
// nowhere here may have come on part way or may be under the speech alone:
// see humOverRoom and humInBlocks.
async function hum(file, map, runs, duration, { timeline = false, under = null, pausesOnly = false, margin = 0.05 } = {}) {
  const picked = [];
  let total = 0;
  for (const r of runs) {
    if (total >= 6) break;
    // 50 ms off each end, away from the speech around it.
    const from = r.from + margin;
    const to = Math.min(r.to - margin, from + 6 - total);
    if (to - from < 0.2) continue;
    picked.push({ from, to, between: Boolean(r.between) });
    total += to - from;
  }
  const read = async (spans) => {
    const out = [];
    for (const p of spans) out.push(await pieceOf(file, p.from, p.to, { map, timeline }));
    return out;
  };
  const none = { found: false, seconds: 0, noise: null, fromPauses: false };
  // The floor and the room under a hum are the room's, so they are read in
  // the stretches the room is read in: a fade after the last word would
  // pull the floor down.
  const between = picked.filter((p) => p.between);
  const room = between.length ? between : picked;
  const pieces = picked.length && total >= 0.2 - 1e-9 ? await read(picked) : null;
  // What the pauses say when they hold 0.6 s or more and no hum.
  let quiet = null;
  if (pieces && total >= 0.6 - 1e-9) {
    const h = humPieces(pieces, { fromPauses: true });
    if (h.found) {
      const noise = await roomUnderHum(file, room, h, { map, timeline });
      return { ...h, noise: noise === null ? h.noise : Math.min(h.noise, noise), spans: room };
    }
    quiet = between.length && between.length < picked.length ? { ...h, noise: floorOf(spectrumOf(pieces.filter((_, i) => picked[i].between)), h.harmonics) } : h;
  }
  if (pausesOnly) return quiet || none;
  // Up to 8 s of the speech `under` gives, from the middle of the file out.
  // With 0.6 s of pause or more the speech has no say but the two-way test,
  // and only where it is known.
  if (quiet && !under) return quiet;
  const spoken = under ? speechFrom(under, duration) : null;
  const length = spoken ? spoken.reduce((s, p) => s + p.to - p.from, 0) : duration;
  if (!(length >= 4)) return quiet || none;
  const mid = Math.max(0, duration / 2 - 4);
  const speech = await read(spoken || [{ from: mid, to: Math.min(duration, mid + 8) }]);
  if (pieces) {
    const both = bothWays(pieces, speech);
    if (both) {
      const noise = await roomUnderHum(file, room, both, { map, timeline });
      return { ...both, noise: noise === null ? both.noise : Math.min(both.noise, noise), seconds: Math.round(total * 100) / 100, fromPauses: true, both: true, spans: room };
    }
  }
  return quiet || humPieces(speech, { fromPauses: false });
}

// A hum the search of the take's pauses and the middle of its speech did
// not find, looked for under the speech at each place in the take: up to
// BLOCKS blocks of 6 s of speech each, evenly over all of it, overlapping
// by half where the take is short, each read in one go, its seconds apart
// where a long pause lies between them, and needing 4 s of speech as any
// under-speech search does (see hum). Up to 300 Hz, where a hum's strong
// lines are and a voice's own stand out less, and with two of them 15 dB
// out, or its first alone, on 50 or 60 Hz where a voice has little, 25 dB
// out: more than the 12 of one search, as a voice's lines in one block of
// many now and then stand. So a hum that comes on part way and holds
// through the speech there, or one a gate or a noise suppressor left under
// the words alone, is found wherever it is. Returns the hum as humPieces
// gives it from the block it stands out most in, with `part` ({ from, to,
// words: true } in seconds) where it was heard, to the second of speech,
// when that is not all of the take, or null when none was found: walked
// out from the first and last block that held it, a second of speech at a
// time by halves of what lies between, to where its first line falls under
// a tenth of its power in its strongest second.
const BLOCKS = 16;
async function humInBlocks(file, map, spans, { timeline = false } = {}) {
  const seconds = [];
  for (const s of spans) if (s.to - s.from >= 0.2) for (let t = s.from; s.to - t >= 0.2; t += 1) seconds.push({ from: t, to: Math.min(s.to, t + 1) });
  if (seconds.length < 4) return null;
  const last = Math.max(0, seconds.length - 6);
  const count = last === 0 ? 1 : Math.min(BLOCKS, Math.ceil(last / 3) + 1);
  const read = (p) => pieceOf(file, p.from, p.to, { map, timeline });
  // Each block as it was tested, in order: where its seconds start, and
  // the seconds of it that held the hum.
  const blocks = [];
  for (let k = 0; k < count; k++) {
    const at = count === 1 ? 0 : Math.round((k * last) / (count - 1));
    const block = seconds.slice(at, at + 6);
    if (block.reduce((sum, p) => sum + p.to - p.from, 0) < 4 - 1e-9) continue;
    const from = block[0].from;
    const end = block[block.length - 1].to;
    // Read in one go, but never across a long pause, which would be held
    // whole in memory for nothing.
    const x = end - from <= 30 ? await pieceOf(file, from, end, { map, timeline }) : null;
    const pieces = [];
    for (const p of block) pieces.push(x ? x.subarray(Math.round((p.from - from) * RATE), Math.round((p.to - from) * RATE)) : await read(p));
    const h = humPieces(pieces, { fromPauses: false, clearer: 15, top: 300, firstAlone: 25 });
    if (!h.found) {
      blocks.push({ at, h: null });
      continue;
    }
    // Where in the block its first line is, by the seconds of it that hold
    // a tenth of the line's power in its strongest second or more.
    const power = pieces.map((p) => tone(p, h.harmonics[0].hz));
    const held = power.reduce((m, v) => Math.max(m, v), 0) / 10;
    const heard = power.map((v, i) => (v >= held ? at + i : -1)).filter((i) => i >= 0);
    blocks.push({ at, end: at + block.length - 1, h, held, first: heard[0], last: heard[heard.length - 1] });
  }
  const tested = blocks.filter((b) => b.h);
  if (!tested.length) return null;
  const best = tested.reduce((m, f) => (f.h.harmonics.length > m.h.harmonics.length || (f.h.harmonics.length === m.h.harmonics.length && f.h.level > m.h.level) ? f : m), tested[0]);
  if (tested.length === blocks.length) return { ...best.h };
  const hz = best.h.harmonics[0].hz;
  const heardAt = async (i) => tone(await read(seconds[i]), hz) >= best.held;
  // A block whose test failed may still hold the hum: a soft one under
  // loud words does not stand out from them. Where half its seconds hold
  // its line at the level the best block holds it, it counts as holding it.
  for (const b of blocks) {
    if (b.h) continue;
    const block = seconds.slice(b.at, b.at + 6);
    const heard = [];
    for (let i = 0; i < block.length; i++) if (await heardAt(b.at + i)) heard.push(b.at + i);
    if (heard.length * 2 >= block.length) Object.assign(b, { end: b.at + block.length - 1, held: best.held, heldLine: true, first: heard[0], last: heard[heard.length - 1] });
  }
  const found = blocks.filter((b) => b.h || b.heldLine);
  if (found.length === blocks.length) return { ...best.h };
  // The first second that holds it, between the block before the first
  // that held it, which did not, and that block's first; the last likewise.
  const before = blocks[blocks.indexOf(found[0]) - 1];
  let lo = before ? before.at + 1 : 0;
  let hi = found[0].first;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (await heardAt(mid)) hi = mid;
    else lo = mid + 1;
  }
  const first = hi;
  const after = blocks[blocks.indexOf(found[found.length - 1]) + 1];
  lo = found[found.length - 1].last;
  hi = after ? after.at + 5 : seconds.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (await heardAt(mid)) lo = mid;
    else hi = mid - 1;
  }
  const r2 = (t) => Math.round(t * 100) / 100;
  return { ...best.h, part: { from: r2(seconds[first].from), to: r2(seconds[lo].to), words: true } };
}

// The stretches of a take's own quiet, each by its level, wherever they
// lie and however loud it is around them: 0.25 s or more whose 50 ms levels
// hold within 6 dB, 12 dB or more under the voice (`top`, its level less
// that). Unlike the quiet stretches the room is read in (see quietRuns,
// within 4 dB of the quietest 5 %), these are there for a hum or a room
// that comes on part way, whose pauses the rest of the take does not share
// and may even be taken for speech. Returns [{ from, to, level }] in seconds
// and dB, in order; where the file has no sound and digital silence (see
// silenceMask) do not count.
function ownQuiet(levels, top, { absent = null, silent = null } = {}) {
  const n = levels.length;
  const out = (i) => Boolean((absent && absent[i]) || (silent && silent[i]) || levels[i] <= -90);
  const smooth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      if (out(k)) continue;
      e += 10 ** (levels[k] / 10);
      c++;
    }
    smooth[i] = c ? 10 * Math.log10(e / c + 1e-30) : FLOOR;
  }
  const found = [];
  const min = Math.round(0.25 / STEP);
  for (let a = 0; a < n; ) {
    if (out(a) || smooth[a] > top) {
      a++;
      continue;
    }
    let lo = smooth[a];
    let hi = smooth[a];
    let e = a + 1;
    for (; e < n && !out(e) && smooth[e] <= top; e++) {
      const l = Math.min(lo, smooth[e]);
      const h = Math.max(hi, smooth[e]);
      if (h - l > 6) break;
      lo = l;
      hi = h;
    }
    if (e - a >= min) {
      found.push({ from: a * STEP, to: e * STEP, level: percentile(smooth.subarray(a, e), 0.5) });
      a = e;
    } else a++;
  }
  return found;
}

// A file's sound as one channel through its channel map (see channelMap):
// brought to two channels first, as the scan reads it and clean's chain
// takes it, so that a file of more, a film's 5.1 with the voice in its
// centre, has that centre in what the map takes.
const mapFilter = (map) => (map && map.pan ? `${map.stereo || "aformat=channel_layouts=stereo"},${map.pan}` : "");

// A stretch of a file, or of a Raw, as one channel of raw floats at 48 kHz.
function pieceOf(file, from, to, { map = null, timeline = false } = {}) {
  if (typeof file !== "string") return file.read(Math.round(from * RATE), Math.round((to - from) * RATE));
  return decodeAll(file, { channels: 1, seek: from, length: to - from, filter: mapFilter(map), timeline });
}

// A file's levels every 10 ms above 300 Hz, through its channel map (see
// channelMap), read chunk by chunk: the voice above a mains hum's strong
// lines, all of which lie under 300 Hz, for where it speaks when a hum loud
// enough to fill the levels above 80 Hz hides its words (see analyse).
const BUTTERWORTH4 = [0.5412, 1.3066];
async function voiceBand(file, map, { timeline = false } = {}) {
  const filter = sections(BUTTERWORTH4.map((q) => ["highpass", 300, q]), RATE);
  const out = series(1024);
  let acc = 0;
  let n = 0;
  let work = new Float64Array(0);
  await decode(file, {
    channels: 1,
    filter: mapFilter(map),
    timeline,
    onChunk: (x) => {
      if (work.length < x.length) work = new Float64Array(x.length);
      const y = work.subarray(0, x.length);
      y.set(x);
      filter(y);
      for (let i = 0; i < y.length; i++) {
        acc += y[i] * y[i];
        if (++n === HOP) {
          out.push(level(acc, n));
          acc = 0;
          n = 0;
        }
      }
    },
  });
  if (n) out.push(level(acc, n));
  return out.done();
}

// The hum test over pieces of sound already read (raw floats at 48 kHz),
// heard in pauses or under the speech (`fromPauses`). A fit's line files,
// too short to look in alone, are tested together through it. `clearer` is
// how far out (dB) a line has to stand to count as clear, `top` the highest
// frequency a line is looked for at (Hz), and `firstAlone` how far out its
// first line has to stand under the speech for that alone to tell a hum
// when the others are not clear: a search through many blocks of speech
// holds them so (see humInBlocks).
function humPieces(pieces, { fromPauses, clearer = 12, top = 1000, firstAlone = Infinity }) {
  const seconds = pieces.reduce((s, p) => s + p.length, 0) / RATE;
  const spec = spectrumOf(pieces);
  if (!spec.power) return { found: false, seconds, noise: null, fromPauses };
  const { power, binHz } = spec;
  const at = (hz) => Math.round(hz / binHz);
  const parts = partsOf(pieces);
  const tries = [50, 60].map((base) => {
    const lines = [];
    for (let k = 1; k * base <= top; k++) {
      const p = prominenceIn(spec, k * base);
      if (p.rise >= 8 && steady(parts, p.hz)) lines.push({ k, ...p });
    }
    const { harmonics, hz } = onOne(lines, base, binHz);
    const strong = harmonics.filter((h) => h.rise >= clearer);
    return { base, hz, harmonics, score: harmonics.reduce((s, h) => s + h.rise, 0), strong: strong.length, low: strong.some((h) => h.k <= 3) };
  });
  tries.sort((a, b) => b.score - a.score);
  const best = tries[0];
  const first = best.harmonics.find((h) => h.k === 1);
  // Heard in pauses, two lines on one fundamental are hum when two of them
  // stand out clearly, one of those the first, second or third (the notes
  // of music may land on higher multiples), or the fundamental does, or
  // when there are four; under speech only two clear lines are, one of the
  // first three among them, since a voice has lines of its own. A
  // hum heard at its fundamental alone is one too, in the pauses: that line
  // on 50 or 60 Hz itself, within 1 %, 15 dB or more over the sound around
  // it, holding through four parts of the pauses or more. A note of music
  // sits that near only in a bed tuned so (G1 is 49.0 Hz, A#1 58.3 Hz and
  // B1 61.7 Hz).
  const lone = fromPauses && parts.length >= 4 && best.harmonics.length === 1 && Boolean(first) && first.rise >= 15;
  const clear = lone || (first && first.rise >= firstAlone) || (best.harmonics.length >= 2 && (fromPauses ? (best.strong >= 2 && best.low) || (first && first.rise >= 15) || best.harmonics.length >= 4 : best.strong >= 2 && best.low));
  const humPowerAll = levelOfLines(best.harmonics);
  const found = Boolean(clear) && db(humPowerAll / 3) > -80;
  const humPower = found ? humPowerAll : 0;
  const strongest = found ? best.harmonics.reduce((m, h) => (h.rise > m.rise ? h : m), best.harmonics[0]) : null;
  return {
    found: Boolean(found),
    base: found ? best.base : null,
    // The fundamental as this recording has it, which its lines sit on.
    hz: found ? Math.round(best.hz * 1000) / 1000 : null,
    harmonics: found ? best.harmonics.map((h) => ({ k: h.k, hz: Math.round(h.hz * 10) / 10, rise: Math.round(h.rise) })) : [],
    level: found ? Math.round(db(humPower / 3) * 10) / 10 : null,
    noise: floorOf(spec, found ? best.harmonics : []),
    seconds: Math.round(seconds * 100) / 100,
    fromPauses,
    // How far its strongest line swings from part to part (see swingOf).
    ...(strongest ? { swing: Math.round(swingOf(parts, strongest.hz) * 10) / 10 } : {}),
  };
}

// How far a line at `hz` swings over `parts` of sound, in dB: its power's
// ninetieth percentile against its tenth. A mains hum holds its lines within
// a dB or two from one part of the speech to the next; a voice held at one
// pitch rises and falls with its syllables, 5 dB and more.
function swingOf(parts, hz) {
  const p = parts.map((x) => tone(x, hz)).sort((a, b) => a - b);
  if (!p.length) return 0;
  return 10 * Math.log10((p[Math.floor(0.9 * (p.length - 1))] + 1e-30) / (p[Math.floor(0.1 * (p.length - 1))] + 1e-30));
}

// The broadband floor of a spectrum (see spectrumOf): everything from 100 Hz
// up, without a hum's lines, in dB.
function floorOf({ power, binHz }, harmonics) {
  const at = (hz) => Math.round(hz / binHz);
  const skip = new Set();
  for (const h of harmonics) for (let k = at(h.hz) - 2; k <= at(h.hz) + 2; k++) skip.add(k);
  let broadband = 0;
  for (let k = at(100); k < power.length; k++) if (!skip.has(k)) broadband += power[k];
  return Math.round(db(broadband / 3) * 10) / 10;
}

// The averaged spectrum of pieces of sound: { power (per bin, or null),
// binHz }. Its window is the longest that pieces holding half of the sound,
// or 1.4 s of it, and two windows' length at least, are each as long as: a
// window laid over two pieces joined end to end would hear the join, which
// smears a hum's lines off their place.
function spectrumOf(pieces) {
  const seconds = pieces.reduce((s, p) => s + p.length, 0) / RATE;
  const held = (n) => pieces.filter((p) => p.length >= n).reduce((s, p) => s + p.length, 0) / RATE;
  const size = [32768, 16384, 8192].find((n) => held(n) >= Math.max((2 * n) / RATE, Math.min(1.4, seconds / 2))) || 8192;
  const usable = pieces.filter((p) => p.length >= size);
  return { power: powerSpectrum(usable.length ? usable : [padTo(pieces, size)], size), binHz: RATE / size };
}

// How far the line nearest `hz` stands out of a spectrum (see spectrumOf):
// { hz (where it is, between bins), rise (dB over the bins around it),
// power }.
function prominenceIn(spec, hz) {
  const { power, binHz } = spec;
  const center = Math.round(hz / binHz);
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
}

// The pieces in parts of a quarter to half a second, to hear whether a
// line holds from one to the next.
function partsOf(pieces) {
  const parts = [];
  for (const p of pieces) {
    const n = Math.max(1, Math.floor(p.length / (0.5 * RATE)));
    const step = Math.floor(p.length / n);
    for (let k = 0; k < n; k++) parts.push(p.subarray(k * step, (k + 1) * step));
  }
  return parts;
}

// A hum heard both ways, with 0.2 to 0.6 s of pauses: the line on 50 or 60
// Hz, within 1 %, standing 15 dB or more over the bins around it under the
// speech and holding through its parts, and 15 dB or more in the pauses at
// the same place. A voice's own lines move with its pitch, and none sits
// in its pauses. Its other lines are those standing 12 dB out in the
// pauses on its multiples. Returns the hum as humPieces does, or null.
function bothWays(pauses, speech) {
  const P = spectrumOf(pauses);
  const S = spectrumOf(speech);
  if (!P.power || !S.power) return null;
  const parts = partsOf(speech);
  let best = null;
  for (const base of [50, 60]) {
    const s = prominenceIn(S, base);
    if (!(Math.abs(s.hz - base) <= 0.01 * base) || !(s.rise >= 15) || !steady(parts, s.hz)) continue;
    const p = prominenceIn(P, s.hz);
    if (!(p.rise >= 15) || Math.abs(p.hz - s.hz) > P.binHz) continue;
    if (!best || s.rise + p.rise > best.score) best = { base, hz: s.hz, score: s.rise + p.rise };
  }
  if (!best) return null;
  const lines = [];
  for (let k = 1; k * best.hz <= 1000; k++) {
    const p = prominenceIn(P, k * best.hz);
    if (k === 1 || (p.rise >= 12 && Math.abs(p.hz - k * best.hz) <= P.binHz)) lines.push({ k, hz: Math.round(k * best.hz * 10) / 10, rise: Math.round(p.rise), power: p.power });
  }
  const at = (hz) => Math.round(hz / P.binHz);
  const skip = new Set();
  for (const h of lines) for (let k = at(h.hz) - 2; k <= at(h.hz) + 2; k++) skip.add(k);
  let broadband = 0;
  for (let k = at(100); k < P.power.length; k++) if (!skip.has(k)) broadband += P.power[k];
  const humPower = levelOfLines(lines);
  // Under -80 dBFS, as in the pauses (see humPieces), it is no hum to speak of.
  if (!(db(humPower / 3) > -80)) return null;
  return { found: true, base: best.base, hz: Math.round(best.hz * 1000) / 1000, harmonics: lines.map(({ power, ...h }) => h), level: Math.round(db(humPower / 3) * 10) / 10, noise: Math.round(db(broadband / 3) * 10) / 10 };
}

// The room under a hum, in the pauses `spans` ([{ from, to }] in seconds):
// each read with half a second before it, for the filters to settle,
// through the high-pass the levels go through (see highpass80) and an RBJ
// notch at Q 20 on each of the hum's lines, as the middle of their 10 ms
// levels (dB), or null. Up to 6 s of them, as the hum search picks them,
// so a long pause is not held whole.
async function roomUnderHum(file, spans, h, { map = null, timeline = false } = {}) {
  const levels = [];
  let read = 0;
  for (const whole of spans) {
    if (read >= 6) break;
    const p = { from: whole.from, to: Math.min(whole.to, whole.from + 6 - read) };
    read += p.to - p.from;
    const pre = Math.min(0.5, p.from);
    const x = Float64Array.from(await pieceOf(file, p.from - pre, p.to, { map, timeline }));
    highpass80()(x);
    sections(h.harmonics.map((l) => ["notch", l.k * h.hz, 20]), RATE)(x);
    for (let i = Math.round(pre * RATE); i + HOP <= x.length; i += HOP) {
      let e = 0;
      for (let j = i; j < i + HOP; j++) e += x[j] * x[j];
      levels.push(10 * Math.log10(e / HOP + 1e-30));
    }
  }
  return levels.length ? Math.round(percentile(levels, 0.5) * 10) / 10 : null;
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

// A hum's low lines, the first four: where a mains hum has its strength,
// and what its fundamental is read off. A line far up the multiples may be
// a voice's own, in a pause a breath or a soft word holds.
const LOW_LINES = 4;

// The power a hum's level is read from: its low lines, and those higher up
// that stand out clearly, as a buzz's many lines do. A line a little out of
// a soft word, on a multiple by chance, may be louder than the hum.
const levelOfLines = (lines) => lines.filter((h) => h.k <= LOW_LINES || h.rise >= 15).reduce((s, h) => s + h.power, 0);

// The lines found near whole multiples of `base` that sit on one
// fundamental, and that fundamental: { harmonics, hz }. The frequency of
// each of the first four lines divided by its number is a fundamental it
// would have; the one most lines sit on (within 0.3 %, or half a hertz, or
// a tenth of a bin of the spectrum, whichever is most) is taken. It is
// fitted by least squares to the low lines among them alone, each by how
// far it stands out, so that a weak line far up the multiples, which the
// least squares would weigh by the square of its number, does not pull a
// hum's strong low lines off it. The lines on it are kept: those within a
// tenth of a percent of their multiple of it, or a quarter of a hertz, as
// a hum's own lines sit, one of them its first, second or third. A
// fundamental more than 1 % off 50 or 60 Hz is no mains frequency, and
// keeps none. Steady notes of music fitted to a fundamental near 50 Hz sit
// each up to a few tenths of a percent off their multiples of it, high up,
// with none of them that low.
function onOne(lines, base, binHz) {
  const near = (h, f) => Math.abs(h.hz - h.k * f) <= Math.max(0.5, 0.003 * h.k * f, 0.1 * binHz);
  const on = (h, f) => Math.abs(h.hz - h.k * f) <= Math.max(0.25, 0.001 * h.k * f);
  const isLow = (h) => h.k <= LOW_LINES;
  const fit = (set) => {
    const low = set.filter(isLow);
    const by = (h) => 10 ** (h.rise / 10);
    return low.reduce((s, h) => s + by(h) * h.k * h.hz, 0) / low.reduce((s, h) => s + by(h) * h.k * h.k, 0);
  };
  const rise = (set) => set.reduce((s, h) => s + h.rise, 0);
  let best = [];
  // A fundamental is read off the low lines, the first four, which a hum
  // has and a voice's lines far up the scale do not stand in for.
  for (const h of lines.filter(isLow)) {
    const set = lines.filter((x) => near(x, h.hz / h.k));
    if (set.length > best.length || (set.length === best.length && rise(set) > rise(best))) best = set;
  }
  if (!best.length) return { harmonics: [], hz: null };
  // Fitted to its low lines, then the lines on that fitted fundamental: the
  // low ones near it, whose place under speech can read a few tenths of a
  // hertz off, and those higher up only where they sit on it.
  let hz = fit(best);
  const kept = lines.filter((x) => near(x, hz));
  if (kept.some(isLow)) hz = fit(kept);
  const held = kept.filter((x) => isLow(x) || on(x, hz));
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

// The power of a line at `hz` (see tone) in each of the stretches `ranges`,
// read from 0.05 s into it, at most 2 s of it, in one pass over the file
// through its channel map: one ffmpeg, and no more than one stretch's
// samples held at a time.
async function tonesIn(file, ranges, hz, { map = null, timeline = false } = {}) {
  const spans = ranges.map((r, k) => ({ k, a: Math.max(0, Math.round((r.from + 0.05) * RATE)), b: Math.max(0, Math.round(Math.min(r.to - 0.05, r.from + 2.05) * RATE)) })).sort((x, y) => x.a - y.a || x.b - y.b);
  const out = new Array(ranges.length).fill(0);
  if (!spans.length) return out;
  // A sound held in memory (a Raw) is read where each stretch is.
  if (typeof file !== "string") {
    for (const s of spans) out[s.k] = tone(file.read(s.a, Math.max(0, s.b - s.a)), hz);
    return out;
  }
  // Overlapping stretches (a reference among the runs) each get a buffer.
  const open = new Map();
  let next = 0;
  let at = 0;
  await decode(file, {
    channels: 1,
    filter: mapFilter(map),
    timeline,
    onChunk: (x) => {
      const end = at + x.length;
      while (next < spans.length && spans[next].a < end) {
        const s = spans[next++];
        open.set(s, { buf: new Float32Array(Math.max(0, s.b - s.a)), got: 0 });
      }
      for (const [s, o] of open) {
        const from = Math.max(s.a, at);
        const to = Math.min(s.b, end);
        if (to > from) o.buf.set(x.subarray(from - at, to - at), from - s.a);
        if (s.b <= end) {
          out[s.k] = tone(o.buf, hz);
          open.delete(s);
        }
      }
      at = end;
    },
  });
  // What runs past the end of the file is read as far as it goes.
  for (const [s, o] of open) out[s.k] = tone(o.buf.subarray(0, Math.max(0, Math.min(o.buf.length, at - s.a))), hz);
  return out;
}

// How strongly each of the quiet stretches `runs` holds a line at `hz`: the
// first and the last of them, walking in from each end, that hold a tenth
// of the power it has in `ref` (the stretches read loudest) or more, as
// { from, to } in seconds, for where a hum is heard, with `whole` when the
// first and the last of the stretches hold it. At most 2 s of a stretch is
// read, so a long pause is not held whole.
async function whereHeard(file, runs, hz, ref, { map = null, timeline = false } = {}) {
  const sorted = [...runs].sort((a, b) => a.from - b.from);
  // Every stretch read in one pass over the file, which a long take with a
  // hum that comes on late, its quiet stretches in the hundreds, needs: one
  // ffmpeg for each would cost more than the scan.
  const power = await tonesIn(file, [...ref, ...sorted], hz, { map, timeline });
  const top = power.slice(0, ref.length).reduce((m, p) => Math.max(m, p), 0);
  const heard = (k) => power[ref.length + k] >= top / 10;
  let a = 0;
  while (a < sorted.length - 1 && !heard(a)) a++;
  let b = sorted.length - 1;
  while (b > a && !heard(b)) b--;
  return { from: sorted[a].from, to: sorted[b].to, whole: a === 0 && b === sorted.length - 1 };
}

module.exports = { HOP, STEP, PAUSE_UNDER_VOICE, NEAR_VOICE, RISE, STEP_UP, UNDER_ROOM, briefMask, roomSteps, louderNear, nearRoom, nearSilence, nearEdges, scan, downmixOf, notNumbers, notNumbersError, highpass80, voiceBand, clipFinder, channelMap, speech, spansOf, quietRuns, ownQuiet, whereHeard, silenceMask, silenceIn, fadesInto, dipsBetween, takeRoom, levelIn, fitRoom, heldIn, heldSteady, hum, humInBlocks, humPieces, levelOfLines, pieceOf, bothWays, roomUnderHum, sibilance, clockOf, speechFrom };
