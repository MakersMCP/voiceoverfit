"use strict";

// Cleaning a voice with classic filters: a high-pass at 80 Hz, a notch on
// each line of mains hum, noise reduction learned from a quiet stretch,
// de-essing and gentle compression. The notches, the noise reduction and
// the de-essing run only when the reading of the take calls for them.
// ffmpeg runs the chain in one pass; the result comes back as raw floats on
// the take's own timeline, to the sample. A video's sound is read on the
// video's timeline throughout, so every time is a time in the picture.

const path = require("node:path");
const { RATE, TIMELINE, ffmpeg, floatReader, probe, readError, loudness } = require("./ffmpeg");
const { scan, channelMap, speech, quietRuns, hum, sibilance, HOP } = require("./scan");
const { Sink } = require("./raw");

const STEPS = ["highpass", "hum", "denoise", "deess", "compress", "pauses"];

// Everything the cleaning decides from: the file, which channel holds the
// voice, where it speaks, the room tone, hum, esses and clipping.
async function analyse(file, { log = () => {}, info = null } = {}) {
  info = info || (await probe(file));
  const name = path.basename(file);
  if (!info.audio) throw new Error(`${name} has no sound`);
  log(`Reading ${name}`);
  const s = await scan(file, info);
  const map = channelMap(s);
  const sp = speech(map.levels, { absent: s.absent });
  const silent = !sp.spans.length || !(sp.voice > sp.room + 10) || sp.voice < -80;
  const runs = silent ? [] : quietRuns(map.levels, sp.room, { absent: s.absent });
  // A video's sound is read on the video's timeline, where the times are.
  const timeline = Boolean(info.video);
  const h = silent ? { found: false, noise: null, fromPauses: false } : await hum(file, map, runs, s.duration, { timeline });
  // As the voice sounds before anything is done, from two speakers.
  const original = silent ? null : await loudness(file, { filter: front(channelMapSettings(a0(info), map)), dualMono: true });
  // The room tone without the hum: measured in the pauses when there are
  // any, else the quietest moments.
  const noise = Math.max(-120, h.fromPauses && Number.isFinite(h.noise) ? Math.min(h.noise, sp.room + 3) : sp.room);
  // Without a quiet stretch the quietest moments are soft words, not the room.
  const roomKnown = runs.length > 0 || sp.room <= -100;
  return {
    file,
    name,
    info,
    original,
    scan: s,
    map,
    speech: sp,
    runs,
    hum: h,
    sibilance: silent ? null : sibilance(s.high, sp),
    noise,
    roomKnown,
    silent,
    duration: s.duration,
    timeline,
    absent: s.absent,
  };
}

// What to do to this take, and why, in words for the report.
function settings(a, { skip = [] } = {}) {
  const off = new Set(skip);
  const sp = a.speech;
  const st = { pan: a.map.pan, layout: a.info.audio.channels > 2 ? "stereo" : a.info.audio.channels === 1 ? "mono" : "", pre: 0, highpass: false, notches: [], denoise: null, deess: null, compress: null, done: [], skipped: [], notes: [] };
  // The voice is brought to about -20 dBFS first, so every later setting
  // means the same thing for a quiet take and a loud one.
  st.pre = Math.max(-30, Math.min(40, Math.round((-20 - sp.voice) * 10) / 10));
  if (!off.has("highpass")) {
    st.highpass = true;
    st.done.push("Cut the rumble under 80 Hz.");
  } else st.skipped.push("highpass");
  if (a.hum.found) {
    if (off.has("hum")) st.skipped.push("hum");
    else {
      st.notches = a.hum.harmonics.map((h) => Math.round(h.k * a.hum.hz * 100) / 100).filter((hz) => hz <= 1000);
      st.done.push(`Notched out the ${a.hum.base} Hz hum (${st.notches.length === 1 ? `${st.notches[0]} Hz` : `${st.notches.length} lines from ${st.notches[0]} to ${st.notches[st.notches.length - 1]} Hz`}).`);
    }
  }
  const snr = sp.voice - a.noise;
  // The compression evens the words and the loudness gain then lifts what
  // is under them, the room included, by a few dB against the voice: the
  // noise is taken down when the room would end up under 45 dB from it.
  const lift = off.has("compress") ? 0 : 5;
  if (off.has("denoise")) st.skipped.push("denoise");
  else if (snr < 45 + lift && a.noise > -78) {
    const nr = Math.round(Math.max(6, Math.min(24, 52 - snr)));
    // The noise is learned from a quiet stretch, 0.2 to 2 s of it: the
    // first one of 0.6 s or more, else the longest. Without one, what the
    // room sounds like is not known, and nothing is taken out: a denoiser
    // that guesses learns the voice as noise.
    const run = [...a.runs].sort((x, y) => x.from - y.from).find((r) => r.to - r.from >= 0.6) || a.runs.find((r) => r.to - r.from >= 0.3);
    if (run) {
      const sample = { from: run.from + 0.05, to: Math.min(run.to - 0.05, run.from + 2.05) };
      // ffmpeg's denoiser takes out most when told the floor sits 10 dB
      // over the noise it learned; higher, it starts on the softest sounds.
      st.denoise = { nr, sample, floor: Math.max(-80, Math.min(-20, Math.round(a.noise + st.pre + 10))) };
      st.done.push(`Took ${nr} dB of noise out, learned from the quiet stretch at ${sample.from.toFixed(2)} s.`);
    } else st.notes.push("The room is not quiet, but no pause in the take is long enough to learn its sound from, so no noise was taken out. A take with a second of silence at its start can be cleaned of it.");
  }
  if (a.sibilance !== null && a.sibilance > -8) {
    if (off.has("deess")) st.skipped.push("deess");
    else {
      st.deess = a.sibilance > -4 ? 0.5 : 0.4;
      st.done.push(`Softened the esses (${a.sibilance > -4 ? "they hiss" : "they are sharp"}: the band above 4.5 kHz peaks ${Math.abs(a.sibilance).toFixed(1)} dB under the voice).`);
    }
  }
  if (off.has("compress")) st.skipped.push("compress");
  else {
    st.compress = { threshold: -18, ratio: 2 };
    st.done.push("Evened out the loud and soft words with gentle compression (2:1 above -18 dBFS, with the voice brought to about -20 dBFS first).");
  }
  return st;
}

// The filter chain after the voice is one channel at 48 kHz. The hum is
// notched out before the noise is learned, so the denoiser learns the room
// alone.
function chain(st, { sampled = false } = {}) {
  const parts = [`volume=${st.pre}dB`];
  if (st.highpass) parts.push("highpass=f=80");
  for (const hz of st.notches) parts.push(`bandreject=f=${hz}:width_type=q:w=20`);
  if (st.denoise) {
    if (sampled) parts.push(`afftdn@dn=nr=${st.denoise.nr}:nf=${st.denoise.floor}`);
    else parts.push(`afftdn=nr=${st.denoise.nr}:nf=${st.denoise.floor}:tn=1`);
  }
  // Compression lowers the vowels more than the esses, so the esses are
  // softened after it.
  if (st.compress) parts.push(`acompressor=threshold=${(10 ** (st.compress.threshold / 20)).toFixed(5)}:ratio=${st.compress.ratio}:attack=10:release=150`);
  if (st.deess) parts.push(`deesser=i=${st.deess}:m=0.7:f=0.25`);
  return parts.join(",");
}

// The front of the chain for a file: its channels to one, at 48 kHz.
const a0 = (info) => ({ layout: info.audio.channels > 2 ? "stereo" : info.audio.channels === 1 ? "mono" : "" });
const channelMapSettings = (base, map) => ({ ...base, pan: map.pan });

function front(st) {
  const parts = [];
  if (st.layout) parts.push(`aformat=channel_layouts=${st.layout}`);
  if (st.pan) parts.push(st.pan);
  parts.push("aresample=48000", "aformat=sample_fmts=flt:channel_layouts=mono");
  return parts.join(",");
}

// How many samples the chain delays the sound by (ffmpeg's FFT denoiser
// does), found once per chain by sending a click through it.
const delays = new Map();
async function delayOf(st) {
  const filters = chain(st);
  if (!st.denoise) return 0;
  if (delays.has(filters)) return delays.get(filters);
  const click = "aevalsrc='if(between(t\\,0.3\\,0.302)\\,0.5*cos(2*PI*1500*(t-0.3))\\,0)':s=48000:d=1";
  let first = -1;
  let at = 0;
  await ffmpeg(["-v", "error", "-f", "lavfi", "-i", click, "-af", `${filters.replace(/^volume=[^,]+,?/, "")}`, "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], {
    onData: floatReader(1, (x) => {
      for (let i = 0; i < x.length && first < 0; i++) if (Math.abs(x[i]) > 0.05) first = at + i;
      at += x.length;
    }),
  });
  const delay = first < 0 ? 0 : Math.max(0, first - Math.round(0.3 * RATE));
  delays.set(filters, delay);
  return delay;
}

// Runs the chain over the whole take. The result, exactly as long as the
// take, goes to `file` (raw floats) or memory, with the level of every 10 ms
// for finding the pauses again in the clean sound.
//
// A quiet stretch of the take goes through the chain first and is cut off
// after it: the denoiser learns the room from it, and when there is hum it
// ends a whole number of hum cycles from the take's start, so the narrow
// notches, which ring when a hum starts or a voice stops suddenly, have
// settled and meet the take's first sample in the same phase. A video's
// sound is read on its timeline in every input, so a seek lands at that
// time in the picture, past a late start or a gap alike.
async function run(a, st, { file = null } = {}) {
  const at = (t) => t.toFixed(4);
  const delay = await delayOf(st);
  const total = a.scan.samples;
  const pre = a.timeline ? `${TIMELINE},${front(st)}` : front(st);
  const args = ["-v", "error"];
  const parts = [];
  let lead = 0;
  let input = 0;
  let learn = null;
  const hz = st.notches.length ? a.hum.hz : 0;
  const sample = st.denoise && st.denoise.sample ? st.denoise.sample : null;
  // The pre-roll for the notches: the first quiet stretch, ending a whole
  // number of hum cycles in. The earlier it ends, the less a small error in
  // the hum's frequency puts it out of phase.
  const first = hz ? [...a.runs].sort((x, y) => x.from - y.from).find((r) => r.to - r.from >= 0.3) : null;
  const preroll = first ? { from: first.from + (first.from > 0 ? 0.05 : 0), to: Math.floor((first.to - 0.05) * hz) / hz } : null;
  const same = sample && preroll && sample.from < preroll.to && sample.to > preroll.from;
  if (sample && !same) {
    const n = Math.round((sample.to - sample.from) * RATE);
    args.push("-ss", at(sample.from), "-t", (sample.to - sample.from + 0.5).toFixed(4), "-i", a.file);
    parts.push(`[${input++}:a:0]${pre},apad=whole_len=${n},atrim=end_sample=${n}[q]`);
    learn = { from: Math.min(0.1, (n - HOP) / RATE / 2), to: (n - HOP) / RATE };
    lead += n;
  }
  if (preroll && preroll.to - preroll.from >= 0.2) {
    const n = Math.round((preroll.to - preroll.from) * RATE);
    args.push("-ss", at(preroll.from), "-t", (preroll.to - preroll.from + 0.5).toFixed(4), "-i", a.file);
    parts.push(`[${input++}:a:0]${pre},apad=whole_len=${n},atrim=end_sample=${n}[p]`);
    // The same stretch teaches the denoiser, once the notches have settled.
    if (same) learn = { from: lead / RATE + Math.min(0.15, (n - HOP) / RATE / 2), to: (lead + n - HOP) / RATE };
    lead += n;
  } else if (same) {
    const n = Math.round((sample.to - sample.from) * RATE);
    args.push("-ss", at(sample.from), "-t", (sample.to - sample.from + 0.5).toFixed(4), "-i", a.file);
    parts.push(`[${input++}:a:0]${pre},apad=whole_len=${n},atrim=end_sample=${n}[q]`);
    learn = { from: 0, to: (n - HOP) / RATE };
    lead += n;
  }
  args.push("-i", a.file);
  parts.push(`[${input++}:a:0]${pre}[m]`);
  const labels = parts.map((p) => p.slice(p.lastIndexOf("[")));
  const joined = labels.length > 1 ? `${labels.join("")}concat=n=${labels.length}:v=0:a=1,` : `${labels[0]}`;
  const send = learn ? `asendcmd=c='${learn.from.toFixed(4)} afftdn@dn sn start\\; ${learn.to.toFixed(4)} afftdn@dn sn stop',` : "";
  const body = `apad=pad_len=${delay},${send}${chain(st, { sampled: Boolean(learn) })},atrim=start_sample=${lead + delay}:end_sample=${lead + delay + total},asetpts=PTS-STARTPTS[o]`;
  const graph = labels.length > 1 ? `${parts.join(";")};${joined}${body}` : `${parts[0].replace(/\[m\]$/, "")},${body}`;
  args.push("-filter_complex", graph, "-map", "[o]", "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1");
  const sink = new Sink({ file, channels: 1 });
  const levels = [];
  let acc = 0;
  let count = 0;
  let written = 0;
  const take = (x) => {
    const room = Math.min(x.length, total - written);
    const y = room < x.length ? x.subarray(0, room) : x;
    for (let i = 0; i < y.length; i++) {
      acc += y[i] * y[i];
      if (++count === HOP) {
        levels.push(Math.max(-120, 10 * Math.log10(acc / HOP + 1e-30)));
        acc = 0;
        count = 0;
      }
    }
    sink.write(y);
    written += y.length;
  };
  try {
    await ffmpeg(args, { onData: floatReader(1, take) });
  } catch (err) {
    sink.close();
    throw readError(a.file, err.stderr || err.message) || err;
  }
  // A sample or two short after resampling: filled with silence.
  if (written < total) take(new Float32Array(total - written));
  if (count) levels.push(Math.max(-120, 10 * Math.log10(acc / count + 1e-30)));
  return { raw: sink.close(), levels: Float32Array.from(levels), delay };
}

module.exports = { STEPS, analyse, settings, chain, run, delayOf };
