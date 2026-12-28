"use strict";

// Cleaning a voice with classic filters: a high-pass at 80 Hz, a notch on
// each line of mains hum, noise reduction learned from a quiet stretch,
// de-essing and gentle compression. The notches, the noise reduction and
// the de-essing run only when the reading of the take calls for them.
// ffmpeg runs the chain in one pass; the result comes back as raw floats on
// the take's own timeline, to the sample. A video's sound is read on the
// video's timeline throughout, so every time is a time in the picture.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, ffmpeg, readSound, soundStream, floatReader, probe, readError, loudness, toStereo } = require("./ffmpeg");
const { chunksOf } = require("./chunks");
const { scan, highpass80, voiceBand, channelMap, speech, spansOf, briefMask, ownQuiet, whereHeard, silenceIn, takeRoom, levelIn, fitRoom, hum, humInBlocks, roomUnderHum, sibilance, clockOf, nearRoom, nearEdges, louderNear, HOP, STEP, STEP_UP, PAUSE_UNDER_VOICE } = require("./scan");
const { powerSpectrum, percentile } = require("./dsp");
const { Sink } = require("./raw");
const { ArgumentError } = require("./errors");
const { pausedFor, pausedInLines } = require("./report");

const STEPS = ["highpass", "hum", "denoise", "deess", "compress", "pauses"];

// How far under the stretches between the words a room was read in the hum
// search's floor gives its level, dB, for the reports to say it was taken
// from a stretch before the first word or after the last (see analyse's
// `edgeFloor`).
const EDGE_FLOOR = 6;

// How far into the speech a report counts, in seconds, a stretch the room
// was read in may reach and still lie before its first word or after its
// last (see edgeRead): a word's onset or decay at the stretch's edge.
const EDGE_SLACK = 0.1;

// Everything the cleaning decides from: the file, which channel holds the
// voice, where it speaks, the room tone, hum, esses and clipping. `fit` is
// the fit a track is the voice of (see voice-check's fitOf), whose lines
// lie on the timeline with the fit's silence between them: { lines, room,
// hum, bed }, the lines where its cues.json or its mark has them (else
// null, see fitRoom), the room and the hum as the fit read them in the
// take, when known, and whether the fit found music or another sound under
// the voice there. `roomAt` is where the clean that made the track read its
// room, for a track a clean.json is next to, and `roomNear` the level it
// read there (see takeRoom). `as` is the name it goes by, and `silences`
// where it has no sound (see scan), for what stays of a take once --cut's
// stretches are out.
async function analyse(file, { log = () => {}, info = null, fit = null, roomAt = null, roomNear = null, madeBed = null, madeQuiet = false, wasNear = false, madeRise = null, as = null, silences = null } = {}) {
  info = info || (await probe(file));
  const name = as || path.basename(file);
  if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${name}`);
  log(`Reading ${name}`);
  const s = await scan(file, info, { silences });
  const map = channelMap(s);
  // A fit's track has its room read in its lines' own steady pauses alone
  // (see fitRoom); any other has its digital silence left out of the room
  // when it holds a room of its own, and kept as its room when a noise
  // gate or text to speech left it (see silenceIn).
  const lines = fit ? fitRoom(map.levels, fit.lines, { absent: s.absent, peaks: s.peak, given: fit.room }) : null;
  // The near silence a recorder or a codec leaves at a file's ends is no
  // part of its sound (see nearEdges): neither speech nor room in any
  // reading of it, where the file has no sound.
  const edges = lines ? null : nearEdges(map.levels, { absent: s.absent, peaks: s.peak });
  const absent = edges ? Uint8Array.from(edges, (v, i) => v || (s.absent && s.absent[i]) ? 1 : 0) : s.absent;
  const kept = lines ? null : silenceIn(map.levels, absent, s.peak);
  const silence = lines ? lines.silent : kept.silent;
  // Where the voice speaks: against the quietest 5 % of its sound, and in a
  // fit's track against the room its lines hold, never against the room the
  // fit read in its take, so a copy counts the speech the fit's own track
  // does. A pause in a fit's lines is 12 dB under the voice at the least, as
  // the fit reads one (see place.js): over a loud bed the noise reduction
  // left, their quietest moments are soft words.
  const most = lines ? PAUSE_UNDER_VOICE : null;
  let sp = speech(map.levels, { absent, silent: silence, most });
  const silent = !sp.spans.length || !(sp.voice > sp.room + 10) || sp.voice < -80;
  // A track in which nothing rises 10 dB over its own background, but whose
  // sound stands well over digital silence and rises 3 dB or more over its
  // middle in places, as words 6 to 10 dB over a loud fan or brown noise do:
  // a voice that does not stand out, not a silent or muted file. A steady
  // room alone, or a room with no voice, rises under 2 dB so.
  const faint = silent && s.samplePeak.some((p) => p > -60) && risesOver(map.levels, absent) >= FAINT;
  // Where the room is read, and its level (see takeRoom): in a fit's lines,
  // or in a take's quiet stretches. Digital silence a gate or a model left
  // between the words is among them, and at both ends of a line that fades
  // into it, it is the room itself.
  let read = { known: false, level: null, runs: [], all: [], where: null };
  if (!silent && lines) read = { known: lines.known, level: lines.room, runs: lines.runs, all: lines.runs, where: "lines" };
  else if (!silent) {
    read = takeRoom(map.levels, sp, { absent, silent: silence, roomAt, roomNear, peaks: s.peak });
    if (kept.room) read = read.known && kept.room === "between" ? { ...read, where: "between" } : { ...read, known: true, level: -120, where: kept.room };
  }
  if (lines && lines.known) sp = speech(map.levels, { absent, silent: silence, room: lines.room, most });
  const runs = read.known ? read.runs : [];
  // A video's sound is read on the video's timeline, where the times are:
  // `timeline` is the start of its clock (see soundFrom), else false.
  const timeline = clockOf(info);
  // Music or another sound under the voice: its quiet moments are no room.
  // In a fit's lines, only their own pauses of 0.4 s or more tell it, never
  // a line's edge or a breath; a fit's track whose take the fit found such
  // a sound under (its cues.json or its mark says so) has it, as the fit
  // found, since the fit cut the sound at each line's edges. What a clean
  // made of a take it found such a sound under (`madeBed`, the dB its
  // quiet moments were apart, from the clean.json next to it) has it too:
  // the compression brings those moments nearer one level than the take
  // had them.
  // A clean that found none there (`madeQuiet`), as the clean.json next to
  // what it made says, after several runs of ffmpeg 4.4's noise reduction,
  // which leave the pauses uneven, has none either.
  const fitBed = fit && fit.bed ? { below: Number.isFinite(fit.bed) ? fit.bed : null, byFit: true } : Number.isFinite(madeBed) ? { below: madeBed, byClean: true } : null;
  const bed = silent || (madeQuiet && !fitBed) ? null : fitBed || soundUnder(map.levels, lines ? runs.filter((r) => r.to - r.from >= 0.4) : read.all, sp.room, s.duration);
  // A hum is looked for under such a sound all the same: a hum's lines sit
  // on one frequency to a tenth of a percent and hold, as notes seldom do (see
  // hum), so one found there is a hum, and none found there says nothing
  // (`under`), since the sound may hide one. With too little pause it is
  // looked for under the speech, a fit's lines' words or a take's. Digital
  // silence holds no hum to look for: a gate's or a model's is passed over,
  // and a gated hum is under the words alone.
  const digitalRoom = read.known && read.level !== null && read.level <= -100;
  // A hum heard under the speech alone that sits within 16 dB of the voice
  // and whose strongest line swings with the speech is the voice's own
  // lines, held at one pitch near a multiple of 50 or 60 Hz (see heldPitch).
  const humHeard = (x) => (x && x.found && !x.fromPauses && heldPitch(x, sp.voice) ? { found: false, noise: x.noise, fromPauses: false, seconds: x.seconds } : x);
  // Where the voice speaks, for a hum under its words: a hum loud enough to
  // fill the levels above 80 Hz leaves under 4 s of speech there however
  // much it says, and above 300 Hz, over the hum's strong lines, its words
  // are read whole (see voiceBand).
  let under = lines ? lines.words : sp.spans;
  if (!silent && !lines && spokenIn(sp.spans) < 4) {
    const band = speech(await voiceBand(file, map, { timeline }), { absent, silent: silence });
    if (spokenIn(band.spans) > spokenIn(sp.spans)) under = band.spans;
  }
  let h = silent ? { found: false, noise: null, fromPauses: false, seconds: 0 } : humHeard(await hum(file, map, digitalRoom ? [] : runs, s.duration, { timeline, under }));
  // Heard under the speech, where the voice hides all but its strongest
  // lines (`words`, see settings).
  if (h.found && !h.fromPauses) h = { ...h, words: true };
  // Where those found none, a hum that comes on part way, heard in the
  // pauses that sit over the room wherever they lie (see humOverRoom), or
  // one under the words alone (see humInBlocks). A fit's lines have had
  // the take's hum notched out of all of them, or left in, and only their
  // words are read for it, unless the fit already said what became of it.
  if (!silent && !h.found && !(fit && fit.hum)) {
    const over = !bed && !lines ? await humOverRoom(file, map, map.levels, sp, { absent, silent: silence, timeline, duration: s.duration }) : null;
    const more = over || humHeard(await humInBlocks(file, map, under, { timeline }));
    if (more && more.found !== false) h = { ...h, found: true, base: more.base, hz: more.hz, harmonics: more.harmonics, level: more.level, ...(more.part ? { part: more.part } : {}), ...(over ? {} : { words: true }), seconds: h.seconds || more.seconds };
  }
  // A hum found at once may have come on part way too: where in the take's
  // quiet stretches it is heard, when the first or the last of them does
  // not hold it (see whereHeard).
  if (h.found && h.fromPauses && !h.part && !lines && h.spans && runs.length > 1) {
    const line = h.harmonics.reduce((m, x) => (x.rise > m.rise ? x : m), h.harmonics[0]);
    const at = await whereHeard(file, runs, line.hz, h.spans, { map, timeline });
    if (!at.whole) h = { ...h, part: { from: r2(at.from), to: r2(at.to) } };
  }
  // Found under the speech at once: the blocks say where in the take.
  if (h.found && !h.fromPauses && !h.part && !lines) {
    const blocks = await humInBlocks(file, map, under, { timeline });
    if (blocks && blocks.part) h = { ...h, part: blocks.part };
  }
  if (bed && !h.found) h = { ...h, under: true };
  // A hum heard anywhere fills the room's stretches too: read through its
  // notches there (see roomUnderHum), where the hum search has not done so.
  if (h.found && !h.spans && runs.length && !digitalRoom) {
    const spans = runs.filter((r) => r.between).length ? runs.filter((r) => r.between) : runs;
    const noise = await roomUnderHum(file, spans, h, { map, timeline });
    if (noise !== null) h = { ...h, noise, spans };
  }
  // As the voice sounds before anything is done, from two speakers, but for
  // the peaks of a file of more than two channels, which are read on each
  // channel as recorded, as check reads them (see scan): the downmix keeps
  // under full scale where a channel does not.
  const heard = silent && !faint ? null : await loudness(file, { filter: front(channelMapSettings(a0(info), map)), dualMono: true });
  const original = heard && info.audio.channels > 2 ? { ...heard, truePeak: (await loudness(file, {})).truePeak } : heard;
  // In a fit's lines, with a hum there and no pause to hear the room apart
  // from it in, the quietest moments are the hum's: the room is not known
  // there, unless the hum was found 6 dB or more under the level those
  // moments read at, which it lifts by under a dB, as a machine's lines
  // under a loud room do.
  const underRoom = read.known && Number.isFinite(read.level) && Number.isFinite(h.level) && h.level <= read.level - 6;
  const hummed = Boolean(lines) && !h.fromPauses && (Boolean(h.found) || Boolean(fit.hum && !fit.hum.notched)) && !underRoom;
  // The room tone: the level of the stretches it is read in, or the hum
  // search's floor there when that is lower (see floorWith). Without a
  // quiet stretch the quietest moments are soft words, not the room, and
  // the room is not known.
  const noise = Math.max(-120, read.known ? floorWith(h, read.level) : sp.room);
  // That floor, read over the stretches before the first word or after the
  // last too where they are steady (see takeRoom's `runs`), can sit at one
  // of those, far under the stretches between the words the room was read
  // in: a real narration with 2.6 s of a recorder's near silence before it,
  // 12 dB under its quietest moments, had its room read in one stretch
  // between the words at -76.5 dBFS and given at -88, the near silence's
  // level, while VOICE.md said it was the level of the stretches between the
  // words. The reports then say it was read at the edges (`edgeFloor`), as
  // they say of a room read there. It reads nothing.
  const edgeFloor = levelFromEdge(read, h, noise, runs, map.levels, { digitalRoom });
  const roomKnown = read.known && !hummed;
  // A room read far under the take's quietest 5 %, in a rest or a pause its
  // words do not share: what sits at that 5 % is a sound under the words,
  // music say, that the room does not hold (see underWordsAt).
  const underWords = !silent && !lines ? underWordsAt(map.levels, sp, read, { absent, silent: silence }) : null;
  // Where the voice speaks and pauses as clean cuts its pauses (see
  // voice-clean) and check counts them: a pause 12 dB or more under the
  // voice, and over a loud steady sound where that sound holds, so a soft
  // word under a threshold near the voice is no pause; not over music or
  // another sound under the voice, which is no steady sound, and whose
  // notes would read as words; with `wasNear`, as over such a sound that a
  // clean took down (see speech).
  // Its rise, where the clean that made the track says it read its pauses
  // over a room that swung that far (`madeRise`, from the clean.json next
  // to it), at that, so a pause it names is one clean would have read so.
  // Over a room that changes level part way, the louder part's pauses are
  // read against the room there (see scan's roomSteps).
  const spoken = silent ? sp : speech(map.levels, { absent, silent: silence, room: lines && lines.known ? lines.room : null, most: PAUSE_UNDER_VOICE, held: !bed && !underWords, wasNear, ...(Number.isFinite(madeRise) ? { rise: madeRise } : {}), steps: !lines && !bed && !underWords });
  // The clicks and keystrokes that reading took for no word, for a reading
  // of the cleaned take to take for none either, however the noise
  // reduction spread them (see briefMask).
  const brief = silent || lines ? null : briefMask(spoken, map.levels.length);
  // The same reading with one room, where it read the room at two levels:
  // check reads the take so before the first word and after the last (see
  // oneRoomAtEnds), and it is made only when asked for.
  const oneRoom = !silent && spoken.rooms ? () => speech(map.levels, { absent, silent: silence, room: lines && lines.known ? lines.room : null, most: PAUSE_UNDER_VOICE, held: !bed && !underWords, wasNear, ...(Number.isFinite(madeRise) ? { rise: madeRise } : {}) }) : null;
  // A room whose 10 ms levels swing more than 4 dB about it, as a room heavy
  // in low sound just above 80 Hz has them, holds no stretch of 0.3 s near
  // one level on those. Its pauses, held on their 50 ms levels (see
  // ownQuiet), and spoken in no part, are what its noise is learned from.
  const held = !silent && !lines && read.known && read.level > -100 ? heldPauses(map.levels, sp, { absent, silent: silence }) : [];
  return {
    bed,
    underWords,
    held,
    // Whether a model made the digital silence that is the room: a voice
    // that fades into it or dips toward it, as a gate's does not.
    modelRoom: Boolean(kept && (kept.room === "ends" || kept.model)),
    file,
    name,
    info,
    original,
    // Where the voice speaks for a hum under its words (see under).
    humUnder: under,
    scan: s,
    map,
    speech: sp,
    spoken,
    oneRoom,
    brief,
    runs,
    hum: h,
    sibilance: silent ? null : sibilance(s.high, sp),
    noise,
    // Where a hum was found, the level of the room with it, before its
    // notches gave the room under it (see floorWith): what a stretch that
    // holds that room and its hum sits at, as the ends a clean cuts do (see
    // voice-clean's end cuts). Over all of the take it is the level of the
    // stretches the room was read in; for a hum that comes on part way, the
    // middle by length of the take's own quiet stretches inside its part
    // (`from`, `to`), as the stretches the room was read in lie outside it.
    // It reads nothing.
    ...(read.known && h.found && Number.isFinite(read.level) && read.level > -100 ? (() => {
      if (!h.part) return { roomHeard: { level: read.level } };
      const inside = ownQuiet(map.levels, sp.voice - PAUSE_UNDER_VOICE, { absent, silent: silence }).filter((r) => r.from >= h.part.from - 0.01 && r.to <= h.part.to + 0.01).sort((x, y) => x.level - y.level);
      const total = inside.reduce((t, r) => t + r.to - r.from, 0);
      if (total < 0.5) return {};
      let held = 0;
      const mid = inside.find((r) => (held += r.to - r.from) >= total / 2);
      return { roomHeard: { level: mid.level, from: h.part.from, to: h.part.to } };
    })() : {}),
    roomKnown,
    silent,
    ...(faint ? { faint: true } : {}),
    duration: s.duration,
    timeline,
    absent,
    silence,
    // Where the room was read: between the words or at the edges of a
    // take, in a fit's lines, or where digital silence was kept as the
    // room, between the words or at both ends (see silenceIn).
    roomWhere: read.known ? read.where : null,
    ...(edgeFloor ? { edgeFloor: true } : {}),
    // What a track a clean read the room at the edges of keeps there, read
    // and not taken for that room (see takeRoom), for check to say why.
    ...(!read.known && Array.isArray(read.edgeTried) ? { edgeTried: read.edgeTried } : {}),
    // Digital silence is all it has for pauses, and that tells nothing.
    onlySilence: Boolean(!silent && !read.known && kept && kept.only),
    // A fit's track: whether its lines hold the room, and whether a hum
    // fills them, and the fit's own reading of the take, for check to give
    // when they hold none.
    ...(lines ? { lines: { known: lines.known, hummed }, fit } : {}),
  };
}

// Whether a room read between the words (`read`, see takeRoom) has its
// level, `noise`, from the hum search's floor over the pauses (`h`) EDGE_FLOOR
// dB or more under the stretches it was read in, at a stretch before the
// first word or after the last that sits within 3 dB of that floor (`runs`,
// the others of a steady edge): the reports then say it was read at the
// edges (see analyse's `edgeFloor`). It reads nothing.
function levelFromEdge(read, h, noise, runs, levels, { digitalRoom = false } = {}) {
  return Boolean(read.known && read.where === "between" && !digitalRoom && Number.isFinite(read.level) && h.fromPauses && !h.spans && noise <= read.level - EDGE_FLOOR && runs.some((r) => !r.between && levelIn(levels, [r]) <= noise + 3));
}

// Whether a room at `level` (dBFS) under a voice at `voice` calls for noise
// reduction (see settings): one 50 dB or less under the voice, 45 where the
// compression is left out, since it and the loudness gain lift what is
// under the words by a few dB against them, and over -78 dBFS.
const calledFor = (voice, level, { compress = true } = {}) => voice - level < 45 + (compress ? 5 : 0) && level > -78;

// What the reports of a run say of a room read at a take's edges (see
// takeRoom), in the quiet stretch before its first word or after its last,
// or with its level taken from such a stretch (`edgeFloor`, see analyse),
// for a take as clean or a fit read and cleaned it (`a`, `st`; `clean`
// false where a fit cleaned nothing), or null for any other: { reduced, a
// noise reduction learned its noise in a stretch before the first word or
// after the last }. Where the room was read, and one way out, is all they
// say of it: a reason why it was read there, that the take had none between
// its words, was false where the room reading's words end before the words
// check counts, as over a drone 11 dB under a real voice, whose room was
// read in eighteen stretches among those words, and where the clean's own
// reading of its pauses gave a pause of a second the take as check read it
// did not show. It reads nothing: the level of the pauses between the
// words held against that stretch, which an edit's mutes, the frames of a
// word at a pause's edge, a hum's notches and line files each bent, is no
// longer read.
//
// Said only where every stretch the room was read in, or for a level taken
// from a stretch at the edges every such stretch at that level, lies before
// the first or after the last of the speech the report counts (`spans`,
// else analyse's `spoken`), EDGE_SLACK seconds into it at the most: the
// room reading's own words, read against the take's quietest moments, can
// end long before those (over a drone 11 dB under a real voice they ended
// at 1.25 s of 18.29, the room read in 18 stretches among the 19 stretches
// of speech check gave beside it), and the reports then said the room was
// read before the first word or after the last, and gave the trim of that
// stretch as the way out, of a take that spoke there. Elsewhere they give
// the level alone, as a0b6d21's check did, saying no place.
function edgeRead(a, st, { clean = true, spans: counted = null } = {}) {
  if (!a || !a.roomKnown || a.bed || a.lines || !(a.roomWhere === "edges" || a.edgeFloor) || !(a.noise > -100)) return null;
  const spans = counted || (a.spoken && a.spoken.spans.length ? a.spoken : a.speech).spans;
  if (!spans.length) return null;
  const first = spans[0].from;
  const last = spans[spans.length - 1].to;
  const runs = a.runs || [];
  const read = a.roomWhere === "edges" ? runs.filter((r) => r.between) : runs.filter((r) => !r.between && levelIn(a.map.levels, [r]) <= a.noise + 3);
  if (!read.length || !read.every((r) => r.to <= first + EDGE_SLACK || r.from >= last - EDGE_SLACK)) return null;
  const sample = clean && st && st.denoise ? st.denoise.sample : null;
  const reduced = Boolean(sample) && spans.length > 0 && (sample.to <= spans[0].from + 0.01 || sample.from >= spans[spans.length - 1].to - 0.01);
  return { reduced };
}

// The stretches of a take's own quiet as recorded (see ownQuiet) that sit
// STEP_UP dB or more over its room, each half a second or more and level,
// the middle of its first third within 2 dB of its last third's, as the
// louder part of a room that changes level leaves them (see scan's
// roomSteps). It reads nothing: the reports below tell by it.
function louderQuiet(a) {
  const sp = a.spoken;
  const levels = a.map.levels;
  const n = levels.length;
  const quiet = ownQuiet(levels, sp.voice - 6, { absent: a.absent, silent: a.silence });
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  const middle = (from, to) => {
    const at = [];
    for (let i = Math.max(0, Math.round(from / STEP)); i < Math.min(n, Math.round(to / STEP)); i++) at.push(smooth(i));
    return at.length ? percentile(at, 0.5) : -Infinity;
  };
  const level = (q) => {
    const third = (q.to - q.from) / 3;
    return Math.abs(middle(q.from, q.from + third) - middle(q.to - third, q.to)) <= 2;
  };
  return quiet.filter((q) => q.level >= sp.room + STEP_UP && q.to - q.from >= 0.5 && level(q));
}

// Whether a take read over a room at two levels (`a.spoken.rooms`, see scan's
// roomSteps) has that room louder between its first word and its last, a
// stretch of its own quiet at the louder level there (see louderQuiet) where
// the room read is raised: a room that changes level part way does, as music
// before the first word or after the last, which can read as such a room
// there, does not. Reports say the room changes level only so.
function raisedBetween(a) {
  const sp = a && a.spoken;
  if (!sp || !sp.rooms || !sp.spans || !sp.spans.length || a.bed || a.underWords || a.lines) return false;
  const first = sp.spans[0].from;
  const last = sp.spans[sp.spans.length - 1].to;
  return louderQuiet(a).some((q) => q.from >= first && q.to <= last && sp.rooms[Math.min(sp.rooms.length - 1, Math.round((q.from + q.to) / 2 / STEP))] >= sp.room + 3);
}

// Where a take read at two levels changes level between its first word and
// its last (see raisedBetween), and a noise reduction learned its room (`st`,
// see settings): { changes, each time the room read goes from one level to
// the other between the first word and the last, { up, at, till }, in
// seconds of the take, `up` where it gets louder, and `till` where the
// reading takes more than half a second to go from one level to the other,
// as over a sentence the room changed under, where it cannot say when, `at`
// and `till` the ends of that stretch; at, the first change's time;
// louder, the stretches between the first word and the last where the room
// read stands 3 dB or more over the quieter room, [[from, to]] in seconds;
// level, the louder part's level as recorded (see changeBetween); learnedIn,
// "quieter" where the stretch the noise was learned from lies where the
// take's own quiet sits at its room, else "louder" }. The room clean and a
// fit give before and after is read in the quiet stretches near the room
// tone, among which the noise is learned, so it is that part's; learned in
// the quieter part, the noise reduction takes the louder one down less
// (q10, a pink room 10 dB louder from the first pause: 22 dB where it was
// learned, about 5 in the louder part on ffmpeg 8). Read from where the room
// first moves 3 dB from where it starts, the time was where music before
// the first word ended, or where the reading's straight line over a
// sentence the room stepped down at the end of was 3 dB down, and a room
// that came on and went off again had its first change alone. It reads
// nothing. Null where none ran, and for a hum that comes on part way,
// which can read as such a room and whose notches take it out.
// What a run's cuts leave of that louder part, in all, under UNHEARD seconds
// is too short to hear, and the reports say the track holds none of it (see
// voice-clean's louderCut and the fit's louderLines); 0.15 to 0.25 s of it,
// left at its own level 23 to 31 dB over the room around it where the
// louder room came on a quarter of a second after a word, inside what clean
// keeps of the pause, is heard.
const UNHEARD = 0.05;
function levelChange(a, st) {
  if (!st || !st.denoise || !a.roomKnown || a.bed || a.underWords || a.lines || (a.hum.found && a.hum.part) || !raisedBetween(a)) return null;
  const sp = a.spoken;
  const r = sp.rooms;
  const room = sp.room;
  const first = Math.max(0, Math.round(sp.spans[0].from / STEP));
  const last = Math.min(r.length - 1, Math.round(sp.spans[sp.spans.length - 1].to / STEP));
  // At the quieter room: the reading holds it there to the hundredth of a
  // dB, and rises or falls from it only toward the other level.
  const low = (i) => r[i] <= room + 0.01;
  const changes = [];
  for (let i = first + 1; i <= last; i++) {
    if (low(i - 1) === low(i)) continue;
    // From the last frame at one level to the first at the other: the
    // reading goes on rising, or falling, all the way between them.
    let from = i - 1;
    let to = i;
    if (low(i - 1)) while (to + 1 < r.length && r[to + 1] > r[to] + 1e-4) to++;
    else while (from > 0 && r[from - 1] > r[from] + 1e-4) from--;
    const up = low(i - 1);
    changes.push((to - from) * STEP > 0.5 ? { up, at: from * STEP, till: to * STEP } : { up, at: i * STEP });
  }
  if (!changes.length) return null;
  const louder = [];
  for (let i = first; i <= last; i++) {
    if (r[i] < room + 3) continue;
    const prev = louder[louder.length - 1];
    if (prev && prev[1] >= i * STEP - STEP / 2) prev[1] = (i + 1) * STEP;
    else louder.push([i * STEP, (i + 1) * STEP]);
  }
  const s = st.denoise.sample;
  const mid = s ? Math.min(r.length - 1, Math.max(0, Math.round((s.from + s.to) / 2 / STEP))) : null;
  const between = changeBetween(a);
  return { at: changes[0].at, changes, louder, level: between ? between.level : null, learnedIn: mid === null || r[mid] < room + 3 ? "quieter" : "louder" };
}

// Whether a room read at two levels (`rooms`, see scan's roomSteps) in any
// of `maps` is louder than its room before the first word of a reading
// (`sp`, its words every 10 ms in `on`) or after its last: { head, tail }.
function louderEnds(sp, maps) {
  const read = maps.filter((r) => r && r.rooms);
  if (!read.length || !sp.spans.length) return { head: false, tail: false };
  const first = Math.round(sp.spans[0].from / STEP);
  const last = Math.round(sp.spans[sp.spans.length - 1].to / STEP);
  const louder = (from, to) => read.some((r) => {
    for (let i = Math.max(0, from); i < Math.min(r.rooms.length, to); i++) if (r.rooms[i] >= r.room + 1) return true;
    return false;
  });
  return { head: louder(0, first), tail: louder(last, Infinity) };
}

// A reading (`sp`) with its frames before its first word, or after its last,
// where `ends` says (see louderEnds), taken from `one`, a reading of the same
// sound with one room: a room read at two levels is read so between the
// first word and the last alone. Before the first word and after the last it
// took music 13 to 20 dB under the voice, an intro or an outro, for the
// louder part of a room, and clean cut it whole as silence; at the reading
// with one room an intro is sound, and the room between it and the first
// word a pause like any other, which clean cuts to --max-pause and check
// reads, as the kit read them before that room was read at two levels.
function oneRoomAtEnds(sp, one, ends) {
  if (!one || !sp.spans.length || !(ends.head || ends.tail)) return sp;
  const on = Uint8Array.from(sp.on);
  const first = Math.round(sp.spans[0].from / STEP);
  const last = Math.round(sp.spans[sp.spans.length - 1].to / STEP);
  const at = (i) => (i < one.on.length && one.on[i] ? 1 : 0);
  if (ends.head) for (let i = 0; i < Math.min(first, on.length); i++) on[i] = at(i);
  if (ends.tail) for (let i = Math.max(0, last); i < on.length; i++) on[i] = at(i);
  return { ...sp, ...spansOf(on) };
}

// The louder part of a room a take read at two levels, between its first
// word and its last, where it is louder there (see raisedBetween), as its
// own quiet stretches there read (see louderQuiet): their level (`level`,
// dB), the middle of their levels by their length, as the room tone is the
// middle of its quiet stretches' levels, and whether it sits within
// PAUSE_UNDER_VOICE dB of the voice, or two more (`near`, see scan's
// louderNear), where that part's pauses read as speech. Music before the
// first word or after the last, which can read as such a room there, is
// left out of both. Soft words held within 6 dB for half a second can pass
// for such a stretch, so neither the room read at two levels, which they can
// raise, nor the loudest stretch gives the level: once cleaned, the first
// and last syllables of a real voice's first sentence, 8 dB under it, held
// that room raised to them over all of that sentence, and either gave the
// louder part 7 dB under the voice, where its pauses sat 17 dB under it.
// Where that part's pauses are each under half a second, as after clean
// --max-pause 0.5, held syllables can still give the level: `pauses` is
// then the middle of the levels of the frames the reading takes for no
// speech in that part, where they add up to a quarter of a second and sit
// 6 dB or more under that level, so a report can say the room there sits
// lower (real6-acoff cleaned with --max-pause 0.5: its louder part read at
// -22 dBFS, 7 dB under the voice, from two held syllables, and its pauses
// at about -31). Where that part sits near the voice its pauses read as
// speech, and none is given. It reads nothing.
// Null where the room is not louder there.
function changeBetween(a) {
  if (!raisedBetween(a)) return null;
  const sp = a.spoken;
  const first = sp.spans[0].from;
  const last = sp.spans[sp.spans.length - 1].to;
  const at = (t) => sp.rooms[Math.min(sp.rooms.length - 1, Math.max(0, Math.round(t / STEP)))];
  const louder = louderQuiet(a).filter((q) => q.from >= first && q.to <= last && at((q.from + q.to) / 2) >= sp.room + 3).sort((x, y) => x.level - y.level);
  const total = louder.reduce((t, q) => t + q.to - q.from, 0);
  let level = louder.length ? louder[louder.length - 1].level : -Infinity;
  for (let k = 0, held = 0; k < louder.length; k++) {
    held += louder[k].to - louder[k].from;
    if (held >= total / 2) {
      level = louder[k].level;
      break;
    }
  }
  const quiet = [];
  if (sp.on) {
    const levels = a.map.levels;
    for (let i = Math.max(0, Math.round(first / STEP)); i < Math.min(sp.on.length, levels.length, sp.rooms.length, Math.round(last / STEP)); i++) {
      if (!sp.on[i] && sp.rooms[i] >= sp.room + 3 && levels[i] > -90 && !(a.absent && a.absent[i]) && !(a.silence && a.silence[i])) quiet.push(levels[i]);
    }
  }
  const pauses = quiet.length >= Math.round(0.25 / STEP) ? percentile(quiet, 0.5) : null;
  return { level, near: louderNear({ rooms: [level], voice: sp.voice }), ...(pauses !== null && pauses <= level - 6 ? { pauses } : {}) };
}

// A hum that comes on part way (a fridge, a charger plugged in) sits in
// the pauses after it well over the take's room tone, where the quiet
// stretches the hum is looked for in are not, and it may be taken for
// speech there. So the take's quiet is read by its own level (see
// ownQuiet), wherever it lies, in takes of any length: the stretches 6 dB
// or more over the room tone and 12 dB or more under the voice, in groups
// within 4 dB of one another, the loudest first and six groups at most, of
// 0.6 s or more, none with music or another sound under the voice in it
// (see soundUnder). The hum found first is the take's, with `part` ({ from,
// to } in seconds) where the first and the last of the take's own quiet
// stretches are that hold it, when that is not all of them: its notches
// take nothing where it is not.
async function humOverRoom(file, map, levels, sp, { absent = null, silent = null, timeline = false, duration }) {
  const quiet = ownQuiet(levels, sp.voice - PAUSE_UNDER_VOICE, { absent, silent });
  const over = quiet.filter((r) => r.level >= sp.room + 6).sort((x, y) => y.level - x.level);
  const groups = [];
  for (const r of over) {
    const g = groups.find((x) => x[0].level - r.level <= 4);
    if (g) g.push(r);
    else groups.push([r]);
  }
  for (const g of groups.slice(0, 6)) {
    if (g.reduce((s, r) => s + r.to - r.from, 0) < 0.6) continue;
    const from = g.reduce((m, r) => Math.min(m, r.from), Infinity);
    const to = g.reduce((m, r) => Math.max(m, r.to), -Infinity);
    if (soundUnder(levels, quiet.filter((r) => r.from >= from && r.to <= to), g[0].level, duration)) continue;
    // These are held at one level already, so less is left off their ends.
    const h = await hum(file, map, g, duration, { timeline, pausesOnly: true, margin: 0.02 });
    if (h.found && h.fromPauses) {
      // Where it is heard: the first and the last of all of the take's own
      // quiet stretches that hold its strongest line, as a breath of the
      // group's level does not; none where the first and the last of them
      // hold it, as a hum through all of the take does.
      const line = h.harmonics.reduce((m, x) => (x.rise > m.rise ? x : m), h.harmonics[0]);
      const at = await whereHeard(file, quiet, line.hz, g.slice(0, 3), { map, timeline });
      return { base: h.base, hz: h.hz, harmonics: h.harmonics, level: h.level, seconds: h.seconds, ...(at.whole ? {} : { part: { from: r2(at.from), to: r2(at.to) } }) };
    }
  }
  return null;
}

// Whether a hum heard under the speech alone (`h`, see hum) is a voice's own
// lines, held at one pitch near a multiple of 50 or 60 Hz: within 16 dB of
// the voice (`voice`, dB), its strongest line swinging 3 dB or more from one
// part of the speech to the next, as a voice's does with its syllables. A
// mains hum that loud holds its lines within a dB or two, in a take with no
// pause to hear it in as under a gate's words.
const HELD_SWING = 3;
const heldPitch = (h, voice) => h.level > voice - 16 && h.swing >= HELD_SWING;

// A take's pauses that hold at its room tone on their 50 ms levels (see
// ownQuiet): 0.3 s or more, within 6 dB of themselves, within 4 dB of the
// room tone, none of it speech. Those between the words have `between`.
function heldPauses(levels, sp, marks) {
  const first = sp.spans.length ? sp.spans[0].from : Infinity;
  const last = sp.spans.length ? sp.spans[sp.spans.length - 1].to : -Infinity;
  const spoken = (r) => {
    for (let i = Math.round(r.from * 100); i < Math.min(sp.on.length, Math.round(r.to * 100)); i++) if (sp.on[i]) return true;
    return false;
  };
  return ownQuiet(levels, sp.room + 6, marks)
    .filter((r) => r.to - r.from >= 0.3 && Math.abs(r.level - sp.room) <= 4 && !spoken(r))
    .map((r) => ({ from: r.from, to: r.to, ...(r.from >= first - 0.015 && r.to <= last + 0.015 ? { between: true } : {}) }));
}

// How far under a take's quietest 5 % the room read in its quiet stretches
// has to be for that 5 % to be another sound under the words, dB, and where
// it is, a sound that holds there: two stretches of 0.25 s or more within
// 6 dB of that level that keep within 6 dB of themselves (see ownQuiet), as
// the soft passages of music under the words do. A dense take's quietest 5
// % is its soft syllables, which come and go and hold no such stretch.
const FAR_UNDER = 20;
const holdsAt = (levels, level, marks) => ownQuiet(levels, level + 8, marks).filter((r) => Math.abs(r.level - level) <= 6).length >= 2;

// A sound under the words of a take (`sp`, see speech) whose room was read
// in its quiet stretches (`read`, see takeRoom): its quietest 5 %, 20 dB or
// more over that room, where it holds (see holdsAt) and sits 12 dB or more
// under the voice, as music under a voice does. Within 12 dB of the voice
// it is the voice's own soft syllables, as a dense take's, whose clean may
// leave two of them holding near one level. Returns { level } or null.
const underWordsAt = (levels, sp, read, marks) => (read.known && read.level > -100 && sp.room - read.level >= FAR_UNDER && sp.voice - sp.room >= PAUSE_UNDER_VOICE && holdsAt(levels, sp.room, marks) ? { level: r1(sp.room) } : null);

const r1 = (x) => Math.round(x * 10) / 10;
// How many seconds of `spans` ([{ from, to }]) the hum search reads under
// the speech: those 0.2 s long or more (see hum and humInBlocks).
const spokenIn = (spans) => spans.reduce((t, p) => t + (p.to - p.from >= 0.2 ? p.to - p.from : 0), 0);
const r2 = (x) => Math.round(x * 100) / 100;

// Whether the quiet stretches between the words are a sound under the voice
// rather than a room: a room's sit at its own level, the room tone, while
// music has quieter moments between its notes and phrases than in its soft
// passages, where the room tone is then measured. So when one stretch sits
// at the room tone, within 3 dB, and two others more than 6 dB under it,
// they are taken for such a sound: { below } (dB, how far the quietest is
// under the room tone), else null. One alone may be a pause a recorder
// gated. The stretches at the very start and end of the take are left
// out, and each stretch is measured over its frames above -90 dBFS alone:
// digital silence, or near it, as an editor or a gate leaves it, or as a
// fit lays it between two lines, is no quieter room. A stretch with under
// 0.2 s of such frames is left out. Steady music, its soft passages all at
// one level, reads as a room. So does a sound that fills most of a take
// and leaves one part of it quieter: a hum that comes on or goes off there,
// or a room that changes level. More of its stretches sit at the room tone
// than under it, and those under it lie together in the take, with none at
// the room tone between them, where music's rests come among its passages.
function soundUnder(levels, runs, room, duration) {
  const at = [];
  for (const r of [...runs].sort((x, y) => x.from - y.from)) {
    if (r.from < 0.05 || r.to > duration - 0.05) continue;
    let e = 0;
    let n = 0;
    for (let i = Math.round((r.from * RATE) / HOP); i < Math.min(levels.length, Math.round((r.to * RATE) / HOP)); i++) {
      if (!(levels[i] > -90)) continue;
      e += 10 ** (levels[i] / 10);
      n++;
    }
    if (n * HOP >= 0.2 * RATE) at.push(10 * Math.log10(e / n + 1e-30));
  }
  const atRoom = at.filter((l) => Math.abs(l - room) <= 3).length;
  const under = at.filter((l) => l < room - 6).length;
  if (!atRoom || under < 2) return null;
  if (atRoom > under) {
    const first = at.findIndex((l) => l < room - 6);
    const last = at.length - 1 - [...at].reverse().findIndex((l) => l < room - 6);
    if (!at.slice(first, last + 1).some((l) => Math.abs(l - room) <= 3)) return null;
  }
  return { below: Math.round((room - at.reduce((m, l) => Math.min(m, l), Infinity)) * 10) / 10 };
}

// How far a voice that does not stand out from the steady sound under it
// still rises over the middle of the track's 50 ms levels, from the middle
// to their 95th percentile, dB, at the least (see analyse's `faint`).
const FAINT = 3;
function risesOver(levels, absent = null) {
  const n = levels.length;
  const at = [];
  for (let i = 0; i < n; i++) {
    if (absent && absent[i]) continue;
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    at.push(10 * Math.log10(p / c + 1e-30));
  }
  return at.length >= 20 ? percentile(at, 0.95) - percentile(at, 0.5) : 0;
}

// What lets a take with no pause long enough be cleaned of its room: the
// room's own sound before the first word, as a recorder running a second
// early takes it, with any near silence trimmed off, said as the general way
// out and no claim about the take: near silence a little past the bound
// before a take with no pause keeps the second of the room after it from
// being read (see scan's nearEdges), where this asked for that second of a
// take that had it. Digital silence put there is no room (see silenceIn).
const ROOM_FIRST = "A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word,";
const NO_EDIT = "silence an editor puts there is no room and does not help";
// A take whose pauses are there, but too uneven to sit near one level long
// enough to learn from.
const UNEVEN = "The room is not quiet, but the take's pauses are too uneven to learn its sound from, as under a strong low rumble, so no noise was taken out.";
// The same for a take with no pause at all, worded for a recording and a
// line of text to speech alike, which nothing in such a take tells apart,
// and in words that hold whatever lies before the first word and after the
// last (see report's NOT_READ).
const NO_PAUSE = `No pause between the words is long enough to hear the room in or learn its sound from, and the stretches before the first word and after the last were not read as its room, so no noise reduction ran. ${ROOM_FIRST} can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out.`;
// The same where a pause of 0.25 s or more lies between the words and the
// room was read in none of them, as under music: no more than that the room
// tone is not measured, as check's room row and VOICE.md say beside such a
// pause (v9 round, D18; see report's pausedFor). A fit gives it by the
// pauses check reads in the take or line file, as its VOICE.md does, and a
// clean by its own longest pause row (see voice-clean).
const NO_ROOM_READ = `The room tone is not measured, so no noise reduction ran. ${ROOM_FIRST} can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out.`;

// The same for a take in which no voice stands out from the steady sound
// under it (see analyse's `faint`).
const FAINT_NOTE = "No voice in the take rises 10 dB over the steady sound under it, so the room cannot be told from the words and no noise reduction ran. A quieter room, or a speech model made for it, gives words that stand out.";

// The same for a take whose only pauses are digital silence, in words that
// name nothing as what made it, an edit, text to speech, a noise gate or a
// fit, which the take does not show, where it said "as an edit leaves it or
// text to speech does" of a gate's take and of a fit's track (D22 of the
// v10 decisions); the way out is said as conditions that hold whatever
// made it.
const ONLY_SILENCE = `The take's only pauses are digital silence, so the room is not known and no noise reduction ran. ${ROOM_FIRST} can be cleaned of it, and a line of text to speech has no room to take out.`;
// The same for a take, or a line file, that a voiceoverfit fit's mark, or
// the cues.json or clean.json beside it, says holds an earlier fit's lines
// (see voice-check's fromFit): that, which a report or mark the kit wrote
// states, and no advice for a recording (D22 of the v10 decisions), where
// a fit's note on such a line file, the only word of it in the summary,
// said an edit or text to speech made its silence. `sure` where that report
// still vouches for it or the mark says so, else it can be another
// recording saved in its place; `subject` is how the note names it. The
// mark or report first, then what the reading read, so the note gives the
// reason the run has, its only pauses digital silence, where it gave
// holding a fit's lines as the reason, of a fit on one cue whose only
// pause was a mute inside its one line, beside a VOICE.md that gave the
// reading's (v11 round, items 10 and 12 of the v10 second rechecks).
const fitLinesNote = (subject, sure = true) => `${subject} ${sure ? "holds" : "can hold"} an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran.`;

// The note on a take no hum search listened in, its hum step not left out
// (`a.hum.seconds` none and no hum found, see hum): that none was looked
// for, as a fit says it of line files, where a clean's and a fit's reports
// said nothing of a hum, as where a search ran and heard none, beside
// check's hum row of not measured (v11 round, item 19 of the v10 second
// rechecks). Why, only where it holds of the take as check reads it: no
// pause of STRETCH seconds or more between its words, and under 4 s of
// speech in the sound it holds (v9 round, as the fit's note on line files
// has it).
function humUnlooked(a) {
  const sound = Math.max(0, a.duration - (a.absent ? a.absent.reduce((t, v) => t + (v ? 1 : 0), 0) : 0) * STEP);
  const spoken = a.spoken ? Math.max(a.spoken.spans.reduce((t, x) => t + x.to - x.from, 0), a.spoken.share * sound) : 0;
  const why = !(a.spoken && pausedFor(a.spoken.pauses)) && spoken < 4;
  return why ? "No hum was looked for in the take: it has no pause long enough to look for one in, and under 4 s of speech is too little to tell one from the voice's own lines." : "No hum was looked for in the take.";
}
// Whether that note is the take's: a voice, no hum found and no search run,
// the hum step not left out, and no fit's reading standing for the hum, as
// it does where the fit whose track this is read one (`a.fit.hum`), where
// a clean of a fit's track that read none said nothing of a hum no search
// listened for, beside check's not measured (v11 round, item 5 of its
// first rechecks: the guard was that the track was a fit's at all).
const humUnheard = (a, skip = []) => !a.silent && !(a.fit && a.fit.hum) && !a.hum.found && !a.hum.seconds && !skip.includes("hum");

// The same for a fit's track whose lines hold no steady pause: what this
// clean read in the track and no more, no pause inside a line long enough
// to learn the room's sound from where none of 0.25 s or more lies inside
// a line, as check of the track reads its pauses and its longest pause row
// its lines (see inLinePause), and elsewhere that the room's sound was not
// learned, and that no noise reduction ran (D21 of the v10 decisions). It
// gives no reason it cannot read in the track: never what the fit kept,
// cut or cleaned of the take, nor that the take has pauses, where it said
// "the fit kept too little of the take's pauses. The take itself, cleaned
// before the fit, has them" of a fit that laid the take whole on one cue,
// every pause of it kept and its noise taken down in them, and of the
// take, or line files, as the fit read them: digital silence, a room not
// measured. The one fact from the fit it keeps is the one its cues.json
// states, that the fit cleaned nothing (--no-clean, `cleaned` false), with
// its way out, the fit run again without the flag, as check's fix gives it
// (D19 of the v9 decisions), where the take's room was a level the fit
// read; a mark carries no such word of the take. Where the fit's take or
// line files held an earlier voiceoverfit fit's lines (its cues.json's
// `before.fitSilence`), VOICE.md says whose that silence is once above
// this note, and the note says no more.
function noPauseInLines(a) {
  const f = a.fit || {};
  const said = inLinePause(a) ? "The room's sound was not learned here, so no noise reduction ran." : "No pause inside a line here is long enough to learn the room's sound from, so no noise reduction ran.";
  // The take's room a level by the fit's reading as recorded, where its
  // cues.json keeps that (D25 of the v11 decisions), else by its figure.
  const noClean = f.by === "cues.json" && !f.files && f.cleaned === false && !["laid", "named"].includes(f.fitSilence) && (Number.isFinite(f.recorded) ? f.recorded > -100 : Number.isFinite(f.taken) && f.taken > -100);
  return noClean ? `${said} The fit cleaned nothing (--no-clean): run the fit again without that flag.` : said;
}

// Whether a pause of 0.25 s or more lies inside a line of a fit's track, as
// the reading of its speech gives its pauses and the fit's cues.json or its
// mark its lines (see report's pausedInLines): what this run and check of
// the track read alike.
const inLinePause = (a) => Boolean(a.lines) && Boolean(a.spoken) && pausedInLines(a.spoken.pauses, a.fit && a.fit.lines);

// What to do to this take, and why, in words for the report. `fit` when
// the take is a fit's, whose lines are cut out of it. `given` brings a time
// of this reading to the one the words give: the take's, where stretches of
// it were cut out before it was read.
function settings(a, { skip = [], fit = false, lineFile = false, given = (t) => t } = {}) {
  const off = new Set(skip);
  const sp = a.speech;
  const st = { pan: a.map.pan, layout: layoutOf(a.info), pre: 0, highpass: false, notches: [], denoise: null, deess: null, compress: null, done: [], skipped: [], notes: [], given };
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
      // On each line it was heard on, and for a hum heard under the speech
      // on its first three as well: the voice hides all but its strongest
      // lines there, and a notch where no line is takes next to nothing.
      const ks = [...new Set([...a.hum.harmonics.map((h) => h.k), ...(a.hum.words ? [1, 2, 3] : [])])].sort((x, y) => x - y);
      st.notches = ks.map((k) => Math.round(k * a.hum.hz * 100) / 100);
      // In whole hertz in the words; the notches sit on the hum's own lines.
      // One notch on the hum's own frequency needs no more said of it.
      const hz = (x) => Math.round(x);
      const heard = a.hum.harmonics.map((h) => hz(h.k * a.hum.hz));
      const only = st.notches.length > heard.length ? `, of which under the speech only ${heard.length === 1 ? `the one at ${heard[0]} Hz` : `those at ${heard.slice(0, -1).join(", ")} and ${heard[heard.length - 1]} Hz`} stood out` : "";
      const lines = st.notches.length === 1 ? (hz(st.notches[0]) === a.hum.base ? "" : ` (one line, at ${hz(st.notches[0])} Hz)`) : ` (${st.notches.length} lines from ${hz(st.notches[0])} to ${hz(st.notches[st.notches.length - 1])} Hz${only})`;
      // One heard in a part of the take alone (see humOverRoom, humInBlocks) says where.
      const part = a.hum.part ? `, heard ${a.hum.part.words ? "under the speech" : "in the pauses"} from ${given(a.hum.part.from).toFixed(2)} s to ${given(a.hum.part.to, { end: true }).toFixed(2)} s` : "";
      st.done.push(`Notched out the ${a.hum.base} Hz hum${lines}${part}.`);
    }
  }
  const snr = sp.voice - a.noise;
  // The compression evens the words and the loudness gain then lifts what
  // is under them, the room included, by a few dB against the voice: the
  // noise is taken down when the room would end up under 45 dB from it.
  const noisy = calledFor(sp.voice, a.noise, { compress: !off.has("compress") });
  // Music or another sound under the voice is no room to learn: noise
  // reduction learned from one of its soft moments takes it down wherever
  // it is that soft, and leaves it where it is loud. A hum is looked for
  // there all the same (see analyse).
  if (a.bed) {
    const fitHum = a.fit && a.fit.hum;
    const humUnder = !a.hum.found ? (fitHum && fitHum.notched ? " The fit notched out the hum it found under that sound." : fitHum ? " The fit found a hum under that sound and left it in on request; it is not heard here, so none was notched out." : " Whether a hum is under that sound cannot be told, so none was notched out.") : st.notches.length ? " A hum was found under it all the same and notched out: a hum's lines hold to one frequency, as notes seldom do." : " A hum was found under it all the same, its lines holding to one frequency as notes seldom do, and --skip hum left it in.";
    if (a.bed.byFit) st.notes.push(`The fit found music or another sound under the voice in the take, so no noise was taken out, which would take that sound down wherever it is soft.${humUnder}`);
    else {
      const noise = noisy && !off.has("denoise") ? " So no noise was taken out: noise reduction learned from one of those moments would take that sound down wherever it is soft." : "";
      st.notes.push(`The quiet moments between the words are not at one level, as a room's are: the quietest of them is ${Math.round(a.bed.below)} dB under the room tone, as music or another sound under the voice has them.${noise}${humUnder}`);
    }
  }
  if (noisy && !a.bed) {
    const nr = Math.round(Math.max(6, Math.min(24, 52 - snr)));
    // The noise is learned from a quiet stretch, 0.2 to 2 s of it: the
    // first one of 0.6 s or more, else the longest of 0.3 s or more, of
    // those between the words when one is long enough, where the room is
    // read (see takeRoom), else of those before the first word or after
    // the last. Without one, what the room sounds like is not known, and
    // nothing is taken out: a denoiser that guesses learns the voice as
    // noise. --skip denoise is named as left out only for a take that
    // would have had it, as hum and deess are.
    // A line file, which its user cut around its line, and a take whose
    // room was read at its edges, with no pause between its words, learn it
    // in the stretch before the first word, 0.3 s of it or more, where the
    // recording started on the room alone: a quiet stretch further on can be
    // a reader's softer words within about 4 dB of the room, as at a line's
    // end, which learned as noise are taken down 12 to 17 dB with it.
    const pick = (runs) => [...runs].sort((x, y) => x.from - y.from).find((r) => r.to - r.from >= 0.6) || runs.find((r) => r.to - r.from >= 0.3);
    const held = a.held || [];
    const lead = (lineFile || a.roomWhere === "edges") && sp.spans && sp.spans.length ? a.runs.filter((r) => r.to <= sp.spans[0].from + 0.015 && r.to - r.from >= 0.3).sort((x, y) => y.to - y.from - (x.to - x.from))[0] : null;
    const run = lead || pick(a.runs.filter((r) => r.between)) || pick(a.runs) || pick(held.filter((r) => r.between)) || pick(held);
    if (off.has("denoise")) {
      if (run) st.skipped.push("denoise");
      // A loud room is said whether the noise reduction runs or not: with it
      // left out, the room stays under the words as it was.
      if (run && snr < 30) st.notes.push(`The room is loud, ${Math.floor(snr)} dB under the voice, and stays under the words: --skip denoise left the noise reduction out.`);
    } else if (run) {
      const sample = { from: run.from + 0.05, to: Math.min(run.to - 0.05, run.from + 2.05) };
      // ffmpeg's denoiser takes out most when told the floor sits 10 dB
      // over the noise it learned; higher, it starts on the softest sounds.
      st.denoise = { nr, sample, floor: Math.max(-80, Math.min(-20, Math.round(a.noise + st.pre + 10))), step: st.done.length };
      // How far it took the room down is known once it ran (see denoised).
      st.done.push(`Took the room noise down, learned from the quiet stretch at ${given(sample.from).toFixed(2)} s.`);
      // A room as loud as check fails may be music under the voice that
      // shows too few rests here to be told apart (see soundUnder).
      // Words said softer than such a room go down with it, as a reader can
      // let a line's end fall: said where it comes down (see denoised).
      if (snr < 30) {
        st.loud = { at: st.notes.length, dB: Math.floor(snr) };
        st.notes.push(`The room is loud, ${st.loud.dB} dB under the voice. If that is music or another sound under the voice and not a room, the noise reduction took it down with the room wherever it is soft: a take too short or with too few pauses to show the music's rests reads as a room. Run it again with --skip denoise to keep that sound. Words said softer than that room, as a reader can let ${fit ? "a line's" : "a sentence's"} end fall, went down with it too: listen at ${fit ? "the lines' ends" : "the ends of its sentences"} in wave.png.`);
      }
    } else if (a.roomKnown) {
      // Not quiet as check reads it: 45 dB or more under the voice passes
      // there, though the noise reduction runs up to 50 dB, since the
      // compression lifts the room. Pauses that are there but too uneven to
      // sit near one level for 0.3 s say so, as a recording's first second
      // of room would not help them. The silence a fit laid between its
      // lines is no pause of the take's, and its lines' steady pauses are
      // what it is held to.
      const uneven = !a.lines && sp.pauses.some((p) => p.to - p.from >= 0.3);
      if (uneven) st.uneven = true;
      if (snr < 45) st.notes.push(a.lines ? noPauseInLines(a) : uneven ? UNEVEN : `The room is not quiet, but no pause in the take is long enough to learn its sound from, so no noise was taken out. ${ROOM_FIRST} can be cleaned of it; ${NO_EDIT}.`);
      // One with no pause at all, which a second of the room before its
      // first word would let a noise reduction learn (see cleanSummary).
      if (snr < 45 && !a.lines && !uneven) st.noPause = true;
    }
    // With no quiet stretch at all, the quietest moments are soft words,
    // and how loud the room is is not known. A fit's track whose lines hold
    // no steady pause had its take's pauses taken out by the fit.
    else if (a.onlySilence) st.notes.push(ONLY_SILENCE);
    else if (a.lines) st.notes.push(noPauseInLines(a));
    else if (a.faint) st.notes.push(FAINT_NOTE);
    else {
      st.notes.push(fit && a.spoken && pausedFor(a.spoken.pauses) ? NO_ROOM_READ : NO_PAUSE);
      st.noPause = true;
    }
  }
  if (a.underWords) {
    const voice = Math.round(sp.voice - a.underWords.level);
    // A fit cuts each line out of the take, and that sound with it.
    const cut = fit ? ", under the words alone: the fit cuts it at the edges of each line and leaves silence between the lines, so fit the voice alone where you have it, and give the music with --music" : "";
    st.notes.push(`A sound sits under the words at about ${Math.round(a.underWords.level)} dBFS, ${voice} dB under the voice, while the quiet between them reads ${Math.round(a.noise)} dBFS. If that is music or another sound under the voice and not a room, ${st.denoise ? `the noise reduction learned from that quiet takes it down with the room wherever it is soft: run ${fit ? "the fit" : "it"} again with --skip denoise to keep that sound` : "no noise reduction ran, so it stays"}${cut}.`);
  }
  // Notes of a bed tuned to whole multiples of 50 or 60 Hz read as a hum,
  // and so do a fan's or a motor's own lines within 1 % of them: where what
  // was notched has no line on the mains frequency itself, or sits under a
  // room as loud as music under a voice is, or under music.
  if (st.notches.length && (!a.hum.harmonics.some((h) => h.k === 1) || (a.roomKnown && snr < 30) || a.bed)) st.notes.push(`Notes of music, or a machine's own lines, on whole multiples of ${a.hum.base} Hz read as a hum and are notched out with it: if what was notched is not a hum, run ${fit ? "the fit" : "it"} again with --skip hum to keep it.`);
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

// The filter chain after the voice is one channel at 48 kHz, up to the
// denoiser (`until`), or whole. The hum is notched out before the noise's
// profile is taken, so the denoiser is told of the room alone. Its profile
// is given as custom band noise (see noiseProfile): the floor, and how far
// over or under it each of its 15 bands sits.
function chain(st, { until = null, delay = false } = {}) {
  const parts = [`volume=${st.pre}dB`];
  if (st.highpass) parts.push("highpass=f=80");
  for (const hz of st.notches) parts.push(`bandreject=f=${hz}:width_type=q:w=20`);
  if (until === "denoise") return parts.join(",");
  if (st.denoise) parts.push(...denoiser(st, st.denoise.passes || 1, { delay }));
  // Compression lowers the vowels more than the esses, so the esses are
  // softened after it.
  if (st.compress) parts.push(`acompressor=threshold=${(10 ** (st.compress.threshold / 20)).toFixed(5)}:ratio=${st.compress.ratio}:attack=10:release=150`);
  if (st.deess) parts.push(`deesser=i=${st.deess}:m=0.7:f=0.25`);
  return parts.join(",");
}

// The denoiser, run `passes` times over its own output (ffmpeg 4.4's takes
// out a few dB a pass; see passesFor), with the room's profile, or set to
// track the noise when only its delay is wanted.
function denoiser(st, passes, { delay = false } = {}) {
  const bands = st.denoise.bands ? `:nt=c:bn=${st.denoise.bands.join("|")}` : "";
  const floor = Math.max(-80, Math.min(-20, st.denoise.floor + (st.denoise.offset || 0)));
  const one = delay ? `afftdn=nr=${st.denoise.nr}:nf=${st.denoise.floor}:tn=1` : `afftdn=nr=${st.denoise.nr}:nf=${floor}${bands}`;
  return new Array(passes).fill(one);
}

// afftdn's 15 bands at 48 kHz, as it lays them out: centres from 80 Hz up,
// each half again the one before, rounded as it rounds them, and an edge
// between each two.
const BAND_EDGES = (() => {
  const centres = [80];
  for (let i = 1; i < 15; i++) {
    let x = Math.round(1.5 * centres[i - 1] + 5);
    if (x < 1000) x = 10 * Math.floor(x / 10);
    else if (x < 5000) x = 50 * Math.floor((x + 20) / 50);
    else if (x < 15000) x = 100 * Math.floor((x + 45) / 100);
    else x = 1000 * Math.floor((x + 495) / 1000);
    centres.push(x);
  }
  const edges = centres.map((c) => Math.round(c / 1.224745));
  edges.push(Math.round(centres[14] * 1.224745));
  return edges.map((e) => Math.min(RATE / 2, e));
})();

// The room's noise over afftdn's bands, in whole dB over or under their
// mean, from a stretch of it: each band's level, smoothed by a fit of the
// fourth degree over the band numbers, as afftdn smooths what it samples.
// afftdn is given this rather than told to sample the stretch itself: the
// afftdn of ffmpeg 4.4 learns a profile pushed 24 dB under the floor there,
// which takes nothing out, and the same numbers given as custom band noise
// work in 4.4 as in 8.
function bandProfile(x) {
  const size = 4096;
  const power = powerSpectrum([x], size);
  if (!power) return new Array(15).fill(0);
  const bin = (hz) => Math.min(size / 2, Math.floor((size * hz) / RATE));
  const levels = [];
  for (let k = 0; k < 15; k++) {
    let sum = 0;
    let n = 0;
    for (let b = bin(BAND_EDGES[k]); b < bin(BAND_EDGES[k + 1]) || (k === 14 && b <= size / 2); b++) {
      sum += power[b];
      n++;
      if (b === size / 2) break;
    }
    levels.push(10 * Math.log10(sum / Math.max(1, n) + 1e-30));
  }
  // Least squares: the sums of m^(j+k) and of m^j times the level.
  const A = [];
  const B = [];
  for (let j = 0; j < 5; j++) {
    A.push([]);
    for (let k = 0; k < 5; k++) A[j].push(levels.reduce((s, _, m) => s + m ** (j + k), 0));
    B.push(levels.reduce((s, v, m) => s + m ** j * v, 0));
  }
  for (let i = 0; i < 5; i++) {
    for (let r = i + 1; r < 5; r++) {
      const f = A[r][i] / A[i][i];
      for (let k = i; k < 5; k++) A[r][k] -= f * A[i][k];
      B[r] -= f * B[i];
    }
  }
  const coef = new Array(5).fill(0);
  for (let i = 4; i >= 0; i--) {
    let s = B[i];
    for (let k = i + 1; k < 5; k++) s -= A[i][k] * coef[k];
    coef[i] = s / A[i][i];
  }
  const smooth = levels.map((_, m) => coef.reduce((s, c, j) => s + c * m ** j, 0));
  const mean = smooth.reduce((s, v) => s + v, 0) / smooth.length;
  return smooth.map((v) => Math.max(-24, Math.min(24, Math.round(v - mean))));
}

// The stretch the noise is learned from, as the denoiser gets it (after
// the gain, the high-pass and the notches), and its band profile.
async function noiseProfile(a, st) {
  const { sample } = st.denoise;
  const parts = [];
  await readSound(a.file, { timeline: a.timeline, seek: sample.from.toFixed(4), length: (sample.to - sample.from).toFixed(4) }, (head) => ["-af", [head, front(st), chain(st, { until: "denoise" })].filter(Boolean).join(","), "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], {
    onData: floatReader(1, (x) => parts.push(x)),
  });
  const x = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    x.set(p, at);
    at += p.length;
  }
  return bandProfile(x);
}

// White noise, the same every time (xorshift), as raw floats.
function whiteNoise(seconds, rms) {
  const out = new Float32Array(Math.round(seconds * RATE));
  let s = 2463534242;
  const a = rms * Math.sqrt(3);
  for (let i = 0; i < out.length; i++) {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    out[i] = a * (2 * (s / 4294967296) - 1);
  }
  return out;
}

// The afftdn of ffmpeg 4.4 reads the sound at twice the scale of ffmpeg
// 8's (2^24 against 2^23), so the same noise floor sits 6 dB lower in it.
// The two are told apart once, by how much of a second of white noise at
// -50 dBFS afftdn takes out at a floor of -50: about 15 dB in 8, under 7
// in 4.4.
let scale = null;
async function floorOffset() {
  if (scale !== null) return scale;
  const noise = whiteNoise(1, 10 ** (-50 / 20));
  let e = 0;
  let n = 0;
  await ffmpeg(["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "pipe:0", "-af", "afftdn=nr=24:nf=-50", "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], {
    input: noise,
    onData: floatReader(1, (x) => {
      for (let i = 0; i < x.length; i++, n++) if (n >= 0.3 * RATE) e += x[i] * x[i];
    }),
  });
  const out = 10 * Math.log10(e / Math.max(1, n - 0.3 * RATE) + 1e-30);
  scale = -50 - out > 10 ? 0 : 6;
  return scale;
}

// How many times the denoiser runs over its own output. ffmpeg 4.4's
// afftdn takes out a few dB however it is set (7 where ffmpeg 8's takes out
// 23, on one noisy take), so with 4.4 it may run again, up to three times
// in all: as many times as bring the room down nearest the reduction asked
// for (nr, which ffmpeg 8 comes near in one run), counting only runs that
// each take it down 3 dB more and leave the speech well over the room
// within 1 dB of what one run leaves. That is tried on the quiet stretch
// the noise was learned from and on the take's longest stretch of speech,
// three seconds of it at most, read apart. What the runs chosen took out of
// the whole take is held to nr once more when it is made (see cleanRun).
const MOST_PASSES = 3;
async function passesFor(a, st) {
  return (await denoiseTrial(a, st)).passes;
}

// That trial (see passesFor): { passes, drop }, the runs chosen and how far
// they took the learned stretch's room down, dB, or a drop of null where it
// was not tried, on an ffmpeg whose noise reduction comes near nr in one
// run or with nothing to try it on. Check reads it to tell whether a newer
// ffmpeg's would take more of a take's room out than this one's runs do.
async function denoiseTrial(a, st) {
  const none = { passes: 1, drop: null };
  if (!st.denoise || !st.denoise.sample || (await floorOffset()) === 0) return none;
  const spans = a.speech.spans;
  if (!spans.length) return none;
  const pre = `${front(st)},${chain(st, { until: "denoise" })}`;
  const { sample } = st.denoise;
  const room = await stretchOf(a, pre, sample.from, sample.to);
  const longest = spans.reduce((m, x) => (x.to - x.from > m.to - m.from ? x : m), spans[0]);
  const voice = await stretchOf(a, pre, longest.from, Math.min(longest.to, longest.from + 3));
  const frames = (x) => {
    const out = [];
    for (let i = 0; i + HOP <= x.length; i += HOP) {
      let e = 0;
      for (let j = i; j < i + HOP; j++) e += x[j] * x[j];
      out.push(10 * Math.log10(e / HOP + 1e-30));
    }
    return out;
  };
  // The room past its first 0.1 s, in dB.
  const roomLevel = (x) => {
    const r = x.subarray(Math.min(x.length, Math.round(0.1 * RATE)));
    let e = 0;
    for (const v of r) e += v * v;
    return 10 * Math.log10(e / Math.max(1, r.length) + 1e-30);
  };
  // The speech well over the room: its 10 ms frames 15 dB or more over the
  // room as recorded, at the gain the chain gives it.
  const clear = frames(voice).map((v) => v > a.noise + st.pre + 15);
  const measure = async (passes) => {
    const parts = [];
    await ffmpeg(["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "pipe:0", "-af", denoiser(st, passes).join(","), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], {
      input: Buffer.concat([Buffer.from(room.buffer, room.byteOffset, room.byteLength), Buffer.from(voice.buffer, voice.byteOffset, voice.byteLength)]),
      onData: floatReader(1, (x) => parts.push(x)),
    });
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    // The quieter quarter of that speech.
    const levels = frames(all.subarray(room.length, room.length + voice.length)).filter((_, i) => clear[i]).sort((x, y) => x - y);
    return { room: roomLevel(all.subarray(0, room.length)), speech: levels.length >= 20 ? levels[Math.floor(levels.length / 4)] : null };
  };
  const before = roomLevel(room);
  const first = await measure(1);
  if (first.speech === null) return { passes: 1, drop: before - first.room };
  const off = (m) => Math.abs(before - m.room - st.denoise.nr);
  let passes = 1;
  let best = off(first);
  let drop = before - first.room;
  let last = first;
  for (let k = 2; k <= MOST_PASSES && before - last.room < st.denoise.nr; k++) {
    const m = await measure(k);
    if (!(m.room <= last.room - 3) || !(m.speech >= first.speech - 1)) break;
    if (off(m) < best) {
      passes = k;
      best = off(m);
      drop = before - m.room;
    }
    last = m;
  }
  return { passes, drop };
}

// The room tone of a take once it is cleaned (`cleaned`, see run), read the
// way it was read before (see analyse), and as check reads it: in the same
// stretches, before anything is cut, as the middle of their levels, with
// the floor of the hum search there when it is lower, or in the pauses a
// hum was heard in both ways, through its notches (see roomUnderHum).
// Digital silence kept as the room in stretches too short for a quiet one
// is read where it was. null when the room was not read, or holds music or
// another sound under the voice.
async function roomAfter(a, cleaned) {
  if (!a.roomKnown || a.bed) return null;
  const between = a.runs.filter((r) => r.between);
  let level = levelIn(cleaned.levels, between.length ? between : a.runs);
  if (level === null) {
    const at = [];
    for (let i = 0; i < Math.min(a.map.levels.length, cleaned.levels.length); i++) if (a.map.levels[i] <= -90 && !(a.absent && a.absent[i])) at.push(cleaned.levels[i]);
    level = at.length ? Math.max(-120, percentile(at, 0.5)) : speech(cleaned.levels, { absent: a.absent, silent: a.silence }).room;
  }
  // A hum read through its notches before (see analyse) is read through
  // them after, whether it was notched out or left in.
  if (!a.runs.length) return level;
  const after = await hum(cleaned.raw, null, a.runs, a.duration, { pausesOnly: true });
  if (a.hum.found && a.hum.spans) {
    // The floor of the pieces when no hum is heard in them, a hum's skirts
    // gone with it, and through its notches whatever is left of one.
    const floor = await roomUnderHum(cleaned.raw, a.hum.spans, a.hum);
    return Math.max(-120, Math.min(floor === null ? Infinity : floor, Number.isFinite(after.noise) ? after.noise : Infinity, level));
  }
  return Math.max(-120, floorWith(after, level));
}

// The room's level read in its quiet stretches (`level`, dB), or what the
// hum search read there instead (`h`, see hum): under a hum, through its
// notches, when that is lower than the level, or the spectrum's floor of a
// search with 0.6 s of pause or more, when that is lower than the level
// plus 3 dB, since the levels there hold a hum's lines and the floor leaves
// out where a word's onset or decay reaches into them.
const floorWith = (h, level) => (!Number.isFinite(h.noise) ? level : h.spans ? Math.min(h.noise, level) : h.fromPauses ? Math.min(h.noise, level + 3) : level);

// What the denoise step says once the room after it is measured: how far
// the room tone came down against the voice, both at the new loudness.
// Where the room tone was read in a quiet stretch before the first word or
// after the last, or its level taken from one (`edge`, see edgeRead), the
// drop is that stretch's, as measured there, and the step says so, where
// it gave it as the room's: over a recorder's near silence before a room
// 15 dB louder, the pauses between the words came down about 1.5 dB where
// the step said the room noise came down 8.
// A clean's VOICE.md, and a fit's of one take, give the room tone before
// and after in a row of their own, each rounded, which put the drop the step
// gave, rounded from the tenth, a dB from the drop the row shows in 142 of
// 452 runs (`number` false): the step gives no number there, and check of
// what it made none either. A fit of line files has no such row, and its
// step gives the drop (see voice-fit's denoiseAcross).
function denoised(st, drop, { edge = false, number = true } = {}) {
  const given = st.given || ((t) => t);
  // One left out for leaving a loud room as it was (see cleanRun) says so.
  if (st.left && st.left.step !== undefined) {
    if (st.loud) st.notes[st.loud.at] = `The room is loud, ${st.loud.dB} dB under the voice, and the noise reduction left it as it was, so it was left out.`;
    const text = `Left out the noise reduction learned from the quiet stretch at ${given(st.left.sample.from).toFixed(2)} s, which left the room tone no quieter.`;
    return st.done.map((s, i) => (i === st.left.step ? text : s));
  }
  if (!st.denoise || st.denoise.step === undefined) return st.done;
  // The note says what the noise reduction did, once that is known: left
  // the room as it was, there is no sound to keep with --skip denoise, and
  // no softer word went down with it (`down`).
  if (st.loud && Number.isFinite(drop) && drop < 1) st.notes[st.loud.at] = `The room is loud, ${st.loud.dB} dB under the voice, and the noise reduction left it as it was.`;
  else if (st.loud) st.loud.down = true;
  const at = `the quiet stretch at ${given(st.denoise.sample.from).toFixed(2)} s`;
  const runs = st.denoise.passes > 1 ? `, running ${st.denoise.passes === 2 ? "twice" : `${st.denoise.passes} times`} over its own output (ffmpeg 4.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down)` : "";
  const text = drop === null || drop === undefined || !Number.isFinite(drop) ? null : drop >= 1 ? `Took the room noise down${number ? ` by ${Math.round(drop)} dB` : ""}${edge ? ` ${EDGE_DROP}` : ""}, learned from ${at}${runs}.` : `Ran noise reduction learned from ${at}, but the room tone is no quieter after it.`;
  return text ? st.done.map((s, i) => (i === st.denoise.step ? text : s)) : st.done;
}

// Where a drop the denoise step gives was made, for a room tone read in a
// stretch before the first word or after the last (see denoised).
const EDGE_DROP = "where the room tone was read, in the quiet stretch before the first word or after the last";

// Whether the steps a run names hold a noise reduction that ran, rather
// than one left out (see denoised).
const ranDenoise = (steps) => steps.some((x) => /room noise|noise reduction/i.test(x) && !/^Left out the noise reduction/.test(x));

// The front of the chain for a file: its channels to one, at 48 kHz, a file
// of more than two brought to two first as the scan reads it (see
// toStereo).
const layoutOf = (info) => (info.audio.channels > 2 ? toStereo(info.audio) : info.audio.channels === 1 ? "aformat=channel_layouts=mono" : "");
const a0 = (info) => ({ layout: layoutOf(info) });
const channelMapSettings = (base, map) => ({ ...base, pan: map.pan });

function front(st) {
  const parts = [];
  if (st.layout) parts.push(st.layout);
  if (st.pan) parts.push(st.pan);
  parts.push("aresample=48000", "aformat=sample_fmts=flt:channel_layouts=mono");
  return parts.join(",");
}

// How many samples the chain delays the sound by (ffmpeg's FFT denoiser
// does), found once per chain by sending a click through it. The click is
// made here and piped in as raw floats, as every other sound a run makes
// is: an ffmpeg that only opens files and pipes (the hosted worker's
// guard) refuses lavfi's sources.
const delays = new Map();
function click() {
  const x = new Float32Array(RATE);
  const a = Math.round(0.3 * RATE);
  for (let i = 0; i <= Math.round(0.002 * RATE); i++) x[a + i] = 0.5 * Math.cos((2 * Math.PI * 1500 * i) / RATE);
  return x;
}
async function delayOf(st) {
  if (!st.denoise) return 0;
  // The delay is the denoiser's window, whatever profile it is given: 1200
  // samples in ffmpeg 8, none in 4.4. It is read where the click comes out
  // over 0.05, with the denoiser tracking the noise, which puts that sample
  // on the click's own first one.
  const filters = chain(st, { delay: true }).replace(/^volume=[^,]+,?/, "");
  if (delays.has(filters)) return delays.get(filters);
  let first = -1;
  let at = 0;
  await ffmpeg(["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "pipe:0", "-af", filters, "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], {
    input: click(),
    onData: floatReader(1, (x) => {
      for (let i = 0; i < x.length && first < 0; i++) if (Math.abs(x[i]) > 0.05) first = at + i;
      at += x.length;
    }),
  });
  const delay = first < 0 ? 0 : Math.max(0, first - Math.round(0.3 * RATE));
  delays.set(filters, delay);
  return delay;
}

// A stretch of the take through `pre`, the front of the chain, exactly as
// many samples long as it lasts, padded with silence where the file has
// less. A video's sound is read on its timeline.
async function stretchOf(a, pre, from, to) {
  const n = Math.round((to - from) * RATE);
  const out = new Float32Array(n);
  let at = 0;
  await readSound(a.file, { timeline: a.timeline, seek: from.toFixed(4), length: (to - from + 0.5).toFixed(4) }, (head) => ["-af", [head, pre].filter(Boolean).join(","), "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], {
    onData: floatReader(1, (x) => {
      const k = Math.min(x.length, n - at);
      if (k > 0) out.set(k < x.length ? x.subarray(0, k) : x, at);
      at += Math.max(0, k);
    }),
  });
  return out;
}

// Runs the chain over the whole take. The result, exactly as long as the
// take, goes to `file` (raw floats) or memory, with the level of every 10 ms
// for finding the pauses again in the clean sound.
//
// A quiet stretch of the take goes through the chain first and is cut off
// after it: the denoiser has run on the room before the take starts, and
// when there is hum the stretch ends a whole number of hum cycles from the
// take's start, so the narrow notches, which ring when a hum starts or a
// voice stops suddenly, have settled and meet the take's first sample in
// the same phase. A video's sound is read on its timeline in every read,
// so a seek lands at that time in the picture, past a late start or a gap
// alike.
//
// The take is opened once for the chain, by an ffmpeg that brings it to one
// channel at 48 kHz and hands it on as raw floats (two ffmpegs for a
// video's sound, see soundFrom), the quiet stretches read apart before it:
// a take whose sample rate or channels change part way (MP3s at 24 and
// 44.1 kHz joined into one file, a chained Ogg, a capture that goes from
// stereo to mono) is followed by such a plain chain, where ffmpeg 8 stalls
// when it has to do so for one file opened several times in one graph. The
// chain itself then reads one steady stream.
async function run(a, st, { file = null } = {}) {
  if (st.denoise && st.denoise.sample && !st.denoise.bands) {
    st.denoise.bands = await noiseProfile(a, st);
    st.denoise.offset = await floorOffset();
    st.denoise.passes = await passesFor(a, st);
  }
  const delay = await delayOf(st);
  const total = a.scan.samples;
  const pre = front(st);
  const hz = st.notches.length ? a.hum.hz : 0;
  const sample = st.denoise && st.denoise.sample ? st.denoise.sample : null;
  // The pre-roll for the notches: the first quiet stretch, ending a whole
  // number of hum cycles in. The earlier it ends, the less a small error in
  // the hum's frequency puts it out of phase.
  const first = hz ? [...a.runs].sort((x, y) => x.from - y.from).find((r) => r.to - r.from >= 0.3) : null;
  const preroll = first ? { from: first.from + (first.from > 0 ? 0.05 : 0), to: Math.floor((first.to - 0.05) * hz) / hz } : null;
  const same = sample && preroll && sample.from < preroll.to && sample.to > preroll.from;
  const leads = [];
  if (sample && !same) leads.push(await stretchOf(a, pre, sample.from, sample.to));
  if (preroll && preroll.to - preroll.from >= 0.2) leads.push(await stretchOf(a, pre, preroll.from, preroll.to));
  else if (same) leads.push(await stretchOf(a, pre, sample.from, sample.to));
  const lead = leads.reduce((sum, x) => sum + x.length, 0);
  const body = `apad=pad_len=${delay},${chain(st)},atrim=start_sample=${lead + delay}:end_sample=${lead + delay + total},asetpts=PTS-STARTPTS`;
  const args = ["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "pipe:0", "-af", body, "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"];
  const source = soundStream(a.file, { timeline: a.timeline }, (head) => ["-af", [head, pre].filter(Boolean).join(","), "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"]);
  async function* feed() {
    for (const x of leads) yield x;
    yield* chunksOf(source.stdout);
    await source.done;
  }
  // As long as the take, known now: filled in one array, not joined from pieces.
  const sink = new Sink({ file, channels: 1, expected: file ? 0 : total });
  const levels = [];
  let acc = 0;
  let count = 0;
  let written = 0;
  // Its levels are read above 80 Hz as the scan reads them (see
  // highpass80), so the room after compares with the room before, and with
  // check's reading of what clean made.
  const above = highpass80();
  let work = new Float64Array(0);
  const take = (x) => {
    const room = Math.min(x.length, total - written);
    const y = room < x.length ? x.subarray(0, room) : x;
    if (work.length < y.length) work = new Float64Array(y.length);
    const z = work.subarray(0, y.length);
    z.set(y);
    above(z);
    for (let i = 0; i < y.length; i++) {
      acc += z[i] * z[i];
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
    await ffmpeg(args, { input: feed(), onData: floatReader(1, take) });
  } catch (err) {
    sink.close();
    throw readError(a.file, err) || err;
  } finally {
    // The chain stops reading once it has the take; the reader stops too.
    source.stop();
  }
  // A sample or two short after resampling: filled with silence.
  if (written < total) take(new Float32Array(total - written));
  if (count) levels.push(Math.max(-120, 10 * Math.log10(acc / count + 1e-30)));
  return { raw: sink.close(), levels: Float32Array.from(levels), delay };
}

// How far a run's noise reduction took the room down against the voice
// (dB), as the report reads it (see denoised): the room as recorded under
// the voice's loudness, and the room after it (`floor`, see roomAfter) under
// the cleaned take's. null when either is not known.
async function dropOf(a, cleaned, floor) {
  if (floor === null || !Number.isFinite(a.original && a.original.integrated)) return null;
  const level = await loudness(cleaned.raw.data || cleaned.raw.file, { channels: 1, dualMono: true, raw: true });
  return Number.isFinite(level.integrated) ? a.noise - a.original.integrated - (floor - level.integrated) : null;
}

// How far past the reduction asked for (nr) several runs of ffmpeg 4.4's
// noise reduction may take the room down over the whole take, dB: past it,
// they take soft words down with the room, as over white noise, which a few
// seconds of the take do not show (see passesFor).
const PAST_NR = 6;

// The chain over the take (see run), with the room after it (`roomFloor`,
// see roomAfter, null where the room is not read). Several runs of ffmpeg
// 4.4's noise reduction that took the room down more than PAST_NR dB past
// nr run once fewer, as many times as that takes. A noise reduction that
// left a room within NEAR_VOICE dB of the voice no quieter, under 1 dB
// against the voice, took down nothing but what sat near that room: a
// reader's soft words, as ffmpeg 4.4's does under a loud steady sound,
// which moves the levels a split and a line's edges are read by. It is
// left out (`st.left`, with the drop it made, see denoised), and the chain
// runs again without it.
// `runChain` runs the chain: run itself, but in the tests.
async function cleanRun(a, st, { file = null, runChain = run } = {}) {
  const measured = a.roomKnown && !a.bed;
  let cleaned = await runChain(a, st, { file });
  let floor = measured ? await roomAfter(a, cleaned) : null;
  const again = async () => {
    cleaned = await runChain(a, st, { file });
    floor = measured ? await roomAfter(a, cleaned) : null;
  };
  if (st.denoise && measured) {
    let drop = st.denoise.passes > 1 || nearRoom(a) ? await dropOf(a, cleaned, floor) : null;
    while (drop !== null && st.denoise.passes > 1 && drop > st.denoise.nr + PAST_NR) {
      st.denoise.passes--;
      await again();
      drop = await dropOf(a, cleaned, floor);
    }
    if (drop !== null && drop < 1 && nearRoom(a)) {
      st.left = { ...st.denoise, drop };
      st.denoise = null;
      await again();
    }
  }
  return { ...cleaned, roomFloor: floor };
}

module.exports = { STEPS, EDGE_DROP, humUnlooked, humUnheard, analyse, edgeRead, levelFromEdge, calledFor, UNHEARD, raisedBetween, levelChange, changeBetween, louderEnds, oneRoomAtEnds, settings, heldPitch, soundUnder, holdsAt, underWordsAt, humOverRoom, heldPauses, chain, run, cleanRun, dropOf, roomAfter, floorWith, delayOf, denoised, ranDenoise, noPauseInLines, inLinePause, NO_PAUSE, NO_ROOM_READ, ONLY_SILENCE, fitLinesNote, bandProfile, floorOffset, passesFor, denoiseTrial, BAND_EDGES, PAST_NR };
