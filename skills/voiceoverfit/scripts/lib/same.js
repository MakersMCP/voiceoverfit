"use strict";

// Whether a take is a video's own sound: taken out of the video, or cleaned
// from it, its pauses cut or not. Each is read at 8 kHz, as the sound above
// 200 Hz and its level every 20 ms. The take is cut into its
// stretches of speech, at every pause of a tenth of a second or more, which
// is where clean cuts a pause; each stretch is looked for in the video's
// sound by its loudness over time, at any shift from ten seconds before it
// to ten seconds past what the video's sound has over the take. Among that
// many shifts other speech can rise and fall alike by chance, so a stretch
// found there is held against the video's sound sample by sample around the
// shift found: the same recording, cleaned or encoded again, still matches
// there, and other speech never does. The same sound matches stretch after
// stretch, at shifts that only grow as pauses were cut.

const { decode } = require("./ffmpeg");
const { biquad, percentile, median } = require("./dsp");

const RATE = 8000;
const FRAME = 160; // 20 ms at 8 kHz
const STEP = FRAME / RATE;
// How far from the shift found by loudness the samples are held against
// each other, and how much of a stretch: its middle second at most.
const NEAR = Math.round(0.03 * RATE);
const HELD = RATE;

// The sound above 200 Hz, as 16-bit samples, and its level every 20 ms in
// dB, floored at the quietest tenth, so a room cleaned of its noise and the
// same room as recorded compare alike. Above 200 Hz the rumble under 80 Hz
// that clean cuts and the lowest lines of a hum it notches out are out of
// both, so a take cleaned of them and the video's sound that still holds
// them compare alike too. `timeline` reads a video's sound on its timeline
// (see decode); `until` (seconds) stops reading there; `seconds`, how long
// the sound is about, sizes the samples' array; `filter`, the downmix to
// two a file of more than two channels is read through (see scan's
// downmixOf), as a video's sound on its timeline comes through Matroska,
// which keeps no layout; `only`, some of the sound tracks heard as one (see
// ffmpeg's heardOnly).
async function envelope(file, { timeline = false, until = null, seconds = null, filter = "", only = null } = {}) {
  const levels = [];
  let wave = new Int16Array(Math.max(RATE, Math.ceil((until || seconds || 60) * RATE) + RATE));
  let n = 0;
  const hp = [biquad("highpass", 200, Math.SQRT1_2, RATE), biquad("highpass", 200, Math.SQRT1_2, RATE)];
  let e = 0;
  let k = 0;
  await decode(file, {
    channels: 1,
    rate: RATE,
    filter,
    timeline,
    until,
    only,
    onChunk: (x) => {
      if (n + x.length > wave.length) {
        const more = new Int16Array(Math.max(2 * wave.length, n + x.length));
        more.set(wave.subarray(0, n));
        wave = more;
      }
      for (let i = 0; i < x.length; i++) {
        const v = hp[1](hp[0](x[i]));
        e += v * v;
        if (++k === FRAME) {
          levels.push(10 * Math.log10(e / FRAME + 1e-12));
          e = k = 0;
        }
        const h = Math.round(v * 32767);
        wave[n++] = h > 32767 ? 32767 : h < -32768 ? -32768 : h;
      }
    },
  });
  const out = Float64Array.from(levels);
  if (out.length) {
    const floor = percentile(out, 0.1);
    for (let i = 0; i < out.length; i++) if (out[i] < floor) out[i] = floor;
  }
  return { levels: out, wave: wave.subarray(0, n) };
}

// The level a frame of an envelope speaks above: the louder of 8 dB over
// the room and 30 dB under the voice, as in scan.js.
function speaks(a) {
  const room = percentile(a, 0.05);
  const loud = [];
  for (const v of a) if (v > room + 10) loud.push(v);
  const voice = loud.length >= 5 ? percentile(loud, 0.9) : room;
  return Math.max(room + 8, voice - 30);
}

// How much of a pause a stretch takes in on either side, where the voice
// comes in and goes.
const EDGE = Math.round(0.06 / STEP);

// The stretches of speech in an envelope, as [from, to) frames, split at
// every pause of 0.1 s or more and kept when 0.6 s or longer, with EDGE of
// the pause on either side (see speaks).
function stretches(a) {
  const threshold = speaks(a);
  const gap = Math.round(0.1 / STEP);
  const shortest = Math.round(0.6 / STEP);
  const out = [];
  let start = -1;
  let quiet = 0;
  for (let i = 0; i <= a.length; i++) {
    const on = i < a.length && a[i] > threshold;
    if (on) {
      if (start < 0) start = i;
      quiet = 0;
    } else if (start >= 0 && (++quiet >= gap || i === a.length)) {
      const end = i - quiet + 1;
      if (end - start >= shortest) out.push({ from: Math.max(0, start - EDGE), to: Math.min(a.length, end + EDGE) });
      start = -1;
      quiet = 0;
    }
  }
  return out;
}

// The best correlation of a[from, to) with b at any shift from `lo` to
// `hi` frames, and that shift: b[i + lag] goes with a[i].
function best(a, from, to, b, lo, hi, s, q) {
  const n = to - from;
  let sa = 0;
  let saa = 0;
  for (let i = from; i < to; i++) {
    sa += a[i];
    saa += a[i] * a[i];
  }
  const va = n * saa - sa * sa;
  let found = { r: -1, lag: 0 };
  if (!(va > 1e-9)) return found;
  for (let lag = Math.max(lo, -from); lag <= Math.min(hi, b.length - to); lag++) {
    const j = from + lag;
    const sb = s[j + n] - s[j];
    const vb = n * (q[j + n] - q[j]) - sb * sb;
    if (!(vb > 1e-9)) continue;
    let sab = 0;
    for (let i = 0; i < n; i++) sab += a[from + i] * b[j + i];
    const r = (n * sab - sa * sb) / Math.sqrt(va * vb);
    if (r > found.r) found = { r, lag };
  }
  return found;
}

// How alike a stretch of the take (frames [from, to)) and the video's sound
// are sample by sample, near the shift `lag` (frames) found by loudness:
// the best correlation of the stretch's middle second at most with the
// video's sound, at any offset within 30 ms of that shift, either way up.
// The same recording gives 0.7 or more, also cleaned and encoded again;
// other speech stays near 0.1, and under 0.3 over minutes of it.
function alike(a, b, from, to, lag) {
  const length = Math.min((to - from) * FRAME, HELD);
  const s0 = Math.max(0, Math.round(((from + to) / 2) * FRAME - length / 2));
  const n = Math.min(length, a.length - s0);
  if (n < FRAME) return 0;
  let aa = 0;
  for (let i = 0; i < n; i++) aa += a[s0 + i] * a[s0 + i];
  if (!(aa > 0)) return 0;
  const first = Math.max(0, s0 + lag * FRAME - NEAR);
  const last = Math.min(b.length - n, s0 + lag * FRAME + NEAR);
  if (last < first) return 0;
  // The video's energy under the stretch, slid along one sample at a time.
  let bb = 0;
  for (let i = 0; i < n; i++) bb += b[first + i] * b[first + i];
  let top = 0;
  for (let j = first; j <= last; j++) {
    if (j > first) bb += b[j + n - 1] * b[j + n - 1] - b[j - 1] * b[j - 1];
    if (!(bb > 0)) continue;
    let ab = 0;
    for (let i = 0; i < n; i++) ab += a[s0 + i] * b[j + i];
    const r = Math.abs(ab) / Math.sqrt(aa * bb);
    if (r > top) top = r;
  }
  return top;
}

// How much of the take's speech is found in the video's sound, in order,
// and how much of what is heard in the video's sound that is. `share` is
// the part of the stretches' length (0 to 1) in the longest run of
// stretches that each match by loudness at 0.5 or more and then sample by
// sample at 0.5 or more, at shifts that never go back by more than 0.1 s;
// `covers`, the part of the video's own stretches of sound, up to `within`
// seconds (the picture's end), that those found stretches fall on. `from`
// and `to` are where in the video's sound (seconds) the first of them
// starts and the last ends, `inside` the part of the video's own stretches
// that falls between those two and is not found, and `bed` what the video's
// sound holds where the voice pauses (see under). Up to `most`
// stretches, spread over the take, are looked for, so a long take is quick;
// then the video's sound between two found stretches that follow each
// other in that spread counts as found too. `same` is how alike those found
// are to it sample by sample, in the middle: a sound that holds another beside
// the voice is less alike to it than the voice alone.
function match(a, b, { least = 0.5, sure = 0.5, most = 240, before = 10, after = 10, within = Infinity } = {}) {
  const la = a.levels;
  const lb = b.levels;
  const all = stretches(la);
  const every = Math.max(1, Math.ceil(all.length / most));
  const picked = all.filter((_, i) => i % every === 0).map((w, k) => ({ ...w, k }));
  if (!picked.length || !lb.length) return { share: 0, covers: 0, same: 0, from: null, to: null, inside: 0, stretches: 0, matched: 0, found: 0 };
  const s = new Float64Array(lb.length + 1);
  const q = new Float64Array(lb.length + 1);
  for (let i = 0; i < lb.length; i++) {
    s[i + 1] = s[i] + lb[i];
    q[i + 1] = q[i] + lb[i] * lb[i];
  }
  const lo = -Math.round(before / STEP);
  const hi = Math.max(0, lb.length - la.length) + Math.round(after / STEP);
  const found = picked.map((w) => ({ ...w, ...best(la, w.from, w.to, lb, lo, hi, s, q) }));
  const loudAlike = found.filter((w) => w.r >= least);
  const hits = loudAlike.map((w) => ({ ...w, same: alike(a.wave, b.wave, w.from, w.to, w.lag) })).filter((w) => w.same >= sure);
  const back = Math.round(0.1 / STEP);
  const chain = hits.map((w) => w.to - w.from);
  const prev = hits.map(() => -1);
  for (let i = 0; i < hits.length; i++) {
    for (let j = 0; j < i; j++) {
      if (hits[i].lag >= hits[j].lag - back && chain[j] + hits[i].to - hits[i].from > chain[i]) {
        chain[i] = chain[j] + hits[i].to - hits[i].from;
        prev[i] = j;
      }
    }
  }
  const total = found.reduce((sum, w) => sum + w.to - w.from, 0);
  let end = -1;
  for (let i = 0; i < hits.length; i++) if (end < 0 || chain[i] > chain[end]) end = i;
  const run = [];
  for (let i = end; i >= 0; i = prev[i]) run.unshift(hits[i]);
  // Where the run falls in the video's sound, in frames.
  const spans = run.map((w) => [w.from + w.lag, w.to + w.lag]);
  if (every > 1) for (let i = 1; i < run.length; i++) if (run[i].k === run[i - 1].k + 1) spans.push([run[i - 1].to + run[i - 1].lag, run[i].from + run[i].lag]);
  // The take's own speech in the pause between two of its stretches that
  // follow each other, both found, is found too: a word too short to be a
  // stretch, or the end of one that a denoiser parted from the next at a
  // soft moment, where the video's sound holds the two as one stretch. It
  // lies at the shift of the nearer of the two, with EDGE on either side.
  const said = speaks(la);
  for (let i = 1; every === 1 && i < run.length; i++) {
    const p = run[i - 1];
    const q = run[i];
    if (q.k !== p.k + 1) continue;
    for (let f = p.to; f < q.from; f++) {
      if (!(la[f] > said)) continue;
      let g = f;
      while (g + 1 < q.from && la[g + 1] > said) g++;
      const lag = (f + g) / 2 - p.to <= q.from - (f + g) / 2 ? p.lag : q.lag;
      spans.push([f + lag - EDGE, g + 1 + lag + EDGE]);
      f = g;
    }
  }
  const upto = Math.min(lb.length, Math.round(within / STEP));
  const own = stretches(lb)
    .filter((w) => w.from < upto)
    .map((w) => ({ from: w.from, to: Math.min(w.to, upto) }));
  const spoken = own.reduce((sum, w) => sum + w.to - w.from, 0);
  let first = Infinity;
  let last = -Infinity;
  for (const [x, y] of spans) {
    first = Math.min(first, x);
    last = Math.max(last, y);
  }
  let fell = 0;
  let inside = 0;
  for (const w of own) {
    const on = new Uint8Array(w.to - w.from);
    for (const [x, y] of spans) for (let i = Math.max(w.from, x); i < Math.min(w.to, y); i++) on[i - w.from] = 1;
    for (let i = 0; i < on.length; i++) {
      if (on[i]) fell++;
      else if (w.from + i >= first && w.from + i < last) inside++;
    }
  }
  return {
    share: end >= 0 ? chain[end] / total : 0,
    covers: spoken ? fell / spoken : 0,
    same: run.length ? median(run.map((w) => w.same)) : 0,
    from: spans.length ? Math.max(0, first) * STEP : null,
    to: spans.length ? Math.min(lb.length, last) * STEP : null,
    inside: spoken ? inside / spoken : 0,
    bed: run.length ? under(la, all, lb, run, upto) : null,
    stretches: found.length,
    // Found by loudness, and of those, sample by sample too.
    matched: loudAlike.length,
    found: hits.length,
  };
}

// How much more than the take the video's sound has to hold in a frame of
// the take's pauses, against the voice, for that frame to be the bed's.
const BED = 6;

// What the video's sound holds where the voice found in it pauses, against
// what the take holds there. The stretches of speech count alike in both,
// but what lies under all of them does not: music under the whole
// narration, or a steady sound, is what the video's sound has between the
// words. The pauses looked at are the take's, between two of its stretches
// next to a stretch found in the video's sound, on each side of it: that
// stretch's shift puts each frame of the pause with a frame of the video's
// sound, and a pause the take cut short still falls inside the video's.
// Those pauses also hold what the take holds as the video's sound does
// (a word too short to be a stretch, a breath, the end of a word), so the
// two are held against each other frame by frame there, the video's sound
// brought to the take's level by how much louder it has the voice (the
// middle of the difference over the found stretches): the bed is in the
// frames where the video's sound holds BED dB more. `level` is the middle
// level (dB, as the envelope's) of the video's sound in those frames,
// `spread` how far its middle half spreads (dB): a room's noise holds
// steady from frame to frame and pause to pause, music rises and falls.
// `under` is how far `level` is under the video's voice (the loudest tenth
// of the found stretches there), `take` how far the take is under its own
// voice in those frames, and `silent` that it is digital silence there.
// `beneath` is how far the take's own quietest moments under its words (the
// quietest 2 % of its frames inside the found stretches, past their edges,
// that are not digital silence) sit under `level`, as the take would hold
// it: a noise gate leaves the room under the words wherever it is open,
// near 0, while a text-to-speech take fades between its syllables far
// under it. Null when the bed's frames make up under half a second.
function under(la, all, lb, hits, upto) {
  const end = Math.min(lb.length, upto);
  const at = new Map(all.map((w, i) => [w.from, i]));
  const said = [];
  const voice = [];
  const louder = [];
  // Each frame of the take's pauses once, with the video's frame there.
  const pauses = new Map();
  for (const w of hits) {
    for (let f = w.from; f < w.to; f++) {
      const g = f + w.lag;
      if (g < 0 || g >= end) continue;
      said.push(la[f]);
      voice.push(lb[g]);
      louder.push(lb[g] - la[f]);
    }
    const pause = (from, to) => {
      for (let f = from; f < to; f++) {
        const g = f + w.lag;
        if (g >= 0 && g < end && !pauses.has(f)) pauses.set(f, g);
      }
    };
    const i = at.get(w.from);
    if (i > 0) pause(all[i - 1].to, w.from);
    if (i + 1 < all.length) pause(w.to, all[i + 1].from);
  }
  if (!said.length) return null;
  const gain = median(louder);
  const bed = [];
  const hush = [];
  for (const [f, g] of pauses) {
    if (lb[g] - la[f] - gain <= BED) continue;
    bed.push(lb[g]);
    hush.push(la[f]);
  }
  if (bed.length < Math.round(0.5 / STEP)) return null;
  const level = median(bed);
  const quiet = median(hush);
  // The take's own quietest moments under its words, against that sound
  // brought to the take's level.
  const inner = [];
  for (const w of hits) {
    for (let f = w.from + EDGE; f < w.to - EDGE; f++) {
      const g = f + w.lag;
      if (g >= 0 && g < end && la[f] > -100) inner.push(la[f]);
    }
  }
  const beneath = inner.length ? level - gain - percentile(inner, 0.02) : 0;
  return { level, spread: percentile(bed, 0.75) - percentile(bed, 0.25), under: percentile(voice, 0.9) - level, take: percentile(said, 0.9) - quiet, silent: quiet <= -100, beneath, seconds: bed.length * STEP };
}

// Whether what match() found in the video's sound where the voice pauses
// (its `bed`) is a sound of its own under all of the voice rather than the
// room: in those pauses it stands 10 dB or more further over the take's own
// pauses, against each one's voice, and within 40 dB of the video's voice.
// Music rises and falls there (its middle half spreads 3.5 dB or more; a
// room's noise, white, pink or brown, under 2.5). A steady sound counts
// only when it stands 30 dB or more over the take's pauses, which is more
// than voiceoverfit clean takes a room down (24 dB at most), and within 30
// dB of the voice; and never for a take voiceoverfit clean made (`cleaned`)
// that took a room down or notched out a hum, which its notches take down
// by more than that, nor for a take whose own pauses are digital silence
// while it holds that sound under its words, within 10 dB, as a noise gate
// leaves it: the steady sound the video's sound holds there and the take
// does not is what that clean or that gate took out. A take silent between
// its words with nothing under them, as text to speech is, never had it.
// { level, under, take, silent, steady } or null.
function bedUnder(bed, { cleaned = false } = {}) {
  if (!bed) return null;
  const over = bed.take - bed.under;
  const steady = bed.spread < 3.5;
  if (over < 10 || bed.under > 40) return null;
  if (steady && (cleaned || (bed.silent && !(bed.beneath >= 10)) || over < 30 || bed.under > 30)) return null;
  return { level: bed.level, under: bed.under, take: bed.take, silent: bed.silent, steady };
}

module.exports = { envelope, match, bedUnder, stretches, alike, STEP };
