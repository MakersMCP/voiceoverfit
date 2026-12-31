"use strict";

// The video side: its own sound read out, ducked under the voice, and the
// finished sound put back under the picture, which is copied as it is so
// its frames, frame rate and rotation stay. A picture an MP4 cannot hold is
// encoded to H.264 instead.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, INPUT, ffmpeg, decode, eachPacket, loudness, wrote } = require("./ffmpeg");
const { Raw, Sink } = require("./raw");
const { rename } = require("./out");
const { copiedWords, steadyIn } = require("./players");

const sCurve = (u) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)));

// The gain that lowers a sound by `depth` dB wherever the voice speaks,
// starting 0.15 s before each span and coming back over 0.5 s after it, as
// musicfit ducks its music. Returned as fill(from, out): the gains of the
// frames from `from` on, as many as `out` holds, so a long sound is ducked a
// block at a time.
function ducking(spans, depth) {
  const floor = 10 ** (-depth / 20);
  const attack = Math.round(0.15 * RATE);
  const release = Math.round(0.5 * RATE);
  const regions = spans.map(({ from, to }) => ({ a: Math.round(from * RATE), b: Math.round(to * RATE) })).sort((x, y) => x.a - y.a);
  return (from, out) => {
    out.fill(1);
    const to = from + out.length;
    for (const { a, b } of regions) {
      if (a - attack >= to) break;
      if (b + release <= from) continue;
      for (let i = Math.max(from, a - attack, 0); i < Math.min(to, b + release); i++) {
        let g = floor;
        if (i < a) g = 1 - (1 - floor) * sCurve((i - (a - attack)) / attack);
        else if (i >= b) g = floor + (1 - floor) * sCurve((i - b) / release);
        if (g < out[i - from]) out[i - from] = g;
      }
    }
  };
}

// Takes a sound out from `from` to `to` (seconds), fading it out over the
// 50 ms before and in over the 50 ms after. As fill(from, out): it scales
// the gains of the frames from `from` on that `out` holds.
function muting({ from, to }) {
  const a = Math.round(from * RATE);
  const b = Math.round(to * RATE);
  const fade = Math.round(0.05 * RATE);
  return (at, out) => {
    if (at >= b + fade || at + out.length <= a - fade) return;
    for (let i = 0; i < out.length; i++) {
      const k = at + i;
      out[i] *= k < a - fade || k >= b + fade ? 1 : k < a ? (a - k) / fade : k >= b ? (k - b) / fade : 0;
    }
  };
}

// Lowers interleaved stereo by `depth` dB wherever the voice speaks.
function duck(stereo, spans, depth) {
  const fill = ducking(spans, depth);
  const n = stereo.length / 2;
  const block = new Float32Array(RATE);
  for (let at = 0; at < n; at += block.length) {
    const g = block.length <= n - at ? block : block.subarray(0, n - at);
    fill(at, g);
    for (let i = 0; i < g.length; i++) {
      stereo[2 * (at + i)] *= g[i];
      stereo[2 * (at + i) + 1] *= g[i];
    }
  }
}

// The loudness of a video's own sound on its timeline (`start` is the start
// of its clock, see soundFrom), the first `seconds` of it, as stereo: one
// of more than two channels by `stereo`, the downmix every reading of it
// takes (see scan's downmixOf), as on the timeline it comes through
// Matroska, which keeps no layout.
function videoLoudness(file, seconds, start = 0, stereo = "") {
  return loudness(file, { timeline: start, until: seconds, filter: `atrim=end=${seconds.toFixed(6)},${stereo || "aformat=channel_layouts=stereo"}` });
}

// Adds the video's own sound, read on the video's timeline (`start` is the
// start of its clock) as stereo at 48 kHz, one of more than two channels
// through `stereo` (see videoLoudness), into `bed` (a Raw of interleaved
// stereo, in memory or in a file, `seconds` long) as it is read: at `gain`,
// ducked `depth` dB under the voice's `spans`, and left out over `mute`
// ({ from, to } in seconds), where the voice comes from it. A sound that
// starts after the picture, or stops before it ends, is silence there; one
// longer than the timeline is read no further. Nothing of it is held whole.
// Returns how many of the samples added are not numbers (NaN or infinite),
// and where the first is (`bad`, see voice-fit): one poisons every meter
// after it, and a fit took the mix's loudness and true peak from the part
// before it while the samples went into mix.wav at full scale (v12 seventh
// round, item 0 of the v12 sixth rechecks).
async function addVideoSound(bed, file, { seconds, start = 0, gain = 1, spans = [], depth = 10, mute = null, stereo = "" }) {
  const frames = bed.frames;
  const ducked = ducking(spans, depth);
  const muted = mute ? muting(mute) : null;
  const fill = (at, out) => {
    ducked(at, out);
    if (muted) muted(at, out);
  };
  const fd = bed.data ? null : fs.openSync(bed.file, "r+");
  const bad = { count: 0, first: null };
  let at = 0;
  let g = new Float32Array(0);
  try {
    await decode(file, {
      channels: 2,
      filter: stereo,
      timeline: start,
      until: seconds,
      onChunk: (x) => {
        const n = Math.min(x.length / 2, frames - at);
        if (n <= 0) return;
        if (g.length < n) g = new Float32Array(n);
        const block = g.subarray(0, n);
        fill(at, block);
        const into = bed.data ? bed.data.subarray(2 * at, 2 * (at + n)) : bed.read(at, n);
        for (let i = 0; i < n; i++) {
          const k = gain * block[i];
          const l = x[2 * i];
          const r = x[2 * i + 1];
          if (!(l < Infinity && l > -Infinity && r < Infinity && r > -Infinity)) {
            if (bad.first === null) bad.first = (at + i) / RATE;
            bad.count += (l < Infinity && l > -Infinity ? 0 : 1) + (r < Infinity && r > -Infinity ? 0 : 1);
          }
          into[2 * i] += l * k;
          into[2 * i + 1] += r * k;
        }
        if (fd !== null) fs.writeSync(fd, Buffer.from(into.buffer, into.byteOffset, into.byteLength), 0, into.byteLength, 8 * at);
        at += n;
      },
    });
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return { bad };
}

// The bed the mix is made on, as interleaved stereo `frames` long: the voice
// on both channels, or a stereo file (musicfit's mix) cut or padded to the
// timeline. With `file` it is built there a chunk at a time, so a long
// timeline is not held in memory.
async function bedOf({ voice = null, from = null, frames, file = null }) {
  const sink = new Sink({ file, channels: 2, expected: file ? 0 : frames * 2 });
  let at = 0;
  if (voice) {
    const step = 1 << 17;
    for (; at < frames; at += step) {
      const n = Math.min(step, frames - at);
      const out = new Float32Array(2 * n);
      for (let i = 0; i < n && at + i < voice.length; i++) out[2 * i] = out[2 * i + 1] = voice[at + i];
      sink.write(out);
    }
  } else {
    await decode(from, {
      channels: 2,
      until: frames / RATE,
      onChunk: (x) => {
        const n = Math.min(x.length / 2, frames - at);
        if (n > 0) sink.write(n * 2 < x.length ? x.subarray(0, n * 2) : x);
        at += Math.max(0, n);
      },
    });
    for (; at < frames; at += 1 << 17) sink.write(new Float32Array(2 * Math.min(1 << 17, frames - at)));
  }
  return sink.close();
}

// The voice (mono) over any number of stereo beds, as stereo.
function mixDown(voice, beds) {
  const n = voice.length;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[2 * i] = voice[i];
    out[2 * i + 1] = voice[i];
  }
  for (const bed of beds) for (let i = 0; i < Math.min(out.length, bed.length); i++) out[i] += bed[i];
  return out;
}

// How many times an MP4's sound is encoded again lower while its true peak
// passes the ceiling, and how much further under it each try aims, dB. AAC
// does not lift a peak by the same amount at every gain: a clean's sound
// read -0.9, -0.9 and -0.7 dBTP encoded 0, 0.2 and 0.4 dB lower, so two
// tries that each aimed 0.1 dB under the ceiling, the second one never
// measured, kept the third at -0.7 while the reports said it was under -1.
const LOWER_TRIES = 4;
const LOWER_MARGIN = 0.5;

// Measures an encode (`measure`, its true peak in dBTP), and while that
// passes `ceiling` encodes it again lower (`encode(gain)`, gain in dB) by as
// much as it passed and LOWER_MARGIN more, measuring each, up to `tries`
// times. Returns how many dB it was lowered and the true peak of the last
// encode, which still passes the ceiling where the tries ran out.
async function lowerUnder(ceiling, measure, encode, tries = LOWER_TRIES) {
  let lowered = 0;
  let peak = await measure();
  for (let k = 0; k < tries && peak > ceiling; k++) {
    lowered += peak - ceiling + LOWER_MARGIN;
    await encode(-lowered);
    peak = await measure();
  }
  return { lowered, peak };
}

// Puts `wav` under the picture of `video` as AAC in an MP4, exactly
// `seconds` long, the sound padded with silence when it is shorter. The
// sound starts where the video's timeline does. `comment` replaces the
// video's own comment tag, so a mark of an earlier run is not carried over.
// `name` is what a failure calls the video: another than its own where the run
// made it, as the cut picture of a person's video.
// AAC can lift a true peak by a decibel or so over the sound it is given:
// with `ceiling` (dBTP) the MP4's sound is measured, and encoded again lower
// (the picture copied from the first MP4) while it passes it (see
// lowerUnder). Returns how the picture went in ("copied" or the encoder),
// `held` (see `until`), how many dB the sound was lowered and, with a ceiling,
// the true peak of the MP4's sound as measured (`truePeak`), with `over` where
// it still passes the ceiling. ffmpeg copies the video's chapters, which hold
// on its timeline; with `chapters` off they are left out. No other tag of the
// video's goes along, such as its title or the place it was filmed: they are the
// user's, or whoever's who made it, and the file goes out to people (the file's
// and the streams' are named apart, as -map_metadata -1 alone takes the chapters'
// names too). How its picture is turned to be shown is no tag, and stays. A
// picture copied that is HEVC (`codec`) is tagged hvc1, the tag QuickTime, Safari
// and iOS play. The picture is the first that is no cover (`V`), as a file can hold
// its cover first.
//
// The sound's 0 is the start of the video's timeline, its earliest stream
// (see probe), and a picture that starts later (`pictureAt` seconds into
// it, on a clock that starts at `start`) keeps its place after it. Read
// alone, the picture of an MPEG-TS or MPEG-PS file would not: ffmpeg moves
// such a file's start to the first packet of the streams it reads, so the
// picture would land at 0, ahead of the sound. Such a video is read on its
// own clock (-copyts), with the clock's start taken off (-itsoffset), which
// gives any file its own timeline; the offset is a microsecond short of the
// start, since ffmpeg 4.4 takes an offset of exactly the start for its own
// default and moves the start to the picture all the same.
//
// `until` is where the picture ends when nothing in it says how long its last
// frame stands (see probe's `stands`): an MP4 takes that frame's own length
// for it, so the picture would end before the sound. Its last packet, copied
// or encoded, is given the length to there, with its times named beside it, as
// setts by itself puts a packet's decoding time in the place of the time it is
// shown at, which moves the frames of a picture with B-frames. ffmpeg 4.4's
// setts sets no length: then the picture does end before the sound (`held` is
// false), and Chrome shows its last frame until the sound is over. A picture
// whose own length goes past the end is given the time to there too, as the file
// would say that it stands for seconds after the sound: `over` is how long it stands
// (see probe). The file's last packet, where that is another one, then lasts no longer
// either, as whoever reads the file next takes the last picture's length from it.
//
// `untimed` is a picture that is not copied, as nothing says when its frames are shown, by
// how many of them its decoder holds back (see probe): ffmpeg reads it as many frames late,
// and `-t` cut as many off its end. `whole` finds the filters a picture gets that has to be encoded (see wholeFrames): one of
// two fields a frame, as a tape's, would show the lines of both for good. And `times` finds
// the options that leave each of its frames its own time there (see frameClock).
//
// The coder of ffmpeg's AAC encoder is named. The one ffmpeg 9.1 takes by itself codes
// one frame for ever where a sound begins behind silence (its issue 25580), as a voice
// or a click does. ffmpeg 5 to 9.0 take this one by themselves.
async function mux(video, wav, out, { name = path.basename(video), seconds, comment = "", ceiling = null, chapters = true, start = 0, pictureAt = 0, until = null, over = 0, codec = "", untimed = 0, whole = async () => "", times = async () => [] }) {
  // Cut to no length, ffmpeg writes a file with nothing in it.
  if (!(seconds > 0)) throw new Error(`${name} has no length to put the sound under`);
  const clock = (from) => (from === video && pictureAt > 0.0005 ? ["-copyts", "-itsoffset", (0.000001 - (Number(start) || 0)).toFixed(6)] : []);
  const head = (from) => ["-v", "error", ...INPUT(from, clock(from)), ...INPUT(wav), "-map", "0:V:0", "-map", "1:a:0", ...(chapters ? [] : ["-map_chapters", "-1"]), "-map_metadata:g", "-1", "-map_metadata:s", "-1", "-t", seconds.toFixed(3), "-metadata", `comment=${comment}`];
  const copy = ["copy", ...(codec === "hevc" ? ["-tag:v", "hvc1"] : [])];
  const sound = (gain) => ["-af", gain ? `volume=${gain.toFixed(2)}dB,apad` : "apad", "-c:a", "aac", "-aac_coder", "twoloop", "-b:a", "192k", "-ar", String(RATE), "-ac", "2", "-movflags", "+faststart", "-y", out];
  const last = seconds.toFixed(6);
  const which = until !== null ? "eq(NEXT_DTS,NOPTS)" : over ? `lt(PTS*TB,${last})*gt((PTS+DURATION)*TB,${last})` : "";
  // The packets of an AVI and of some MPEG-PS have no time to be shown at, but one to be
  // decoded at. And no other packet ends past the film: of frames stored out of order, one
  // that a still stretch follows can be stored last but a few.
  const shown = "if(eq(PTS,NOPTS),DTS,PTS)";
  const rest = until === null ? `if(eq(NEXT_DTS,NOPTS),min(DURATION,${over.toFixed(6)}/TB),DURATION)` : `min(DURATION,${last}/TB-${shown})`;
  const holds = which ? [["-bsf:v", `setts=pts=PTS:dts=DTS:duration='if(${which},${until === null ? last : until.toFixed(6)}/TB-${shown},${rest})'`], []] : [[]];
  let held = false;
  const put = async (from, encoder, gain) => {
    for (const hold of holds) {
      try {
        await ffmpeg([...head(from), "-c:v", ...encoder, ...hold, ...sound(gain)]);
        held = hold.length > 0;
        return;
      } catch (err) {
        if (!hold.length || (err && err.signal)) throw err;
      }
    }
  };
  let picture = null;
  try {
    // A copy would show them in the order they are stored in.
    if (untimed) throw new Error("its frames have no times to be shown at");
    await put(video, copy, 0);
    picture = "copied";
  } catch (err) {
    // The run's own WAV gone from where the run wrote it, as off Linux,
    // where the run's hidden folder is reached by its name and another
    // folder came in its place between the run's look and this call: said
    // of that file, where ffmpeg's failure to open it was said of the video
    // (D21 of the fourth review round). No encoder is tried after it.
    if (!fs.existsSync(wav)) throw new Error(`Could not put the sound under ${name}: the ${path.basename(wav)} this run wrote to put under it is no longer where the run wrote it`);
    // An ffmpeg kept to some formats that will not open the video's or the
    // WAV this run wrote, said in its own lines: no encoder opens either,
    // where the run ended with ffmpeg's closing words, "Error opening
    // input: Invalid argument" (v12 fourth round, beside items 1, 10 and 16
    // of the v12 third rechecks).
    if (/Format not on whitelist/.test(typeof err.said === "string" ? err.said : "")) throw new Error(`Could not put the sound under ${name}: the ffmpeg this run uses will not open the format of that video, or WAV, the format of the ${path.basename(wav)} this run wrote to put under it, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the files: give voiceoverfit an ffmpeg that opens both with FFMPEG_PATH.`);
    // An ffmpeg a signal stopped, as the system stops one that runs out of
    // memory with SIGKILL, says so, and no encoder is tried after it, each
    // needing more memory than a copy (kit-lessons 5.20): a copy so stopped
    // was taken for a picture an MP4 cannot carry, and the summary said the
    // picture was encoded again for that (item 9 of the v12 eighth
    // rechecks).
    const stopped = (e) => (e && e.signal ? new Error(`Could not put the sound under ${name}: ${e.message}`) : null);
    if (stopped(err)) throw stopped(err);
    // A picture codec an MP4 cannot carry (ProRes, some VP8), or one with no times: encode it.
    const early = untimed && `setpts='PTS-STARTPTS*lte(STARTPTS*TB*FRAME_RATE,${untimed})'`;
    const [filters, own] = [[early, await whole()].filter(Boolean).join(","), await times()];
    // MPEG-4 counts in no finer steps than 65535 a second.
    const coarse = own.some((one) => Number(one.split(":")[1]) > 65535) ? [] : own;
    for (const encoder of [["libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", ...own], ["h264_videotoolbox", "-b:v", "8M", "-pix_fmt", "yuv420p", ...own], ["mpeg4", "-q:v", "3", ...coarse]]) {
      try {
        await put(video, [...encoder, ...(filters ? ["-vf", filters] : [])], 0);
        picture = encoder[0];
        break;
      } catch (e) {
        if (stopped(e)) throw stopped(e);
        // the next encoder
      }
    }
    if (!picture) throw new Error(`Could not put the sound under ${name}: ${err.message}`);
  }
  // A file this run wrote, which it reads back to measure (see readError).
  wrote(out, "mov");
  // Its sound put again under its own picture.
  const again = async (gain) => {
    const first = `${out}.first.mp4`;
    rename(out, first);
    wrote(first, "mov");
    try {
      await put(first, picture === "copied" ? copy : ["copy"], gain);
      wrote(out, "mov");
    } catch (err) {
      throw new Error(`Could not put the sound under ${name}: ${err.message}`);
    } finally {
      fs.rmSync(first, { force: true });
    }
  };
  // Copied by an ffmpeg that sets no length, a last frame whose file states none is there
  // for no time at all, and no player shows it: read back from the MP4 it has a frame's.
  if (until !== null && !held && picture === "copied") await again(0);
  if (ceiling === null) return { picture, held, lowered: 0 };
  const { lowered, peak } = await lowerUnder(
    ceiling,
    async () => (await loudness(out)).truePeak,
    again,
  );
  return { picture, held, lowered: Math.round(lowered * 10) / 10, ...(Number.isFinite(peak) ? { truePeak: Math.round(peak * 10) / 10, ...(peak > ceiling ? { over: true } : {}) } : {}) };
}

// What to say of a picture mux() copied (`put`, what it gave) into `out`, called `name` and
// `seconds` long, out of a video, by probe's `info` of that: [the note], or [] where every
// player takes it, and where it was encoded. The command of the copy goes by the times of the
// frames too, which are read only where that copy is encoded, and by whether its last frame
// is `held` to its end.
async function copiedNote(name, out, put, { video }, seconds, held = video.stands !== null) {
  if (put.picture !== "copied") return [];
  const picture = { codec: video.codec, pixFmt: video.pixFmt, transfer: video.colorTransfer, fields: video.fieldOrder };
  const words = copiedWords(name, picture);
  if (!words.includes(" -vf ")) return words ? [words] : [];
  const shown = [];
  await eachPacket(out, 0, ({ at }) => shown.push(at));
  const even = steadyIn(shown.filter(Number.isFinite));
  return [even && !held ? words : copiedWords(name, { ...picture, even, until: seconds })];
}

module.exports = { ducking, muting, duck, videoLoudness, addVideoSound, bedOf, mixDown, mux, copiedNote, lowerUnder, LOWER_TRIES, LOWER_MARGIN };
