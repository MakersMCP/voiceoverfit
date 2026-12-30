"use strict";

// voiceoverfit check: a voice track measured, nothing changed. Loudness,
// true peak, clipping, the room tone, hum, the longest pause, how much of it
// is speech, and whether one channel holds it all. It fails on what a
// listener or a platform would hold against it, and writes CHECK.md,
// check.json and wave.png. A finished video's sound is launch-film check's.

const fs = require("node:fs");
const path = require("node:path");
const { probe, loudness, decodeAll, MARK, markRead, toStereo } = require("./ffmpeg");
const { powerLoudness } = require("./level");
const { Raw } = require("./raw");
const { ArgumentError, readRegular } = require("./errors");
const { analyse, edgeRead, changeBetween, louderEnds, oneRoomAtEnds, floorOffset, settings, denoiseTrial, STEPS } = require("./clean");
const { NEAR_VOICE, STEP, speechFrom } = require("./scan");
const { slug, claim, stage, jobOf, plainName: plainOf, sealOf, NAMES: OUT_NAMES } = require("./out");
const { wholeSumOf, holdsSum, heldSum, readsAs, scriptOf, typed: typedCues, counts } = require("./cues");
const { readStretches, refuseBoth } = require("./stretches");
const { formatOf, releaseAll, GIVEN } = require("./media");
const { partOf, asWhole, shownWhole } = require("./text");
const { checkWave } = require("./draw");
const { r1, r2, r3, sec, lufs: lufsOf, dbtp, dbfs, plural, prose, named, fromStart, params, RUNS, launchCheck, SCRIPT_MOST, fitParams, list, clippingLine, clippingOf, clippedIn, times, changesSaid, linesSaid, leftOf, leftSaid, edgeWay, fitSilenceSaid, pausedFor, pausedInLines, linkNotes, tracksNotes, otherTracks, tracksText, GAP_INTO, EDGE_READ } = require("./report");
const { tracksAsked } = require("./tracks");
const version = require("./version");

const NAMES = OUT_NAMES.check;
// A noise reduction that took a room down by under this many dB took it
// down by a few, as ffmpeg 4.4's can where ffmpeg 8's takes 15 to 20.
const FEW = 6;

// How far under the room a clean read after several runs of ffmpeg 4.4's
// noise reduction a reading of what it made can sit and still stand, dB (see
// checkVoice): those runs leave the pauses uneven, a few dB apart.
const AFTER_GAP = 6;

// Why a track's room is not measured where it shows no stretch to read it
// in, in words that hold whatever lies before its first word and after its
// last (see report's NOT_READ).
const NO_STRETCH = "no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room";

const RULES = {
  lufs: 1, // LU either side of the loudness asked for
  truePeak: -1, // dBTP
  gapPass: 45, // dB between the voice and the room tone
  gapFail: 30,
  humPass: 50, // dB between the voice and a hum, at which it is no fault
  pause: 2, // s, the longest pause before a warning
  sibilance: -3, // dB, the esses against the voice
};

// Whether the track sits on a video's timeline, so that its pauses and its
// length are where they have to be, and whether it holds more than a voice:
// a fit's voice.wav, mix.wav or mix.mp4 (the fit's cues.json next to it, or
// the mark the fit wrote on the file, says so), the sound clean took from a
// video and clean.mp4 (`cut` where both were cut in time, so that sound is
// on clean.mp4's timeline and no longer on that of the video given), or any
// video's own sound. A still picture over a
// recording keeps no timeline, and nor does what clean made of one, which
// it cleans as a recording, its pauses cut. `bed` is what a fit's mix
// has under the voice: the music or the video's own sound, and `quiet` that
// the mix is under the loudness the fit was asked for (`target`) because
// the video's own sound under the voice is quiet (see voice-fit). `video`
// says whether the fit had a video (and wrote mix.mp4), or put the voice on
// its cues alone. A track changed since the run that wrote it is off that
// timeline (see changedSince): a take, or where it has a moving picture,
// as a clean's clean.mp4 or a fit's mix.mp4 does, any video's own sound,
// whose pauses go with its picture, where one was read as a take, its pauses
// held to --max-pause and its fix a clean that left them as they were.
function timelineOf(file, info = null) {
  if (changedSince(file)) return info && info.video && !info.video.still ? { by: "video", report: null } : null;
  return madeOn(file, info);
}

// What a track was made as, by the report beside it or its mark, whatever
// it holds now: as timelineOf, also for a track changed since. A fit's mix
// with music or the video's own sound under the voice is refused as clean's
// take and as a fit's voice by it, and a fit's mix.mp4 as a fit's video
// (see fitMix), changed since or not: a mix trimmed in place still holds
// that sound, and that fit's voice. `ownSound` says the video's own sound
// alone is under the voice, by what the report or the mark says, never by
// the words of the bed, which hold the video's name.
function madeOn(file, info = null) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const read = (n) => {
    try {
      return JSON.parse(readRegular(path.join(dir, n)));
    } catch {
      return null;
    }
  };
  // musicfit's mix in a fit's music/: the voice over the music, on the
  // fit's timeline, its cues.json in the folder above.
  const above = fitAbove(file);
  if (above && name === "mix.wav") return { by: "fit", report: "cues.json", above: true, bed: "the music", video: Boolean(above.video), ...(above.clean === null ? { cleaned: false } : {}) };
  const fit = read("cues.json");
  if (fit && fit.voiceoverfit && fit.kind === "fit" && [fit.file, fit.mix, fit.video].includes(name)) {
    const own = fit.source && typeof fit.source.videoFile === "string" && sayable(fit.source.videoFile) ? `${fit.source.videoFile}'s own sound` : "the video's own sound";
    const under = name !== fit.file && Boolean(fit.videoSound && !fit.videoSound.left && fit.source && fit.source.videoFile);
    const beds = name === fit.file ? [] : [...(fit.music ? ["the music"] : []), ...(under ? [own] : [])];
    const quiet = name !== fit.file && Boolean(fit.loudness && fit.loudness.mix && fit.loudness.mix.quietVideoSound);
    return { by: "fit", report: "cues.json", bed: beds.length ? beds.join(" and ") : null, video: Boolean(fit.video), ...(under && !fit.music ? { ownSound: true } : {}), ...(quiet ? { quiet, target: fit.loudness.target } : {}), ...(fit.clean === null ? { cleaned: false } : {}) };
  }
  const clean = read("clean.json");
  if (clean && clean.voiceoverfit && clean.kind === "clean" && clean.video && [clean.file, clean.video.file].includes(name)) return clean.video.still ? null : { by: "clean", report: "clean.json", video: plainName(clean.input) || true, ...(clean.video.cut === true ? { cut: true } : {}) };
  // The mark a run wrote on the file, which a copy keeps.
  const m = info && MARK.exec(info.comment || "");
  if (m) {
    const said = m[1] === "fit" ? /^voiceoverfit fit: the voice over (.+), on the timeline of /.exec(info.comment) : null;
    const bed = said ? bedNamed(said[1]) : null;
    return { by: m[1], report: null, bed: bed ? bed.bed : null, video: !/ on the timeline of its cues(?:;|$)/.test(info.comment), ...(bed && bed.own && !bed.music ? { ownSound: true } : {}), ...(m[1] === "fit" && !markRead(info.comment).cleaned ? { cleaned: false } : {}), ...(m[1] === "clean" && / cut with its picture$/.test(info.comment) ? { cut: true } : {}) };
  }
  // A still picture over a recording keeps no timeline.
  if (info && info.video && !info.video.still) return { by: "video", report: null };
  return null;
}

// A fit's mix.mp4, a video with that fit's voice in its sound, known by the
// fit's cues.json next to it or by the mark the fit writes in the file,
// which a copy keeps: { video }, the name of the video that fit laid its
// lines on where that cues.json says, or for a copy away from it where the
// mark does (see markedVideo), else null; or null where the file is no
// fit's video. A fit laid on the picture of an earlier fit's mix names the
// video that mix was of (its cues.json's videoSound.fitMix), since the name
// it laid its lines on is a fit's mix too, refused as the video by default
// itself; and never the file itself, as a demo.mp4 a fit's mix of it was
// put in the place of names it.
function fitMix(file, info) {
  const t = madeOn(file, info);
  if (!t || t.by !== "fit" || !info || !info.video) return null;
  let video = null;
  let read = false;
  try {
    const fit = JSON.parse(readRegular(path.join(path.dirname(file), "cues.json")));
    if (fit && fit.voiceoverfit && fit.kind === "fit" && fit.video === path.basename(file)) {
      read = true;
      const mixed = fit.videoSound && typeof fit.videoSound === "object" && fit.videoSound.fitMix && typeof fit.videoSound.fitMix === "object" ? fit.videoSound.fitMix : null;
      const named = mixed ? mixed.video : fit.source && fit.source.videoFile;
      const was = typeof named === "string" ? path.basename(named) : null;
      if (was && sayable(was) && !(mixed === null && isMixName(was))) video = was;
    }
  } catch {
    // No cues.json there: the mark alone says it is a fit's.
  }
  if (!read) video = markedVideo(info.comment);
  if (video === path.basename(file)) video = null;
  return { video };
}

// The name every fit gives its mix of a video, which a fit's mark naming it
// as the video that fit was on most likely means: an earlier fit's mix.
const isMixName = (name) => name.toLowerCase() === "mix.mp4";

// The video a fit's mark says that fit laid its lines on, where a mark
// written before marks named no file did: "voiceoverfit fit: the voice
// over cut.mp4's own sound, on the timeline of cut.mp4; ..." (see the fit's
// mark), a plain name (see sayable), where the name the bed gives, if any,
// is the same; null for a fit on its cues alone, a mark that says no more,
// as every fit's mark says "its video" now, or one that names mix.mp4, an
// earlier fit's mix most likely, which is refused as the video itself. A
// mark may come from anyone.
function markedVideo(comment) {
  if (typeof comment !== "string") return null;
  const m = /^voiceoverfit fit: the voice (?:alone|over the music|over (?:the music and )?(.+)'s own sound), on the timeline of (.+)$/s.exec(markRead(comment).head);
  if (!m || (m[1] !== undefined && m[1] !== m[2]) || m[2] === "its cues" || m[2] === ITS_VIDEO || !sayable(m[2]) || isMixName(m[2])) return null;
  return m[2];
}

// What a mark says in the place of a video's name, which it names no more
// (see the fit's mark and clean's CLEAN_MARK).
const ITS_VIDEO = "its video";

// Why what a track keeps of the stretch before the first word or after the
// last, where the clean that made it read its room at `after` (dBFS), is
// not read as that room (see scan's takeRoom): the levels read there
// (`tried`, dBFS, see its edgeTried), the lowest 12 dB or more over that
// room, or within 15 dB of the voice (`voice`), or too little of it kept.
// A reason this reading knows, where it guessed at soft words or a breath
// of a stretch that held the room at the level of the take's own pauses.
function keptWhy(tried, after, voice) {
  const low = Array.isArray(tried) && tried.length ? Math.min(...tried) : null;
  if (low === null) return "this track keeps too little of that stretch to read it in";
  if (low > after + 12) return `what this track keeps of that stretch reads ${Math.round(low - after)} dB over that, too far over it to be read as that room`;
  return `what this track keeps of that stretch reads ${Math.max(0, Math.floor(voice - low))} dB under the voice, too near it to be read as the room`;
}

// Whether a voice file is the voice.wav of the fit whose mix.mp4 is the
// video (`mixFile`, see fitMix): that fit's cues.json is beside both, or
// both carry that fit's mark with the same lines, as a copy of each does.
// A fit finds such a voice in the mix's sound and leaves that sound out,
// so the voice is not heard twice (see fitVoice), as a0b6d21 did, where a
// refusal said the mix's sound would go under the new lines.
//
// That fit's cues.json keeps the size and a hash of all of the voice.wav it
// wrote (`source.job.outputSum`, see cues' wholeSumOf): its voice.wav, and a
// copy known by its mark where that cues.json is beside the mix, count only
// while they hold the same, where another recording saved over it, or the
// file edited in place, was fitted as that fit's own voice with the mix's
// sound left out and the reports saying the mix held this voice. A
// cues.json beside the mix that keeps no such hash, as no release writes,
// vouches for none (D14): taken at its word, another recording saved over
// that voice.wav was fitted so. A mix away from its cues.json leaves it to
// the marks, which cannot tell.
function sameFitVoice(voiceFile, voiceInfo, mixFile, mixInfo) {
  const dir = path.dirname(path.resolve(mixFile));
  let fit = null;
  try {
    fit = JSON.parse(readRegular(path.join(dir, "cues.json")));
  } catch {
    // No cues.json there: the marks say.
  }
  const ofMix = Boolean(fit && fit.voiceoverfit && fit.kind === "fit" && fit.video === path.basename(mixFile));
  const job = ofMix && fit.source && typeof fit.source === "object" && fit.source.job && typeof fit.source.job === "object" ? fit.source.job : null;
  const sum = job && typeof job.outputSum === "string" ? job.outputSum : null;
  const holds = () => (sum === null ? !ofMix : sum === wholeSumOf(voiceFile, sum));
  if (ofMix && path.dirname(path.resolve(voiceFile)) === dir && fit.file === path.basename(voiceFile)) return holds();
  const lines = (info) => (info && typeof info.comment === "string" && /^voiceoverfit fit: /.test(info.comment) ? markRead(info.comment).lines : null);
  const a = lines(voiceInfo);
  const b = lines(mixInfo);
  return Boolean(a && b && a.length && JSON.stringify(a) === JSON.stringify(b)) && holds();
}

// Whether a voice file is that fit's own voice, where the video is a fit's
// mix (`mixFile`, see fitMix): its voice.wav (`voice`, see sameFitVoice),
// the take that fit was made from (`take`), by that fit's cues.json beside
// the mix, whose source.job.voice says where that take is from the fit's
// folder (see out's jobOf) and source.job.voiceSum what it held (see cues'
// wholeSumOf), or a clean of that fit's voice.wav (`clean`), by the clean.json
// beside the voice, whose job.input says where the file it cleaned is from
// the clean's folder and job.inputSum what it held, the same as that
// voice.wav holds now and as what that fit wrote, where its cues.json keeps
// that (source.job.outputSum), and job.outputSum what the clean wrote, the
// same as the voice given holds now. A new recording saved where that take was, or a
// clean of a voice.wav a later fit there has replaced, is another take, as
// the mix holds another recording: known by the path alone it was fitted
// with the reports saying the mix held this voice. The mix's sound holds
// that voice: a fit leaves it out, so the voice is not heard twice, where
// the take that fit was made from and a clean of its voice.wav that cut its
// pauses were refused, the reason given false for them, and where that
// sound was left out only where the voice was found in it, the rest kept
// under the lines. Null for any other voice.
function fitOwnVoice(voiceFile, voiceInfo, mixFile, mixInfo) {
  if (sameFitVoice(voiceFile, voiceInfo, mixFile, mixInfo)) return "voice";
  const read = (file) => {
    try {
      return JSON.parse(readRegular(file));
    } catch {
      return null;
    }
  };
  const dir = path.dirname(path.resolve(mixFile));
  const fit = read(path.join(dir, "cues.json"));
  if (!fit || !fit.voiceoverfit || fit.kind !== "fit" || fit.video !== path.basename(mixFile)) return null;
  const job = fit.source && typeof fit.source === "object" ? fit.source.job : null;
  if (job && typeof job.voice === "string" && job.voice === jobOf([path.resolve(voiceFile)], dir) && typeof job.voiceSum === "string" && job.voiceSum === wholeSumOf(voiceFile, job.voiceSum)) return "take";
  const at = path.dirname(path.resolve(voiceFile));
  const c = read(path.join(at, "clean.json"));
  // That fit's voice.wav is a plain name beside the mix, as a fit writes it,
  // and the clean's own voice.wav holds what that clean wrote (`outputSum`):
  // one edited in place at the same size, or another recording saved over
  // it, was taken as a clean of that voice.wav, the reports saying the mix
  // held it. What the clean cleaned (`inputSum`) is what that fit wrote,
  // where its cues.json keeps that (`source.job.outputSum`): a clean of
  // another recording saved over that fit's voice.wav was taken as a clean
  // of its voice, the mix's sound left out, cut.mp4's own sound with it, and
  // the reports saying the mix held this voice. A cues.json that keeps no
  // such sum vouches for no voice.wav (D14), so no clean is of that fit's.
  const own = typeof fit.file === "string" && plainOf(fit.file) !== null && fit.file !== "." && fit.file !== ".." ? fit.file : null;
  const wrote = job && typeof job === "object" && typeof job.outputSum === "string" ? job.outputSum : null;
  if (own && c && c.voiceoverfit && c.kind === "clean" && c.file === path.basename(voiceFile) && c.input === own && c.job && typeof c.job.input === "string" && c.job.input === jobOf([path.join(dir, own)], at) && typeof c.job.inputSum === "string" && wrote !== null && c.job.inputSum === wrote && typeof c.job.outputSum === "string" && c.job.outputSum === wholeSumOf(voiceFile, c.job.outputSum) && c.job.inputSum === wholeSumOf(path.join(dir, own), c.job.inputSum)) return "clean";
  return null;
}

// The voice.wav of the fit whose mix.mp4 is the video, where the clean.json
// beside the voice file names it as what that clean cleaned (see
// fitOwnVoice), hashed without holding the main thread, so fitOwnVoice,
// which holds it, finds its sum read already (kit-lessons 3.8): read there
// in one go, up to about 518 MB for a fit of 30 minutes, it held a stop off
// before any work, in the dry run too (v8 round).
async function primeOwnVoice(voiceFile, mixFile) {
  const read = (file) => {
    try {
      return JSON.parse(readRegular(file));
    } catch {
      return null;
    }
  };
  const dir = path.dirname(path.resolve(mixFile));
  const fit = read(path.join(dir, "cues.json"));
  if (!fit || !fit.voiceoverfit || fit.kind !== "fit" || fit.video !== path.basename(mixFile)) return;
  const c = read(path.join(path.dirname(path.resolve(voiceFile)), "clean.json"));
  if (!c || !c.voiceoverfit || c.kind !== "clean" || typeof fit.file !== "string" || plainOf(fit.file) === null || c.input !== fit.file || !c.job || typeof c.job.inputSum !== "string") return;
  await heldSum(path.join(dir, fit.file), c.job.inputSum);
}

// What an earlier fit's mix put under its voice, by its cues.json beside it,
// else the mark the fit wrote in it, which a copy keeps: the music, and the
// video's own sound by that video's name where cues.json, or a mark written
// before marks named no file, gives a plain one (see sayable), else "the
// video's own sound". Empty where the voice was alone.
function mixBeds(file, info) {
  try {
    const fit = JSON.parse(readRegular(path.join(path.dirname(file), "cues.json")));
    if (fit && fit.voiceoverfit && fit.kind === "fit" && fit.video === path.basename(file)) {
      const named = fit.source && typeof fit.source.videoFile === "string" ? path.basename(fit.source.videoFile) : null;
      return [...(fit.music ? ["the music"] : []), ...(fit.videoSound && typeof fit.videoSound === "object" && !fit.videoSound.left ? [named && sayable(named) ? `${named}'s own sound` : "the video's own sound"] : [])];
    }
  } catch {
    // No cues.json there: the mark says.
  }
  const head = info && typeof info.comment === "string" && /^voiceoverfit fit: /.test(info.comment) ? markRead(info.comment).head : "";
  const m = /^voiceoverfit fit: the voice over (the music and )?(?:(.+)'s own sound|the music), on the timeline of /s.exec(head);
  if (!m) return [];
  const music = Boolean(m[1]) || / over the music, on the timeline of /.test(head);
  return [...(music ? ["the music"] : []), ...(m[2] !== undefined ? [sayable(m[2]) && m[2] !== ITS_VIDEO ? `${m[2]}'s own sound` : "the video's own sound"] : [])];
}

// A room that changes level part way as a clean's clean.json or a fit's
// cues.json gives it (see clean's levelChange): { at, changes, learnedIn,
// louder, the louder part's room as recorded, at the new loudness, and for
// a fit, lines, the lines laid from it }, each read as it was written, so
// a file from anyone says nothing it does not hold.
function changeOf(r) {
  const num = (x) => typeof x === "number" && Number.isFinite(x);
  const ok = (c) => c && typeof c === "object" && typeof c.up === "boolean" && num(c.at) && (c.till === undefined || num(c.till));
  return {
    at: r.changesAt,
    learnedIn: r.learnedIn === "louder" ? "louder" : "quieter",
    ...(Array.isArray(r.changes) && r.changes.length && r.changes.length <= 4 && r.changes.every(ok) ? { changes: r.changes.map((c) => ({ up: c.up, at: c.at, ...(c.till !== undefined ? { till: c.till } : {}) })) } : {}),
    ...(num(r.louder) && r.louder > -120 && r.louder < 0 ? { louder: r.louder } : {}),
    ...(Array.isArray(r.louderLines) && r.louderLines.length && r.louderLines.length <= 1000 && r.louderLines.every((n) => Number.isInteger(n) && n > 0) ? { lines: r.louderLines } : {}),
    // Not in the track: inside pauses the clean cut, or under no line of
    // the fit (see voice-clean's louderCut and the fit's louderLines).
    ...(r.louderCut === true ? { cut: true, ...(r.louderEnd === true ? { end: true } : {}) } : Array.isArray(r.louderLines) && !r.louderLines.length ? { none: true } : {}),
    // What stays of it where a clean's cuts cut into it or moved it, and
    // where in the track (see voice-clean's louderLeft).
    ...(r.louderCut !== true && leftOf(r.louderLeft) ? { left: leftOf(r.louderLeft) } : {}),
  };
}

// The fit a track is the voice of, its lines laid on the timeline with the
// fit's silence between them, which is no room (see fitRoom): that fit's
// voice.wav, or its mix with nothing under the voice. From the fit's
// cues.json next to it, { lines, room, hum, bed, files }: where each line
// has its words, [{ from, to }] in seconds; the room as the fit read it in
// the take, at the new loudness, or for line files whose rooms are all
// digital silence, that; the hum as the fit read it in the take, at its
// level there, as VOICE.md gives it ({ base, level, notched }), or the one
// it found over line files together and notched out; how far apart the
// quiet moments of music or another sound the fit found under the voice
// in the take were (dB); and whether it was made of line files. null where
// not known. From the mark the fit wrote on the file, which a copy keeps,
// where the lines have their words (null when it names none, see fitRoom),
// whether the hum was left in on request and whether the take had music or
// another sound under the voice. Else null.
function fitOf(file, info = null) {
  if (changedSince(file)) return null;
  let fit = null;
  try {
    fit = JSON.parse(readRegular(path.join(path.dirname(file), "cues.json")));
  } catch {
    fit = null;
  }
  const byCues = fitFromCues(fit, path.basename(file));
  if (byCues !== undefined) return byCues;
  const comment = info && typeof info.comment === "string" ? info.comment : "";
  if (/^voiceoverfit fit: the voice alone, on the timeline of /.test(comment)) {
    const said = markRead(comment);
    return { lines: said.lines, room: null, hum: said.skipped.includes("hum") ? { base: null, level: null, notched: false } : null, bed: said.bed || null, files: false, by: "mark" };
  }
  return null;
}

// What a fit's cues.json (`fit`) says of the file of its that is named
// `name` (see fitOf): undefined where it is no fit's report that names it,
// so the mark the file carries speaks, else null or what it says. A fit
// gives this of the voice.wav it has just written, from the cues.json it
// is about to write, so check's reading of that voice.wav is the one the
// fit's VOICE.md gives (see roomReadOf).
function fitFromCues(fit, name) {
  if (fit && fit.voiceoverfit && fit.kind === "fit" && Array.isArray(fit.lines) && [fit.file, fit.mix, fit.video].includes(name)) {
    const alone = name === fit.file || !(fit.music || (fit.videoSound && !fit.videoSound.left));
    const lines = fit.lines.filter((l) => l && typeof l === "object" && Number.isFinite(l.start) && Number.isFinite(l.end) && l.end >= l.start).map((l) => ({ from: l.start, to: l.end }));
    if (!alone || !lines.length) return null;
    const b = fit.before && typeof fit.before === "object" ? fit.before : {};
    const num = (x) => typeof x === "number" && Number.isFinite(x);
    const h = b.hum && typeof b.hum === "object" && [50, 60].includes(b.hum.base) ? b.hum : null;
    // A hum notched out of line files, and where the fit notched it out of
    // only some of them, as its cues.json keeps the lines it notched
    // (`clean.humLines`), the others, which the hum row names (D28 of the
    // v11 decisions): a line file whose silence the reading takes for a
    // model's is left out of a search over the line files together, and the
    // row passed none while the line laid from it kept the hum.
    // Looked up in a Set, so a cues.json of many lines that names many is
    // read in time linear in them, where a check of 300,000 lines held
    // 79 s with Ctrl-C unheard (v11 round, item 8 of its first rechecks).
    // Line files on two mains have their hums on 50 and on 60 Hz ("50 and
    // 60 Hz", see the fit's cleanSummary), each notched out of the files
    // it was found in (`base` both, in order).
    const humLines = fit.clean && Array.isArray(fit.clean.humLines) && fit.clean.humLines.every((n) => Number.isInteger(n) && n > 0) ? new Set(fit.clean.humLines) : null;
    const unnotched = humLines ? fit.lines.filter((l) => l && l.source && Number.isInteger(l.n) && !humLines.has(l.n)).map((l) => ({ n: l.n, file: sayable(l.source.file) ? l.source.file : null })) : [];
    const said = fit.clean ? String(fit.clean.hum) : "";
    const base = /^(50|60) Hz$/.test(said) ? Number(said.slice(0, 2)) : said === "50 and 60 Hz" ? [50, 60] : null;
    const across = !h && base !== null ? { base, level: null, notched: true, ...(unnotched.length ? { unnotched } : {}) } : null;
    const hum = h ? { base: h.base, level: num(h.level) ? h.level : null, notched: h.notched !== false } : across;
    // The room after the cleaning, or with --no-clean as the take had it.
    const room = fit.clean ? b.roomAfter : b.room;
    // The lines whose file, or the take fitted as one line, held no voice
    // that stands out from the steady sound under it, which the fit laid
    // whole (its before.faint): by their lines where cues.json keeps them,
    // as it does where two line files share a name (`faintLines`), else by
    // a name that is the file of one line alone. A name the files of more
    // than one line share, with no lines kept, gives no line, and the
    // lines are counted (`n` null), where every line whose file had that
    // name was said to have been laid whole, one that was not among them.
    // By a Set of lines and a Map of each name's lines, in time linear in
    // the lines and the names, as the hum's lines are read above.
    const owned = (l) => l && l.source && Number.isInteger(l.n);
    const fileOf = (l) => plainName(l.source.file);
    const byLines = Array.isArray(b.faint) && Array.isArray(b.faintLines) && b.faintLines.length === b.faint.length && b.faintLines.every((n) => Number.isInteger(n) && n > 0);
    const linesOf = new Map();
    for (const l of fit.lines) if (owned(l)) linesOf.set(l.source.file, [...(linesOf.get(l.source.file) || []).slice(0, 1), l]);
    const faintSet = byLines ? new Set(b.faintLines) : null;
    const faint = byLines ? fit.lines.filter((l) => owned(l) && faintSet.has(l.n)).map((l) => ({ n: l.n, file: fileOf(l) })) : Array.isArray(b.faint) ? b.faint.flatMap((name) => { const of = linesOf.get(name) || []; return of.length === 1 ? [{ n: of[0].n, file: fileOf(of[0]) }] : of.length > 1 ? [{ n: null, file: null }] : []; }) : b.faint === true && fit.lines.length === 1 && Number.isInteger(fit.lines[0].n) ? [{ n: fit.lines[0].n, file: null }] : [];
    // The take's own room as the fit read it, null where it was not measured,
    // and where it changes level part way, when and in which part the fit's
    // noise reduction learned it (see clean's levelChange).
    const change = fit.clean && num(b.changesAt) ? changeOf(b) : null;
    // Where the fit read the take's room in the quiet stretch before the
    // first word or after the last, or took its level there, or the line
    // files it read so, by name, with --no-clean too, whose cleaning is no
    // one's to say (see madeBy).
    const edges = edgeFilesOf(b, fit.source) || (num(b.room) && (b.where === "edges" || (b.where === "between" && b.levelFrom === "edges")) && saysEdge(fit.notes) ? {} : null);
    // The room the fit read in its take, where that is the silence an
    // earlier voiceoverfit fit laid between its lines, as a take that was
    // such a fit's track holds it (`before.fitSilence`, D11).
    // The take's room as recorded, as the fit's reading gave it (see the
    // fit's before.roomRecorded): what stands in for the room is digital
    // silence only where that reading took the take's pauses for no sound,
    // else a level, as a quiet room the loudness asked for brings under
    // -100 dBFS (D25 of the v11 decisions).
    return { lines, room: num(room) ? room : null, taken: num(b.room) ? b.room : null, ...(num(b.roomRecorded) ? { recorded: b.roomRecorded } : {}), hum, bed: num(b.bed) ? b.bed : null, files: Boolean(b.files), ...(num(b.underWords) ? { underWords: b.underWords } : {}), ...(faint.length ? { faint } : {}), ...(change ? { change } : {}), ...(edges ? { edges } : {}), ...(["laid", "named"].includes(b.fitSilence) ? { fitSilence: b.fitSilence, ...(Number.isInteger(b.laidLines) && b.laidLines > 0 ? { laidLines: b.laidLines } : {}) } : {}), ...(fit.clean ? {} : { cleaned: false }), by: "cues.json" };
  }
  return undefined;
}

// What a fit's mark says is under the voice, as a fit writes it: the music,
// its video's own sound, given as the video's, or both, or as a mark
// written before marks named no file wrote it, a named video's own sound.
// A mark is in the file, which may come from anyone, and CHECK.md puts what
// it says in its prose (`bed`): anything else, or a name that is not a
// plain one (see plainName and sayable), is another sound. `music` and
// `own` say whether the music and the video's own sound are under it, as
// the mark's form gives them, never its words, as a video named "the music
// video.mp4" has its own sound given as "the music video.mp4's own sound".
function bedNamed(said) {
  const m = /^(?:the music(?: and (.+)'s own sound)?|(.+)'s own sound)$/.exec(said);
  const other = { bed: "another sound", music: false, own: false };
  if (!m) return other;
  const name = m[1] || m[2];
  const parts = { music: m[2] === undefined, own: name !== undefined };
  if (name === ITS_VIDEO) return { bed: m[1] ? "the music and the video's own sound" : "the video's own sound", ...parts };
  if (name !== undefined && !sayable(name)) return other;
  return { bed: said, ...parts };
}

// A plain name that holds no backtick, which would start code in CHECK.md.
const sayable = (name) => plainName(name) !== null && !name.includes("`");

// Whether a run's notes, from its clean.json or cues.json, hold the note on
// a room read in the quiet stretch before the first word or after the last
// (see report's edgeNote), which it gives only where every stretch it read
// the room in lies there by the speech it counts (see clean's edgeRead):
// where it read the room so by its own reading and gave no such note, its
// VOICE.md says no place, and nor does check of what it made.
const saysEdge = (notes) => Array.isArray(notes) && notes.length <= 1000 && notes.some((n) => typeof n === "string" && n.startsWith(EDGE_READ));

// The line files a fit's cues.json says it read the room of at their edges
// (`before.edgeFiles`): { files }, their names, where every one can be said
// here (see sayable), else { count }, as the fit's VOICE.md names them all,
// where a name with a ? or a backtick in it, or a line break, was left out
// and with none left the clause and the way out went with it. Null where
// it names none. Where two of the fit's line files share a name (its
// `source.voice`), as two fits' voice.wav do, each such name is said with
// its line beside it, as cues.json keeps the lines (`before.edgeLines`)
// and VOICE.md says it, "line.wav (line 2)", and with no lines kept they
// are counted, where "line files line.wav and line.wav" named neither.
function edgeFilesOf(b, source = null) {
  const given = Array.isArray(b.edgeFiles) && b.edgeFiles.length <= 1000 ? b.edgeFiles.filter((e) => e && typeof e === "object" && typeof e.file === "string" && e.file.length > 0 && e.file.length <= 4096).map((e) => e.file) : [];
  if (!given.length) return null;
  const voices = source && Array.isArray(source.voice) && source.voice.length <= 1000 ? source.voice : [];
  const shared = (n) => voices.indexOf(n) !== voices.lastIndexOf(n);
  const lines = Array.isArray(b.edgeLines) && b.edgeLines.length === given.length && given.length === b.edgeFiles.length && b.edgeLines.every((n) => Number.isInteger(n) && n > 0) ? b.edgeLines : null;
  if (given.some(shared) && !lines) return { count: given.length };
  const said = given.map((n, i) => (shared(n) ? `${n} (line ${lines[i]})` : n));
  return said.every(sayable) ? { files: said } : { count: given.length };
}

// A fit's lines laid whole (see fitOf's faint) in a clause: by their
// lines, else, where a line is not known, as where two line files share a
// name and cues.json keeps no lines, counted, as VOICE.md names their files.
// The line files a fit notched no hum out of (see fitFromCues): by name
// where each is plain and none shares its name with another of the fit's
// lines, else by line.
// Twelve at most, the rest counted, as a refusal names line files (see
// cues.js's assign), where a cues.json naming 300,000 of them wrote them
// all into the row (v11 round, item 8 of its first rechecks).
// Each name as `say` writes it: as it is for the check's row, which the
// terminal and check.json show, and as CHECK.md writes a name in its own
// sentences (see report's named) for a fix.
const unnotchedSaid = (u, say = String) => {
  const most = (names) => (names.length > 12 ? `${names.slice(0, 12).join(", ")} and ${names.length - 12} more` : list(names));
  return u.every((x) => x.file) && new Set(u.map((x) => x.file)).size === u.length ? (u.length === 1 ? `line file ${say(u[0].file)}` : `line files ${most(u.map((x) => say(x.file)))}`) : u.length === 1 ? `the file of line ${u[0].n}` : `the files of lines ${most(u.map((x) => String(x.n)))}`;
};
// The hum, or the hums, a fit notched out (its `base`, or both of 50 and
// 60 Hz, see fitFromCues), in its sentences.
const humsSaid = (base) => (Array.isArray(base) ? `${list(base.map(String))} Hz hums` : `${base} Hz hum`);
const faintSaid = (f, say = String) => (f.every((x) => Number.isInteger(x.n)) ? (f.length === 1 ? `line ${f[0].n}${f[0].file ? ` (${say(f[0].file)})` : ""}` : `lines ${list(f.map((x) => String(x.n)))}`) : f.length === 1 ? "a line whose file its VOICE.md names" : `${f.length} lines whose files its VOICE.md names`);

// Those files in a clause: by name, else counted, followed by a comma that
// closes the clause the count opens.
const edgeFilesSaid = (e, say = String) => (e.files ? (e.files.length === 1 ? `line file ${say(e.files[0])}` : `line files ${list(e.files.map((n) => say(n)))}`) : e.count === 1 ? "a line file, which its VOICE.md names," : `${e.count} line files, which its VOICE.md names,`);

// A file's name as clean writes it in clean.json, a plain name in the
// clean.json's own folder, else null: clean.json may come from someone else,
// and CHECK.md puts the name in a command. No folder, no character that acts
// on a terminal or that no screen shows (see text's shownWhole), none of the
// characters a Windows name cannot hold, no leading dash,
// which voiceoverfit would read as an option, and neither . nor .., which
// name a folder, where a forged cues.json naming .. as its folder of line
// files had CHECK.md suggest a fit of the folder above, into the fit's
// own (S10 of the round 2 review).
function plainName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && name !== "." && name !== ".." && !/[\/\\"<>|?*]/.test(name) && shownWhole(name) && !name.startsWith("-") ? name : null;
}

// The size and hash a run's report keeps of a file it wrote, by the file's
// name, from its `sums` (see out's writeReport), which keeps every file the
// run wrote. Null where it keeps none of that name: a report that keeps no
// sums at all vouches for no file (see changedSince), where one that kept
// none was taken at its word.
function keptSum(r, name) {
  return r.sums && typeof r.sums === "object" && !Array.isArray(r.sums) && Object.hasOwn(r.sums, name) && typeof r.sums[name] === "string" ? r.sums[name] : null;
}

// Whether a clean.json is of the file beside it as that clean wrote it:
// the file holds the size and hash the clean kept of it (see keptSum). One
// trimmed in place after the clean, or with another recording saved over
// it, was read as what that clean made, the louder part placed by the
// clean's numbers past where it now is, and the fix cleaned the take again
// into that folder, in place of the file as it now is. A clean.json that
// keeps none of it vouches for nothing.
function wroteIt(c, file) {
  const sum = keptSum(c, path.basename(file));
  return sum !== null && holdsSum(file, sum);
}

// The reports that say their run wrote a file, and the size and hash each
// keeps of it (see keptSum), null where it keeps none: the fit's cues.json
// or the clean's clean.json beside it, by the file's name, which names it
// as its voice.wav, a fit's mix.wav or mix.mp4 or a clean's clean.mp4; and
// for musicfit's mix.wav in a fit's music/, the fit's cues.json in the
// folder above it, by music/mix.wav, as that fit's run wrote it too and
// keeps its sum, as claim holds it (D15): changed in place it was said to
// be on its fit's timeline, by that report's word alone.
function sumsOf(file) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const out = [];
  for (const [report, kind] of [["cues.json", "fit"], ["clean.json", "clean"]]) {
    let r = null;
    try {
      r = JSON.parse(readRegular(path.join(dir, report)));
    } catch {
      continue;
    }
    if (!r || !r.voiceoverfit || r.kind !== kind) continue;
    const named = kind === "fit" ? [r.file, r.mix, r.video] : [r.file, r.video && typeof r.video === "object" ? r.video.file : null];
    if (!named.includes(name)) continue;
    out.push({ report, sum: keptSum(r, name) });
  }
  const above = name === "mix.wav" ? fitAbove(file) : null;
  if (above) out.push({ report: "cues.json", above: true, sum: keptSum(above, "music/mix.wav") });
  return out;
}

// The report that says its run wrote that file (see sumsOf), where the file
// no longer holds the size and hash that report keeps of it (see keptSum):
// trimmed or edited in place since, turned up or down, or another recording
// saved over it; or where that report keeps no size and hash of it (see
// keptNone); else null. Such a file is read as a take, or as any video's
// sound where it has a moving picture, and neither that report nor the mark
// it carries is taken for what made it (see timelineOf, fitOf and madeBy),
// where a fit's voice.wav trimmed in place was read as on that fit's
// timeline by its cues.json, its room read in lines whose times the trim
// had moved and its fix running the fit again over the trimmed file, a
// clean's voice.wav changed since was read by the mark it carries, a fit's
// mix.wav or mix.mp4 of the voice alone, trimmed in place, was still read
// on that fit's timeline, its pauses held against nothing, and cleaned
// with that fit's mark and line times written again, and a report that
// kept no sums was taken at its word. A fit's mix with music or the video's
// sound under the voice, musicfit's music/mix.wav among them, is checked as
// that fit's mix all the same (see madeOn). A copy away from its report,
// known by its mark alone, cannot tell.
function changedSince(file) {
  for (const { report, sum } of sumsOf(file)) if (sum === null || !holdsSum(file, sum)) return report;
  return null;
}

// Whether the report changedSince names keeps no size and hash of the file
// at all, as no report voiceoverfit writes does: CHECK.md and VOICE.md say
// that, not that the file changed.
function keptNone(file, report) {
  const by = sumsOf(file).find((x) => x.report === report);
  return Boolean(by) && by.sum === null;
}

// The files a check, a clean or a fit reads a track by, hashed before they
// are read, without holding the main thread (see cues' heldSum), so the
// look of changedSince, which holds it, finds each sum read already: the
// track by the sum each report that names it keeps of it (see sumsOf). A
// long mix.mp4 read in one go held a stop off for as long as it took.
async function primeSums(file) {
  for (const { sum } of sumsOf(file)) if (sum !== null) await heldSum(file, sum);
}

// Whether a file is known to come from a voiceoverfit fit, as a track that
// holds the silence a fit lays between its lines, and how sure that is:
// "laid" where it carries a fit's mark, which an edit keeps, as a fit's
// track and a clean of one that kept its timing do, or a fit's cues.json
// beside it names it (its voice.wav, mix.wav or mix.mp4) and it holds what
// that fit wrote; "named" where that cues.json names it but it changed
// since and carries no fit's mark, as another recording saved over it can
// be, so its silence can be its own; or what the clean.json beside it says
// its clean found of the file it cleaned (`room.fitSilence`), "named"
// where it changed since that clean wrote it. Null for any other file.
// Where such a track is read as a take, as one changed since is, the
// reading can take that silence for its room (see laidByFit).
function fromFit(file, info = null) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const read = (n) => {
    try {
      return JSON.parse(readRegular(path.join(dir, n)));
    } catch {
      return null;
    }
  };
  const m = info && typeof info.comment === "string" ? MARK.exec(info.comment) : null;
  if (m && m[1] === "fit") return "laid";
  const fit = read("cues.json");
  if (fit && fit.voiceoverfit && fit.kind === "fit" && [fit.file, fit.mix, fit.video].includes(name)) return changedSince(file) === "cues.json" ? "named" : "laid";
  const c = read("clean.json");
  // Its voice.wav, or its clean.mp4, which holds the same sound under the
  // picture (D20 of the v9 decisions: clean.mp4 was read as any video's
  // cleaned sound, whatever that clean found).
  const own = Boolean(c) && (c.file === name || Boolean(c.video && typeof c.video === "object" && c.video.file === name));
  if (c && c.voiceoverfit && c.kind === "clean" && own && c.room && ["laid", "named"].includes(c.room.fitSilence)) return changedSince(file) === "clean.json" ? "named" : c.room.fitSilence;
  // What a clean of a fit's track cut in time made, or of a fit's mix.mp4
  // of the voice alone: it keeps what is left of that fit's silence, and no
  // fit's mark (see voice-clean's fitGaps).
  if (c && c.voiceoverfit && c.kind === "clean" && own && c.room && c.room.fitGaps === true) return changedSince(file) === "clean.json" ? "named" : "laid";
  return null;
}

// How many lines the voiceoverfit fit whose silence a track known to come
// from a fit (see fromFit) can hold laid, as a report the kit wrote that
// still vouches for the track says: the fit's cues.json beside it that
// names it, or the clean.json beside it, which keeps that count of the
// file it cleaned (`room.laidLines`), each while the track holds the size
// and hash that report keeps of it (see changedSince); null where none
// does. A fit that laid one line laid no silence between its lines: the
// reports say the silence between them is that fit's only where it laid
// more (see report's fitSilenceSaid), where they said so of a fit on one
// cue whose only pauses were a mute inside its line (v10 round). A track
// trimmed or edited since keeps the fit's mark and its report's list of
// lines, which no longer tell what the track holds: so the mark alone, and
// a report that no longer vouches for the track, give no count, where a
// two-line fit's voice.wav cut to its first line was said to hold silence
// a fit laid between its lines (D26 of the v11 decisions).
function laidLinesOf(file, info = null) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const read = (n) => {
    try {
      return JSON.parse(readRegular(path.join(dir, n)));
    } catch {
      return null;
    }
  };
  const fit = read("cues.json");
  if (fit && fit.voiceoverfit && fit.kind === "fit" && [fit.file, fit.mix, fit.video].includes(name)) return changedSince(file) || !Array.isArray(fit.lines) ? null : fit.lines.filter((l) => l && typeof l === "object" && Number.isFinite(l.start) && Number.isFinite(l.end)).length;
  const c = read("clean.json");
  const own = Boolean(c) && (c.file === name || Boolean(c.video && typeof c.video === "object" && c.video.file === name));
  if (c && c.voiceoverfit && c.kind === "clean" && own && c.room && (["laid", "named"].includes(c.room.fitSilence) || c.room.fitGaps === true)) return !changedSince(file) && Number.isInteger(c.room.laidLines) && c.room.laidLines > 0 ? c.room.laidLines : null;
  return null;
}

// The take a voice.wav was cleaned from, when clean.json next to it says
// so: the fixes then clean that take again, not the voice cleaned once. A
// still picture over a recording is such a take too, and the clean.mp4 made
// of it is its voice.wav under that picture.
function cleanedFrom(file) {
  try {
    const c = JSON.parse(readRegular(path.join(path.dirname(file), "clean.json")));
    const still = Boolean(c && c.video && c.video.still);
    return c && c.voiceoverfit && c.kind === "clean" && (!c.video || still) && [c.file, still ? c.video.file : null].includes(path.basename(file)) && wroteIt(c, file) && sealed(c, "clean.json") && sayable(c.input) ? c.input : null;
  } catch {
    return null;
  }
}

// Whether a report a run wrote still holds what it wrote: it keeps the
// size and hash of its own text as its run wrote it (see out's sealOf).
// One edited since vouches for nothing, and nothing it says goes into a run
// this check suggests, where a clean.json whose words and folder were
// edited by hand chose what the clean CHECK.md suggested read and where it
// wrote (V32 of the injection audit).
function sealed(r, name) {
  const kept = keptSum(r, name);
  return kept !== null && kept === sealOf(r, name);
}

// The settings a clean.json says its clean was given, each held to what
// clean takes, else null: clean.json may come from someone else, and
// CHECK.md goes by them and puts them in a run it suggests. The words file
// is kept only as a plain name beside the take (see plainName), as clean
// writes one in the take's folder; a path that goes up or down a folder is
// kept as none (`plain` false), and that clean is not given again (see
// againAt), where `..` led the run CHECK.md suggested to /etc/passwd
// (V32 of the injection audit, kit-lessons 3.14). The folder is held to
// the name of the checked file's own (see againAt), which no other name
// passes, `..` that led that run to a folder elsewhere on the disk among
// them, so no other look at it is kept (T8 of the round 1 review). A
// `video` can have been given no bound for its pauses, and the stretches
// of --cut and --keep are what the reader of the two takes (see
// stretchesKept).
function cleanSettings(s, { video = false } = {}) {
  if (!s || typeof s !== "object") return null;
  const num = (x, lo, hi) => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
  if (!num(s.lufs, -40, -5) || !(num(s.maxPause, 0, 10) || (video && s.maxPause === null)) || !num(s.maxSpeed, 1, 1.25)) return null;
  if (s.length !== null && !num(s.length, 1, 4 * 3600)) return null;
  if (!Array.isArray(s.skip) || !s.skip.every((k) => STEPS.includes(k))) return null;
  const stretches = stretchesKept(s);
  if (!stretches) return null;
  const tracks = tracksKept(s);
  if (tracks === null) return null;
  const words = s.words === null ? null : plainName(s.words);
  const out = typeof s.out === "string" && s.out ? s.out : null;
  return { lufs: s.lufs, maxPause: s.maxPause, length: s.length, maxSpeed: s.maxSpeed, words, ...(s.words ? { hadWords: true } : {}), ...stretches, ...tracks, out, skip: [...new Set(s.skip)], plain: (s.words === null || words !== null) && out !== null };
}

// The sound tracks a report's settings say its run was asked for, as their
// text ({ soundTracks }, or {} for none), or null for what names none.
function tracksKept({ soundTracks = null }) {
  if (soundTracks === null) return {};
  const asked = typeof soundTracks === "string" ? tracksAsked(soundTracks) : null;
  return asked && { soundTracks: tracksText(asked) };
}

// The stretches a clean.json says its clean was given for --cut and --keep,
// each as the text its own reader gives back for it, or null for none; null
// where that reader takes one of them for no list of stretches, or would
// refuse the two together.
function stretchesKept({ cut = null, keep = null }) {
  if (![cut, keep].every((text) => text === null || typeof text === "string")) return null;
  try {
    const cuts = cut === null ? null : readStretches("--cut", [cut]);
    const keeps = keep === null ? null : readStretches("--keep", [keep]);
    if (cuts && keeps) refuseBoth(cuts, keeps);
    return { cut: cuts && cuts.text, keep: keeps && keeps.text };
  } catch {
    return null;
  }
}

// The clean that made `file` as a run can be made again (`again`): its
// settings with the take (or video) it was given, its words file and its
// folder where the kit finds them itself, by the clean.json beside the
// file: its folder is the one the file is in, of the name its settings
// give, and the take of the name it gives and its words file sit
// in the folder that one is in, each a regular file there. Else its
// settings name no file and `again` is false: no run of that clean is
// suggested. A clean.json that does not hold its own sum as that clean
// wrote it (see sealed) vouches for nothing, and its settings are none.
function againAt(made, c, file) {
  const s = made.settings;
  if (!s) return made;
  if (!sealed(c, "clean.json")) return { ...made, settings: null };
  const { plain, ...given } = s;
  const none = { ...made, settings: { ...given, words: null, out: null, again: false } };
  if (!plain || !sayable(c.input)) return none;
  const out = path.dirname(path.resolve(file));
  if (given.out !== path.basename(out)) return none;
  const at = path.dirname(out);
  const regular = (p) => {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    return Boolean(st) && st.isFile();
  };
  const take = path.join(at, c.input);
  const words = given.words === null ? null : path.join(at, given.words);
  if (!regular(take) || (words !== null && !regular(words))) return none;
  return { ...made, settings: { ...given, take, words, out, again: true } };
}

// The fit that made a track, as a run that can be made again: the options
// report's fitParams writes a fit's parameters from, as VOICE.md writes
// them from the fit itself, and the fit's folder (`out`), where the fit's
// cues.json in that folder (`dir`) vouches for each file and setting that
// fit was given. It still holds its own sum (see sealed). Its voice, the
// take or each line file a regular file and a folder of line files a
// folder, none of them a link, sits by the plain names it gives in the
// folder `dir` is in, and so does its cues file, each where the hash it
// keeps of where that fit's inputs were says (see out's jobOf), or cues
// typed in are the times its lines give, by that hash. Its script, a file
// there by the name it gives or words typed in, holds the words its lines
// give, each on the cue its line is on, and its video sits by the name it
// gives in that folder, where it says that fit had it. A fit given music
// or a words file, whose paths its cues.json keeps no trace of, a fit of
// one line, where a words file leaves none, and a fit on an earlier fit's
// mix are not given again: null, and the fixes say the fit again in words,
// where they gave it as a flag to add to a run they did not give (D4 of
// the round 1 review).
function fitAgainAt(dir) {
  let f;
  try {
    f = JSON.parse(readRegular(path.join(dir, "cues.json")));
  } catch {
    return null;
  }
  if (!f || !f.voiceoverfit || f.kind !== "fit" || !sealed(f, "cues.json")) return null;
  const s = f.source && typeof f.source === "object" ? f.source : {};
  const job = s.job && typeof s.job === "object" ? s.job : null;
  const lines = Array.isArray(f.lines) ? f.lines : [];
  if (!job || f.music || ["words", "one line"].includes(s.split) || s.ownVoice || (f.videoSound && f.videoSound.fitMix)) return null;
  if (!lines.length || !lines.every((l) => l && Number.isInteger(l.cue) && Number.isFinite(l.cueTime))) return null;
  const at = path.dirname(dir);
  const kind = (name) => {
    const st = plainName(name) === null ? null : fs.lstatSync(path.join(at, name), { throwIfNoEntry: false });
    return !st ? null : st.isFile() ? "file" : st.isDirectory() ? "folder" : null;
  };
  // The voice: one take or line files by their names, or a folder of them.
  const folder = typeof s.voice === "string";
  const names = folder ? [s.voice] : Array.isArray(s.voice) ? s.voice : [];
  if (!names.length || !names.every((n) => kind(n) === (folder ? "folder" : "file"))) return null;
  const inputs = names.map((n) => path.join(at, n));
  if (jobOf(inputs, dir) !== job.voice) return null;
  // The cues: a file, or the times typed in, one a cue.
  let cues;
  if (s.cues === "--cues") {
    const byCue = new Map(lines.map((l) => [l.cue, l.cueTime]));
    const times = [...byCue.keys()].sort((a, b) => a - b).map((k) => byCue.get(k));
    if (jobOf([times], dir) !== job.cues) return null;
    cues = times.join(",");
  } else if (kind(s.cues) === "file" && jobOf([path.join(at, s.cues)], dir) === job.cues) cues = path.join(at, s.cues);
  else return null;
  // The script: none where the cues file gave the words, else words that
  // read back as the lines' own, on their cues.
  let script;
  if (![null, undefined, "the step notes", "the cues' text"].includes(s.script)) {
    const tagged = s.lines === "tags";
    if (typeof s.script !== "string" || !lines.every((l) => typeof l.text === "string" && l.text)) return null;
    // The lines' words as they are read today, as a screen shows them, as a
    // fit before 0.2.6 kept the characters it does not (see text's wordsOf)
    // and a cues.json can come from anyone: the run this gives held a
    // sentence no screen shows as escapes.
    const said = asWhole(lines.map((l) => ({ cue: l.cue, text: partOf(l.text.replace(/\s+/g, " ")).replace(/ +/g, " ").trim() })), "text");
    // Words typed in past the bound go in no run (see report's
    // SCRIPT_MOST): the fit again is said in words.
    if (s.script === "--script") script = scriptOf(said, tagged);
    else script = kind(s.script) === "file" && readsAs(path.join(at, s.script), said, tagged) ? path.join(at, s.script) : null;
    if (script === null || (s.script === "--script" && script.length > SCRIPT_MOST)) return null;
  }
  // The video, beside the fit's folder where it says that fit had it.
  let video;
  if (s.videoFile !== null && s.videoFile !== undefined) {
    if (s.videoAt !== `../${s.videoFile}` || kind(s.videoFile) !== "file") return null;
    video = path.join(at, s.videoFile);
  }
  // Its settings, each held to what a fit takes.
  const set = f.settings && typeof f.settings === "object" ? f.settings : {};
  const num = (x, lo, hi) => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
  if (!num(set.lead, 0, 2) || !num(set.gap, 0, 2) || !num(set.maxSpeed, 1, 1.25) || !num(set.duck, 0, 40)) return null;
  if (f.clean !== null && (!f.clean || typeof f.clean !== "object")) return null;
  const tracks = tracksKept(set);
  if (tracks === null) return null;
  const kept = set.pauses === "kept" ? ["pauses"] : [];
  const skip = f.clean === null ? kept : STEPS.filter((k) => stepsOf(f.clean.skipped).includes(k) || kept.includes(k));
  // The video's own sound left out on request, or kept under a voice that
  // is that sound, which leaves it out unless asked to keep it.
  const sound = !f.videoSound || typeof f.videoSound !== "object" ? null : f.videoSound.left === true ? (f.videoSound.why === "asked" ? "drop" : null) : s.fromVideo === true ? "duck" : null;
  return {
    inputs,
    cues,
    ...(script !== undefined ? { script } : {}),
    ...(video ? { video } : {}),
    // With no video, the length that fit's timeline had.
    ...(!video && num(f.length, 1, 1800) ? { length: f.length } : {}),
    lead: set.lead,
    gap: set.gap,
    maxSpeed: set.maxSpeed,
    duck: set.duck,
    ...(sound ? { videoSound: sound } : {}),
    ...(tracks.soundTracks ? { soundTracks: tracksAsked(tracks.soundTracks) } : {}),
    ...(num(f.fps, 1, 240) ? { fps: f.fps } : {}),
    skip,
    ...(f.clean === null ? { noClean: true } : {}),
    out: dir,
  };
}

// What check.json keeps of the runs CHECK.md gives: the clean that made the
// track (`made`, see againAt) and the fit that made it (`fit`, see
// fitAgainAt) with their paths given from the folder the check was started
// in, as CHECK.md gives them (see report's fromStart), where it kept them
// whole, the worker's job folder of a hosted job among them. Nothing opens
// a file by them: CHECK.md is written from this same record, and a later
// run reads of a check.json only its kind, the name of the file it checked
// and the files it lists with their sums (see checkDir and out's claim).
function madeKept(made) {
  const s = made && made.settings;
  if (!s || !s.again) return made;
  return { ...made, settings: { ...s, take: fromStart(s.take), words: s.words === null ? null : fromStart(s.words), out: fromStart(s.out) } };
}
function fitKept(fit) {
  return {
    ...fit,
    inputs: fit.inputs.map(fromStart),
    cues: typedCues(fit.cues) ? fit.cues : fromStart(fit.cues),
    ...(typeof fit.script === "string" && !/\n/.test(fit.script) ? { script: fromStart(fit.script) } : {}),
    ...(fit.video ? { video: fromStart(fit.video) } : {}),
    out: fromStart(fit.out),
  };
}

// The rate a fit counts a video's frames at with no --fps, and whether that
// rate varies (`varies`): one rule for the fit (see voice-fit's planFit) and
// for the check's fit again, where the check kept a copy of the rule that
// left out the raw DV's case (W6 of the whole review). A video whose frame
// rate varies (a screen recording, often) is counted at its nominal rate,
// the one an editor conforms it to. A raw DV runs at its header's one
// rate, which ffprobe gives as its nominal rate beside an average of 60000
// frames a second for every raw DV, so it is counted at that rate and its
// rate does not vary, where a fit said a DV changed its rate as it played
// (O7 of the final verify). `rate` is to a thousandth, null where ffprobe
// gives none; `info` is ffprobe's reading of `file` (see ffmpeg's probe).
function frameRate(info, file) {
  const v = info && info.video;
  if (!v) return { rate: null, varies: false };
  const constant = Boolean(v.baseFps) && formatOf(file) === "dv";
  const varies = !constant && Boolean(v.baseFps && v.fps && Math.abs(v.baseFps - v.fps) / v.baseFps > 0.01);
  const fps = varies || constant ? v.baseFps : v.fps;
  return { rate: fps ? Math.round(fps * 1000) / 1000 : null, varies };
}

// A video's frame rate as a fit counts at it with no --fps (see frameRate),
// where voiceoverfit counts frames at it, 1 to 240, else null, and null
// where ffprobe cannot read it now. Opened as a file of its own, as
// fitAgainAt found it, and held as every file the run reads.
async function videoRate(file) {
  try {
    const { rate } = frameRate(await probe(file, { follow: false, hold: true, unheard: true }), file);
    return counts(rate) ? rate : null;
  } catch {
    return null;
  }
}

// The steps a report says its run left out on request, the kit's own step
// names alone, in the kit's order: a clean.json or a fit's cues.json may
// come from anyone, and a clean writes these steps into the mark of what it
// makes (see voice-clean's fitMark), where a cues.json's words went into
// ffmpeg's command line and the tag as they were (V16 of the injection
// audit).
const stepsOf = (said) => (Array.isArray(said) ? STEPS.filter((k) => said.includes(k)) : []);

// What a clean's clean.json (`c`) says of the clean that made a track, for
// check's reading of it and its fixes (see madeBy), and for that clean's own
// reading of what it wrote before it writes that clean.json (see
// roomReadOf).
function cleanMade(c) {
  const down = c.denoise && Number(c.denoise.roomDown);
  const notched = Boolean(c.hum && Array.isArray(c.hum.notched) && c.hum.notched.length);
  const left = c.hum && Array.isArray(c.hum.notched) && !c.hum.notched.length && [50, 60].includes(c.hum.base) ? { base: c.hum.base, level: Number.isFinite(c.hum.before) ? c.hum.before : null } : null;
  // Where that clean read the room, by its own four words alone: any text
  // there went into check.json and the JSON output as it stood, where the
  // same field of a fit's report was held to its words (kit-lessons 3.14).
  const where = c.room && ["between", "edges", "ends", "lines"].includes(c.room.where) ? c.room.where : null;
  // The digital silence a fit read in its take or line files, which a
  // clean of the fit's track kept as its room (see voice-clean's byFit).
  const byFit = c.room && ["line files", "take"].includes(c.room.byFit) && Number.isFinite(c.room.cleanedTake) && c.room.cleanedTake <= -100 ? c.room.byFit : null;
  // Where that clean read the take's words as recorded, over a room that
  // changes level part way, or where it took a click or a keystroke for no
  // word, where they are in what it made (see voice-clean's
  // asRecordedWords and its wordsKept).
  const spans = c.speech && (c.speech.asRecorded === true || c.speech.roomChanges === true || c.speech.clicks === true) && Array.isArray(c.speech.spans) && c.speech.spans.every((x) => Array.isArray(x) && x.length === 2 && Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[1] >= x[0]) ? c.speech.spans : null;
  // Read at the take's edges, or given the level of a stretch there (see
  // clean's edgeFloor), and whether its noise reduction learned its noise
  // there.
  const levelFrom = where === "between" && c.room && c.room.levelFrom === "edges";
  // Read there by its reading, but given no place by its report, as no
  // stretch it read the room in lay before the first word or after the
  // last of the speech it counts (see saysEdge).
  const unsaid = (where === "edges" || levelFrom) && !saysEdge(c.notes);
  // A version that cut no video in time gives a bound for the pauses of one
  // all the same, and says nowhere whether it cut it.
  const video = Boolean(c.video && typeof c.video === "object" && !c.video.still);
  const given = cleanSettings(c.settings, { video });
  const settings = given && video && typeof c.video.cut !== "boolean" ? { ...given, maxPause: null } : given;
  // How short it made the pauses, by --max-pause or to fit --length. A
  // version that knew no --keep left no soft end of a word beside one either.
  const cutTo = settings && c.settings.keep !== undefined ? [c.pauses && c.pauses.max, c.fit && c.fit.pauses].filter((x) => Number.isFinite(x) && x > 0) : [];
  return { by: "clean", ...(unsaid ? { edgeUnsaid: true } : {}), ...((where === "edges" || levelFrom) && c.denoise && c.denoise.atEdge === true ? { atEdge: true } : {}), ...(levelFrom ? { levelFrom: "edges" } : {}), source: sayable(c.input) ? c.input : null, skipped: stepsOf(c.skipped), denoised: Boolean(c.denoise), ...(c.denoise && c.denoise.left === true ? { left: true } : {}), ...(c.denoise && Number.isInteger(c.denoise.passes) && c.denoise.passes > 1 && c.denoise.left !== true ? { passes: c.denoise.passes } : {}), roomDown: Number.isFinite(down) ? down : null, notched, ...(notched && [50, 60].includes(c.hum.base) ? { notchedBases: [c.hum.base] } : {}), ...(left ? { leftHum: left } : {}), ...(c.uneven === true ? { uneven: true } : {}), where, ...(c.room && c.room.near === true ? { near: true } : {}), ...(c.room && Number.isFinite(c.room.changesAt) ? { roomChanges: true, change: changeOf(c.room) } : {}), ...(c.room && Number.isFinite(c.room.rise) && c.room.rise > 4 && c.room.rise < 40 ? { rise: c.room.rise } : {}), ...(byFit ? { byFit } : {}), ...(c.room && ["laid", "named"].includes(c.room.fitSilence) ? { fitSilence: c.room.fitSilence, ...(c.room.fitFiles === true ? { fitFiles: true } : {}), ...(Number.isInteger(c.room.laidLines) && c.room.laidLines > 0 ? { laidLines: c.room.laidLines } : {}) } : {}), ...(spans && spans.length ? { spans } : {}), cleanedTake: c.room && Number.isFinite(c.room.cleanedTake) ? c.room.cleanedTake : null, ...(c.room && Number.isFinite(c.room.bed) ? { bed: c.room.bed } : {}), ...(cutTo.length ? { pausesTo: Math.min(...cutTo), ...(c.fit && c.fit.softEnds === "cut" ? { softCut: true } : {}) } : {}), settings };
}

// What made a track, when a voiceoverfit run did and cleaned it, and what
// that cleaning did: clean (its clean.json is next to the track), or a fit
// (its cues.json), else what the mark on the file says, which says no more.
// `skipped` are the steps --skip left out, `denoised` and `roomDown` (dB)
// what its noise reduction did, `notched` whether it notched out a hum
// (null when that is not known), `notchedBases` the bases of the hums it
// notched out, as its report gives them, and `leftHum` a hum clean found
// and left in on request ({ base, level }, its level in the take). A fit given
// --no-clean cleaned nothing, as its cues.json or its mark says, and a
// fit's mix with music or the video's sound under the voice is the fit's
// to make again: neither is here.
function madeBy(file, info = null) {
  // Changed since the run that wrote it, it is a take, whatever mark it
  // carries (see changedSince).
  if (changedSince(file)) return null;
  const dir = path.dirname(file);
  const name = path.basename(file);
  const read = (n) => {
    try {
      return JSON.parse(readRegular(path.join(dir, n)));
    } catch {
      return null;
    }
  };
  const c = read("clean.json");
  if (c && c.voiceoverfit && c.kind === "clean" && [c.file, c.video && c.video.file].includes(name) && wroteIt(c, file)) return againAt(cleanMade(c), c, file);
  const f = read("cues.json");
  if (f && f.voiceoverfit && f.kind === "fit" && [f.file, f.mix, f.video].includes(name)) {
    const bed = name !== f.file && (f.music || (f.videoSound && !f.videoSound.left));
    if (!f.clean || bed) return null;
    const b = f.before || {};
    const steps = Array.isArray(f.clean.steps) ? f.clean.steps : [];
    const down = Number(b.room) - Number(b.roomAfter);
    // The noise reduction ran when a step says so: it took the room down,
    // or left it no quieter. Line files give the most it came down in any
    // of them, a take its own figure.
    const fromFiles = Number(f.clean.roomDown);
    const roomDown = Number.isFinite(down) ? r1(down) : Number.isFinite(fromFiles) ? r1(fromFiles) : null;
    const target = f.loudness && typeof f.loudness.target === "number" && f.loudness.target >= -40 && f.loudness.target <= -5 ? f.loudness.target : null;
    // A noise reduction left out for leaving a loud room as it was ran too.
    const left = steps.some((x) => /^Left out the noise reduction/.test(x));
    // Where the fit read the take's room, and read at its edges, or with its
    // level taken from a stretch there, whether its noise reduction learned
    // its noise there; line files read so, by name, from `edgeFiles`.
    const where = ["between", "edges", "ends"].includes(b.where) ? b.where : null;
    const levelFrom = where === "between" && b.levelFrom === "edges";
    const unsaid = (where === "edges" || levelFrom) && !saysEdge(f.notes);
    const files = edgeFilesOf(b, f.source);
    // The bases of the hums it notched out, as its cleaning names them
    // ("50 Hz", or "50 and 60 Hz" of line files on two mains), else as it
    // read the take's.
    const humSaid = typeof f.clean.hum === "string" ? f.clean.hum : "";
    const notchedBases = /^(50|60) Hz$/.test(humSaid) ? [Number(humSaid.slice(0, 2))] : humSaid === "50 and 60 Hz" ? [50, 60] : b.hum && b.hum.notched && [50, 60].includes(b.hum.base) ? [b.hum.base] : null;
    // A fit of line files, whose VOICE.md gives the drop in its step, where
    // that of one take gives the room before and after in a row instead.
    return { by: "fit", ...(b.files ? { lineFiles: true } : {}), ...(unsaid ? { edgeUnsaid: true } : {}), skipped: stepsOf(f.clean.skipped), denoised: steps.some((x) => /room noise|noise reduction/i.test(x)), ...(left ? { left: true } : {}), ...(where ? { where } : {}), ...(levelFrom ? { levelFrom: "edges" } : {}), ...((where === "edges" || levelFrom) && f.clean.atEdge === true ? { atEdge: true } : {}), ...(files ? (files.files ? { edgeFiles: files.files } : { edgeCount: files.count }) : {}), roomDown, notched: Boolean(f.clean.hum) || Boolean(b.hum && b.hum.notched), ...(notchedBases ? { notchedBases } : {}), ...(f.clean.uneven === true ? { uneven: true } : {}), ...(Number.isFinite(b.bed) ? { bed: b.bed } : {}), ...(target !== null ? { lufs: target } : {}) };
  }
  // A mark says no more than whose it is, and of a fit's what --skip left
  // out of its cleaning, and whether it cleaned at all.
  const m = info && MARK.exec(info.comment || "");
  if (m && !/ the voice over /.test(info.comment)) {
    const said = m[1] === "fit" ? markRead(info.comment) : null;
    if (said && !said.cleaned) return null;
    const of = /^voiceoverfit clean: the sound of (.+), on its timeline$/.exec(info.comment);
    // A clean's mark says "the sound of its video", which names no file
    // (kit-lessons 3.16): no source then; a mark written before names it.
    return { by: m[1], source: of && sayable(of[1]) && of[1] !== ITS_VIDEO ? of[1] : null, skipped: said ? said.skipped.filter((k) => STEPS.includes(k)) : [], denoised: null, roomDown: null, notched: null };
  }
  return null;
}

// The fit a file in its music/ folder belongs to: the fit's cues.json in
// the folder above, with music, and musicfit's own cues.json in music/, as
// a fit leaves them. null for any other file.
function fitAbove(file) {
  const dir = path.dirname(path.resolve(file));
  if (path.basename(dir) !== "music") return null;
  const read = (at) => {
    try {
      return JSON.parse(readRegular(at));
    } catch {
      return null;
    }
  };
  const fit = read(path.join(path.dirname(dir), "cues.json"));
  if (!fit || !fit.voiceoverfit || fit.kind !== "fit" || !fit.music) return null;
  const own = read(path.join(dir, "cues.json"));
  return own && own.musicfit ? fit : null;
}

// The folder a check writes to without --out: check-<name>/ next to the
// file; where that holds the check of another file, check-<name>-<extension>/
// for an extension of letters and digits alone, eight at most (mix.mp4's
// check-mix-mp4/ beside mix.wav's check-mix/ in a fit's folder), and where
// that is taken too, or the extension is any other, the first of
// check-<name>-2/, -3/ and on that holds no check of another file. A file
// in a fit's music/ is checked next to that folder, as check-music-<name>/
// in the fit's folder, so music/ keeps to musicfit's own files. The name
// takes nothing from the file's name but letters and digits (see slug),
// and a name cut short ends in a short hash of the whole name, so two files
// whose names part only past the cut take folders of their own
// (kit-lessons 3.15), and no line break, escape or shell character of an
// extension goes into it,
// where they went in as they were and a long extension failed the run at
// its end with ENAMETOOLONG (V36 of the injection audit), and it stays
// within 255 bytes. A link or a file where a folder of these names would
// go is passed by, so a check writes through no link it did not make.
function checkDir(file) {
  const dir = path.dirname(file);
  const base = fitAbove(file) ? path.join(path.dirname(dir), `check-music-${slug(file, { hash: true })}`) : path.join(dir, `check-${slug(file, { hash: true })}`);
  const name = path.basename(file);
  const free = (at) => {
    let s;
    try {
      s = fs.lstatSync(at, { throwIfNoEntry: false });
    } catch {
      // A path the system takes not, as one past PATH_MAX: free here, and
      // refused before any work by its length (out's writable).
      return true;
    }
    if (!s) return true;
    if (!s.isDirectory() || s.isSymbolicLink()) return false;
    let earlier = null;
    try {
      earlier = JSON.parse(readRegular(path.join(at, "check.json")));
    } catch {
      return true;
    }
    return !(earlier && earlier.voiceoverfit && earlier.kind === "check" && typeof earlier.file === "string" && earlier.file !== name);
  };
  const ext = path.extname(name).replace(/^\./, "").toLowerCase();
  // Within 255 bytes as it is: check-music- and a slug of 60 UTF-16 units,
  // three bytes each at most, -, eight letters (T8 of the round 1 review).
  const named = /^[a-z0-9]{1,8}$/.test(ext) ? [`${base}-${ext}`] : [];
  const tries = [base, ...named, ...Array.from({ length: 98 }, (_, k) => `${base}-${k + 2}`)];
  return tries.find(free) || base;
}

// A hum's lines in words: each of them when there are four or fewer, else
// how many and from where to where, as clean's step gives its notches.
function humLines(lines) {
  const hz = lines.map((h) => h.hz);
  if (hz.length <= 4) return `${plural(hz.length, "line", "lines")} (${list(hz.map(String))} Hz)`;
  return `${hz.length} lines from ${hz[0]} to ${hz[hz.length - 1]} Hz`;
}

// What check can tell before any sound is read: the track and the folder.
// The dry run makes the same.
async function planCheck(input, options = {}) {
  const file = path.resolve(input);
  const name = path.basename(file);
  // musicfit's fit of the music for a fit is the music alone: there is no
  // voice in it to check, and musicfit's FIT.md says how loud it is.
  if (name === "fitted.wav" && fitAbove(file)) {
    throw new ArgumentError(`${name} is musicfit's fit of the music for the fit in the folder above it: the music alone, with no voice to check. musicfit's FIT.md next to it says how it was fitted and how loud it is; check that fit's mix.wav for the voice over the music, or its voice.wav for the voice.`);
  }
  const info = await probe(file, { ...GIVEN, tracks: options.soundTracks, unheard: options.dryRun });
  if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${name}${otherTracks(info)}`);
  // A folder of its own, next to the file: launch-film check writes check/.
  const dir = options.out || checkDir(file);
  return { file, name, info, dir, links: linkNotes([file]), plan: await claim(dir, { kind: "check", inputs: [file] }) };
}

// A room that changes level part way and whose louder part sits within
// about 12 dB of the voice, where its pauses read as speech, as the reading
// of a track tells it: read at two levels, louder between the first word and
// the last and near the voice there (see clean's changeBetween). Its louder
// part's level there, read in its own quiet stretches as the room tone is
// read in the quieter part's. Null where the reading holds one room, or its
// louder part sits further under the voice, where its pauses read as
// pauses: a room that comes on and goes off more than once is read as one
// room, and a hum that comes on part way can read as such a room's louder
// part far under the voice.
function roomChange(a) {
  const sp = a.spoken;
  if (!sp || !sp.rooms || a.bed || a.underWords || a.lines) return null;
  const c = changeBetween(a);
  if (!c || !c.near) return null;
  return { louder: c.level, ...(c.pauses !== undefined ? { pauses: c.pauses } : {}) };
}

// What check's reading of a track (see clean's analyse) is told by the
// report of the run that made it (`made`, see madeBy): where that clean
// read its room, the level it read there, the sound under the voice it
// found, and how it read its pauses.
// What a clean made of a take whose room sat within NEAR_VOICE dB of its
// voice, as its clean.json says, has its pauses read as clean read those
// it cut, held to the room its noise reduction took down (see speech's
// `wasNear`).
// What a clean made of a take whose room it read between the words, with
// no music or another sound under the voice found there, by running
// ffmpeg 4.4's noise reduction more than once over its own output, is no
// music either: those runs leave the pauses uneven, which the test for
// music under the voice would take for it.
function readOptions(made) {
  const clean = Boolean(made && made.by === "clean");
  return {
    roomAt: clean ? made.where : null,
    roomNear: clean ? made.cleanedTake : null,
    madeBed: clean && Number.isFinite(made.bed) ? made.bed : null,
    madeQuiet: clean && made.where === "between" && made.passes > 1 && !Number.isFinite(made.bed),
    wasNear: clean && Boolean(made.near),
    madeRise: clean && made.rise ? made.rise : null,
  };
}

// The room check's row gives a track, from its reading (`a`, see clean's
// analyse) and the report of the run that made it (`made`): `room`, dB,
// at most -100 for digital silence, or null where the row says not
// measured or the track holds no voice, with what it was read from.
// A fit's lines may hold no steady pause to hear the room in, or a hum
// the fit left in with no pause to tell the room from it: the room as the
// fit read it in the take, or in line files whose rooms were all digital
// silence, then stands in, from its cues.json, or for what a clean made
// of such a track, the digital silence that clean kept, from its
// clean.json.
// What a clean made by running ffmpeg 4.4's noise reduction more than once
// over its own output: those runs leave the room uneven, and where this
// reading sits more than AFTER_GAP dB under the room that clean read after
// them in the take it cleaned, before any cut (`cleanedTake`, from its
// clean.json), as in the 0.3 s it kept before
// the first word, where the denoiser starts quieter than it goes on, the
// clean's own reading of its pauses stands.
// `digital` where the room it gives is digital silence: -100 dB or under,
// but for the fit's reading of a take whose room it read at a level as
// recorded, which the loudness asked for can bring under -100 dBFS and
// which is given as that level (D25 of the v11 decisions), where it was
// given as digital silence.
function roomOf(a, made, { mix = false } = {}) {
  const byFit = !a.silent && !mix && a.lines ? a.fit : null;
  const kept = byFit && !Number.isFinite(byFit.room) && made && made.by === "clean" && made.byFit ? made : null;
  const fitRoom = byFit && Number.isFinite(byFit.room) ? byFit.room : kept ? kept.cleanedTake : null;
  const takeRoom = byFit && !a.bed && !a.roomKnown && fitRoom !== null ? fitRoom : null;
  const readHere = a.silent || a.bed ? null : a.roomKnown ? a.noise : takeRoom;
  const cleanAfter = made && made.by === "clean" && made.passes > 1 && Number.isFinite(made.cleanedTake) && made.cleanedTake > -100 && readHere !== null && readHere > -100 && readHere < made.cleanedTake - AFTER_GAP ? made.cleanedTake : null;
  const room = cleanAfter !== null ? cleanAfter : readHere;
  const asLevel = takeRoom !== null && room === takeRoom && Number.isFinite(byFit.room) && Number.isFinite(byFit.recorded) && byFit.recorded > -100;
  return { byFit, kept, takeRoom, readHere, cleanAfter, room, digital: room !== null && room <= -100 && !asLevel };
}

// Whether check's search for a hum in a track counts as a measurement of it,
// as its hum row gives none only from one (D24 of the v10 decisions): a
// search ran, and where it listened under a fit's lines alone (see clean's
// analyse, `humUnder`), the speech this reading counts in what it listened
// to reaches 4 s, as a search under a take's own speech needs, where it
// passed none from 6.47 s of two gated line files' lines that held 2.79 s
// of words over a 50 Hz hum, the gate's silence between them counted as
// speech listened under (v10 round). A consistency gate between two
// values the reading has; the search is as it was.
function humMeasured(a) {
  if (!a.hum || !a.hum.seconds) return false;
  if (!a.lines || a.hum.fromPauses || !Array.isArray(a.humUnder)) return true;
  const words = (a.spoken || a.speech).spans;
  const heard = speechFrom(a.humUnder, a.duration).reduce((t, p) => t + words.reduce((u, w) => u + Math.max(0, Math.min(w.to, p.to) - Math.max(w.from, p.from)), 0), 0);
  return heard >= 4 - 1e-9;
}

// What check's room and hum rows would give of a track a clean or a fit has
// just written, read by check's own code and bounds with the report that
// run is about to write beside it: a clean's clean.json (`made`, see
// cleanMade), a fit's cues.json, or the fit's lines a clean's mark gives
// (`fit`, see fitFromCues and fitOf). `room`, dB, at most -100 for digital
// silence, or null where check says not measured; `hum`, the level of a hum
// it hears, or whether it heard none from a search that counts (`measured`).
// A clean and a fit give that of what they wrote, so the two readings of one
// file never disagree (D23 of the v10 decisions), where a clean's VOICE.md
// gave the room of the same stretches of the cleaned take, -71 dBFS after,
// while check of the voice.wav it wrote, nothing cut from it, read -89
// dBFS, and a fit's gave -66 dBFS beside check's -71.
// `digital` where that room is digital silence (see roomOf). The hum is
// what check's hum row gives, by its own gate (D27 of the v11 decisions):
// not measured where music or another sound under the voice can hide one
// (`a.hum.under`), and where the fit notched a hum out of only some of its
// line files, where a clean gave "not found" beside check's "not measured"
// of the same voice.wav.
// `fit` can be given as a function of what probe reads of the file. Where
// the ffmpeg or ffprobe in use will not open the file, which the run wrote,
// as one kept to formats without WAV will not open a voice.wav (readError's
// `readBack`), check of it through them reads nothing: both are not
// measured, and `unread` says why, naming the program that refused it,
// "ffmpeg" or "ffprobe", where a clean and a fit stopped on it with exit
// code 1 though a0b6d21 cleaned and fitted the same take there (v12 fifth
// round, item 0 of the v12 fourth rechecks; v12 sixth round, item 4 of the
// v12 fifth rechecks).
const UNREAD = { room: null, digital: false, hum: { found: false, measured: false }, unread: "ffmpeg" };
async function roomReadOf(file, { made = null, fit = null } = {}) {
  let info;
  let a;
  try {
    info = await probe(file);
    a = await analyse(file, { info, fit: typeof fit === "function" ? fit(info) : fit, ...readOptions(made) });
  } catch (err) {
    if (err && err.readBack) return { ...UNREAD, hum: { ...UNREAD.hum }, unread: err.tool === "ffprobe" ? "ffprobe" : "ffmpeg" };
    throw err;
  }
  const r = roomOf(a, made);
  const some = Boolean(r.byFit && r.byFit.hum && r.byFit.hum.notched && r.byFit.hum.unnotched);
  // A trace beside a hum the fit notched out of only some of its line
  // files is not measured, as the row gives it (see checkVoice), and a hum
  // heard says its base, which a fit notching hums on both 50 and 60 Hz
  // says beside its level.
  const trace = a.hum.found && Math.floor((a.spoken || a.speech).voice - a.hum.level) >= RULES.humPass;
  return { room: r.room, digital: r.digital, hum: a.hum.found && !(some && trace) ? { found: true, level: a.hum.level, base: a.hum.base } : { found: false, measured: humMeasured(a) && !a.hum.under && !some } };
}

// A check, whose track, held since planCheck told it, goes as it ends,
// however it ends (see media's tellFile `hold`).
async function checkVoice(input, options = {}) {
  try {
    return await checking(input, options);
  } finally {
    await releaseAll();
  }
}

async function checking(input, options) {
  const log = options.log || (() => {});
  const { file, name, info, dir, plan, links } = await planCheck(input, options);
  // The track by the sum the report beside it keeps, hashed without holding
  // the main thread, before anything reads it by that report.
  await primeSums(file);
  // A track a voiceoverfit report beside it says changed since that run
  // wrote it is read as a take (see changedSince), and CHECK.md says so.
  const changed = changedSince(file);
  // The check of another file there, which this one replaces, is named.
  let replacesCheckOf = null;
  try {
    const earlier = JSON.parse(readRegular(path.join(dir, "check.json")));
    if (earlier && earlier.voiceoverfit && earlier.kind === "check" && earlier.file !== name) replacesCheckOf = plainOf(earlier.file) || "another file";
  } catch {
    // No earlier check there.
  }
  const timeline = timelineOf(file, info);
  // The fit that made it, as a run that can be made again where that fit's
  // cues.json vouches for what it was given (see fitAgainAt): a fit's track
  // on its timeline, as it wrote it, beside that cues.json, or musicfit's
  // mix in its music/ folder.
  const fitAgain = timeline && timeline.by === "fit" && timeline.report ? fitAgainAt(timeline.above ? path.dirname(path.dirname(path.resolve(file))) : path.dirname(path.resolve(file))) : null;
  // Its frame rate goes in only where a run with no --fps would count at
  // another: the video's own, as the fit reads it, or 30 for cues typed in
  // with no video, where the fit again always gave it and a run of it on a
  // video whose rate varies lost VOICE.md's warning of that (C's note of
  // fix round 1).
  if (fitAgain && fitAgain.fps !== undefined && (fitAgain.video ? (await videoRate(fitAgain.video)) === fitAgain.fps : typedCues(fitAgain.cues) && fitAgain.fps === 30)) delete fitAgain.fps;
  // A fit's mix holds the music or the video's own sound under the voice:
  // only what a mix is held to is checked, and the voice alone is
  // voice.wav's to check. So does one changed since that fit wrote it, as
  // clean and a fit refuse it either way (see madeOn): trimmed in place it
  // still holds that sound, where it was read as a take, the music or the
  // video's sound failed as a loud room, and the fix cleaned it, which
  // clean refuses.
  const madeAs = timeline && timeline.bed ? timeline : changed ? madeOn(file, info) : null;
  const mixOf = madeAs && madeAs.by === "fit" && madeAs.bed ? madeAs : null;
  const mix = Boolean(mixOf);
  // A fit's voice.wav has the silence the fit laid between its lines, which
  // is no room of the take's (see fitOf).
  const made = madeBy(file, info);
  // Read as that report tells it (see readOptions).
  const a = await analyse(file, { log, info, fit: fitOf(file, info), ...readOptions(made) });
  const mono = info.audio.channels === 1;
  // As it sounds: a mono file from two speakers, anything else as it is,
  // its channels named as ffprobe reads them where the meter's pipe cannot
  // carry their layout (see readSound).
  const level = await loudness(file, { dualMono: mono, channels: mono ? 1 : 2, filter: mono ? "aformat=channel_layouts=mono" : toStereo(info.audio), layout: info.audio.layout });
  // Under 0.4 s of sound the meter gives no integrated loudness: the power
  // of its loud part stands in, heard as the meter would hear it, as clean
  // and a fit level such a track by it.
  let byPower = null;
  if (!Number.isFinite(level.integrated) && !a.silent && a.duration < 0.4) {
    const channels = mono ? 1 : 2;
    const power = await powerLoudness(new Raw({ data: await decodeAll(file, { channels }), channels }));
    if (Number.isFinite(power)) byPower = power;
  }
  const target = options.lufs !== undefined ? options.lufs : null;
  const maxPause = options.maxPause !== undefined && options.maxPause > 0 ? options.maxPause : RULES.pause;
  // Where it speaks and pauses as clean cuts its pauses (see analyse's
  // `spoken`), so a long pause it names is one clean would shorten. What a
  // clean made where it read the take's words as recorded, as its clean.json
  // says, speaks where that clean kept them: the bursts ffmpeg 4.4's runs
  // over their own output leave of the room read as words on what it made.
  // A video's sound, which that clean cut nowhere, has them in its own time,
  // and its clean.mp4, whose picture can end before the sound does, those
  // up to its end, where it read a click there as a word with all of them
  // left out.
  const words = made && made.by === "clean" && made.spans && (!timeline || timeline.by === "clean") ? made.spans.map(([from, to]) => ({ from, to })) : null;
  const upTo = words && timeline && timeline.by === "clean" ? words.filter((x) => x.from < a.duration).map((x) => ({ from: x.from, to: Math.min(x.to, a.duration) })) : null;
  const keptBy = !words ? null : upTo ? (upTo.length ? upTo : null) : words[words.length - 1].to <= a.duration + 0.1 ? words : null;
  // Where the room read at two levels is louder before the first word or
  // after the last, the track is read there with one room, as clean cuts it
  // (see clean's oneRoomAtEnds): the room between an intro and the words is
  // a pause, which a reading at two levels left out of the longest pause.
  const own = a.spoken || a.speech;
  const ends = !keptBy && !a.silent && !mix && !a.lines && !a.bed && !a.underWords && a.oneRoom ? louderEnds(own, [own]) : null;
  const sp = keptBy ? { ...own, spans: keptBy, pauses: keptBy.slice(1).map((x, k) => ({ from: keptBy[k].to, to: x.from })), share: keptBy.reduce((t, x) => t + x.to - x.from, 0) / Math.max(a.duration, 1e-9) } : ends && (ends.head || ends.tail) ? oneRoomAtEnds(own, a.oneRoom(), ends) : own;
  const checks = [];
  const add = (key, label, status, expected, found, extra = {}) => checks.push({ key, name: label, status, expected, found, ...extra });

  const fitFaint = !mix && !a.silent && a.lines && a.fit && Array.isArray(a.fit.faint) && a.fit.faint.length ? a.fit.faint : null;
  // The share of speech is of the sound the track holds, where the reading
  // left frames out of it, the near silence a recorder leaves at its ends
  // (see scan's nearEdges) or where a video has no sound, and the row says
  // so, as the code counts it (v9 round: it said "97 % of the track is
  // speech" of 3.5 s of words in 6.6 s, 3 s of them near silence). A share
  // over the words a clean kept is of all of the track, and so is one the
  // reading with one room at the ends gives (see clean's oneRoomAtEnds),
  // which counts every frame, where the row called 37 % of all of the
  // track 37 % of its sound, with the near silence left out (v10 round).
  const rebuilt = !keptBy && Boolean(ends) && Boolean(ends.head || ends.tail);
  const leftOut = !keptBy && !rebuilt && a.absent ? a.absent.reduce((t, v) => t + (v ? 1 : 0), 0) : 0;
  const nearEnds = leftOut > 0 && a.absent.some((v, i) => v && !(a.scan.absent && a.scan.absent[i]));
  const noSound = leftOut > 0 && Boolean(a.scan.absent) && a.scan.absent.some(Boolean);
  const spokenIn = (n) => `${Math.round(sp.share * 100)} % of ${leftOut ? "the track's sound" : "the track"} is speech, in ${plural(n, "stretch", "stretches")}${!leftOut ? "" : nearEnds && noSound ? "; the near silence at its ends and where it has no sound are left out" : nearEnds ? "; the near silence at its ends is left out" : "; where it has no sound is left out"}`;
  // How many seconds of sound that share is of.
  const soundSeconds = Math.max(0, a.duration - leftOut * STEP);
  if (mix) add("speech", "voice", "info", "", `a fit's mix: the voice over ${mixOf.bed}`);
  // For a track a run made with its noise reduction, whether this ffmpeg's
  // takes out less of a steady sound in one run than a newer one's (see
  // clean's floorOffset), which its fix then says.
  // One whose sound rises over the steady sound under it in places, as
  // words 6 to 10 dB over a loud fan or noise do, is said so (see analyse's
  // `faint`), as no silent or muted file.
  else if (a.silent) add("speech", "voice", "fail", "a voice", a.faint ? "none that stands out: nothing in it rises 10 dB over the steady sound under it" : "none: the track is silent, or nothing in it rises above its own background", { ...(made && made.denoised === true && (await floorOffset()) !== 0 ? { olderDenoiser: true } : {}), ...(a.faint ? { faint: true } : {}) });
  // A fit's line whose file held no voice that stands out from the steady
  // sound under it was laid whole, that sound with it: the rest of the track
  // can hold a voice that does, which this reading finds.
  else if (fitFaint) add("speech", "voice", "warn", "a voice in every line", `${spokenIn(sp.spans.length)}, but ${faintSaid(fitFaint)} ${fitFaint.length === 1 ? "holds" : "hold"} no voice that stands out from the steady sound under ${fitFaint.length === 1 ? "it" : "them"}, as the fit read it, and ${fitFaint.length === 1 ? "was" : "were"} laid whole`, { faintLines: fitFaint });
  else add("speech", "voice", "info", "", spokenIn(sp.spans.length));

  const I = level.integrated;
  // The loudness heard: measured, or for a track too short for that, by its
  // power, which is about as much.
  const heard = Number.isFinite(I) ? I : byPower !== null ? byPower : I;
  const shown = Number.isFinite(I) ? lufsOf(I) : byPower !== null ? `about ${lufsOf(byPower)} by its power, too short for an integrated loudness` : !a.silent && a.duration < 0.4 ? "too short for an integrated loudness" : lufsOf(I);
  const extra = { range: r1(level.range), ...(byPower !== null ? { byPower: true } : {}) };
  if (target !== null) add("loudness", "loudness", Number.isFinite(heard) && Math.abs(heard - target) <= RULES.lufs ? "pass" : "fail", `${target} LUFS, give or take ${RULES.lufs}`, shown, extra);
  else add("loudness", "loudness", "info", "", `${shown}${Number.isFinite(heard) ? " (podcasts ask for -16, social video for -14)" : ""}`, extra);
  // A file of more than two channels has its peaks read on each of them as
  // recorded, the highest given, as its clipping is (see scan): the
  // downmix the rest is read through stays under full scale where they do.
  const each = info.audio.channels > 2 ? await loudness(file, {}) : null;
  const tp = each ? each.truePeak : level.truePeak;
  add("truePeak", "true peak", !Number.isFinite(tp) || tp <= RULES.truePeak ? "pass" : tp <= 0 ? "warn" : "fail", `${RULES.truePeak} dBTP or lower`, dbtp(tp));
  const clips = a.scan.clips;
  const clipping = clippingOf(clips, info.audio.channels);
  add("clipping", "clipping", clips.length ? "fail" : "pass", "no clipped peaks", clips.length ? `${plural(clips.length, "place", "places")}, first at ${list(times(clips.map((c) => c.time), 3))}${clippedIn(clipping)}` : "none");

  // A fit's lines may hold no steady pause to hear the room in, or a hum
  // the fit left in with no pause to tell the room from it: the room as the
  // fit read it in the take, or in line files whose rooms were all digital
  // silence, then stands in, from its cues.json, or for what a clean made
  // of such a track, the digital silence that clean kept, from its
  // clean.json. So does a hum the fit, or clean, left in on request that
  // check does not hear, as that run read it in the take, and the hum the
  // fit notched out says why there is none.
  const { byFit, kept, takeRoom, readHere, cleanAfter, room, digital: roomDigital } = roomOf(a, made, { mix });
  const leftIn = byFit && byFit.hum && !byFit.hum.notched ? { ...byFit.hum, by: "the fit" } : made && made.leftHum ? { ...made.leftHum, by: "voiceoverfit clean" } : null;
  const takeHum = !a.silent && !mix && !a.hum.found ? leftIn : null;
  const notched = byFit && byFit.hum && byFit.hum.notched ? byFit.hum : null;
  // A room that changes level part way, its louder part near the voice (see
  // roomChange).
  const change = !a.silent && !mix ? roomChange(a) : null;
  if (!a.silent && !mix) {
    // Shown in whole dB, rounded down, so the figure never reads as reaching
    // a bound the track does not reach.
    const gap = Math.floor(sp.voice - room);
    // Digital silence by this reading's call, or by the take's own reading
    // where the fit's stands in (see roomOf, D25 of the v11 decisions).
    const digital = roomDigital;
    // Why a fit's lines tell no room: a hum fills them, or they hold no
    // steady pause. Said only where no pause of STRETCH seconds or more lies
    // inside a line, as the longest pause row below reads the lines (see
    // report's pausedInLines), as D18 of the v9 decisions has it of a take:
    // elsewhere the row says no more than that the fit read the room in the
    // take, or that it is not measured, where it gave that reason beside a
    // pause of 0.42 s inside the fit's one line.
    const why = a.lines && pausedInLines(sp.pauses, a.fit && a.fit.lines) ? null : a.lines && a.lines.hummed ? "a hum fills the quiet moments in the lines here, and no pause in them is long enough to hear the room apart from it" : "no pause inside a line here is long enough to hear the room in";
    const of = (byFit && byFit.files) || (kept && kept.byFit === "line files") ? "line files" : "take";
    // That reading taken at the take's edges, or from a stretch there, or
    // of line files read so, as the fit's cues.json says (see madeBy): said,
    // where the row passed a recorder's near silence as the room with no
    // word of it.
    const edgesByFit = takeRoom !== null && byFit && byFit.edges ? byFit.edges : null;
    const fitEdge = !edgesByFit ? "" : edgesByFit.files || edgesByFit.count ? `; it read the room of ${edgeFilesSaid(edgesByFit)} in the quiet stretch before the first word or after the last` : "; it read it in the quiet stretch before the first word or after the last";
    const asRead = takeRoom !== null ? `, as the fit read it in the ${of}${why ? `: ${why}` : ""}${fitEdge}` : "";
    // Where the reading found digital silence for the room: between the
    // words, or at both ends of a line that fades into it (see silenceIn).
    // The fit's reading says no more than that it was digital silence. No
    // room can be heard in it, so it is said as that fact, with info and
    // no bound, and never passed (D17 of the v9 decisions): a copy of what
    // a clean cut in time made of a fit's track, away from its clean.json,
    // passed the silence that fit laid between its lines as its room.
    const silence = `${takeRoom !== null ? "digital silence" : a.roomWhere === "ends" ? "digital silence at both ends, which the voice fades into" : a.roomWhere === "between" || a.roomWhere === "lines" ? "digital silence between the words" : "digital silence"}, so no room can be heard in it`;
    // Music or another sound under the voice: its soft moments are no room.
    // A fit's track whose take the fit found it in has it cut at each
    // line's edges, and the room is as little measured as in the take.
    if (a.bed && a.bed.byFit) add("room", "room tone", "info", "", `not measured: the fit found music or another sound under the voice in the take${Number.isFinite(a.bed.below) ? `, its quiet moments between the words ${Math.round(a.bed.below)} dB apart` : ""}`, { bed: Number.isFinite(a.bed.below) ? a.bed.below : null, byFit: true });
    else if (a.bed && a.bed.byClean) add("room", "room tone", "info", "", `not measured: the clean that made it found music or another sound under the voice in the take, its quiet moments between the words ${Math.round(a.bed.below)} dB apart`, { bed: a.bed.below, byClean: true });
    else if (a.bed) add("room", "room tone", "info", "", `not measured: the quiet moments between the words are not at one level, as a room's are, but ${Math.round(a.bed.below)} dB apart, as music or another sound under the voice has them`, { bed: a.bed.below });
    // What a clean made of a take whose room it read at the take's edges, its
    // room not read here in what that clean kept there (see scan's
    // takeRoom): said by its clean.json, with the reason this reading
    // knows, too little of that stretch kept, or what is kept reading 12 dB
    // or more over that room, or within 15 dB of the voice, which it does
    // not take for that room, where it guessed soft words or a breath of a
    // stretch that held the room at the level of the take's own pauses; the
    // way out, which has the room read, is its fix (see checkMarkdown).
    else if (room === null && !a.lines && made && made.by === "clean" && made.where === "edges" && Number.isFinite(made.cleanedTake) && made.cleanedTake > -100) {
      add("room", "room tone", "info", "", `not measured here: the clean that made it read ${timeline && timeline.by === "clean" ? "the room of the video's sound" : "the take's room"} at ${dbfs(made.cleanedTake)}${made.edgeUnsaid ? "" : ` in the quiet stretch before the first word or after the last, and ${keptWhy(a.edgeTried, made.cleanedTake, sp.voice)}`}`, { byClean: true });
    }
    // With no stretch to read it in, the reason holds whatever lies before
    // the first word and after the last, as a recorder's near silence a
    // little past the bound before a take with no pause keeps the second of
    // its room after it from being read (see scan's nearEdges), where it said
    // only that no pause was long enough.
    // That reason only where the longest pause row below holds no pause of
    // STRETCH seconds or more between the words (see report's pausedFor,
    // D18 of the v9 decisions).
    // The gaps between a fit's lines only where it laid more than one, as
    // its cues.json or mark gives the lines (v11 round, item 18 of the v10
    // second rechecks: said of a fit on one cue, which laid none).
    else if (room === null) add("room", "room tone", "info", "", a.lines ? (why ? `not measured: ${why}${a.fit && Array.isArray(a.fit.lines) && a.fit.lines.length > 1 ? `${a.lines.hummed ? ";" : ", and"} the gaps between the lines are silence the fit laid` : ""}` : "not measured") : a.onlySilence ? "not measured: the track's only pauses are digital silence" : pausedFor(sp.pauses) ? "not measured" : `not measured: ${NO_STRETCH}`, !a.lines && a.onlySilence && fromFit(file, info) ? { fitSilence: fromFit(file, info), onlySilence: true, ...(Number.isInteger(laidLinesOf(file, info)) ? { laidLines: laidLinesOf(file, info) } : {}) } : {});
    // A room read far under what sits under the words: that sound is said,
    // and in a fit's track, whose lines leave no rest to read it from, as
    // the fit read it in the take (see the fit's cues.json).
    else {
      const under = a.underWords ? a.underWords.level : byFit && Number.isFinite(byFit.underWords) ? byFit.underWords : null;
      const underBy = !a.underWords && under !== null;
      // Read in a fit's lines, the room the fit's cleaning left in the take's
      // pauses beside it, from its cues.json, for the fix.
      const fitAfter = byFit && takeRoom === null && a.roomWhere === "lines" && Number.isFinite(byFit.room) && byFit.room > -100 ? byFit.room : null;
      // Read at the track's edges, or with its level taken from a stretch
      // there (see clean's edgeRead): said, as that stretch can be a
      // recorder's near silence before the room comes in, or a quieter room,
      // with no reason why it was read there, and, for what a clean made,
      // read where that clean read it, by its clean.json; the way out is the
      // fix (see checkMarkdown). The
      // status goes by the room read, as before. What a clean made of a take
      // whose room that clean read so, read here between the words, is said
      // so by its clean.json, where its After sat 14 dB under this reading
      // and nothing said why.
      const edge = !byFit && cleanAfter === null && !digital ? edgeRead(a, null, { clean: false, spans: sp.spans }) : null;
      const byMade = Boolean(edge) && a.roomWhere === "edges" && made && made.by === "clean" && made.where === "edges" && !made.edgeUnsaid;
      const madeEdge = !edge && made && made.by === "clean" && (made.where === "edges" || made.levelFrom === "edges") && !made.edgeUnsaid && Number.isFinite(made.cleanedTake) && made.cleanedTake > -100 ? made : null;
      const whose = timeline && timeline.by === "clean" ? "the room of the video's sound" : "the take's room";
      const edgeSaid = edge ? `; read in the quiet stretch before the first word or after the last${byMade ? `, where the clean that made it read ${whose}` : ""}` : madeEdge ? `; the clean that made it read ${whose} at ${dbfs(madeEdge.cleanedTake)} in the quiet stretch before the first word or after the last` : "";
      let status = digital || gap >= RULES.gapPass ? "pass" : gap >= RULES.gapFail ? "warn" : "fail";
      // Digital silence that a voiceoverfit fit laid between its lines, read
      // as the room: of a track known to come from a fit read as a take, as
      // one changed since is (see fromFit), or as the fit that made the
      // track, or the clean of such a fit's track, read it in its take
      // (`fitSilence` in its cues.json or clean.json). The level is given,
      // with info and no pass, and CHECK.md says why once (D11), where a
      // fit's voice.wav turned up 0.5 dB in place over lines that hold a
      // room 26 dB under the voice passed "digital silence between the
      // words".
      // Read in a fit's lines whose take was an earlier fit's track, as that
      // fit's cues.json keeps it, or a clean of such a track that kept its
      // timing, as its clean.json does: the digital silence in its lines can
      // be the one the earlier fit laid, where a fit on fewer cues laid two
      // of its lines and the silence between them in one, and it passed.
      const inLines = digital && takeRoom === null && Boolean(a.lines) ? (byFit && byFit.fitSilence) || (made && made.by === "clean" && made.fitSilence) || null : null;
      const laidByFit = !digital ? null : takeRoom !== null ? (byFit && byFit.fitSilence) || (kept && kept.fitSilence) || null : !a.lines ? fromFit(file, info) : inLines;
      // A fit of line files, which had no take, as its cues.json, or the
      // clean.json of a clean of its track, says: CHECK.md says its line
      // files held that silence, where it said the fit's take did (v8 round).
      // So too what a clean that cut such a fit's track in time made, read
      // as a take, by the clean.json beside it, where CHECK.md named the
      // take's room of a fit that had none.
      const fitFiles = Boolean(laidByFit) && (a.lines ? (takeRoom !== null ? (byFit && byFit.fitSilence ? byFit.files : Boolean(kept) && kept.byFit === "line files") : byFit && byFit.fitSilence ? byFit.files : Boolean(made) && made.by === "clean" && made.fitFiles === true) : Boolean(made) && made.by === "clean" && made.fitFiles === true);
      // How many lines the fit that laid it laid, by the report or mark that
      // says whose it is (see laidLinesOf): one line has no silence between
      // lines, which CHECK.md then does not name as that fit's.
      const laidLines = !laidByFit ? null : takeRoom !== null ? (byFit && byFit.fitSilence ? byFit.laidLines : kept && kept.laidLines) || null : !a.lines ? laidLinesOf(file, info) : (byFit && byFit.fitSilence ? byFit.laidLines : made && made.by === "clean" && made.laidLines) || null;
      if (laidByFit) status = "info";
      // Whether this ffmpeg's noise reduction takes out less of a steady
      // sound in one run than a newer one's (see clean's floorOffset), which
      // the fix for a room it warns of then says.
      const older = status !== "pass" && (await floorOffset()) !== 0;
      // For a take as recorded whose room sits within NEAR_VOICE dB of the
      // voice, on such an ffmpeg: how far the runs a clean would choose take
      // that room down where it would learn it, against the reduction it
      // asks for (see clean's denoiseTrial). Three runs of ffmpeg 4.4's take
      // a pink room 24 dB under the voice down further than one of ffmpeg
      // 8's, and leave a drone 14 dB under it as it was.
      let trial = null;
      if (older && !made && !a.lines && !digital && Number.isFinite(room) && sp.voice - room < NEAR_VOICE) {
        const st = settings(a, {});
        const t = st.denoise ? await denoiseTrial(a, st) : null;
        if (t && t.drop !== null) trial = { nr: st.denoise.nr, drop: r1(t.drop), passes: t.passes };
      }
      const afterRuns = cleanAfter !== null ? `, as the clean that made it read it after its runs of ffmpeg 4.4's noise reduction, which leave it uneven: read here it is ${dbfs(readHere)}` : "";
      // A room that changes level part way is given at its quieter level,
      // and its louder part near the voice said beside it (see roomChange).
      const louder = !digital && takeRoom === null && cleanAfter === null ? change : null;
      // Where that part's pauses read 6 dB or more under its level, held
      // syllables gave it, as where those pauses are short (see clean's
      // changeBetween): both are said.
      const changed = louder ? `; the room changes level part way, and its louder part sits at about ${dbfs(louder.louder)}, ${Math.floor(sp.voice - louder.louder)} dB under the voice${louder.pauses !== undefined ? `, as its quiet held half a second reads, while its pauses there read at about ${dbfs(louder.pauses)}, ${Math.floor(sp.voice - louder.pauses)} dB under it: held syllables can give the first where those pauses are short` : ""}` : "";
      // A take whose room changes level part way, as a fit's cues.json or a
      // clean's clean.json beside the track says (see changeOf): where the
      // room this row gives is the part that run learned the noise in, the
      // quieter one (the fit's own reading, a reading of the track within 3
      // dB of the room that run read after its cleaning, or under it, or
      // that room itself, as given after ffmpeg 4.4's runs), the
      // louder part came down less and is not read here, as the row says,
      // with the lines laid from it and its room as recorded at the new
      // loudness, and it warns, where it passed the quieter part's room with
      // five of q10's six lines over the louder one, or a clean's with an
      // air conditioner over a third of real6-acoff: a run says the room
      // changes level only where its noise reduction ran, for a room near
      // enough the voice to need it, and that part sits nearer still.
      // Check's own reading of a louder part near the voice says so in its
      // own words (see changed).
      const run = !digital ? (byFit && byFit.change ? { ...byFit.change, by: "the fit", after: byFit.room } : made && made.by === "clean" && made.change && !louder ? { ...made.change, by: "the clean", after: made.cleanedTake } : null) : null;
      const quieterHere = Boolean(run) && run.learnedIn === "quieter" && (takeRoom !== null || (Number.isFinite(run.after) && room <= run.after + 3));
      // A louder part the track does not hold, inside pauses the clean cut or
      // under no line of the fit, is said so and not warned of: the room this
      // row gives is all of the track's.
      const gone = Boolean(run) && (run.cut || run.none);
      const unread = quieterHere && !gone;
      const louderAt = run && Number.isFinite(run.louder) ? `at about ${dbfs(run.louder)} before the cleaning, at the new loudness` : null;
      const when = run ? changesSaid({ changesAt: run.at, changes: run.changes }, takeRoom !== null || quieterHere ? "its room" : "it") : "";
      const notRead = !run || !quieterHere ? "" : run.cut ? `all of its louder part lay ${run.end ? "in what the clean cut, the end of the take included" : "inside a pause the clean cut"}, so this track holds none of it` : run.none ? "no line lies over its louder part, so this track holds none of it" : run.lines ? `${linesSaid(run.lines)}, over its louder part, ${run.lines.length === 1 ? "holds" : "hold"} a louder room,${louderAt ? ` ${louderAt},` : ""} which came down less and is not read here` : `its louder part${louderAt ? `, ${louderAt},` : ""} came down less and is not read here${run.left ? `; ${leftSaid(run.left, "this track")}` : ""}`;
      const fitChange = !run ? "" : quieterHere ? `; that is the take's quieter part: ${when}, and ${notRead}` : takeRoom !== null ? `; that is the take's louder part, the noise learned there: ${when}` : `; ${run.by} read the take's room changing level: ${when}${run.learnedIn === "quieter" ? ", its louder part coming down less" : ", the noise learned in its louder part"}`;
      if (unread && status === "pass") status = "warn";
      // A louder part this check reads near the voice (see changed) is
      // warned of too, where a pass kept it out of the summary, by its
      // pauses' level where held syllables gave it its own (see clean's
      // changeBetween).
      const named = Boolean(louder) && status === "pass" && !(louder.pauses !== undefined && Math.floor(sp.voice - louder.pauses) >= RULES.gapPass);
      if (named) status = "warn";
      // Digital silence is given as info, whatever made the track (D17).
      if (digital) status = "info";
      add("room", "room tone", status, digital ? "" : `${RULES.gapPass} dB or more under the voice`, `${digital ? silence : `${Math.round(room)} dBFS, ${gap} dB under the voice`}${asRead}${afterRuns}${edgeSaid}${fitChange}${under !== null ? `; a sound sits under the words at about ${dbfs(under)}${underBy ? ", as the fit read it in the take" : ""}` : ""}${changed}`, { ...(takeRoom !== null ? { byFit: true } : {}), ...(laidByFit ? { fitSilence: laidByFit, ...(inLines ? { inLines: true } : {}), ...(fitFiles ? { fitFiles: true } : {}), ...(Number.isInteger(laidLines) ? { laidLines } : {}) } : {}), ...(run ? { [run.by === "the fit" ? "fitChange" : "cleanChange"]: { at: run.at, learnedIn: run.learnedIn, ...(run.changes ? { changes: run.changes } : {}), ...(Number.isFinite(run.louder) ? { louder: run.louder } : {}), ...(run.lines ? { lines: run.lines } : {}), ...(run.left ? { left: run.left } : {}) } } : {}), ...(unread ? { louderUnread: true, ...(gap >= RULES.gapPass ? { levelPasses: true } : {}) } : {}), ...(named ? { louderNamed: true } : {}), ...(fitAfter !== null ? { fitAfter } : {}), ...(under !== null ? { underWords: under, ...(underBy ? { underWordsByFit: true } : {}) } : {}), ...(older ? { olderDenoiser: true } : {}), ...(trial ? { trial } : {}), ...(cleanAfter !== null ? { byClean: true, readHere: r1(readHere) } : {}), ...(louder ? { louder: r1(louder.louder) } : {}), ...(edge ? { edges: true } : {}), ...(edgesByFit ? { fitEdges: edgesByFit.files ? { files: edgesByFit.files } : edgesByFit.count ? { count: edgesByFit.count } : {} } : {}) });
    }
    // How far under the voice a hum is: as far as the room's own bound
    // holds it to the voice, it is no fault, and what notches left of one
    // needs nothing.
    const humGap = a.hum.found ? Math.floor(sp.voice - a.hum.level) : null;
    const trace = a.hum.found && humGap >= RULES.humPass;
    // A trace where the fit notched a hum out of only some of its line
    // files passes nothing: the files it left out are named, not measured
    // (D28 of the v11 decisions), where the row passed what the notches
    // left of the hum of a file it notched while the line laid from a file
    // left out kept its own (v11 round, item 0 of its first rechecks).
    const traceOfSome = trace && Boolean(notched && notched.unnotched);
    // A trace after the notches only of a hum on a base the run notched, as
    // its report gives them (`notchedBases`), where a take over a 50 Hz hum
    // and a quieter 60 Hz one had the 60 Hz hum passed as a trace of it
    // after the notches, which were the 50 Hz hum's alone (v11 round,
    // beside item 0 of its first rechecks).
    const afterNotches = Boolean(made && made.notched) && Array.isArray(made.notchedBases) && made.notchedBases.includes(a.hum.base);
    // A hum heard in one part of the track alone says where.
    if (trace && !traceOfSome) add("hum", "hum", "pass", "no mains hum", `${afterNotches ? `a trace of the ${a.hum.base} Hz hum after the notches` : `${a.hum.base} Hz hum`}, at ${dbfs(a.hum.level)}, ${humGap} dB under the voice`);
    // Heard beside line files the fit notched no hum out of, as its
    // cues.json says, it is given at its level with those files named, and
    // its fix says what that report says (D30 of the v12 decisions), where
    // the row named none and the fix called it what the fit's notches left
    // of a louder hum, which ran on none of those lines (v12 round, items
    // 1, 4 and 13 of the v11 second rechecks).
    else if (a.hum.found && !trace) add("hum", "hum", "warn", "no mains hum", `${a.hum.base} Hz hum with ${humLines(a.hum.harmonics)}, at ${dbfs(a.hum.level)}${a.hum.part ? `, ${a.hum.part.words ? "under the speech" : "in the pauses"} from ${sec(a.hum.part.from)} to ${sec(a.hum.part.to)}` : ""}${notched && notched.unnotched ? `; the fit notched out the ${humsSaid(notched.base)} it found in the line files, but not out of ${unnotchedSaid(notched.unnotched)}` : ""}`, notched && notched.unnotched ? { unnotched: notched.unnotched.map((x) => x.n), notNotched: unnotchedSaid(notched.unnotched) } : {});
    else if (takeHum) add("hum", "hum", "warn", "no mains hum", `${takeHum.base ? `${takeHum.base} Hz hum` : "mains hum"}, as ${takeHum.by} read it in the take${Number.isFinite(takeHum.level) ? ` (${dbfs(takeHum.level)} there)` : ""}, which it left in`, takeHum.by === "the fit" ? { byFit: true } : { byClean: true });
    // Looked for under music or another sound, and not found: that sound
    // may hide one, also what is left of a hum the fit notched out, which
    // that fit found such a sound under (v11 round: the row passed none
    // there while How it was measured and the README say none found under
    // music is not measured).
    else if (a.hum.under) add("hum", "hum", "info", "", notched ? `not measured: the fit notched out the ${humsSaid(notched.base)} it found in the ${of}, and found music or another sound under the voice there, which can hide what is left` : `not measured: none was found, but ${a.bed && a.bed.byFit ? "the fit found music or another sound under the voice in the take" : a.bed && a.bed.byClean ? "the clean that made it found music or another sound under the voice in the take" : "the quiet moments between the words hold music or another sound under the voice"}, which can hide one`, notched ? { byFit: true } : {});
    // A hum the fit notched out of only some of its line files: the others
    // are named, and it is not measured (D28 of the v11 decisions).
    else if (notched && notched.unnotched) add("hum", "hum", "info", "", `not measured: the fit notched out the ${humsSaid(notched.base)} it found in the line files, but not out of ${unnotchedSaid(notched.unnotched)}`, { byFit: true, unnotched: notched.unnotched.map((x) => x.n) });
    // The fit's notch says what the fit did, not that none is left: "none"
    // with it only where this check's own search counts (D24 of the v10
    // decisions), where it passed none over a squeezed hummed line no
    // search could listen in.
    else if (notched) add("hum", "hum", humMeasured(a) ? "pass" : "info", humMeasured(a) ? "no mains hum" : "", `${humMeasured(a) ? "none" : "not measured"}: the fit notched out the ${humsSaid(notched.base)} it found in the ${of}`, { byFit: true });
    // Nothing to look in: no pause long enough, and too little speech, over
    // digital silence too, whatever this reading takes it for: "none" only
    // where a search ran and heard none (D24 of the v10 decisions), where it
    // passed "none" over a silence it took for a model's, a voice that
    // fades into it, which a noise gate's release makes too, over a mains
    // hum under the words, and over what a clean made of a gated take. No
    // mark or report the kit writes says a model made a take: clean.json's
    // word for it was this reading's, and it is no longer kept. That
    // reason only where it holds of the rows beside it: no pause of STRETCH
    // seconds or more between the words, or inside a line of a fit's track,
    // and under 4 s of speech as the voice row counts it; elsewhere "not
    // measured" alone, as D18 of the v9 decisions has the room row, where it
    // gave it beside a longest pause of 3.07 s, or 88 % of 5.02 s as speech
    // (v9 round).
    else if (!humMeasured(a)) {
      const paused = a.lines ? pausedInLines(sp.pauses, a.fit && a.fit.lines) : pausedFor(sp.pauses);
      const spoken = Math.max(sp.spans.reduce((t, x) => t + x.to - x.from, 0), sp.share * soundSeconds);
      add("hum", "hum", "info", "", paused || spoken >= 4 ? "not measured" : `not measured: no pause ${a.lines ? "inside a line " : ""}is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines`);
    } else add("hum", "hum", "pass", "no mains hum", "none");
    const longest = sp.pauses.reduce((m, p) => (!m || p.to - p.from > m.to - m.from ? p : m), null);
    const lp = longest ? longest.to - longest.from : 0;
    // A louder part near the voice, where its pauses can read as speech; not
    // where they read as pauses, well under the level held syllables gave
    // that part (see roomChange).
    const unread = Boolean(change) && change.pauses === undefined;
    // On a video's timeline a long pause is a gap the video has, not a fault,
    // on that of a video cut in time as on one left whole,
    // and no pause of a fit's track is held to the bound, between its lines
    // or inside one. A gap between lines where the fit placed them only
    // where no line, as the fit's cues.json or its mark gives the lines,
    // reaches more than GAP_INTO seconds into that pause: what a line holds
    // of it is the take's own, which a line keeps, where every such pause
    // was called a gap the fit placed, and then one that ran from inside a
    // line into the gap after it, most of it inside that line.
    const fitLines = timeline && timeline.by === "fit" && a.fit && Array.isArray(a.fit.lines) && a.fit.lines.length ? a.fit.lines : null;
    const gapOfFit = Boolean(longest) && Boolean(fitLines) && !fitLines.some((l) => Math.min(l.to, longest.to) - Math.max(l.from, longest.from) > GAP_INTO);
    if (timeline) add("pause", "longest pause", "info", "", longest ? `${sec(lp)} at ${sec(longest.from)}${timeline.by === "fit" ? (gapOfFit ? ", a gap between lines where the fit placed them" : "") : timeline.cut ? ", a pause in the cut video, which its picture has too" : ", a pause in the video's own sound, which keeps the video's timing"}` : "no pause between words", { at: longest ? r3(longest.from) : null });
    // One that the clean which made the track left longer, though it cut its
    // pauses to this bound or a smaller one, the same clean would leave again:
    // no warning, and what kept it.
    const by = made && made.settings ? [...(made.softCut ? [] : ["the soft end of a word beside one"]), ...(made.settings.keep !== null ? ["what its --keep holds"] : [])] : [];
    const left = lp > maxPause && made && made.settings && made.pausesTo <= maxPause + 1e-9 ? `; the clean that made it cut its pauses to ${sec(made.pausesTo)}${by.length ? `, but for ${list(by)}` : ""}` : "";
    if (!timeline) add("pause", "longest pause", left ? "info" : lp > maxPause ? "warn" : "pass", `${sec(maxPause)} or less`, `${longest ? `${sec(lp)} at ${sec(longest.from)}` : "no pause between words"}${left}${unread ? "; in the louder part of the room, within about 12 dB of the voice, a pause can read as speech, so a longer one there can go unread" : ""}`, { at: longest ? r3(longest.from) : null, ...(unread ? { louderLeftOut: true } : {}) });
    if (a.sibilance !== null) add("sibilance", "esses", a.sibilance > RULES.sibilance ? "warn" : "pass", "not sharper than the voice", `the band above 4.5 kHz peaks ${Math.abs(a.sibilance).toFixed(1)} dB ${a.sibilance > 0 ? "over" : "under"} the voice`);
  }
  if (a.map.kind !== "mono" && a.map.kind !== "both" && !mix) add("channels", "channels", "warn", "the voice on both channels", a.map.found, { used: a.map.kind });
  else if (a.map.summed && !mix) add("channels", "channels", "info", "", `${a.map.summed} channels ${a.map.unmixed ? "in a layout voiceoverfit has no mixdown for" : "with no layout that says which is which"}: all of them read as one`, { used: "all" });
  // A sound whose channels or rate ffprobe does not give, as one that
  // starts more than 100 s after its picture (see ffmpeg's ANALYZE), is
  // given as ffprobe gives it, where the row said "0 channels at 0 Hz" of
  // a stereo sound at 48 kHz (item 7 of the v12 eighth rechecks).
  else if (!(info.audio.channels > 0) || !(info.audio.sampleRate > 0)) add("channels", "channels", "info", "", `${info.audio.channels > 0 ? (info.audio.channels === 1 ? "mono" : info.audio.channels === 2 ? "stereo" : `${info.audio.channels} channels`) : "no channels"} and ${info.audio.sampleRate > 0 ? `${info.audio.sampleRate} Hz` : "no rate"}, as ffprobe gives the sound`);
  else add("channels", "channels", "info", "", `${info.audio.channels === 1 ? "mono" : info.audio.channels === 2 ? "stereo" : `${info.audio.channels} channels`} at ${info.audio.sampleRate} Hz`);

  const failed = checks.filter((c) => c.status === "fail");
  const warned = checks.filter((c) => c.status === "warn");
  const pass = !failed.length;
  const notes = [...links, ...tracksNotes(info, "the check read")];
  const longestPause = checks.find((c) => c.key === "pause");
  const result = {
    voiceoverfit: version,
    kind: "check",
    file: name,
    // The file given from the folder the check was started in, as the
    // fixes in CHECK.md name it (see report's fromStart).
    path: fromStart(input),
    // Whether that name is a link out of its own folder, and the file it
    // led to (see report's linkNotes), and which of several sound tracks were
    // read (see its tracksNotes), as the fixes name them again.
    ...(notes.length ? { notes } : {}),
    ...(options.soundTracks ? { soundTracks: tracksText(options.soundTracks) } : {}),
    // The report beside it that says it changed since its run wrote it, or
    // that keeps no size and hash of it.
    ...(changed ? { changedSince: changed, ...(keptNone(file, changed) ? { keptNoSum: true } : {}) } : {}),
    ...(cleanedFrom(file) ? { cleanedFrom: cleanedFrom(file) } : {}),
    // What made it and what that did, for the fixes, its paths as they give
    // them (see madeKept).
    ...(made ? { madeBy: madeKept(made) } : {}),
    // The fit that made it, as a run that can be made again (see
    // fitAgainAt), its paths as the fixes give them (see fitKept).
    ...(fitAgain ? { fitAgain: fitKept(fitAgain) } : {}),
    pass,
    failed: failed.map((c) => c.name),
    warnings: warned.map((c) => c.name),
    checks,
    audio: {
      seconds: r3(a.duration),
      sampleRate: info.audio.sampleRate,
      channels: info.audio.channels,
      codec: info.audio.codec,
      // Which of several sound tracks was read, counted from 0, where it is
      // not the first.
      ...(info.audio.place ? { track: info.audio.place } : {}),
      video: Boolean(info.video),
      // A still picture over a recording, which clean cuts as a recording.
      ...(info.video && info.video.still ? { still: true } : {}),
      // A track too short for an integrated loudness has it by its power.
      integrated: r1(heard),
      ...(byPower !== null ? { estimated: true } : {}),
      range: r1(level.range),
      truePeak: r1(tp),
      samplePeak: r1(each ? each.samplePeak : level.samplePeak),
      // As heard, or as the fit read it in the take (see takeRoom).
      room: room === null ? null : r1(room),
      ...(takeRoom !== null && room !== null ? { roomByFit: true } : {}),
      voice: a.silent ? null : r1(sp.voice),
      speechShare: a.silent ? 0 : r2(sp.share),
      longestPause: longestPause && longestPause.at !== null ? { at: longestPause.at, seconds: r2(sp.pauses.reduce((m, p) => Math.max(m, p.to - p.from), 0)) } : null,
      // A room that changes level part way, its louder part within about
      // 12 dB of the voice, where its pauses read as speech: that part's
      // level (see roomChange).
      ...(change ? { roomChanges: { louder: r1(change.louder), ...(change.pauses !== undefined ? { pauses: r1(change.pauses) } : {}) } } : {}),
      hum: a.hum.found ? { base: a.hum.base, hz: a.hum.hz, lines: a.hum.harmonics, level: a.hum.level, ...(a.hum.part ? { part: a.hum.part } : {}) } : takeHum ? { base: takeHum.base, level: Number.isFinite(takeHum.level) ? r1(takeHum.level) : null, ...(takeHum.by === "the fit" ? { byFit: true } : { byClean: true }) } : null,
      clipping: { ...clipping, first: clips.slice(0, 10).map((c) => r3(c.time)) },
    },
    timeline: timeline ? { by: timeline.by, report: timeline.report, ...(timeline.above ? { above: true } : {}), ...(timeline.bed ? { bed: timeline.bed } : {}), ...(timeline.ownSound ? { ownSound: true } : {}), ...(timeline.video !== undefined ? { video: timeline.video } : {}), ...(timeline.cut ? { cut: true } : {}), ...(timeline.quiet ? { quiet: true, target: timeline.target } : {}) } : null,
    // A fit's mix changed since that fit wrote it, off its timeline, and
    // checked as a mix all the same (see mixOf).
    ...(mixOf && mixOf !== timeline ? { mix: { by: mixOf.by, report: mixOf.report, ...(mixOf.above ? { above: true } : {}), bed: mixOf.bed, ...(mixOf.ownSound ? { ownSound: true } : {}), ...(mixOf.video !== undefined ? { video: mixOf.video } : {}), ...(mixOf.quiet ? { quiet: true, target: mixOf.target } : {}) } } : {}),
    rules: { ...RULES, pause: maxPause, lufs: target === null ? null : RULES.lufs },
    files: { report: "CHECK.md", data: "check.json", wave: "wave.png" },
  };
  const out = stage(plan);
  let folder;
  try {
    fs.writeFileSync(out.file("CHECK.md"), checkMarkdown(result));
    const longest = sp.pauses.reduce((m, p) => (!m || p.to - p.from > m.to - m.from ? p : m), null);
    fs.writeFileSync(
      out.file("wave.png"),
      checkWave({
        name,
        info: `${(byPower !== null ? `about ${lufsOf(byPower)} by its power` : shown).toUpperCase()}   TRUE PEAK ${dbtp(tp).toUpperCase()}   ${mix ? "A MIX, ROOM NOT CHECKED" : `ROOM ${room === null ? "NOT MEASURED" : roomDigital ? "NOT HEARD, DIGITAL SILENCE" : `${Math.round(room)} DBFS`}`}   ${pass ? "PASS" : `FAIL (${failed.map((c) => c.name.toUpperCase()).join(", ")})`}`,
        peaks: a.scan.peak,
        seconds: a.duration,
        spans: sp.spans,
        longest,
        clips,
        room: room === null || mix ? null : room,
      }),
    );
    // check.json last, with the size and a hash of CHECK.md, wave.png and
    // itself (see out's writeReport).
    await out.report("check.json", result, NAMES);
    folder = await out.finish();
  } catch (err) {
    // The track goes first, so its descriptor is free for the removal of the
    // work folder (kit-lessons 5.25).
    await releaseAll();
    out.abort();
    throw err;
  }
  return { dir: path.resolve(dir), result, pass, folder: replacesCheckOf ? { ...folder, replacedCheckOf: replacesCheckOf } : folder };
}

function checkMarkdown(r) {
  const lines = [];
  const verdict = r.pass ? `PASS${r.warnings.length ? ` with ${plural(r.warnings.length, "warning", "warnings")}` : ""}` : `FAIL (${r.failed.join(", ")})`;
  lines.push(`# ${named(r.file)}: ${verdict}`, "");
  // Where ffprobe gives the sound no channels or rate, as for one that
  // starts more than 100 s after its picture, what it gives (see the
  // channels row), where it said "0 channels at 0 Hz" (item 7 of the v12
  // eighth rechecks).
  const ch = r.audio.channels === 1 ? "mono" : r.audio.channels === 2 ? "stereo" : r.audio.channels > 0 ? `${r.audio.channels} channels` : "no channels";
  const heard = r.audio.channels > 0 && r.audio.sampleRate > 0 ? `, ${ch} at ${r.audio.sampleRate} Hz${r.audio.video ? ", from a video" : ""}` : `${r.audio.video ? ", from a video" : ""}, ${ch} and ${r.audio.sampleRate > 0 ? `${r.audio.sampleRate} Hz` : "no rate"} as ffprobe gives it`;
  lines.push(`${sec(r.audio.seconds)} of sound${heard}. ${r.audio.channels === 1 ? "Loudness is measured as the mono sound plays from two speakers." : ""}`.trim(), "");
  for (const n of r.notes || []) lines.push(prose(n), "");
  const t = r.timeline;
  // The runs this report suggests are their parameters (see report's
  // params), with the paths of the files the check found, the file it read
  // and the files of the run that made it where that run's report puts
  // them, given from the folder the check was started in (see report's
  // fromStart), so no name an input gave stands in a command line (V31 and
  // V32 of the injection audit) and no run names the folders above that
  // one, as a hosted job's kept CHECK.md named the worker's job folder.
  const file = path.resolve(r.path || r.file);
  // A fit's mix, as on its timeline or changed since that fit wrote it,
  // which is checked as a mix all the same (see checkVoice's mixOf).
  const m = t && t.bed ? t : r.mix || null;
  const knownOf = (x) => (x && x.report ? (x.above ? `the fit's ${x.report} in the folder above it says so` : `the ${x.by === "fit" ? "fit's " : ""}${x.report} is next to it`) : "the mark voiceoverfit wrote on the file says so");
  const known = knownOf(t);
  // A fit without a video put the voice on its cues alone and wrote no mix.mp4.
  const cuesOnly = Boolean(m ? m.video === false : t && t.by === "fit" && t.video === false);
  // What the report beside a track changed since says of it: that it
  // changed, by the size and hash it keeps, or that it keeps none. For
  // musicfit's mix in a fit's music/, that is the fit's cues.json in the
  // folder above, which the mix sentence names first (D15).
  const sinceBy = m && m.above ? "that cues.json" : `its ${r.changedSince}`;
  // What a fit's mix holds under the voice, as its cues.json or its mark
  // says, the video's name in it written as every name is (see report's
  // named), where it went in as text with its period escaped (D7 of the
  // round 1 review).
  const bedSaid = (bed) => {
    const of = /^(the music and )?(.+)'s own sound$/.exec(bed);
    return of && of[2] !== "the video" ? `${of[1] || ""}${named(of[2])}'s own sound` : prose(bed);
  };
  const sinceSaid = r.changedSince ? (r.keptNoSum ? `${sinceBy} keeps no size and hash of it` : `it has changed since voiceoverfit wrote it, as the size and hash ${sinceBy} keeps tell`) : "";
  if (m) {
    // The fit's folder, where its cues.json is, the folder above it for
    // musicfit's mix in a fit's music/; a copy known by its mark alone has
    // no folder of the fit's beside it. The finished video launch-film's
    // check measures is the file itself where it is a video, else the fit's
    // mix.mp4 in that folder, where it is still there: launch-film refused
    // the one CHECK.md of a mix.wav named after it was moved (the scoped
    // verify of 0.2.6).
    const folder = m.report ? path.join(path.dirname(file), ...(m.above ? [".."] : [])) : null;
    const beside = folder ? path.join(folder, "mix.mp4") : null;
    const film = cuesOnly ? null : r.audio.video ? file : beside && fs.existsSync(beside) ? beside : null;
    // Over the video's own sound alone, which can be silent where the fit
    // laid no line, as a screen recording's muted track is, launch-film's
    // check fails the mix for that silence unless it is given the stretches
    // the fit's VOICE.md gives for it as `allow`, where this sentence gave
    // that check with none (v12 third round, item 9 of the v12 second
    // rechecks). By what the fit's cues.json or its mark says is under the
    // voice (`ownSound`), where the bed's words decided it, and a video
    // named "the music video.mp4" lost the clause; and only for a mix on
    // the fit's timeline, as those stretches are, where a mix trimmed in
    // place since had them too (v12 fourth round, items 3, 7 and 11 of the
    // v12 third rechecks). A mix known by its mark alone, with no cues.json
    // beside it to vouch for it by its size and hash, gets them as the
    // fit's times that hold only while it is as the fit wrote it, which its
    // mark cannot tell (D26 of the v11 decisions), where such a copy trimmed
    // at its head was sent to them as surely as one beside its cues.json
    // (v12 fifth round, items 9 and 17 of the v12 fourth rechecks). Said
    // after the check, which is given without them, as VOICE.md says it:
    // said before it, as what the check comes with, they were in no object
    // and launch-film failed the mix (the scoped verify of 0.2.6).
    const allowed = Boolean(film && m === t && m.ownSound);
    const video = film ? `launch-film's check measures the finished video's sound and picture: ${launchCheck(film)}` : null;
    const add = allowed ? " Where the video's own sound is silent before the first line, between the lines or after the last, or so quiet there that launch-film calls it silence, launch-film warns of those stretches and fails a video they fill half of: add the `allow` the fit's VOICE.md gives for them." : "";
    const also = m.report
      ? `the check ${params({ command: "check", voice: fromStart(path.join(folder, "voice.wav")) })} checks the voice alone${video ? `, and ${video}` : ""}`
      : `check the fit's voice.wav for the voice alone${video ? `; ${video}` : ""}`;
    const until = allowed && !m.report ? " Those stretches are the fit's times, which hold only while this file is as the fit wrote it, and its mark cannot tell whether it was trimmed since." : "";
    // Changed since, it is off the fit's timeline, and still that mix.
    const on = m === t ? `, on ${cuesOnly ? "the timeline of its cues" : "the video's timeline"}` : `; ${sinceSaid}`;
    lines.push(`It is a fit's mix (${knownOf(m)}): the voice over ${bedSaid(m.bed)}${on}. Only its loudness, true peak and clipping are checked here, since the room, hum, esses and pauses of a mix are the music's or the video's as much as the voice's. ${also[0].toUpperCase()}${also.slice(1)}.${add}${until}`, "");
  }
  // No pause of a fit's track is held against it, between its lines or
  // inside one: a pause a line keeps is the take's own, where this sentence
  // called every pause a gap between lines.
  else if (t && t.by === "fit") lines.push(`It is on ${cuesOnly ? "the timeline of its cues" : "a video's timeline"} (${known}), so no pause in it, between its lines or inside one, is held against it.`, "");
  else if (t && t.by === "clean") lines.push(`It is the cleaned sound of a video${t.cut ? ", cut in time with its picture" : ""} (${known}), so its pauses are the ${t.cut ? "cut " : ""}video's and are not held against it.`, "");
  else if (t) lines.push("It is a video's own sound, so its pauses go with the picture and are not held against it, and no clean given here shortens it. `voiceoverfit clean` cuts pauses out of picture and sound together where it is given `--max-pause`.", "");
  // A track changed since the run that wrote it is read as a take, or as
  // any video's own sound where it has a moving picture (see changedSince),
  // and the silence a voiceoverfit fit laid between its lines read as its
  // room is no room of the take's (D11): each said once, plainly, where
  // neither was said and the room passed.
  const laid = r.checks.find((c) => c.key === "room" && c.fitSilence);
  const changed = sinceSaid && !m ? `${sinceSaid[0].toUpperCase()}${sinceSaid.slice(1)}, so it is read ${t && t.by === "video" ? "as any video's own sound is, not by that report" : "as a take"}.` : "";
  if (changed || laid) lines.push([changed, laid ? fitSilenceSaid({ only: Boolean(laid.onlySilence), of: laid.byFit ? "fit" : laid.inLines ? "lines" : null, sure: laid.fitSilence === "laid", lineFiles: laid.fitFiles === true, many: laid.laidLines > 1 }) : ""].filter(Boolean).join(" "), "");
  const table = lines.length;
  lines.push("| Check | Result | Asked for | Found |", "| --- | --- | --- | --- |");
  // What a check found can name a file or quote a mark: as text, its bars
  // escaped with the rest (see report's prose).
  // A fit's mix's voice row names the video under the voice so too.
  const found = (c) => {
    const mixed = c.key === "speech" ? /^a fit's mix: the voice over (.+)$/.exec(c.found || "") : null;
    return mixed ? `a fit's mix: the voice over ${bedSaid(mixed[1])}` : prose(c.found);
  };
  for (const c of r.checks) lines.push(`| ${c.name} | ${c.status} | ${c.expected || ""} | ${found(c)} |`);
  lines.push("");
  const fixes = [];
  const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
  // A track on a video's timeline keeps its pauses and its length: clean
  // with --max-pause 0 cuts nothing in time, and a video given no
  // --max-pause is not cut. Every fix keeps the loudness the check asked
  // for, and gives the file by its path inside the run's JSON object (see report's params),
  // where it named the file quoted for a shell (W5 of the whole review); a
  // voice.wav that clean made is cleaned again from its own take.
  const asked = by.loudness && by.loudness.status !== "info" && by.loudness.expected ? by.loudness.expected.split(" ")[0] : null;
  const lufs = asked !== null ? { lufs: Number(asked) } : {};
  // What cleaned the track already (a fit, unless it was given --no-clean,
  // or clean), and what that clean was given, from its clean.json, with the
  // take and the files it names where the kit found them (see againAt).
  const made = r.madeBy || null;
  const settings = made && made.by === "clean" ? made.settings || null : null;
  // A video clean.json names: its sound's loudness fix cleans that video
  // again.
  const video = t && t.by === "clean" && made && made.source ? made.source : null;
  // The take clean made a voice.wav (or a still picture's clean.mp4) from.
  const takeName = r.cleanedFrom && !t ? r.cleanedFrom : null;
  // clean cuts nothing from a video it is given no --max-pause for, and
  // --max-pause 0 nothing from a recording, a still picture's included.
  const keep = !(r.audio.video && !r.audio.still);
  const cleanOf = (members) => params({ command: "clean", voice: fromStart(file), ...(r.soundTracks ? { "sound-tracks": r.soundTracks } : {}), ...members });
  const clean = cleanOf({ ...(t && (t.by === "fit" || t.by === "clean") && !r.audio.video ? { "max-pause": 0 } : {}), ...lufs });
  // That clean with its noise reduction left out, which keeps music or
  // another sound under the voice, as its own run, where the fixes gave
  // the clean and then a flag to add to it (D4 of the round 1 review).
  const keepsSound = cleanOf({ ...(t && (t.by === "fit" || t.by === "clean") && !r.audio.video ? { "max-pause": 0 } : {}), skip: "denoise", ...lufs });
  // What voiceoverfit cleaned already has its loudness and peaks set again
  // with every filter left out, so only its level changes and nothing in
  // time: a fit's voice.wav, its mix.mp4 with nothing under the voice, and
  // what clean made, which a clean with its filters would compress twice.
  // It keeps the cuts, the length and the fillers cut of the clean that
  // made it, which a clean of its take with --lufs alone would not.
  const levelOnly = made || (t && t.by === "fit") ? cleanOf({ ...(keep ? { "max-pause": 0 } : {}), skip: "highpass,hum,denoise,deess,compress", ...lufs }) : clean;
  // The clean that made the track, again, of the take or the video it was
  // given (`source`): with the settings it had (a video takes no --length,
  // and its pauses are cut only where it was given a bound for them), a step
  // it left out put back (`back`), another left out (`leave`) or every pause
  // held to `pause`, and the loudness this check asked for, into the folder
  // it wrote, in place of what it made there. Without its settings it cannot
  // be given as it was, and is not. `againGiven` says one was given.
  let againGiven = false;
  const againOf = (source, { isVideo = false, back = null, pause = null, leave = null } = {}) => {
    if (!settings || !settings.again || !source) return null;
    const s = settings;
    const maxPause = pause !== null ? pause : s.maxPause;
    const skip = [...s.skip, ...(leave && !s.skip.includes(leave) ? [leave] : [])].filter((k) => k !== back && !(pause !== null && k === "pauses"));
    const level = asked !== null ? Number(asked) : s.lufs !== -16 ? s.lufs : null;
    againGiven = true;
    return params({
      command: "clean",
      voice: fromStart(s.take),
      ...(s.soundTracks ? { "sound-tracks": s.soundTracks } : {}),
      ...(maxPause !== (isVideo ? null : 1) ? { "max-pause": maxPause } : {}),
      ...(!isVideo && s.length !== null ? { length: s.length, ...(s.maxSpeed !== 1.1 ? { "max-speed": s.maxSpeed } : {}) } : {}),
      ...(s.words !== null ? { words: fromStart(s.words) } : {}),
      ...(s.cut !== null ? { cut: s.cut } : {}),
      ...(s.keep !== null ? { keep: s.keep } : {}),
      ...(skip.length ? { skip: skip.join(",") } : {}),
      ...(level !== null ? { lufs: level } : {}),
      out: fromStart(s.out),
    });
  };
  const into = "puts what it makes in place of what that clean made";
  // What cut a video's sound, for a clean of that video given in words, which
  // without them would have every pause and stretch in it again: the
  // parameters its clean.json keeps, else the four there are. Of its words
  // file it says only that there was one, as the name is that report's text.
  const cutWith = () => {
    if (!t || !t.cut) return "";
    if (!settings) return "with the `--max-pause`, `--words`, `--cut` and `--keep` it was made with";
    const { maxPause, hadWords, cut, keep: held, skip } = settings;
    const by = [...(maxPause > 0 && !skip.includes("pauses") ? [`\`--max-pause ${maxPause}\``] : []), ...(hadWords ? ["the same `--words`"] : []), ...(cut !== null ? [`\`--cut ${cut}\``] : []), ...(held !== null ? [`\`--keep ${held}\``] : [])];
    return by.length ? `with ${list(by)}` : "";
  };
  // The fit that made it, again at the loudness this check asked for, as
  // its parameters where its cues.json vouches for all that fit was given
  // (see fitAgainAt), else in words.
  const fitRun = r.fitAgain && asked !== null ? fitParams({ ...r.fitAgain, lufs: Number(asked) }, { out: r.fitAgain.out }) : null;
  const fitAgain = fitRun ? `Run the fit ${params(fitRun)} again` : `Run the fit again at ${asked} LUFS`;
  // With no voice found, cleaning has nothing to work on.
  const voiced = !(by.speech && by.speech.status === "fail");
  // A clean of the track with every step but the notches left out, for a hum
  // the cleaning that made it left: at the loudness the check asked for, else
  // at the one that cleaning gave it, so nothing but the hum changes.
  // A copy known by its mark alone says no loudness: the track's own, as
  // measured here, keeps it where it is.
  const madeLufs = settings ? settings.lufs : made && Number.isFinite(made.lufs) ? made.lufs : null;
  const ownLufs = Number.isFinite(r.audio.integrated) && r.audio.integrated >= -40 && r.audio.integrated <= -5 ? Math.round(r.audio.integrated * 10) / 10 : null;
  const keptLufs = madeLufs !== null ? madeLufs : ownLufs;
  const notchOnly = cleanOf({ "max-pause": 0, skip: "highpass,denoise,deess,compress", ...(asked !== null ? lufs : keptLufs !== null && keptLufs !== -16 ? { lufs: keptLufs } : {}) });
  if (m) {
    // A mix is made again by the fit, not cleaned: the music is not noise.
    // One the fit left under the loudness it was asked for, over a quiet
    // sound of the video's own, is as loud as the fit makes it: running the
    // fit again sets the voice's loudness, and the mix stays under it.
    const failed = by.loudness && by.loudness.status === "fail";
    const quiet = failed && m.quiet && Number.isFinite(r.audio.integrated) && Number(asked) > r.audio.integrated;
    if (failed && !(quiet && Number(asked) === m.target)) fixes.push(`${fitAgain}; it sets the mix's loudness with the voice's${quiet ? ", as far as the next point lets it" : ""}.`);
    if (quiet) fixes.push(`The fit left this mix under the loudness it was asked for, since ${bedSaid(m.bed)} under the voice is quieter than the voice and fills the time between the lines: it does not lift a mix to make up for that, which would lift the voice past its loudness, and voice.wav has the voice at its loudness. A louder mix needs that sound louder, in the video before the fit or in the edit after it.`);
    if (by.truePeak && by.truePeak.status !== "pass") fixes.push(`The peaks pass -1 dBTP, which some platforms' encoders turn into distortion${r.audio.video ? "; the fit holds mix.wav under it, and encoding the sound for the video can lift a peak a little" : ""}. Run the fit again at a lower loudness.`);
    // Changed since, it stops a fit run again into the fit's folder, as a
    // file of that fit's the user changed (see out's claim), the folder
    // above it for musicfit's mix in music/ (D15). That refusal names every
    // file of the fit's that changed, which moving this mix alone left in
    // the way. Where its report keeps no size and hash of it, nothing says
    // it changed, and moving it did not let a run through where that
    // report keeps none at all: another folder does.
    if (m !== t && fixes.some((f) => f.includes("Run the fit again"))) {
      if (r.keptNoSum) fixes.push(`${m.above ? "The fit's cues.json in the folder above" : "Its cues.json"} keeps no size and hash of this mix, so a fit run again into the fit's folder is refused: give that run another folder with \`--out\`.`);
      else fixes.push("This mix is not as the fit wrote it, so a fit run again into the fit's folder is refused while it is there: give that run another folder with `--out`, or move this mix elsewhere first, with whatever else that refusal names.");
    }
  } else if (voiced) {
    if (by.loudness && by.loudness.status === "fail") {
      if (t && t.by === "fit") fixes.push(`${named(r.file)} is on ${cuesOnly ? "the timeline of its cues" : "the video's timeline"}, so its pauses and its length have to stay. ${fitAgain}, or the clean ${levelOnly}, which changes only its level and keeps its timing.`);
      else if (t && t.by === "clean") {
        // Where its clean.json does not vouch for that clean, its settings
        // are none the check can give: the loudness alone is said, where it
        // sent the reader to the settings the check refused (D14 of the
        // round 2 review).
        const redo = againOf(video, { isVideo: true });
        fixes.push(`${r.audio.video ? `${named(r.file)} is a video, so the pauses and the length of its sound` : `${named(r.file)} is a video's sound, so its pauses and its length`} have to stay. ${redo ? `Run the clean ${redo} of ${named(video)} again, which ${into}` : `Clean ${video ? named(video) : "the video it was made from"} again at ${asked} LUFS${cutWith() && ` ${cutWith()}`}`}, or the clean ${levelOnly}, which changes only its level and keeps its timing.`);
      } else if (made) fixes.push(`Set the loudness with the clean ${levelOnly}, which changes only its level: ${named(r.file)} is what voiceoverfit cleaned already.`);
      else fixes.push(`Set the loudness with the clean ${clean}${t ? ", which cuts nothing out of the video and puts the clean sound under its picture as clean.mp4" : ""}.`);
    }
    if (by.truePeak && by.truePeak.status !== "pass") fixes.push(`The peaks pass -1 dBTP, which some platforms' encoders turn into distortion; the clean ${levelOnly} holds them under it.`);
  }
  const clip = clippingLine(r.audio.clipping);
  if (clip) fixes.push(clip);
  // A track voiceoverfit cleaned already: its room, hum and esses are what
  // that cleaning left, and the same clean again does no more. Only a step
  // --skip left out has a command, the run that made it with that step.
  const who = made ? (made.by === "clean" ? "`voiceoverfit clean`" : "the fit") : null;
  const source = made && made.by === "clean" ? (t && t.by === "clean" ? video : takeName) : null;
  const redo = (step) => {
    if (made.by === "fit") return "run the fit again without it";
    const command = againOf(source, { isVideo: Boolean(t && t.by === "clean"), back: step });
    return command ? `the clean ${command} cleans ${named(source)} again with it` : `clean what it was made from again without it${cutWith() && `, and ${cutWith()}`}`;
  };
  const skippedStep = (step, what) => `${who} left ${what} out (\`--skip ${step}\`): ${redo(step)}`;
  // What made it, again with its noise reduction left out too, which keeps
  // a sound under the voice: as a run where its clean.json vouches for it.
  const keptBy = () => {
    const command = made.by === "clean" ? againOf(source, { isVideo: Boolean(t && t.by === "clean"), leave: "denoise" }) : null;
    return command ? `the clean ${command} cleans ${named(source)} again with the noise reduction left out and keeps it` : "the clean that made it, made again with the noise reduction left out, keeps it";
  };
  const roomTone = by.room ? `The room tone is ${by.room.status === "fail" ? "loud" : "audible"} under the voice` : "";
  // Where the room tone was read in the quiet stretch before the first word
  // or after the last, by the clean or the fit that made the track, as its
  // clean.json or cues.json says, or by this check (its room row's
  // `edges`): who read it there, and the one way out, a condition the run
  // does not claim, as that stretch can be a recorder's near silence before
  // the room comes in or a quieter room, given whatever the room's status,
  // ahead of the clean a take's own fix gives, and inside a room fix that
  // says where the room was read. A video's sound goes with its picture, so
  // it is cut out of both, or cleaned alone; what a run made is trimmed in
  // the take it was made from and made again.
  const madeEdge = Boolean(made && (made.by === "clean" || made.by === "fit") && (((made.where === "edges" || made.levelFrom === "edges") && !made.edgeUnsaid) || (Array.isArray(made.edgeFiles) && made.edgeFiles.length) || Number.isInteger(made.edgeCount)));
  // A fit given --no-clean, which made nothing that cleaned, has its own
  // reading said by the room row (`fitEdges`).
  const noClean = !made && by.room && by.room.fitEdges ? by.room.fitEdges : null;
  // A line file's name as the fixes write it (see report's named), with
  // the line edgeFilesOf puts beside a name two of the fit's line files
  // share outside the code span, as VOICE.md writes it.
  const fileSaid = (n) => {
    const label = / \(line (\d+)\)$/.exec(n);
    return label ? `${named(n.slice(0, label.index))} (line ${label[1]})` : named(n);
  };
  // The line files read so, by name or counted (see edgeFilesOf).
  const files = madeEdge && Array.isArray(made.edgeFiles) && made.edgeFiles.length ? { files: made.edgeFiles } : madeEdge && Number.isInteger(made.edgeCount) && made.edgeCount > 0 ? { count: made.edgeCount } : noClean && Array.isArray(noClean.files) && noClean.files.length ? { files: noClean.files } : noClean && Number.isInteger(noClean.count) && noClean.count > 0 ? { count: noClean.count } : null;
  const fileCount = files ? (files.files ? files.files.length : files.count) : 0;
  const ofVideo = Boolean(made && made.by === "clean" && t && t.by === "clean");
  const edgeOf = !voiced || !by.room ? null : noClean ? { who: "The fit", read: files ? `read the room of ${edgeFilesSaid(files, fileSaid)}` : "read the take's room", way: edgeWay({ again: "fit", files: fileCount, take: !files }).replace(/\.$/, "") } : madeEdge ? { who: made.by === "clean" ? "The clean that made it" : "The fit", read: files ? `read the room of ${edgeFilesSaid(files, fileSaid)}` : ofVideo ? "read the room of the video's sound" : "read the take's room", way: edgeWay({ again: made.by, files: fileCount, take: !files && !ofVideo, video: ofVideo }).replace(/\.$/, "") } : by.room.edges === true ? { who: "The room tone", read: "was read", way: (made && (made.by === "clean" || made.by === "fit") ? edgeWay({ again: made.by, take: !ofVideo, video: ofVideo }) : edgeWay({ again: "check", video: Boolean(t && t.by === "video") })).replace(/\.$/, "") } : null;
  const edgeFix = edgeOf ? `${edgeOf.who} ${edgeOf.read} in the quiet stretch before the first word or after the last. ${edgeOf.way}.` : null;
  const roomFrom = fixes.length;
  if (voiced) {
    // A room that was not measured (no pause long enough to hear it in) has
    // nothing to fix that check can tell.
    if (by.room && (by.room.status === "warn" || by.room.status === "fail")) {
      // A room that loud may be music under the voice with too few rests
      // here to be told apart (see soundUnder), which clean would take down,
      // and which a run with --skip denoise kept.
      const music = by.room.status === "fail";
      // On an ffmpeg whose noise reduction takes out less in one run, as
      // 4.4's and 5's, a newer one takes more of a steady sound out, and
      // one near the voice the older one can leave as it was.
      const newer = by.room.olderDenoiser ? ", and so does ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4.4's or 5's" : "";
      const near = Number.isFinite(r.audio.voice) && Number.isFinite(r.audio.room) && r.audio.voice - r.audio.room < NEAR_VOICE;
      // A newer ffmpeg only where this one's runs, tried where the clean
      // would learn the room, fall short of what it asks for by FEW dB or
      // more.
      const short = by.room.olderDenoiser && near && by.room.trial && by.room.trial.drop < by.room.trial.nr - FEW;
      // A room that changes level part way, whose louder part this check
      // does not read, as the row says (see run in checkVoice): that part
      // came down less where the run learned the noise in the other.
      const unread = by.room.louderUnread ? by.room.fitChange || by.room.cleanChange : null;
      // A louder part this check reads near the voice, its pauses read as
      // speech there, which a pass kept out of the summary.
      const held = r.audio.roomChanges && Number.isFinite(r.audio.roomChanges.pauses) ? r.audio.roomChanges.pauses : null;
      const nearPart = by.room.louderNamed && Number.isFinite(by.room.louder) ? (held !== null ? held : by.room.louder) : null;
      // The part not read is said alone where the room this check reads
      // passes by its own level, and after that room's own fix where it
      // warns or fails, as any room's is given, where it took that fix's
      // place and a room 27 dB under the voice failed with no word of it.
      const unreadFix = unread ? `The room changes level part way (${changesSaid({ changesAt: unread.at, changes: unread.changes })}), and ${by.room.fitChange ? "the fit" : "\`voiceoverfit clean\`"} learned its noise in the quieter part, so ${unread.lines ? `${linesSaid(unread.lines)}, over the louder part, ${unread.lines.length === 1 ? "holds" : "hold"} a louder room, which came down less` : "the louder part came down less"} and this check does not read it: listen ${unread.left ? `at ${list(times(unread.left.at))} of this track, where ${unread.left.upTo ? "up to " : ""}${unread.left.seconds.toFixed(2)} s of it stays${unread.left.more ? ", and after those" : ""}` : "there"}.${by.room.levelPasses ? " A room that holds one level does more, or a speech model made for it." : ""}` : null;
      if (nearPart !== null) fixes.push(`The room changes level part way, and its louder part ${held !== null ? "has its pauses" : "sits"} at about ${dbfs(nearPart)}, ${Math.floor(r.audio.voice - nearPart)} dB under the voice, ${made ? `as ${who} left it: listen there; a room that holds one level does more, or a speech model made for it.` : `where its pauses can read as speech: the clean ${clean} learns the noise in one part of the room and takes the other down by another amount, so listen there to what it makes; a room that holds one level does more.`}`);
      else if (unread && by.room.levelPasses) fixes.push(unreadFix);
      // A fit that cleaned nothing (--no-clean), whose room this row gives as
      // that fit read it in its take, its lines holding no pause to hear it
      // in: a clean of the track cannot learn the noise there either and runs
      // none, so the way out is the fit run again with its cleaning, which
      // learns the room in the take before it lays the lines, as the hum's
      // fix says (D19 of the v9 decisions), where this sent the track to that
      // clean, whose check then passed with the room not measured.
      else if (!made && by.room.byFit) fixes.push(`${roomTone}, and the fit cleaned nothing (\`--no-clean\`): run the fit again without that flag.`);
      else if (!made) fixes.push(`${roomTone}. The clean ${clean} takes steady noise down; a quieter room does more.${short ? ` Tried where that clean learns the room, this ffmpeg's noise reduction takes it down by ${Math.max(0, Math.round(by.room.trial.drop))} dB of the ${by.room.trial.nr} it asks for, as 4.4's and 5's take out less than that of ffmpeg 6 or newer: with a newer ffmpeg (\`FFMPEG_PATH\`) the clean takes more of it out.` : ""}${music ? ` If it is music or another sound under the voice rather than a room, the clean ${keepsSound} leaves the noise reduction out and keeps it: the noise reduction takes such a sound down where it is soft.` : ""}`);
      else if (made.skipped.includes("denoise")) fixes.push(`${roomTone}, and ${skippedStep("denoise", "its noise reduction")}${music ? ", unless that sound is music or another sound under the voice, which --skip denoise keeps" : ""}.`);
      else if (made.denoised === false && made.uneven) fixes.push(`${roomTone}, and ${who} took none of it out, since the take's pauses are too uneven to learn its sound from, as under a strong low rumble: a quieter room does more.`);
      // A take whose room was read in the quiet stretch before its first
      // word or after its last, as over a recorder's near silence before the
      // room comes in, has the way out, which names the line files read so
      // (`edgeFiles`), where it asked for a second of the room's own sound
      // before the first word; any other the general one, which makes no
      // claim about the take.
      else if (made.denoised === false && madeEdge) fixes.push(`${roomTone}, and ${who} took none of it out: it ${edgeOf.read} in the quiet stretch before the first word or after the last. ${edgeOf.way}; a quieter room does more.`);
      else if (made.denoised === false) fixes.push(`${roomTone}, and ${who} took none of it out: a quieter room does more, and so does a take with any near silence trimmed off its start and end and a second of the room's own sound kept before the first word, for the noise reduction to learn it from; silence an editor puts there is no room and does not help.`);
      // Known by its mark alone: what its cleaning did to the room is not known.
      else if (made.denoised === null) fixes.push(`${roomTone}, and ${who} cleaned it already: a quieter room does more, or a speech model made for it.`);
      // Its noise reduction ran and left the room as it was, as ffmpeg 4.4's
      // can under a loud, steady sound, and was left out for that.
      else if (made.left || (made.roomDown !== null && made.roomDown < 1)) fixes.push(`${roomTone}, and ${made.by === "clean" ? "the noise reduction of `voiceoverfit clean`" : "the fit's noise reduction"} left it as loud as it was${made.left ? ", so the run left it out" : ""}: a quieter room does more${newer}, or a speech model made for it.`);
      // Read in the quiet stretch before the first word or after the last,
      // and learned there (`atEdge`, see clean's edgeRead) or not: that
      // stretch came down so far, as the step says, with the way out, where
      // this said the fit learned the room in the take's pauses and gave the
      // drop of a recorder's near silence as the room's; for line files, as
      // measured where each file's room tone was read, up to the most any
      // came down.
      else if (madeEdge && made.roomDown >= 1 && !made.roomChanges) fixes.push(`${roomTone} after ${who} took the room noise down ${files ? `by up to ${Math.round(made.roomDown)} dB, as measured where each file's room tone was read, for ${edgeFilesSaid(files, fileSaid)} in the quiet stretch before the first word or after the last` : `where it read the room tone${made.atEdge ? " and learned its noise" : ""}, in the quiet stretch before the first word or after the last`}. ${edgeOf.way}; a quieter room does more.`);
      // Read between a fit's words 3 dB or more over what its noise reduction
      // left in the take's pauses, learned in one stretch of the take: a
      // clean of the track learns the room in its lines' own pauses.
      else if (made.by === "fit" && made.roomDown >= 1 && Number.isFinite(by.room.fitAfter) && r.audio.room - by.room.fitAfter >= 3) {
        const fitLevel = asked !== null ? lufs : Number.isFinite(made.lufs) && made.lufs !== -16 ? { lufs: made.lufs } : {};
        fixes.push(`${roomTone} after the fit took it down, and between the words it sits ${Math.round(r.audio.room - by.room.fitAfter)} dB over the ${dbfs(by.room.fitAfter)} the fit left in the take's pauses, where it learned the room: the clean ${cleanOf({ "max-pause": 0, ...fitLevel })} learns it in the lines' own pauses and takes it down there, keeping the timing. What that leaves needs a quieter room, or a speech model made for it.`);
      // A newer ffmpeg also where the room is the After of a clean that ran
      // ffmpeg 4.4's noise reduction several times (see cleanAfter), on
      // whatever ffmpeg the check runs: one run of ffmpeg 8's took near0's
      // room down 22 dB where 4.4's three took 13, and this fix sent every
      // such clean on the hosted worker to a quieter room.
      } else fixes.push(`${roomTone} after ${who} ${made.roomDown >= 1 ? `took it down${made.lineFiles ? ` by up to ${Math.round(made.roomDown)} dB` : ""}${made.roomChanges ? " where it learned it, in one part of a room that changes level part way, and the other part by another amount" : ""}` : "ran its noise reduction"}: what is left needs a quieter room, ${(made.roomDown !== null && made.roomDown < FEW && by.room.olderDenoiser) || by.room.byClean ? "ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4.4's or 5's, " : ""}or a speech model made for it.`);
      if (nearPart === null && unread && !by.room.levelPasses) fixes.push(unreadFix);
    }
    // The way out of a room read at the edges, where no room fix gave it:
    // ahead of the clean a take's own fix gives, so the stretch is trimmed
    // first, else after the room's fixes.
    if (edgeFix && !fixes.slice(roomFrom).some((f) => f.includes(edgeOf.way))) fixes.splice(!made ? roomFrom : fixes.length, 0, edgeFix);
    // A sound under the words the room does not hold: whatever the room's
    // status, it may be music, which a noise reduction would take down.
    if (by.room && Number.isFinite(by.room.underWords)) {
      // A room this quiet gets no noise reduction, so the sound stays: as
      // clean's own note says (see settings).
      const quiet = !(r.audio.voice - r.audio.room < 50 && r.audio.room > -78);
      const stays = made ? made.denoised !== true : quiet;
      // A fit cut that sound at each line's edge, whatever its cleaning did.
      if (made && made.by === "fit") fixes.push(`A sound sits under the words at about ${dbfs(by.room.underWords)}${by.room.underWordsByFit ? ", as the fit read it in the take" : ", over the quiet between them"}. If it is music or another sound under the voice rather than a room, the fit cut it at the edges of each line and left the voice silent between the lines: fit the voice alone where you have it, and lay the music under it with \`--music\` or in the edit.`);
      else fixes.push(`A sound sits under the words at about ${dbfs(by.room.underWords)}, over the quiet between them. If it is music or another sound under the voice rather than a room, ${stays ? (made ? "no noise reduction ran, so that sound stays" : "no noise reduction runs on a room that quiet, so that sound stays") : made ? keptBy() : `the clean ${keepsSound} leaves the noise reduction out and keeps it: the noise reduction takes such a sound down where it is soft`}.`);
    }
    if (by.hum && by.hum.status === "warn") {
      // A hum that is the fit's reading stays the fit's to take out, whatever
      // made the track since.
      if (by.hum.byFit && !made) fixes.push("Mains hum is in the track, and the fit cleaned nothing (`--no-clean`): run the fit again without that flag.");
      else if (by.hum.byFit) fixes.push("Mains hum is in the track, and the fit left its notches out (`--skip hum`): run the fit again without it.");
      else if (!made) fixes.push(`Mains hum is in the track; the clean ${clean} notches it out.`);
      else if (made.skipped.includes("hum")) fixes.push(`Mains hum is in the track, and ${skippedStep("hum", "its notches")}.`);
      // Line files the fit's cues.json says it notched no hum out of, as the
      // row names them: what that report says, and no cause (D30 of the v12
      // decisions), where this called the hum what the fit's notches left
      // of a louder hum and sent it to be recorded again (v12 round, items
      // 1, 4 and 13 of the v11 second rechecks).
      else if (made.by === "fit" && typeof by.hum.notNotched === "string") fixes.push(`Mains hum is in the track, and the fit notched none out of ${prose(by.hum.notNotched)}, as its cues.json says; the clean ${notchOnly} notches it out with nothing else done again.`);
      // A fit that found no hum to notch out of the take or its line files.
      else if (made.by === "fit" && made.notched === false) fixes.push(`Mains hum is in the track, and the fit notched none out; the clean ${notchOnly} notches it out with nothing else done again.`);
      // A clean that found no hum to notch out, which a clean of what it
      // made can hear: with its other steps left out, so nothing else is
      // done twice.
      else if (made.by === "clean" && made.notched === false) fixes.push(`Mains hum is in the track, and \`voiceoverfit clean\` found none to notch out; the clean ${notchOnly} notches it out.`);
      // A hum on a base the run notched none on, as a take over a hum on
      // each mains keeps one, is no residue of its notches: the notch-only
      // clean notches it out, where this called it what the notches left of
      // a louder hum (v11 round, beside item 0 of its first rechecks).
      else if (Array.isArray(made.notchedBases) && r.audio.hum && [50, 60].includes(r.audio.hum.base) && !made.notchedBases.includes(r.audio.hum.base)) fixes.push(`Mains hum is in the track after ${who} cleaned it, a ${r.audio.hum.base} Hz hum where it notched out the ${list(made.notchedBases.map(String))} Hz one; the clean ${notchOnly} notches it out with nothing else done again.`);
      // What notches left of a louder hum, which a clean of the track with
      // its notches alone takes out; after such a clean, the recording.
      else if (made.by === "clean" && settings && ["highpass", "denoise", "deess", "compress"].every((k) => settings.skip.includes(k))) fixes.push("Mains hum is in the track after a `voiceoverfit clean` that did nothing but notch it: what is left needs the recording made again away from what hums.");
      // A copy known by its mark alone: whether that cleaning notched a hum
      // is not known.
      else if (made.notched === null) fixes.push(`Mains hum is in the track after ${who} cleaned it; the clean ${notchOnly} notches it out with nothing else done again, and what a clean of that leaves needs the recording made again away from what hums.`);
      // What its notches left only where the run notched the hum's base in
      // every line file it laid, as a take's clean and fit do: line files on
      // two mains had each hum notched out of some of them, so the hum heard
      // can be one no notch ran on (D30 of the v12 decisions).
      else if (made.by === "fit" && made.lineFiles && Array.isArray(made.notchedBases) && made.notchedBases.length > 1) fixes.push(`Mains hum is in the track after the fit cleaned it; the clean ${notchOnly} notches it out with nothing else done again.`);
      else fixes.push(`Mains hum is in the track after ${who} cleaned it, what its notches left of a louder hum; the clean ${notchOnly} notches that out with nothing else done again, and what a clean of that leaves needs the recording made again away from what hums.`);
    }
    // What clean made from a take of a plain name: that clean again, every
    // pause held to the bound. What voiceoverfit cleaned without such a
    // take: its pauses cut with every filter left out.
    if (by.pause && by.pause.status === "warn") {
      const again = againOf(takeName, { pause: r.rules.pause });
      const shorter = again || cleanOf({ "max-pause": r.rules.pause, ...(made ? { skip: "highpass,hum,denoise,deess,compress" } : {}), ...lufs });
      fixes.push(`A pause is longer than ${sec(r.rules.pause)}; the clean ${shorter} shortens the pauses to that, but for the soft end of a word${again && settings.keep !== null ? " and what its `--keep` holds" : ""}. Leave a track that sits on a video's timeline as it is: its pauses are where its lines go.`);
    }
    if (by.sibilance && by.sibilance.status === "warn") {
      if (!made) fixes.push(`The esses are sharp; the clean ${clean} softens them.`);
      else if (made.skipped.includes("deess")) fixes.push(`The esses are sharp, and ${skippedStep("deess", "its de-esser")}.`);
      else fixes.push(`The esses are sharp after ${who} cleaned it: a de-esser set by ear, in an editor, does more.`);
    }
    if (by.channels && by.channels.status === "warn") fixes.push(`The clean ${clean} ${by.channels.used === "difference" ? "mixes the two with one turned over" : `would use the ${by.channels.used} channel alone`}.`);
  }
  if (!voiced) {
    // A track a fit or a clean made over a loud steady sound it left in: its
    // words can rise less than 10 dB over that sound, which this reading
    // does not tell from it. What made it is known by its cues.json, its
    // clean.json or its mark, and a fit given --no-clean by its timeline.
    const run = made ? (made.by === "clean" ? "`voiceoverfit clean`" : "the fit") : t && t.by === "fit" ? "the fit" : null;
    const sounding = Number.isFinite(r.audio.integrated) && r.audio.integrated > -70;
    if (run && sounding) {
      const again = run === "the fit" ? "run the fit again" : "clean the take again";
      const its = run === "the fit" ? "the fit's" : "its";
      // What the run did with that sound, as what made it says: left out on
      // request, nothing cleaned, a noise reduction that ran (and on an
      // ffmpeg whose noise reduction takes out less in one run, a newer one
      // takes more), none that ran, or, known by a mark alone, not known.
      const newer = by.speech && by.speech.olderDenoiser ? ", and so does ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4.4's or 5's" : "";
      const why = made && made.bed !== undefined && made.bed !== null ? "that run found music or another sound under the voice, which a noise reduction would take down: fit the voice alone where you have it" : made && made.uneven ? "the take's pauses are too uneven to learn the room from, as under a strong low rumble: a quieter room gives words that stand out" : "the take has no pause long enough to learn the room from: a quieter room gives words that stand out, and so does a take with any near silence trimmed off its start and end and a second of the room's own sound kept before the first word";
      const how = made && made.skipped.includes("denoise") ? `${run} left one in on request (\`--skip denoise\`): ${made.by === "clean" ? redo("denoise") : `${again} without that`}, unless that sound is music to keep` : !made ? "the fit cleaned nothing (`--no-clean`): run the fit again without that flag" : made.denoised === true ? `${its} noise reduction left one in${made.left ? ", as loud as it was, and was left out for it" : ""}: a quieter room leaves less of it${newer}` : made.denoised === false ? `no noise reduction ran, since ${why}` : `${run} cleaned it and left one in: a quieter room leaves less of it`;
      fixes.push(`No voice stands out: ${named(r.file)} is not silent (${lufsOf(r.audio.integrated)}), but nothing in it rises 10 dB over its own background. Words can sit that near a loud steady sound under them, and ${how}. The VOICE.md of the run that made it gives that sound's level.`);
    } else if (by.speech && by.speech.faint && sounding) fixes.push(`No voice stands out: ${named(r.file)} is not silent (${lufsOf(r.audio.integrated)}), and its sound rises over the steady sound under it in places, but nothing in it rises 10 dB over that sound, as words can sit that near a loud fan or noise. A quieter room, or a speech model made for it, gives words that stand out.`);
    // A sound whose channels and rate ffprobe does not give, as one that
    // starts more than 100 s after its picture, can be read as silent or
    // full of gaps: the way out tried on such a video, its sound decoded
    // into a file of its own, which ffmpeg writes only with that stream
    // named, as it leaves out a stream it has not learned, where the fix
    // sent the user to check that the file was not muted (item 7 of the
    // v12 eighth rechecks).
    else if (!(r.audio.channels > 0) || !(r.audio.sampleRate > 0)) fixes.push(`No voice was found, and ffprobe gives the sound no ${!(r.audio.channels > 0) ? `channels${r.audio.sampleRate > 0 ? "" : " and no rate"}` : "rate"}, which its reading goes by: decode its sound into a WAV of its own with ffmpeg, naming its sound stream (\`-map 0:a:${r.audio.track || 0}\`), and check that.`);
    else fixes.push("No voice was found: check that this is the right file and that its sound is not muted.");
  }
  // A fit's line whose file held no voice that stands out, laid whole.
  if (by.speech && by.speech.faintLines) {
    const f = by.speech.faintLines;
    // The file's name as the prose of every Markdown report writes it, its
    // backslashes and backticks escaped (kit-lessons 3.18), where o`k.wav
    // opened code here while the row above wrote o\`k.wav.
    const said = f.every((x) => Number.isInteger(x.n)) && f.length === 1 ? `Line ${f[0].n}${f[0].file ? `, ${named(f[0].file)},` : ""}` : faintSaid(f, named);
    fixes.push(`${said[0].toUpperCase()}${said.slice(1)} ${f.length === 1 ? "holds" : "hold"} no voice that rises 10 dB over the steady sound under ${f.length === 1 ? "it" : "them"}, so the fit laid all of ${f.length === 1 ? "its" : "their"} sound as ${f.length === 1 ? "the line" : "the lines"}, that sound with the words, as its cues.json says. A quieter room, or a speech model made for it, gives words that stand out.`);
  }
  if (fixes.length) {
    lines.push("## What to fix", "");
    // A run that cleans the take a voice.wav was made from again, or the
    // video a video's cleaned sound was: what that is, by the clean.json
    // next to the track.
    const from = takeName || video;
    const what = takeName ? "what `voiceoverfit clean` made" : `${r.audio.video ? "the video" : "the sound"} \`voiceoverfit clean\` made`;
    if (againGiven && from) lines.push(`${named(r.file)} is ${what} of ${named(from)} (the clean.json next to it says so). A clean of ${named(from)} here has the settings that clean had, and ${into}.`, "");
    for (const f of fixes) lines.push(`- ${f}`);
    lines.push("");
  }
  // How to make a run of voiceoverfit this report gives, said once, before
  // the first: each names its voice after its command, where launch-film's
  // check names a film.
  const first = lines.findIndex((l) => /`\{"command":"[a-z]+","voice":/.test(l));
  if (first !== -1) lines.splice(lines[first].startsWith("- ") ? lines.indexOf("## What to fix") + 2 : first, 0, RUNS, "");
  lines.push("## How it was measured", "");
  // A track a clean or a fit wrote is read by the report beside it only
  // while it holds what that run wrote (see changedSince), so what the
  // bullets below say of what a clean or a fit made, by its clean.json or
  // cues.json, holds of such a track alone, where they spoke of a fit's
  // voice.wav read by its lines over one changed since, which CHECK.md
  // opened by saying it reads as a take. A fit's mix with music or the
  // video's sound under the voice is the exception, checked as that mix
  // changed since or not (see madeOn), where this sentence said a changed
  // one is read as a take in the CHECK.md that checked it as a mix. Nor can
  // a mark tell that a fit's lines hold the silence an earlier fit laid
  // between its own, as only that fit's cues.json keeps it: a copy of such
  // a fit's track passed that silence as its room (v8 round).
  lines.push("What a clean or a fit made is read by the clean.json or cues.json beside it (musicfit's mix in a fit's music/ folder by the fit's cues.json above it) only while it holds what that run wrote, as the size and hash that report keeps of it tell; one that report finds changed since, or keeps no size and hash of, is read as a take, or as any video's own sound where it has a moving picture, whatever mark it carries, except a fit's mix with music or the video's own sound under the voice, which is checked as that fit's mix either way; and a copy away from that report is known by its mark alone, which cannot tell an edit, nor whether its lines hold the silence an earlier voiceoverfit fit laid between that fit's lines, or where it carries no mark, as what a clean cut in time made of a recording carries none, is read as a take.", "");
  // The loudness of a file whose channels were all read as one, as its
  // channels row says, is that of their average, which no downmix by a
  // layout gives (v12 fifth round, item 11 of the v12 fourth rechecks).
  const averaged = Boolean(by.channels && by.channels.used === "all");
  lines.push(`- Loudness and peaks with ffmpeg's EBU R128 meter; the true peak is read 4x oversampled, and for a file of more than two channels on each of them as recorded, the highest given, while the loudness is ${averaged ? "that of the average of all of its channels" : "the downmix's"}.${r.audio.estimated ? " The track is under 0.4 s, too short for the meter's integrated loudness, so its loudness is the power of its loud part (the 10 ms stretches within 30 dB of the loudest), as clean and a fit level a track that short: about as much, give or take a dB or two." : ""}`);
  lines.push("- The room tone is the level of the quiet stretches between the words (stretches of 0.25 s or more near the quietest 5 % of 50 ms stretches, read as the middle of their own levels, or the pauses' own sound without a hum's lines when that is lower), above 80 Hz. Stretches before the first word or after the last count only when there are none between and they are not fading, or when the clean.json next to the track says the clean that made it read the room there and the track holds what that clean wrote; the pauses' own sound is read in those of them that are not fading too, so the level can be theirs. A room read 20 dB or more under the track's quietest 5 %, where a sound holds near that 5 % for two stretches of 0.25 s or more and that 5 % sits 12 dB or more under the voice, leaves a sound under the words its pauses do not hold, as under music with one rest in it, and says so; a quietest 5 % nearer the voice is its own soft syllables. The room is read near the track's quietest moments, so one that changes level during the track is given at its quieter level, or at its louder one when the quieter part is under a twentieth of the sound. Where the track's own quiet sits at two levels 6 dB or more apart, a second or more of each and those at each together in time, as a room that steps up or down part way, ramps up, or comes on and goes off once leaves them, its pauses are read against the room there, so the louder part's pauses are pauses, but not always where that room sits within about 12 dB of the voice: there they can read as speech, as over any room that near, and the room tone row gives that louder part's level, read in its own quiet stretches held half a second between the first word and the last, beside the quieter one's, and warns of it, and the longest pause row says a longer pause there can go unread. Where that part's pauses are each under half a second, as after a clean that cut them to half a second, held syllables give that level: where what reads as no speech there sits 6 dB or more under it, the row gives that level beside it, and no pause there goes unread; where it reads as speech too, as near the voice, the two cannot be told apart. A steady room within about 10 dB of the voice that comes on only after the last word reads as speech there, the take's last word being the end of the take, and is named so as a louder part in check of the take, and in what clean made where it stays more than a few dB under the voice, or else by the clean.json beside it, as below. A room that comes on and goes off more than once, as an air conditioner that cycles or a fan that spins up again, is read as one room at its quieter level, and its pauses where it is louder read as speech, so a longer pause there goes unread and no row says so. Under a hum it is read through a notch on each of the hum's lines, and a loud hum can leave it reading up to about 20 dB over the true room. After several runs of ffmpeg 4.4's noise reduction, which leave the pauses uneven, this reading of what clean made can sit under the room that clean read in the take it cleaned, before any cut, and where it sits more than 6 dB under it, as in the 0.3 s clean kept before the first word, where the denoiser starts quieter than it goes on, that clean's reading is given; where the clean.json next to it says that clean read the room between the words and found no music there, that unevenness is not taken for music, and where it says where that clean kept the words, as recorded, over a room that changes level or where it took a click or a keystroke for no word, its speech and pauses are read there. Where clean notched a hum under a gate's words, the notches ring on into the gate's silence at about -80 dBFS, and that is read as a very quiet room, as clean's VOICE.md gives it after too. On ffmpeg 4.4, what clean made of a recording with an edit's mutes between its words, whose room that clean read before the first word, can have those mutes read as digital silence between the words, given as info, and the row gives the room that clean read beside it. A voice that rises less than 10 dB over the steady sound under it is no voice to this reading: wherever such a sound stays, as ffmpeg 4.4's noise reduction leaves it, or a run with its noise reduction left out keeps it, a fit's or a clean's compressed words can sit that near it, and the fix says so. Digital silence, 0.15 s or more of it, is no room before the first word or after the last, or in a track whose pauses or edges hold a room; a track left silent in more of its pauses than hold a sound, a sound holding in no more than two of them or a third, is read as digital silence between the words, and under twenty such stretches only where the voice falls away toward them, 15 dB or more under its peaks around nine in ten of them, and under six of them with no stretch of sound of half a second or more beside them. With no quiet stretch of sound at all, six such stretches or more are read so whatever the voice does at them, and fewer take three that the voice falls away toward, or a voice that fades into it or dips toward it between its sounds; a line silent at both ends, with no pause, whose voice fades into it and dips toward it between its sounds, is read as digital silence at both ends. No room can be heard in digital silence, so the row gives it as info, whatever made the track, and never passes it. Digital silence is what this reading takes for no sound at all: a model's faint floor, a gate's residue or the pauses of a cleaned take can read as a very quiet room instead, given at its level, and what a clean gives as its room tone after, and a fit as the room tone of its voice.wav, is what this reading gives of the voice.wav it wrote, while a clean's step says its noise reduction took the room down by that clean's own reading of the cleaned take, before any cut, so this reading of what it wrote can give the room louder than the clean's Before. The near silence a recorder or a codec can leave at the track's start or end, a little over digital silence, at -80 dBFS or under and 20 dB or more under its quietest moments between the words, or 40 dB or more under them at any level where it holds steady, is no room either, nor speech, and the track is read as it would be without it, but for near silence only a little more than 20 dB under the room at the start or end of a track with no pause between its words, which can keep the room there from being read, or be read as the room at its own level. Near silence less than 20 dB under them, or a quieter room, that holds the track's quietest moments before the first word or after the last is read as the room at its own level, and the row says it was read there where every stretch it was read in lies before the first word or after the last of the speech this check counts; over a steady sound within about 12 dB of the voice the reading that finds the room can lose the words after the first second and read it among them, and the row then gives its level alone. Where the clean.json or cues.json next to the track says a clean, or a fit that cleaned, read it there, the row or its fix says so where the track holds a voice; a copy away from that report cannot tell, and nor can a voice.wav changed since that run wrote it, which is read as a take; what clean made of such a take is read in what that clean kept of that stretch, and where it reads no room there, the row says why. In a fit's voice.wav the silence between the lines is the fit's, and the room is read in the lines' own steady pauses among their quietest moments, never in the margins around a line's words; digital silence among a line's words is read as a take's would be, and never where its cues.json gives the room in dBFS. When the lines hold none, or a hum fills them, the room as the fit read it stands in, from its cues.json (a hum heard under the words alone fills them unless it sits 6 dB or more under the level they read at, as a machine's lines under a loud room do, and then the room is read in them), as digital silence only where the fit's reading of the take as recorded took its pauses for no sound, else at the level the fit read at the new loudness, however far down, and in what clean made of such a track, the digital silence the fit read there, which that clean kept, from the clean.json next to it. Where that cues.json says the take's room changes level part way, the row says so, and when, in seconds of the take: where the room it gives is the part the fit learned the noise in, the quieter one, the lines over the louder part hold a louder room, which came down less and is not read here, so the row names those lines, gives that part's room as it was before the cleaning, at the new loudness, and warns, and where no line holds a twentieth of a second of that part once its pauses were tightened, it says no line lies over it and does not warn; a copy away from that cues.json cannot tell. What clean made of a take whose room changes level is read so too, by the clean.json beside it, where the room this reading gives sits within 3 dB of the one clean read after its cleaning, or under it; where all of the louder part lay inside pauses that clean cut, or in what it cut from the end to fit `--length`, under a twentieth of a second of it left, the row says the track holds none of it and does not warn, and where those cuts cut into it or moved it, it says how long what stays of it is, at most how long where the room changed in a range the reading gives, and where in the track, and warns. A voice 45 dB or more over it passes, digital silence aside; under 30 dB fails. A room's quiet stretches between the words sit at its room tone; when one sits there and two others more than 6 dB under it, they are taken for music or another sound under the voice, and the room is not measured, unless more of them sit at the room tone than under it and those under it lie together in one part of the track, as a hum that comes on part way or a room that changes level leaves them. A track whose clean.json, next to it, says the clean that made it found such a sound in the take has it too, as that clean found, since the clean's compression brings those moments nearer one level.");
  lines.push("- Hum is looked for in the pauses, and with 0.2 s of them or more that held no hum, as a line on 50 or 60 Hz standing out both in the pauses and under the speech; with less, under 4 s of speech or more, where the speech is, and in a fit's voice.wav under its lines, where what it listens to there holds 4 s of speech or more. Its lines stand out from the sound around them, hold from one pause to the next and sit on whole multiples of one frequency within 1 % of 50 or 60 Hz, read off its first four lines; those higher up count only within a tenth of a percent of their multiple. It takes two of them at least that stand out clearly, one of them the first, second or third, or in the pauses the first alone with another, or four of them, or the line on 50 or 60 Hz alone, 15 dB over the sound around it, through four parts of the pauses or both ways as above. A line under the speech alone within 16 dB of the voice is the voice's own, held at one pitch, when its strongest line swings 3 dB or more from one part of the speech to the next, as a voice does with its syllables and a mains hum does not. Where a hum loud enough to fill the levels above 80 Hz leaves under 4 s of speech there, where the voice speaks is read above 300 Hz. Where those find none, in the track's own quiet read stretch by stretch by its level, wherever it lies and in a track of any length, as when a hum comes on part way, and then under the speech in up to 16 blocks of 6 s spread evenly through the track, as under a noise gate or a noise suppressor, also from its first line alone 25 dB out; stretches of digital silence themselves are not looked in. Its level is read from its first four lines and those higher up that stand out clearly. Found in a part of the track alone, it is given the first and last pause or second of speech that hold it; one found in the track's own quiet is given none when the first and the last of that quiet hold it. It is looked for under music or another sound under the voice too, since notes seldom sit on those lines; a bed tuned so that its notes land on multiples of 50 or 60 Hz, or a machine in the room whose own lines sit within 1 % of them, can read as hum, and `--skip hum` keeps it. None found there, what is left of a hum a fit notched out of a take with such a sound under the voice, or nothing to look in, is not measured, over digital silence too, whatever made it: none is given only where a search ran and heard none, also beside a hum a fit notched out, and a hum a fit notched out of only some of its line files, as its cues.json says, is not measured, or given at the level it is heard at, the others named. What a clean gives as the hum after, and a fit as the hum of its voice.wav, is what this row gives of the voice.wav it wrote. A hum that comes on part way over a room within about 30 dB of the voice adds only a few dB to that room, and can go unfound: then the row says none. A hum a fit or clean left in on request that check does not hear is given as that run read it in the take, and a hum 50 dB or more under the voice passes, a trace of one after the notches included, but beside line files a fit's cues.json says it notched none out of, where it is not measured.");
  lines.push("- A pause is a stretch of at least 0.15 s more than 30 dB under the voice, or near the room tone, and at least 12 dB under the voice, as clean reads the pauses it cuts. Over a steady sound within 30 dB of the voice it is where that sound holds, its 50 ms levels within 4 dB of the sound around it, the quietest 5 % of the 3 s on either side, so a soft word a few dB over it is no pause, and a sound that rises during the track is held at the level it has there, and so it is in what clean made of a take over such a sound, which its clean.json says, after its noise reduction took the sound down; words within about 4 dB of such a sound cannot be told from it. Before the first word and after the last, a stretch over it that lies half a second or more from any louder word, or after the last word a second for one under a quarter of a second, is the sound's own swing, as traffic or a fan that varies has it, or a noise reduction leaves it, and where such a stretch lasts 0.1 s or more and the sound heard apart from the words swings, half of it standing a dB or more over its quietest moments, those 4 dB rise to it, up to 8 dB, or 18 where a noise reduction ran, and to how far clean read it swinging where its clean.json says so; in a sound that holds, such a stretch is one of its own, a breath or a rustle, and raises nothing, and a stretch that holds over the sound for under 40 ms, as a click or a keystroke does, is no word, but over a loud sound, typing that starts within about 0.15 s after a word, or ends that near the next one, reads as part of that word for its whole length; between the first word and the last such a stretch is a soft word, so a swing of the sound in a long pause that rises over the swing it shows before and after the words, or in a track that holds none of it there, counts as speech. Words softer than that cannot be told from it, nor a soft word on its own that far from any louder one before the first word or after the last. Music or another sound with no rest in it that starts part way, and plays on under the words, reads as speech, so the pauses under it go unread. The silence before the first word and after the last does not count. There the track is read with one room, where the room read at two levels is louder there, as music before the first word or after the last, or a louder room there, reads: that sound counts as speech, in the voice row too, and the room between it and the words is a pause, as clean cuts it.");
  lines.push("- Clipping is a run of samples at full scale, or of the same value at the track's very peak (a clipped recording turned down later). A WAV, FLAC or other lossless file is read for it at its own sample rate, since resampling rounds off flat tops, and a file of more than two channels on each of its channels as recorded, before they are brought to two, which names them.");
  lines.push("", "`wave.png` shows the track in decibels with where it speaks, its longest pause, any clipped places and the room tone where it is -70 dBFS or louder. `check.json` has every number. A finished video's sound and picture are measured by `launch-film check`.");
  return lines.join("\n") + "\n";
}

module.exports = { frameRate, checkVoice, planCheck, checkMarkdown, timelineOf, madeOn, changedSince, keptNone, fromFit, laidLinesOf, primeSums, fitMix, sameFitVoice, fitOwnVoice, primeOwnVoice, mixBeds, madeBy, cleanMade, fitAbove, fitOf, fitFromCues, unnotchedSaid, readOptions, roomOf, roomReadOf, humMeasured, keptWhy, checkDir, cleanedFrom, RULES, NAMES };
