"use strict";

// What a file a run reads is, told by its own first bytes before ffprobe or
// ffmpeg opens it, against one fixed table of the formats voiceoverfit
// reads (see TABLE), and the format every call that opens it names with -f
// (see formatOf). Given -f, ffmpeg reads the file with that one demuxer, so
// no name and no content can make it read another way: image2, which takes
// a name with % in it for a numbered sequence or a glob of other files, and
// one ending in .y for the .U and .V beside it, or a list demuxer, which
// opens the files and addresses an HLS playlist, a DASH manifest, an
// ffconcat list, an IMF composition or an SDP description names. A name
// like c%d.png, %*/a.png or frame.y had ffprobe open and list the files
// beside it and in other folders, and wait for good on a named pipe there;
// a DASH manifest saved as take.wav brought any file the user can read into
// voice.wav and mix.mp4, and on ffmpeg 4.4.2 sent a request to the address
// it names (kit-lessons 2.4, 2.6, 2.10 and 2.11; V19 and V20 of the
// injection audit of 2026-11-23).

const fs = require("node:fs");
const path = require("node:path");
const { ArgumentError, notFile } = require("./errors");
const { oneFile, keepLed, forgetLed } = require("./led");

// How much of a file is read after its ID3v2 tags to tell its format: every
// row below finds its marks in the first few hundred bytes, an MPEG audio
// or ADTS stream within its first 64 KiB.
const HEAD = 128 * 1024;
// How far into a file whose first bytes are text, with no NUL byte among
// them, a list is looked for: a DASH manifest can hold its <MPD 200 KB in
// (kit-lessons 2.10), and ffmpeg reads up to 1 MiB of a file to tell its
// format. Read up to the first NUL byte, as ffmpeg's probes stop there.
const LIST_MOST = 5 * 1000 * 1000;
// How many zero bytes may lie between the tags and an MPEG audio or ADTS
// stream's first frame, as a tagger can leave them, and ffmpeg's demuxers
// pass them by; and how far in, after other bytes, the long run of frames
// that tells a stream recorded from its middle or cut at a byte may start
// (see framesAt), as ffmpeg's mp3 demuxer looks as far for its first frame.
const SCAN = 64 * 1024;
// How many frames of one kind in a row tell such a stream (see framesAt).
const RUN = 32;
// How many ID3v2 tags in a row are looked past.
const TAGS_MOST = 1000;

const ascii = (b, at, text) => b.length >= at + text.length && b.toString("latin1", at, at + text.length) === text;
const bytes = (b, at, list) => b.length >= at + list.length && list.every((x, i) => b[at + i] === x);

// The length of the ID3v2 tag whose first 10 bytes are `head`, as ffmpeg
// tells one (ff_id3v2_match and ff_id3v2_tag_len): "ID3", a version and a
// revision that are not 0xFF, a size in four bytes of seven bits each, and
// 10 bytes more of footer when its flags have 0x10. 0 for no such header.
function id3Length(head) {
  if (head.length < 10 || !ascii(head, 0, "ID3") || head[3] === 0xff || head[4] === 0xff) return 0;
  if ((head[6] | head[7] | head[8] | head[9]) & 0x80) return 0;
  return 10 + head[6] * 2 ** 21 + head[7] * 2 ** 14 + head[8] * 2 ** 7 + head[9] + (head[5] & 0x10 ? 10 : 0);
}

// MPEG audio: the length of the frame whose header starts at `at`, or 0
// where none does (a sync of 11 bits, a version and a layer that are not
// reserved, a bit rate that is neither free nor bad, a sample rate).
const MPA_RATES = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]];
const MPA_KBPS = {
  "1-3": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-1": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-3": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  "2-1": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
function mpaFrame(b, at) {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return 0;
  const version = (b[at + 1] >> 3) & 3;
  const layer = (b[at + 1] >> 1) & 3;
  const kbps = b[at + 2] >> 4;
  const rate = (b[at + 2] >> 2) & 3;
  if (version === 1 || layer === 0 || kbps === 0 || kbps === 15 || rate === 3) return 0;
  const hz = MPA_RATES[version][rate];
  const bits = MPA_KBPS[`${version === 3 ? 1 : 2}-${layer}`][kbps] * 1000;
  const padding = (b[at + 2] >> 1) & 1;
  if (layer === 3) return (Math.floor((12 * bits) / hz) + padding) * 4;
  return Math.floor(((layer === 1 && version !== 3 ? 72 : 144) * bits) / hz) + padding;
}

// ADTS AAC: the length of the frame whose header starts at `at`, or 0 (a
// sync of 12 bits, layer 0, a sample rate of the table, a length past the
// header).
function adtsFrame(b, at) {
  if (at + 7 > b.length || b[at] !== 0xff || (b[at + 1] & 0xf6) !== 0xf0 || ((b[at + 2] >> 2) & 15) > 12) return 0;
  const length = ((b[at + 3] & 3) << 11) | (b[at + 4] << 3) | (b[at + 5] >> 5);
  return length >= 7 ? length : 0;
}

// Three frames one after another from `at`, or fewer that end the file, not
// less than `least`.
function chained(b, at, frame, rest, least = 1) {
  let p = at;
  for (let n = 0; n < 3; n++) {
    const length = frame(b, p);
    if (!length) return false;
    p += length;
    if (p === rest) return n + 1 >= least;
  }
  return true;
}

// Frames of one kind: an MPEG audio frame's version, layer, sample rate,
// channel mode and flags, as ffmpeg's mp3 demuxer takes two frames for one
// stream's (MP3_MASK), and an ADTS frame's version, layer, profile, sample
// rate and channels, which its fixed header keeps the same in a stream.
const mpaKind = (b, at) => (b.readUInt32BE(at) & 0xfffe0ccf) >>> 0;
const adtsKind = (b, at) => ((b[at + 1] & 0x0f) << 16) | ((b[at + 2] & 0xfd) << 8) | (b[at + 3] & 0xc0);

// How many frames of the kind of the one at `at` follow one another from it
// (`n`, up to RUN), and whether they run to the file's end, `rest` bytes
// from the start of `b`, or past the end of `b` where it holds less of the
// file (`whole`): no frame is over 8 KiB, so such a run holds 8 frames or
// more over the 64 KiB from SCAN to the end of `b`.
function runOf(b, at, frame, kind, rest) {
  const k = kind(b, at);
  let n = 0;
  for (let p = at; ; ) {
    if (p + 8 > b.length && b.length < rest) return { n, whole: true };
    const length = frame(b, p);
    if (!length || kind(b, p) !== k) return { n, whole: false };
    n++;
    p += length;
    if (p === rest) return { n, whole: true };
    if (n >= RUN) return { n, whole: false };
  }
}

// Where such frames start: at the first byte after the tags, or after zero
// bytes up to SCAN, three frames in a row or fewer that end the file, which
// ffmpeg's demuxers read as they are ({ lead: 0 }); or, where other bytes
// come first, as in a stream recorded from its middle, a file cut at a byte
// or one with junk in front, where RUN frames of one kind follow one
// another from a place within SCAN, or three or more that end the file, with
// `lead` the bytes before the first frames of that kind (see firstOf),
// which every read passes by (see verdict);
// else null. Three chained frames after other bytes are no file of this
// row: they turned up in a raw DV, in an MPEG-PS with no pack header first
// and in a 24-bit AU, three or four of them, which were then read as MP3
// noise or called damaged (O1), where a stream from its middle held
// hundreds (O5 of the second review round). One frame that ends the file is
// none either: the last of an MPEG-TS's sound does.
function framesAt(b, frame, kind, rest) {
  const end = Math.min(SCAN, b.length - 4);
  let p = 0;
  while (p <= end && b[p] === 0) p++;
  if (p <= end && b[p] === 0xff && chained(b, p, frame, rest)) return { lead: 0 };
  for (let q = 0; q <= end; q++) {
    if (b[q] !== 0xff || !frame(b, q)) continue;
    const run = runOf(b, q, frame, kind, rest);
    if (run.n >= RUN || (run.whole && run.n >= 3)) return { lead: firstOf(b, frame, kind, rest, kind(b, q), q) };
  }
  return null;
}

// Where the read of a stream told by its long run at `upTo` starts: at the
// first frame of the earliest run of three or more frames of that run's
// kind (`k`) after the bytes before it, with ffmpeg's demuxer passing by
// whatever lies between that run and the long one, as voiceoverfit 0.1.1's
// read passed it by. Started at the long run, a read lost the frames
// before it where they broke off before RUN, by damage, a dropout or more
// junk: up to 64 KiB, the take's first word with it (O6 of the third
// review round).
function firstOf(b, frame, kind, rest, k, upTo) {
  for (let p = 0; p < upTo; p++) {
    if (b[p] !== 0xff || !frame(b, p) || kind(b, p) !== k) continue;
    if (runOf(b, p, frame, kind, rest).n >= 3) return p;
  }
  return upTo;
}

// What reads as frames of one of the two streams after other bytes in a
// file no row tells (see framesAt): the bytes before the first three frames
// of one kind in a row within SCAN (`before`), how many follow (`frames`)
// and of which stream (`kind`), the earlier of the two; null for none.
function framesSeen(b, rest) {
  let seen = null;
  for (const [frame, kind, name] of [[mpaFrame, mpaKind, "MP3"], [adtsFrame, adtsKind, "AAC (ADTS)"]]) {
    const end = Math.min(SCAN, b.length - 4, seen ? seen.before - 1 : SCAN);
    for (let q = 0; q <= end; q++) {
      if (b[q] !== 0xff || !frame(b, q)) continue;
      const run = runOf(b, q, frame, kind, rest);
      if (run.n >= 3) {
        seen = { before: q, frames: run.n, kind: name };
        break;
      }
    }
  }
  return seen;
}

// MPEG-TS: five packets in a row, each starting with its sync byte and
// saying that it holds something, in packets of 188 bytes, 192 (M2TS) or
// 204, from the first packet on or, with `within`, from a place in the first
// `within` bytes. They hold bytes no text has, which a list whose lines are
// that long does not, and with `within` the packets of each stream in them
// count on (see countOn).
const CONTROL = Array.from({ length: 256 }, (_, x) => x < 9 || (x > 13 && x < 32) || x === 127);
function transport(b, within) {
  for (const size of [188, 192, 204]) {
    for (let at = 0; at < (within || size) && at + 4 * size + 3 < b.length; at++) {
      let n = 0;
      while (n < 5 && b[at + n * size] === 0x47 && b[at + n * size + 3] & 0x30) n++;
      if (n === 5 && b.subarray(at, at + 5 * size).some((x) => CONTROL[x]) && (!within || countOn(b, at, size))) return true;
    }
  }
  return false;
}
// Whether the five packets from `at` count as an MPEG-TS's do: those of one
// stream that hold a part of it are numbered one after another, 0 to 15, but
// for one sent twice, and the empty ones (stream 0x1FFF) are not. Frames of
// 192 bytes that hold the same, as an MP3 of silence at 64 kb/s and 48 kHz
// has them, can have the sync byte at one place in each and do not count.
function countOn(b, at, size) {
  const last = new Map();
  for (let p = at; p < at + 5 * size; p += size) {
    const stream = b.readUInt16BE(p + 1) & 0x1fff;
    if (stream === 0x1fff || !(b[p + 3] & 0x10)) continue;
    const n = b[p + 3] & 15;
    const was = last.get(stream);
    if (was && n !== ((was.n + 1) & 15) && (n !== was.n || was.twice)) return false;
    last.set(stream, { n, twice: Boolean(was) && n === was.n });
  }
  return true;
}

// MPEG-PS: the length of the pack header, the system header or the packet
// that starts at `at`, or 0 where none does: a pack header of MPEG-2 or of
// MPEG-1 with the bits each has set in it, and a packet that holds
// something, one of sound or of a picture with the bits its own head starts
// with. Rows of a font's numbers read as packets of no length.
const marked = (id) => id === 0xba || id === 0xbd || (id >= 0xc0 && id <= 0xef);
function programUnit(b, at) {
  if (at + 14 > b.length || b[at] || b[at + 1] || b[at + 2] !== 1 || b[at + 3] < 0xba) return 0;
  const id = b[at + 3];
  const has = (n, bits, are = bits) => (b[at + n] & bits) === are;
  if (id === 0xba) {
    if (has(4, 0xc4, 0x44) && has(6, 4) && has(8, 4) && has(9, 1) && has(12, 3)) return 14 + (b[at + 13] & 7);
    return has(4, 0xf1, 0x21) && has(6, 1) && has(8, 1) && has(9, 0x80) && has(11, 1) ? 12 : 0;
  }
  const length = b.readUInt16BE(at + 4);
  if (!length || (marked(id) && !(has(6, 0xc0, 0x80) || has(6, 0xc0, 0x40) || has(6, 0xe0, 0x20) || b[at + 6] === 0xff || b[at + 6] === 0x0f))) return 0;
  return 6 + length;
}
// Whether three of them follow one another from a place in the first SCAN
// bytes, or two that end the file, the first a pack header or a packet of
// sound or of a picture: a font's numbers read as three of the other kinds,
// whose heads have no bits set. One alone does not count there: the last
// packet of an MPEG-TS holds the end of such a one, and ends the file with it.
function program(b, rest) {
  for (let at = 0; at < SCAN && at + 3 < b.length; at++) if (marked(b[at + 3]) && chained(b, at, programUnit, rest, 2)) return true;
  return false;
}

// MP4, M4A, MOV and 3GP start with one of these boxes, as ffmpeg's mov
// probe takes them (mov_probe): ediw is how XDCAM files start, and pnot and
// pict how a QuickTime movie with a preview picture does.
const MOV_BOXES = new Set(["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot", "pict", "udta", "ediw", "junk", "uuid", "prfl"]);
function movie(b) {
  if (b.length < 8 || !MOV_BOXES.has(b.toString("latin1", 4, 8))) return false;
  const size = b.readUInt32BE(0);
  return size === 0 || size === 1 || size >= 8;
}

// Matroska and WebM: an EBML header whose document type, its element
// 0x4282, is one of the two, or that is whole and gives none, which ffmpeg
// reads as one too. Any other type is no file of theirs, though the words
// stand elsewhere in its first bytes, and ffmpeg prints it as it stands in
// the file.
function matroska(b) {
  if (!bytes(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return false;
  // A size of 1 to 8 bytes, whose first bit set says how many.
  const size = (at) => {
    const width = Math.clz32(b[at]) - 23;
    if (at >= b.length || width > 8 || at + width > b.length) return null;
    let n = b[at] & (0xff >> width);
    for (let i = 1; i < width; i++) n = n * 256 + b[at + i];
    return { n, end: at + width };
  };
  const header = size(4);
  if (!header) return false;
  const end = Math.min(b.length, header.end + header.n);
  for (let at = header.end; at < end; ) {
    // An element's id takes 1 to 4 bytes, by its first bit set too.
    const id = Math.clz32(b[at]) - 23;
    const held = id <= 4 ? size(at + id) : null;
    if (!held) return false;
    if (id === 2 && b[at] === 0x42 && b[at + 1] === 0x82) return ["matroska", "webm"].includes(b.toString("latin1", held.end, held.end + held.n).replace(/\0+$/, ""));
    at = held.end + held.n;
  }
  return header.end + header.n <= b.length;
}

const ASF = [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c];
const W64_RIFF = [0x72, 0x69, 0x66, 0x66, 0x2e, 0x91, 0xcf, 0x11, 0xa5, 0xd6, 0x28, 0xdb, 0x04, 0xc1, 0x00, 0x00];
const W64_WAVE = [0x77, 0x61, 0x76, 0x65, 0xf3, 0xac, 0xd3, 0x11, 0x8c, 0xd1, 0x00, 0xc0, 0x4f, 0x8e, 0xdb, 0x8a];
// An animated PNG: a PNG with an acTL chunk before its first IDAT.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function apng(b) {
  if (!bytes(b, 0, PNG)) return false;
  for (let at = 8; at + 8 <= b.length; ) {
    const type = b.toString("latin1", at + 4, at + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") return false;
    at += 12 + b.readUInt32BE(at);
  }
  return false;
}

// An animated WebP: a WebP with an ANIM chunk.
function webpAnim(b) {
  if (!(ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP"))) return false;
  for (let at = 12; at + 8 <= b.length; ) {
    if (ascii(b, at, "ANIM")) return true;
    const size = b.readUInt32LE(at + 4);
    at += 8 + size + (size & 1);
  }
  return false;
}

// Whether the ffprobe and the ffmpeg a run uses each list a demuxer, as
// asked of each once a run (kit-lessons 2.30): ffmpeg 9 reads an animated
// WebP with webp_anim, which 8.0.1 and 4.4.2 do not have.
const LISTED = new Map();
function listed(demuxer) {
  const { ffprobePath, ffmpegPath } = require("./ffmpeg");
  return [ffprobePath(), ffmpegPath()].every((program) => {
    const key = `${program}\0${demuxer}`;
    if (!LISTED.has(key)) {
      const r = require("node:child_process").spawnSync(program, ["-hide_banner", "-h", `demuxer=${demuxer}`], { encoding: "utf8", timeout: 120000, maxBuffer: 1 << 20, env: require("./children").programEnv() });
      LISTED.set(key, new RegExp(`^Demuxer ${demuxer}\\b`, "m").test(`${r.stdout || ""}`));
    }
    return LISTED.get(key);
  });
}

// MXF: the key of a header partition pack, which an MXF starts with.
const MXF = [0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01, 0x0d, 0x01, 0x02, 0x01, 0x01, 0x02];
const MXF_KEY = Buffer.from(MXF);
// Whether one starts within the first SCAN bytes or right after them, as the
// format allows it: that key, its state (open or closed, complete or not), a
// length and the version 1 after it, which a list of such keys does not have
// there.
function material(b) {
  for (let at = b.indexOf(MXF_KEY); at >= 0 && at <= SCAN; at = b.indexOf(MXF_KEY, at + 1)) {
    const value = at + 17 + (b[at + 16] & 0x80 ? b[at + 16] & 0x7f : 0);
    if (b[at + 14] >= 1 && b[at + 14] <= 4 && b[at + 15] === 0 && value + 2 <= b.length && b.readUInt16BE(value) === 1) return true;
  }
  return false;
}
// A zip, a tar, a RAR or a 7z, or a disc's image: one can hold a film as it
// is, in its first bytes, and is no recording.
const packed = (b) => ascii(b, 0, "PK\x03\x04") || ascii(b, 0, "Rar!\x1a\x07") || bytes(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) || ascii(b, 257, "ustar") || ascii(b, 32769, "CD001");
const riff = (b, form) => (ascii(b, 0, "RIFF") || ascii(b, 0, "RF64") || ascii(b, 0, "BW64")) && ascii(b, 8, form);

// The formats voiceoverfit reads, each as the -f that names ffmpeg's demuxer
// for it, a name for messages and how its first bytes tell it (`b`, what
// follows the ID3v2 tags, of which `rest` bytes are left in the file).
// Read in this order: the fixed marks first, then the streams found by
// their frames. The pictures are told only so that a run refuses them as
// stills by what ffprobe reads, as it did: their pipe demuxers read the one
// file and open nothing else, as image2 would.
const TABLE = [
  { format: "wav", name: "WAV", said: "a WAV", copy: "wav", test: (b) => riff(b, "WAVE") },
  { format: "w64", name: "Wave64", said: "a Wave64", copy: "w64", test: (b) => bytes(b, 0, W64_RIFF) && bytes(b, 24, W64_WAVE) },
  { format: "aiff", name: "AIFF", said: "an AIFF", copy: "aiff", test: (b) => ascii(b, 0, "FORM") && (ascii(b, 8, "AIFF") || ascii(b, 8, "AIFC")) },
  { format: "caf", name: "CAF", said: "a CAF", copy: "caf", test: (b) => ascii(b, 0, "caff") && b.length >= 6 && b.readUInt16BE(4) === 1 },
  { format: "flac", name: "FLAC", said: "a FLAC", copy: "flac", test: (b) => ascii(b, 0, "fLaC") },
  { format: "ogg", name: "Ogg", said: "an Ogg", copy: "ogg", test: (b) => ascii(b, 0, "OggS") && b[4] === 0 },
  { format: "mov", name: "MP4 or MOV", said: "an MP4 or a MOV", copy: "mp4", test: movie },
  { format: "matroska", name: "Matroska or WebM", said: "a Matroska or WebM file", copy: "mkv", test: matroska },
  { format: "asf", name: "ASF (WMA or WMV)", said: "an ASF (a WMA or a WMV)", copy: "asf", test: (b) => bytes(b, 0, ASF) },
  { format: "avi", name: "AVI", said: "an AVI", copy: "avi", test: (b) => (ascii(b, 0, "RIFF") && ["AVI ", "AVIX", "AVI\x19", "AMV "].some((f) => ascii(b, 8, f))) || (ascii(b, 0, "ON2 ") && ascii(b, 8, "ON2f")) },
  { format: "flv", name: "FLV", said: "an FLV", copy: "flv", test: (b) => ascii(b, 0, "FLV") && b.length >= 9 && b[3] < 5 && b[5] === 0 && b.readUInt32BE(5) > 8 },
  { format: "amr", name: "AMR", said: "an AMR", copy: "amr", test: (b) => ascii(b, 0, "#!AMR\n") || ascii(b, 0, "#!AMR-WB\n") },
  // A camera's or a broadcast's MXF, a raw DV from a tape (its first DIF
  // block, of 525 lines at 60 fields or 625 at 50) and an AU, whose header
  // is 24 bytes or more: 0.1.1 read them, and with -f each demuxer opens no
  // file but the one it is given, as strace showed on 8.0.1 and 9.0.2.
  { format: "mxf", name: "MXF", said: "an MXF", copy: "mxf", test: (b) => bytes(b, 0, MXF) },
  { format: "dv", name: "DV", said: "a DV", copy: "dv", test: (b) => bytes(b, 0, [0x1f, 0x07, 0x00]) && (b[3] === 0x3f || b[3] === 0xbf) },
  { format: "au", name: "AU", said: "an AU", copy: "au", test: (b) => ascii(b, 0, ".snd") && b.length >= 8 && b.readUInt32BE(4) >= 24 },
  // An animated PNG is a moving picture, read with apng, as ffmpeg's own
  // probe reads it, where png_pipe made it a still; an animated WebP too,
  // with webp_anim where the build has it, else as a still, as before.
  { format: "apng", name: "animated PNG", said: "an animated PNG", copy: "png", test: apng },
  { format: "webp_anim", name: "animated WebP", said: "an animated WebP", copy: "webp", test: (b) => webpAnim(b) && listed("webp_anim") },
  { format: "png_pipe", name: "PNG picture", said: "a PNG picture", copy: "png", picture: true, test: (b) => bytes(b, 0, PNG) },
  { format: "jpeg_pipe", name: "JPEG picture", said: "a JPEG picture", copy: "jpg", picture: true, test: (b) => bytes(b, 0, [0xff, 0xd8, 0xff]) },
  { format: "gif", name: "GIF picture", said: "a GIF picture", copy: "gif", picture: true, test: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  { format: "webp_pipe", name: "WebP picture", said: "a WebP picture", copy: "webp", picture: true, test: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  { format: "bmp_pipe", name: "BMP picture", said: "a BMP picture", copy: "bmp", picture: true, test: (b) => ascii(b, 0, "BM") && b.length >= 18 && b.readUInt32LE(6) === 0 && b.readUInt32LE(14) >= 12 && b.readUInt32LE(14) <= 255 },
  { format: "tiff_pipe", name: "TIFF picture", said: "a TIFF picture", copy: "tif", picture: true, test: (b) => bytes(b, 0, [0x49, 0x49, 0x2a, 0x00]) || bytes(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) },
  { format: "mpegts", name: "MPEG-TS", said: "an MPEG-TS", copy: "ts", test: (b) => transport(b) },
  { format: "mpeg", name: "MPEG-PS", said: "an MPEG-PS", copy: "mpg", test: (b) => bytes(b, 0, [0x00, 0x00, 0x01, 0xba]) },
  { format: "mp3", name: "MP3", said: "an MP3", copy: "mp3", test: (b, rest) => framesAt(b, mpaFrame, mpaKind, rest) },
  { format: "aac", name: "AAC (ADTS)", said: "an AAC (ADTS)", copy: "aac", test: (b, rest) => framesAt(b, adtsFrame, adtsKind, rest) },
];
// The formats of the table whose own start may lie up to SCAN bytes in, in a
// file told as none of it by its first bytes: a broadcast recorded from its
// middle, or cut, with a part of a packet or a recorder's own head first, and
// an MXF with the run-in the format allows. ffmpeg's demuxers find that
// start themselves, and voiceoverfit 0.1.1, which named no format, read such
// files. Each is the row of the table by its other test, tried after all of
// them but the two streams told by their frames: a short MPEG-TS's last
// frame of sound ends the file, and an MPEG-PS can be cut where one starts,
// so either was told as an MP3 or an AAC, and most of its sound was lost.
const later = (format, test) => ({ ...TABLE.find((row) => row.format === format), test: (b, rest) => !packed(b) && test(b, rest) });
const LATER = [later("mpegts", (b) => transport(b, SCAN)), later("mpeg", program), later("mxf", material)];
const FRAMES = ["mp3", "aac"];
const ROWS = [...TABLE.filter((row) => !FRAMES.includes(row.format)), ...LATER, ...TABLE.filter((row) => FRAMES.includes(row.format))];
// The sound and video formats, in words, as a refusal names them.
const READS = "WAV (with RF64 and BW64), Wave64, AIFF, CAF, AU, FLAC, Ogg, MP3, AAC (ADTS), MP4, M4A, MOV and 3GP, Matroska and WebM, MXF, DV, ASF (WMA and WMV), MPEG-TS and M2TS, MPEG-PS, FLV, AVI or AMR";
// The formats ffmpeg 9 reads behind an ID3v2 tag as they are. 4.4.2 and
// 8.0.1 hand every demuxer the file past its tags, and 9.0.2 only these; it
// reads no WAV, AIFF, CAF, Matroska, WebM, ASF, AVI, FLV or AMR behind one,
// -f named or not (kit-lessons 2.30). So every other format behind a tag
// is read with -skip_initial_bytes and the tags' length before -f, in every
// call that opens it, which gives its samples as the copy with no tag has
// them on every build. Not an MP4 or a MOV: it counts where its samples lie
// from the file's first byte, so a tag in front sends every read to the
// wrong place, which 8.0.1 reads as its sound and 9.0.2 not at all; it is
// refused, with a copy without the tag as the way out.
const BEHIND_TAG = new Set(["mp3", "aac", "flac", "ogg", "mpegts", "mpeg", "w64"]);

// Lists of other files or streams, each by the marks its demuxer's probe in
// ffmpeg looks for in the text before a file's first NUL byte, after its
// ID3v2 tags (hls_probe, concat_probe, dash_probe, imf_probe, sdp_probe),
// so a file a probe without -f would take for one is refused whatever else
// it holds: #EXTM3U at its start, ffconcat version at its start, <MPD or
// <CompositionPlaylist anywhere in any case, as av_stristr stops only at a
// NUL, and a line that starts c=IN IP, as the SDP probe reads lines, a CR
// after a line feed passed by. That probe stops only at a line that starts
// with a NUL, so its lines are read past one that stands in a line, in the
// first HEAD bytes (see descriptionIn). A text that only started v=0 was
// taken for an SDP description, and one that started otherwise and held such
// a line before MP3 frames was told as an MP3 and handed to musicfit, whose
// ffmpeg read it as SDP. Decoded as latin1.
const LISTS = [
  { name: "an HLS playlist", test: (t) => t.startsWith("#EXTM3U") },
  { name: "an ffconcat list", test: (t) => t.startsWith("ffconcat version") },
  { name: "a DASH manifest", test: (t) => /<MPD/i.test(t) },
  { name: "an IMF composition", test: (t) => /<CompositionPlaylist/i.test(t) },
  { name: "an SDP description", test: (t, head) => descriptionIn(t) || descriptionIn(head) },
];
function descriptionIn(t) {
  for (let at = 0; at < t.length && t[at] !== "\0"; ) {
    if (t.startsWith("c=IN IP", at)) return true;
    const end = t.indexOf("\n", at);
    if (end < 0) return false;
    at = end + (t[end + 1] === "\r" ? 2 : 1);
  }
  return false;
}

// The reads that tell a file (see telling) are handed out as [at, length]
// and their bytes taken back, so the one telling runs on a file open for
// reading by readsSync, as a dry run's look does, or by readsAsync, as
// probe does, which reads without holding the main thread (kit-lessons 3.8).
function readAt(fd, at, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, at + got);
    if (!n) break;
    got += n;
  }
  return buf.subarray(0, got);
}
function readsSync(fd, telling) {
  let r = telling.next();
  while (!r.done) r = telling.next(readAt(fd, r.value[0], r.value[1]));
  return r.value;
}
async function readsAsync(handle, telling) {
  let r = telling.next();
  while (!r.done) {
    const [at, length] = r.value;
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await handle.read(buf, got, length - got, at + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    r = telling.next(buf.subarray(0, got));
  }
  return r.value;
}

// The text a list is looked for in: what follows the tags, as latin1, up
// to its first NUL byte, read on past `head` up to LIST_MOST while no NUL
// comes, as a DASH manifest, an IMF composition or an SDP description can
// hold its mark far in.
function* textOf(at, head) {
  const nul = head.indexOf(0);
  if (nul >= 0) return head.toString("latin1", 0, nul);
  const parts = [head];
  let read = head.length;
  let more = read === HEAD;
  while (more && read < LIST_MOST) {
    const want = Math.min(1 << 20, LIST_MOST - read);
    const piece = yield [at + read, want];
    const stop = piece.indexOf(0);
    parts.push(stop >= 0 ? piece.subarray(0, stop) : piece);
    read += piece.length;
    more = stop < 0 && piece.length === want;
  }
  return Buffer.concat(parts).toString("latin1");
}

// A sound behind an ID3v2 tag whose size an old tagger wrote as a plain
// number, where the format has seven bits in each of its four bytes: read as
// those, the tag ends too early, in its cover, or is no tag at all, to ffmpeg
// too. Told only where the frames of an MP3 or an AAC start right where that
// number ends the tag, all of which every read then passes, as other bytes
// before a stream (see framesAt): the row and that length, or null.
function* behindPlainTag(size) {
  const head = yield [0, 10];
  if (head.length < 10 || !ascii(head, 0, "ID3")) return null;
  const lead = 10 + head.readUInt32BE(6);
  if (lead >= size) return null;
  const b = yield [lead, HEAD];
  for (const row of TABLE.filter((r) => FRAMES.includes(r.format))) {
    const found = row.test(b, size - lead);
    if (found && !found.lead) return { row, lead };
  }
  return null;
}

// What a file of `size` bytes is, by its first bytes: { format, name, said,
// picture, copy, tag, tags, lead } (`tag`, the bytes of the `tags` ID3v2
// tags before them, and `lead`, those after the tags before an MPEG audio
// or ADTS stream's long run of frames, see framesAt), or { list } (the kind
// of list), or { empty }, or { none, tag, before, frames, kind } for none
// of the table where frames show after other bytes (see framesSeen), or
// null for none of the table.
function* telling(size) {
  if (!size) return { empty: true };
  let at = 0;
  let tags = 0;
  while (tags < TAGS_MOST && at < size) {
    const length = id3Length(yield [at, 10]);
    if (!length) break;
    at += length;
    tags++;
  }
  const head = yield [at, HEAD];
  const text = yield* textOf(at, head);
  const list = LISTS.find((l) => l.test(text, head.toString("latin1")));
  if (list) return { list: list.name };
  const told = (row, tag, count, lead) => ({ format: row.format, name: row.name, said: row.said, picture: Boolean(row.picture), copy: row.copy, tag, tags: count, lead });
  let found = null;
  const row = ROWS.find((one) => (found = one.test(head, size - at)));
  if (row && !found.lead) return told(row, at, tags, 0);
  // Frames further in and frames right behind a tag whose size is a plain
  // number can both be there: the ones that start first are the sound's start.
  // Those further in start later where a first frame of another kind, as
  // LAME's, comes before them, and that number can end on a later frame.
  const plain = yield* behindPlainTag(size);
  if (plain && !(row && at + found.lead <= plain.lead)) return told(plain.row, 0, 0, plain.lead);
  if (row) return told(row, at, tags, found.lead);
  const seen = framesSeen(head, size - at);
  return seen ? { none: true, tag: at, ...seen } : null;
}

// The format told of each file, by its full path, with what tells it from a
// file that came in its place since (see key) and how it was opened.
const TOLD = new Map();
// Every look at a file is one of bigints, as NTFS numbers files past what a
// double holds (see led's oneFile).
const WHOLE = { bigint: true };
const key = (st) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
const flags = (follow) => fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (follow ? 0 : fs.constants.O_NOFOLLOW || 0);

// What the look before the open, `st` (stat, or lstat without `follow`),
// and the look at what was opened, `now` (fstat), refuse.
function looked(file, st, { follow = true, refuse = null }) {
  if (!follow && st.isSymbolicLink()) throw new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (st.isDirectory()) throw new ArgumentError(`${file} is a folder, not a file`);
  const kind = notFile(st);
  if (kind) throw new ArgumentError(`${file} is ${kind}, not a file`);
}
function opened(file, st, now, { follow = true, oneName = false, refuse = null }) {
  looked(file, now, { follow: true });
  // Another file came in its place between the look and the open.
  if (!follow && !oneFile(now, st)) throw new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (oneName && now.nlink !== 1n) throw new ArgumentError(refuse ? refuse("names") : `${file} has more than one name`);
}
// Keeps where its name led, for the notes (see led.js). A folder's line files
// lie in one folder: where a link the user gave as that folder turned between
// two opens, the rest came from another folder, and were laid as its lines.
function ledAt(file, fd, { folder = null }) {
  if (!keepLed(file, fd, folder)) throw new ArgumentError(`${path.basename(folder)} led to another folder while the run opened its line files: run it again`);
}
// What the system is short of when it opens no more files, in words, as
// each such refusal names it (`shortOf`, see voice-fit's holdLines).
const SHORT = {
  EMFILE: "this process has as many files open as it may (ulimit -n): raise that limit and run it again",
  ENFILE: "the system has too many files open: run it again once fewer are",
  ENOMEM: "the system has not enough memory free: free some and run it again",
};
function openError(file, err, refuse) {
  if (err.code === "ELOOP") return new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (err.code === "EACCES" || err.code === "EPERM") return new ArgumentError(`Cannot read ${file}: permission denied`);
  if (err.code === "ENOENT") return new ArgumentError(`Cannot read ${file}: no such file`);
  if (Object.hasOwn(SHORT, err.code)) return Object.assign(new ArgumentError(`Cannot read ${file}: ${SHORT[err.code]}`), { shortOf: err.code });
  return new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
}

// What was told of a file, refused or kept (see formatOf).
function verdict(file, what, now, how) {
  const name = path.basename(file);
  if (what && what.list) throw new ArgumentError(`Cannot read ${name}: it is ${what.list}, a list of other files or streams for ffmpeg to open, and voiceoverfit reads media files: give the recording or the video itself`);
  if (what && what.empty) throw new ArgumentError(`Cannot read ${name}: it is empty`);
  if (what && what.none) throw new ArgumentError(`Cannot read ${name}: ${what.before} bytes${what.tag ? " after its ID3 tags" : ""} come before what reads as its first ${what.kind} frame, and only ${what.frames} frames of one kind follow it in a row, where voiceoverfit reads a stream whose frames start after other bytes only when ${RUN} or more do, or run to its end, as one recorded from its middle or cut at a byte does. A copy converted reads, and this command writes one: ffmpeg -i <this file> <the copy>.wav`);
  if (!what) throw new ArgumentError(`Cannot read ${name}: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`);
  if (what.tag && what.format === "mov") {
    const tags = what.tags === 1 ? "an ID3 tag" : `${what.tags} ID3 tags`;
    const them = what.tags === 1 ? "the tag" : "the tags";
    throw new ArgumentError(`Cannot read ${name}: it starts with ${tags} of ${what.tag} bytes before ${what.said}, which counts where its samples lie from the file's first byte, so ${them === "the tag" ? "the tag sends" : "the tags send"} every read to the wrong place: ffmpeg 9 reads none of it, and ffmpeg 8 and 4.4 read other bytes as its sound. A copy without ${them} reads, and this command writes one: ffmpeg -skip_initial_bytes ${what.tag} -f data -i <this file> -map 0 -c copy -f data <the copy>.${what.copy}`);
  }
  // A stream told by its long run of frames after other bytes is read from
  // that run's first frame, its tags and the bytes before it passed by, as
  // ffmpeg's aac demuxer took a sync in random bytes before it for a frame.
  const skip = what.lead ? what.tag + what.lead : what.tag && !BEHIND_TAG.has(what.format) ? what.tag : 0;
  TOLD.set(path.resolve(file), { format: what.format, skip, start: what.tag + what.lead, key: key(now), st: now, follow: how.follow !== false, given: Boolean(how.given), oneName: Boolean(how.oneName), refuse: how.refuse || null });
  return what;
}

// A file of the run's opened and told (see telling) before ffprobe or
// ffmpeg opens it, and kept for every call that opens it after (see
// formatOf). Opened as a regular file without waiting, as a named pipe with
// nothing writing to it would have it wait, and known for what it is: a
// folder, a named pipe, a socket or a device is refused before any read. A
// link is followed where the user gave the path, as they chose it; with
// `follow` off, as for a file a folder holds or a document names, a link
// is refused in the words `refuse` gives for "link", and with `oneName`, a
// file with more than one name in those for "names" (kit-lessons 3.1, 3.2
// and 3.14). A list of other files, a file of no format of the table, and
// one behind an ID3v2 tag that ffmpeg 9 does not read there, are refused
// before any work, the dry run too, with exit code 2. tellFile reads it
// without holding the main thread; tell, for a look that has to know at
// once, on it. With `given`, as for a file the user gave by its name that
// the run does not hold, another file at that name later is refused (see
// toldOf).
function tell(file, how = {}) {
  const follow = how.follow !== false;
  let st;
  try {
    st = follow ? fs.statSync(file, WHOLE) : fs.lstatSync(file, WHOLE);
  } catch {
    throw new ArgumentError(`Cannot read ${file}: no such file`);
  }
  looked(file, st, how);
  let fd;
  try {
    fd = fs.openSync(file, flags(follow));
  } catch (err) {
    throw openError(file, err, how.refuse);
  }
  try {
    const now = fs.fstatSync(fd, WHOLE);
    opened(file, st, now, how);
    ledAt(file, fd, how);
    let what;
    try {
      what = readsSync(fd, telling(Number(now.size)));
    } catch (err) {
      throw new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
    }
    return verdict(file, what, now, how);
  } finally {
    fs.closeSync(fd);
  }
}

async function tellFile(file, how = {}) {
  // A held file is told once, from its descriptor, whatever its name
  // leads to now.
  if (HELD.has(path.resolve(file))) return TOLD.get(path.resolve(file));
  const follow = how.follow !== false;
  let st;
  try {
    st = follow ? await fs.promises.stat(file, WHOLE) : await fs.promises.lstat(file, WHOLE);
  } catch {
    throw new ArgumentError(`Cannot read ${file}: no such file`);
  }
  looked(file, st, how);
  let handle;
  try {
    handle = await fs.promises.open(file, flags(follow));
  } catch (err) {
    throw openError(file, err, how.refuse);
  }
  try {
    const now = await handle.stat(WHOLE);
    opened(file, st, now, how);
    ledAt(file, handle.fd, how);
    let what;
    try {
      what = await readsAsync(handle, telling(Number(now.size)));
    } catch (err) {
      throw new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
    }
    const told = verdict(file, what, now, how);
    if (how.hold) {
      const entry = { handle, fd: handle.fd, file: path.resolve(file), st: now };
      HELD.set(path.resolve(file), entry);
      BY_FD.set(handle.fd, entry);
      SHOWN.set(handle.fd, file);
      handle = null;
    }
    return told;
  } finally {
    if (handle) await handle.close();
  }
}

// The files the run holds open from the look that told them to its end (see
// tellFile's `hold`), by full path: { handle, fd, file, st }, `fd` the
// descriptor, which a child process that reads it is given at that same
// number, so a name through it is the same in both (see passed). A
// video a document names, or that an earlier fit's cues.json vouches for,
// was told and hashed by its name and opened by it again by every call, so
// a link put in its place between two of them brought another file's
// picture into mix.mp4 and its hash into cues.json (S2 and S3 of the first
// review round). Held, it is hashed from its descriptor, and on Linux every
// ffprobe and ffmpeg reads it through that descriptor, inherited, at
// /proc/self/fd/<fd>, whose open starts at an offset of its own (see
// inputName). macOS's /dev/fd shares one offset between two readers, and
// Windows has neither, so there they open its name, and README's Limits
// says that a file another user puts in its place between the look and
// ffmpeg's open is not caught there. A folder's line files are held so on
// Linux alone (`THROUGH`), where the reads go through them (see voice-fit's
// holdLines): each look by a line file's name before a read found the file
// told, and ffmpeg then opened the name, so a link put in its place and
// taken out again between two reads laid another recording, a private one,
// as that line of voice.wav (round 1b). So is every file the user gives by
// its name, a recording, a track, a voice, a video or a track of music: each
// was told by its first bytes and then opened by its name again in every
// call, so a file another user put in its place while the run worked was
// cleaned, checked or laid as if the user had given it, with exit 0
// (kit-lessons 3.23). A link the user gives is followed as it is told, and
// the file it led to then is the one read to the end.
const HELD = new Map();
// The same by descriptor, and the folders the run holds open (see out's
// stage), each by its descriptor with the name it was made under.
const BY_FD = new Map();
const FOLDERS = new Map();
// The names of both by descriptor, also once they are let go, as a failed
// run's words are given after that (see inWords).
const SHOWN = new Map();
const THROUGH = process.platform === "linux";
// How a file the user gives by its name is opened, a take, a track, a video
// or music: held for the run, and off Linux, where its name is opened by
// every call, refused once another file stands there.
const GIVEN = Object.freeze({ hold: true, given: true });
const isHeld = (file) => HELD.has(path.resolve(file));
const heldHandle = (file) => (HELD.get(path.resolve(file)) || {}).handle || null;
// The name ffprobe and ffmpeg open a file by: its descriptor's, for a file
// held on Linux, else the name as given.
function inputName(file) {
  const held = HELD.get(path.resolve(file));
  return held && THROUGH ? `/proc/self/fd/${held.fd}` : file;
}
// The descriptor a name reaches through, /proc/self/fd/<n> or a name inside
// the folder that is: n, else null.
function throughOf(name) {
  const m = /^\/proc\/self\/fd\/(\d+)(?=\/|$)/.exec(String(name));
  return m ? Number(m[1]) : null;
}
// The descriptors a child process that reads or writes `args` is to be
// given, as [child's, parent's], the same number: each held file and each
// held folder they name through /proc/self/fd, an output in the run's
// hidden folder among them (see out's stage).
function passed(args) {
  const fds = new Set();
  for (const a of args) {
    const n = throughOf(a);
    if (n !== null && (BY_FD.has(n) || FOLDERS.has(n))) fds.add(n);
  }
  return [...fds].map((n) => [n, n]);
}
// A name as a message gives it: a held file's own for its descriptor's, and
// a name in a held folder by that folder's own name.
function shownAs(name) {
  const m = /^\/proc\/self\/fd\/(\d+)(\/.*)?$/.exec(String(name));
  if (!m) return name;
  const n = Number(m[1]);
  if (!m[2] && BY_FD.has(n)) return BY_FD.get(n).file;
  if (FOLDERS.has(n)) return `${FOLDERS.get(n)}${m[2] || ""}`;
  return name;
}
// A folder the run holds by its descriptor (see out's stage), for the
// children that reach it so and the messages that name it; and let go.
const holdFolder = (fd, name) => {
  FOLDERS.set(fd, name);
  SHOWN.set(fd, name);
};
const letFolderGo = (fd) => FOLDERS.delete(fd);
// The system's words on a failed call, with the name of each file and folder
// the run held for the descriptor it was reached through.
const inWords = (text) => String(text).replace(/\/proc\/self\/fd\/(\d+)/g, (whole, n) => SHOWN.get(Number(n)) || whole);
// Lets a held file go, as when it turned out not to be the one vouched for.
async function release(file) {
  const held = HELD.get(path.resolve(file));
  if (!held) return;
  HELD.delete(path.resolve(file));
  BY_FD.delete(held.fd);
  TOLD.delete(path.resolve(file));
  await held.handle.close();
}
// Lets every held file go, as the run ends, and before a failed run removes
// its work folder, which takes descriptors of its own (kit-lessons 5.25).
async function releaseAll() {
  for (const file of [...HELD.keys()]) await release(file);
  forgetLed();
}
// Whether the descriptors the run's work needs are left beside the files it
// holds and Node's own: ROOM of them, taken and given back at once, five
// times what a fit of two line files took at most (it ran with 34 files open
// allowed, and not with 30): its programs' pipes, three each, with two
// programs at once reading a file's sound, and the files it writes and
// reads back. Null when they are, else the code of what the system is short
// of. A fit of 70 line files with 100 files open allowed held them all and
// then could not start ffmpeg for its first line, a run that ends with 1
// once its work has begun, and one that runs out later cannot remove its
// work folder (kit-lessons 5.25).
const ROOM = 64;
function roomLeft() {
  const fds = [];
  try {
    while (fds.length < ROOM) fds.push(fs.openSync(__filename, "r"));
    return null;
  } catch (err) {
    if (err.code === "EMFILE" || err.code === "ENFILE") return err.code;
    throw err;
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
}

// A file the run wrote, in the format it wrote it in (wav, mov), kept as
// told, so the calls that read it back name that format with no read of
// their own (see formatOf).
function wrote(file, format) {
  try {
    TOLD.set(path.resolve(file), { format, skip: 0, start: 0, key: key(fs.statSync(file, WHOLE)), follow: true, oneName: false, refuse: null });
  } catch {
    // Not there: a call that opens it tells it, and says what is wrong.
  }
}

// How a call opens a file of the run's: { format, skip, start }, the format
// it names with -f, the bytes it passes by before it (ID3v2 tags, and the
// bytes before an MPEG audio or ADTS stream's long run of frames, see
// verdict), and the first byte of what was told (see startOf), as told (see
// tell), while the file is the one told, else told again now in the same
// way, so no call opens a file of the run's without -f, a file it wrote and
// reads back included (its voice.wav, a video's MP4).
function toldOf(file) {
  const full = path.resolve(file);
  const kept = TOLD.get(full);
  // A held file is the one told, whatever its name leads to now, where it
  // is read through its descriptor; elsewhere its name is looked at first.
  if (kept && HELD.has(full)) {
    if (!THROUGH) stillHeld(file, full, kept);
    unwritten(HELD.get(full));
    return kept;
  }
  if (kept) {
    try {
      if (key(fs.statSync(full, WHOLE)) === kept.key) return kept;
    } catch {
      // Told again below, which says what is wrong.
    }
    // A file the run takes only as a file of its own, as a folder's line
    // file is, and is not read through its descriptor, as on macOS and
    // Windows, is the one told or none: another file in its place since is
    // refused, as a link there is, where a line file swapped for another
    // recording between two reads was told again and laid as its line, the
    // run ending with exit 0 (D18 of the third review round). So is another
    // file at a name the user gave, looked at where a link there leads, and
    // the same one written over (see unwritten).
    if (!kept.follow || kept.given) {
      const st = lookedAt(full, kept);
      if (st && !st.isSymbolicLink() && !oneFile(st, kept.st)) throw new ArgumentError(`Cannot read ${file}: ${OTHER}`);
      if (st && !st.isSymbolicLink() && written(st, kept.st)) throw refuseWritten(file);
    }
  }
  tell(file, kept ? { follow: kept.follow, given: kept.given, oneName: kept.oneName, refuse: kept.refuse } : {});
  return TOLD.get(full);
}
const OTHER = "another file came in its place while the run worked";
const WRITTEN = "it changed while the run worked. Run it again once nothing writes to it";
// Stops the run at a file it holds that was written over in place since it was
// told, as by `cp new.wav take.wav` or a tool that renders to the same name:
// what was read before that is of one recording and what comes after of
// another, and the run ended with exit 0 and a sound that was neither's. Its
// size and the time it was written tell that; another name for it, or other
// rights, change neither.
const written = (now, was) => now.size !== was.size || now.mtimeNs !== was.mtimeNs;
const refuseWritten = (file) => new ArgumentError(`Cannot read ${path.basename(file)}: ${WRITTEN}`);
function unwritten({ fd, file, st, past }) {
  if (!past && written(fs.fstatSync(fd, WHOLE), st)) throw refuseWritten(file);
}
// The same a last time of a file the run holds and reads no more, as the music
// once musicfit has its copy: what is written to it after that is nothing to
// the run.
function readWhole(file) {
  const held = HELD.get(path.resolve(file));
  unwritten(held);
  held.past = true;
}
// The same of every file the user gave, once all of them are read, before the
// run's files go in (see out's finish): those it holds, and off Linux a
// folder's line files, which it reads by their names.
function unchanged() {
  for (const held of HELD.values()) unwritten(held);
  for (const [full, kept] of TOLD) {
    if (HELD.has(full) || (kept.follow && !kept.given)) continue;
    const st = lookedAt(full, kept);
    if (st && oneFile(st, kept.st) && written(st, kept.st)) throw refuseWritten(full);
  }
}
// What stands at a file's name now: where a link there leads, for one that
// was told so, else the link itself. Null for nothing there.
function lookedAt(full, kept) {
  try {
    return kept.follow ? fs.statSync(full, WHOLE) : fs.lstatSync(full, WHOLE);
  } catch {
    return null;
  }
}
// On macOS and Windows, where ffmpeg opens a held file by its name, that
// name is looked at before each call against the descriptor the file was
// told from: a link, or another file, in its place is refused, as a look by
// the name refused it before files were held (b639491), where a held video
// was looked at no more there and a link swapped in reached mix.mp4 (S13 of
// the second review round). A file the user gave, or that an earlier fit
// was given, can be reached through a link, so what stands where that link
// leads is held against the descriptor. A file put in its place between
// this look and ffmpeg's open is not caught there, as README's Limits says.
function stillHeld(file, full, kept) {
  const held = HELD.get(full);
  const st = lookedAt(full, kept);
  if (st && !st.isSymbolicLink() && oneFile(st, held.st)) return;
  if (!st) throw new ArgumentError(`Cannot read ${file}: no such file`);
  if (st.isSymbolicLink()) throw new ArgumentError(kept.refuse ? kept.refuse("link") : `${file} is a link`);
  throw new ArgumentError(`Cannot read ${file}: ${OTHER}`);
}
const formatOf = (file) => toldOf(file).format;
const skipOf = (file) => toldOf(file).skip;
// Where a copy of the file that holds what was told starts: after all its
// leading ID3v2 tags, and for an MPEG audio or ADTS stream told by a long
// run of frames after other bytes, at that run's first frame, as musicfit's
// copy of the music does (see its handOver), whatever ffmpeg's own reads
// pass by.
const startOf = (file) => toldOf(file).start;

module.exports = { tell, tellFile, wrote, toldOf, formatOf, skipOf, startOf, unchanged, readWhole, isHeld, heldHandle, inputName, passed, shownAs, inWords, holdFolder, letFolderGo, release, releaseAll, roomLeft, THROUGH, GIVEN, id3Length, READS, BEHIND_TAG, TABLE, LISTS, HEAD, LIST_MOST };
