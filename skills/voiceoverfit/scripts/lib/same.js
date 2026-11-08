"use strict";

// Whether a take is a video's own sound: taken out of the video, or cleaned
// from it, its pauses cut or not. Each is read at 8 kHz, as its level every
// 20 ms and as the sound itself above 200 Hz. The take is cut into its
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

// The level every 20 ms in dB, floored at the quietest tenth, so a room
// cleaned of its noise and the same room as recorded compare alike, and the
// sound above 200 Hz (out of the hum and the rumble) as 16-bit samples.
// `timeline` reads a video's sound on its timeline (see decode); `until`
// (seconds) stops reading there; `seconds`, how long the sound is about,
// sizes the samples' array.
async function envelope(file, { timeline = false, until = null, seconds = null } = {}) {
  const levels = [];
  let wave = new Int16Array(Math.max(RATE, Math.ceil((until || seconds || 60) * RATE) + RATE));
  let n = 0;
  const hp = [biquad("highpass", 200, Math.SQRT1_2, RATE), biquad("highpass", 200, Math.SQRT1_2, RATE)];
  let e = 0;
  let k = 0;
  await decode(file, {
    channels: 1,
    rate: RATE,
    timeline,
    until,
    onChunk: (x) => {
      if (n + x.length > wave.length) {
        const more = new Int16Array(Math.max(2 * wave.length, n + x.length));
        more.set(wave.subarray(0, n));
        wave = more;
      }
      for (let i = 0; i < x.length; i++) {
        const v = x[i];
        e += v * v;
        if (++k === FRAME) {
          levels.push(10 * Math.log10(e / FRAME + 1e-12));
          e = k = 0;
        }
        const h = Math.round(hp[1](hp[0](v)) * 32767);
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

// The stretches of speech in an envelope, as [from, to) frames, split at
// every pause of 0.1 s or more and kept when 0.6 s or longer, with 0.06 s
// of the pause on either side, where the voice comes in and goes: a frame
// speaks above the louder of 8 dB over the room and 30 dB under the voice,
// as in scan.js.
function stretches(a) {
  const room = percentile(a, 0.05);
  const loud = [];
  for (const v of a) if (v > room + 10) loud.push(v);
  const voice = loud.length >= 5 ? percentile(loud, 0.9) : room;
  const threshold = Math.max(room + 8, voice - 30);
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
      const edge = Math.round(0.06 / STEP);
      if (end - start >= shortest) out.push({ from: Math.max(0, start - edge), to: Math.min(a.length, end + edge) });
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
// other in that spread counts as found too.
function match(a, b, { least = 0.5, sure = 0.5, most = 240, before = 10, after = 10, within = Infinity } = {}) {
  const la = a.levels;
  const lb = b.levels;
  const all = stretches(la);
  const every = Math.max(1, Math.ceil(all.length / most));
  const picked = all.filter((_, i) => i % every === 0).map((w, k) => ({ ...w, k }));
  if (!picked.length || !lb.length) return { share: 0, covers: 0, from: null, to: null, inside: 0, stretches: 0, matched: 0, found: 0 };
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
  const hits = loudAlike.filter((w) => alike(a.wave, b.wave, w.from, w.to, w.lag) >= sure);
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

// What the video's sound holds where the voice found in it pauses, against
// what the take holds there. The stretches of speech count alike in both,
// but what lies under all of them does not: music under the whole
// narration, or a steady sound, is what the video's sound has between the
// words. The pauses looked at are the take's, between two of its stretches
// next to a stretch found in the video's sound, on each side of it: that
// stretch's shift places the pause there, and a pause the take cut short
// still falls inside the video's. `level` is the middle level (dB, as the
// envelope's) of the video's sound in those pauses, `spread` how far its
// middle half spreads (dB): a room's noise holds steady, music rises and
// falls. `under` is how far `level` is under the video's voice (the loudest
// tenth of the found stretches there), `take` how far the take's own pauses
// are under its voice, and `silent` that they are digital silence. Null
// when the pauses hold under half a second of the video's sound.
function under(la, all, lb, hits, upto) {
  const end = Math.min(lb.length, upto);
  const clip = (i) => Math.max(0, Math.min(end, i));
  const at = new Map(all.map((w, i) => [w.from, i]));
  const takeSaid = new Uint8Array(la.length);
  const takePause = new Uint8Array(la.length);
  const videoSaid = new Uint8Array(end);
  const videoPause = new Uint8Array(end);
  for (const w of hits) {
    const i = at.get(w.from);
    takeSaid.fill(1, w.from, w.to);
    videoSaid.fill(1, clip(w.from + w.lag), clip(w.to + w.lag));
    if (i > 0) {
      takePause.fill(1, all[i - 1].to, w.from);
      videoPause.fill(1, clip(all[i - 1].to + w.lag), clip(w.from + w.lag));
    }
    if (i + 1 < all.length) {
      takePause.fill(1, w.to, all[i + 1].from);
      videoPause.fill(1, clip(w.to + w.lag), clip(all[i + 1].from + w.lag));
    }
  }
  const pick = (levels, mask) => {
    const out = [];
    for (let i = 0; i < mask.length; i++) if (mask[i] && !Number.isNaN(levels[i])) out.push(levels[i]);
    return out;
  };
  const said = pick(la, takeSaid);
  const quiet = pick(la, takePause);
  const voice = pick(lb, videoSaid);
  const between = pick(lb, videoPause);
  if (between.length < Math.round(0.5 / STEP) || !quiet.length || !said.length || !voice.length) return null;
  const level = median(between);
  const hush = median(quiet);
  return { level, spread: percentile(between, 0.75) - percentile(between, 0.25), under: percentile(voice, 0.9) - level, take: percentile(said, 0.9) - hush, silent: hush <= -100, seconds: between.length * STEP };
}

// Whether what match() found in the video's sound where the voice pauses
// (its `bed`) is a sound of its own under all of the voice rather than the
// room: in those pauses it stands 10 dB or more further over the take's own
// pauses, against each one's voice, and within 40 dB of the video's voice.
// Music rises and falls there (its middle half spreads 2.5 dB or more). A
// steady sound counts only when it stands 30 dB or more over the take's
// pauses, which is more than voiceoverfit clean takes a room down (24 dB at
// most), and within 30 dB of the voice. { level, under, take, silent,
// steady } or null.
function bedUnder(bed) {
  if (!bed) return null;
  const over = bed.take - bed.under;
  const steady = bed.spread < 2.5;
  if (over < 10 || bed.under > 40) return null;
  if (steady && (over < 30 || bed.under > 30)) return null;
  return { level: bed.level, under: bed.under, take: bed.take, silent: bed.silent, steady };
}

module.exports = { envelope, match, bedUnder, stretches, alike, STEP };
