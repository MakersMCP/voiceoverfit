"use strict";

// How lib/media.js takes what lib/kinds.js tells of an MP3 or an AAC whose
// first frame does not stand where its ID3v2 tags end by the size they give:
// every read starts at that frame, and what is refused stays refused in its
// own words. What tells a file's kind is held by kinds.test.js, and how the
// files of a run reach ffprobe and ffmpeg by inputs.test.js.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { dir, ffmpeg, take } = require("./helpers");
const lib = (name) => require(`../skills/voiceoverfit/scripts/lib/${name}`);

const u32 = (n) => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
const seven = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
// An ID3v2 tag of `length` bytes after its ten, whose size stands as `size`,
// with a cover of text in it, or 60 bytes of one and zero bytes after them.
const tag = (length, size, zeros = false) => Buffer.concat([Buffer.from("ID3\x04\0\0", "latin1"), size, Buffer.from("APIC"), Buffer.alloc(60, 0x61), Buffer.alloc(length - 64, zeros ? 0 : 0x61)]);

const samples = async (file) => {
  const { probe, decodeAll } = lib("ffmpeg");
  await probe(file);
  const x = await decodeAll(file, { channels: 1 });
  return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
};

test("an MP3 made with LAME, or an AAC, is read from its first frame, its samples those of its copy with nothing before it, after zero bytes, behind a tag that does not count the ones after it, behind one whose size is a plain number, filled up with zero bytes or with its own ten counted, behind one an empty tag follows, and after other bytes, where such an MP3 came 40 ms too long or was refused", async () => {
  const { tell, skipOf, startOf } = lib("media");
  const at = path.join(dir, "first-frame");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("first-frame-take.wav", { seconds: 4, spans: [[0.5, 1.6], [2.3, 3.4]], noise: 0.002 });
  const zeros = Buffer.alloc(500);
  const empty = Buffer.from("ID3\x03\0\0\0\0\0\0", "latin1");
  const before = {
    "zero bytes": zeros,
    "a right tag and zero bytes": Buffer.concat([tag(300, seven(300)), zeros]),
    "a right tag filled up": tag(300, seven(300), true),
    ...Object.fromEntries([300, 1100, 3900, 8300].flatMap((length) => [[`a plain size of ${length}, filled up`, tag(length, u32(length), true)], [`a plain size of ${length}`, tag(length, u32(length))]])),
    "a plain size that counts its own ten bytes": tag(120_000, u32(120_010)),
    "a plain size and an empty tag": Buffer.concat([tag(120_000, u32(120_000)), empty]),
    "zero bytes and a tag": Buffer.concat([zeros, tag(100, seven(100))]),
    "other bytes": Buffer.alloc(500, 0x61),
  };
  for (const [format, args] of [["mp3", ["-c:a", "libmp3lame", "-id3v2_version", "0", "-write_id3v1", "0"]], ["aac", ["-c:a", "aac"]]]) {
    const bare = path.join(at, `take.${format}`);
    ffmpeg(["-i", voice, ...args, bare]);
    const plain = await samples(bare);
    assert.ok(plain.length > 4 * 3.9 * 48000, `${format}: ${plain.length}`);
    for (const [what, first] of Object.entries(before)) {
      const file = path.join(at, `behind.${format}`);
      fs.writeFileSync(file, Buffer.concat([first, fs.readFileSync(bare)]));
      assert.equal(tell(file).format, format, `${format} behind ${what}`);
      assert.equal(startOf(file), first.length, `${format} behind ${what}`);
      // Behind a tag alone whose size is right ffmpeg starts there itself.
      assert.equal(skipOf(file), what === "a right tag filled up" ? 0 : first.length, `${format} behind ${what}`);
      const read = await samples(file);
      assert.ok(read.equals(plain), `${format} behind ${what}: ${read.length / 4} samples, ${plain.length / 4} without`);
    }
  }
});

// kinds.js tells one by a row of its own, and a row that stands in no table of
// the kit's is read as none: 0.2.7 read such a file as the MPEG-PS it holds.
test("the file of a Video CD, whose sectors stand between the packets of its film, is read as that film, and so is one with no header of its own", async () => {
  const { tell } = lib("media");
  const at = path.join(dir, "video-cd");
  fs.mkdirSync(at, { recursive: true });
  const voice = take("video-cd-take.wav", { seconds: 4, spans: [[0.5, 1.6], [2.3, 3.4]], noise: 0.002 });
  const film = path.join(at, "disc.mpg");
  ffmpeg(["-f", "lavfi", "-i", "color=c=navy:s=352x288:r=25:d=4", "-i", voice, "-target", "pal-vcd", film]);
  const ps = fs.readFileSync(film);
  // Its sectors, 2352 bytes each, hold 2324 of the film's, `empty` ones first.
  const sectors = (empty) => Buffer.concat(Array.from({ length: empty + Math.ceil(ps.length / 2324) }, (_, n) => {
    const sector = Buffer.alloc(2352);
    Buffer.from([0, ...Array(10).fill(0xff), 0, 0, 2, n % 75, 2, 1, 1, 0x62, 0x0f, 1, 1, 0x62, 0x0f]).copy(sector);
    if (n >= empty) ps.copy(sector, 24, (n - empty) * 2324, (n - empty + 1) * 2324);
    return sector;
  }));
  const riff = Buffer.from("RIFF\0\0\0\0CDXAfmt \x10\0\0\0\0\0\0\0\x11\x11XA\0\0\0\0\0\0data\0\0\0\0", "latin1");
  const plain = await samples(film);
  assert.ok(plain.length > 4 * 3.9 * 48000, String(plain.length));
  for (const [name, body] of [["AVSEQ01.DAT", Buffer.concat([riff, sectors(30)])], ["track.bin", sectors(0)]]) {
    const file = path.join(at, name);
    fs.writeFileSync(file, body);
    const told = tell(file);
    assert.deepEqual([told.format, told.name], ["mpeg", "MPEG-PS"], name);
    const read = await samples(file);
    assert.ok(read.equals(plain), `${name}: ${read.length / 4} samples, ${plain.length / 4} in the film`);
  }
});
