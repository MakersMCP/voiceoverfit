"use strict";

// voiceoverfit (fit): voice lines laid on a video's steps or scenes. The
// lines come as one take, split at its pauses (or by word times), or one
// file per line. Each is cleaned like `clean` does, placed on its cue so it
// ends before the next one, and the voice is written on the video's
// timeline with captions from the script, the mix with the video's own
// sound, and with a music track, musicfit's fit of it ducked under the
// voice.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, markTail, probe, tracksSound, hearOnly, writeWav, loudness, wholeFrames, frameClock } = require("./ffmpeg");
const { tracksWords, inWords, onTwoSides } = require("./tracks");
const { analyse, edgeRead, changeBetween, levelChange, settings, heldPitch, cleanRun, denoised, humUnlooked, humUnheard, ONLY_SILENCE, fitLinesNote, STEPS, UNHEARD, EDGE_DROP } = require("./clean");
const { readCues, vouchVideo, handleSum, besideWords, readScript, scriptOf, assign, parseTime, counts, wholeSumOf, writtenSumOf, FPS_LOW, FPS_HIGH } = require("./cues");
const { byPauses, byWords } = require("./split");
const { place, lay, reach, measure, whole, trim, within, landed, fair, usable, quiet, widen, reachTimed, levelsOf, HEAD, TAIL } = require("./place");
const { build, srt, vtt, wordTimes } = require("./captions");
const { readWords } = require("./words");
const { normalize } = require("./level");
const { keptOf, unionOf } = require("./edit");
const { Raw } = require("./raw");
const { speech, spansOf, humPieces, pieceOf, clockOf, downmixOf, notNumbers, notNumbersError, roomUnderHum, STEP, RISE, STEP_UP, UNDER_ROOM, PAUSE_UNDER_VOICE, nearRoom, nearSilence, NEAR_VOICE } = require("./scan");
const { percentile } = require("./dsp");
const { videoLoudness, addVideoSound, bedOf, mux, copiedNote } = require("./mux");
const { runMusicfit, command } = require("./musicfit");
const { madeBy, fitMix, fitOwnVoice, primeOwnVoice, mixBeds, madeOn, fromFit, laidLinesOf, primeSums, fitAbove, fitFromCues, roomReadOf, frameRate } = require("./voice-check");
const { slug, claim, defaultDir, stage, identity, jobOf, earlierRun, NAMES: OUT_NAMES, PATH_MOST } = require("./out");
const { ArgumentError } = require("./errors");
const { tell, tellFile, heldHandle, inputName, releaseAll, roomLeft, THROUGH, GIVEN } = require("./media");
const { fitWave } = require("./draw");
const { fitMarkdown } = require("./report-fit");
const { toJson } = require("./json");
const { wordsOf } = require("./text");
const { r1, r2, r3, dbfs, list, streamsLine, tracksNotes, otherTracks, tracksText, TRACKS_OF_NONE, standsNote, edgeNote, edgeWay, pausedFor, unreadNote, fitParams, linkNotes } = require("./report");
const version = require("./version");

const NAMES = OUT_NAMES.fit;
// The endings by which a folder's files are its line files, a phone recorder's own among them: an
// iPhone 16 or newer can write its voice memos as .qta, an Android writes .3gp, .3ga or .amr. A .mka
// is left out, as a script or a picture beside the lines is.
const ENDINGS = ["wav", "wave", "w64", "mp3", "m4a", "qta", "aac", "flac", "ogg", "oga", "opus", "webm", "aif", "aiff", "caf", "amr", "wma", "3gp", "3ga", "mp4", "mov", "mkv"];
const AUDIO = new RegExp(`\\.(?:${ENDINGS.join("|")})$`, "i");
const MAX_SECONDS = 30 * 60;
// The bound in words, and a length past it: in seconds, rounded up to a
// tenth, so a length a little past it (a 30 minute video and one frame)
// never reads as the bound itself.
const BOUND = "1800 s (30 minutes)";
const span = (t) => `${Math.ceil(r3(t) * 10) / 10} s`;

// A time given as text, where frames count at `fps`, or seconds already.
const toSeconds = (name, value, fps) => (typeof value === "string" ? parseTime(name, value, fps) : value);

// Name order, 2 before 10.
const inOrder = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

// The voice files: a folder's sound files in name order, or the files given.
// The names go without their endings: a recorder gives its first file no
// number, and the blank of "New Recording 2.m4a" sorts before the period of
// "New Recording.m4a".
function voiceFiles(inputs) {
  if (inputs.length === 1 && fs.existsSync(inputs[0]) && fs.statSync(inputs[0]).isDirectory()) {
    const dir = path.resolve(inputs[0]);
    const files = fs
      .readdirSync(dir)
      .filter((f) => AUDIO.test(f) && !f.startsWith("."))
      .sort((a, b) => inOrder(path.parse(a).name, path.parse(b).name) || inOrder(a, b))
      .map((f) => path.join(dir, f));
    if (!files.length) throw new ArgumentError(`${inputs[0]} holds no sound files by their names, which end in ${ENDINGS.slice(0, -1).map((e) => `.${e}`).join(", ")} or .${ENDINGS.at(-1)}: name the files themselves instead, as one given by its name is told by its first bytes`);
    // Each line file by its whole path, which the system takes up to
    // PATH_MOST bytes: one past it would be read as no file at all.
    const far = files.find((f) => Buffer.byteLength(f) > PATH_MOST);
    if (far) throw new ArgumentError(`${inputs[0]} holds ${path.basename(far)}, whose path is ${Buffer.byteLength(far)} bytes, past the ${PATH_MOST} bytes a path may have: move the folder of line files to a shorter path`);
    return { files, folder: dir };
  }
  for (const f of inputs) {
    // clean and check take no --cues, so with it either word is a voice's name.
    if (!fs.existsSync(f)) throw new ArgumentError(`Cannot read ${f}: no such file${["clean", "check"].includes(f) ? `; voiceoverfit ${f} takes no --cues, so with --cues ${f} is taken for the voice` : ""}`);
    if (fs.statSync(f).isDirectory()) throw new ArgumentError(`${f} is a folder; give one folder of line files, or files`);
  }
  return { files: inputs.map((f) => path.resolve(f)), folder: null };
}

// The media files a dry run names that are there, told by their first
// bytes as the run tells them before any work (see media's tell), for a dry
// run with another of its files missing, which makes no plan: a fit's voice
// files (`inputs`), a folder's line files as planFit opens them, and each
// other file (`others`, { path, how }).
function tellThere(inputs, others = []) {
  if (inputs.length && inputs.every((f) => fs.existsSync(f))) {
    const { files, folder } = voiceFiles(inputs);
    for (const f of files) tell(f, lineHow(folder, f, false));
  }
  for (const o of others) if (o.path && fs.existsSync(o.path) && !fs.statSync(o.path).isDirectory()) tell(o.path, o.how || {});
}

// Whether two files the run reads are one: the files themselves, by the
// descriptors it holds them by where it reads them through those (see
// media's inputName), whatever stands at their names now.
function sameFile(a, b) {
  const one = identity(inputName(a));
  return one !== null && one === identity(inputName(b));
}

// The refusal of a folder's line file that is a link (see planFit).
function lineLink(folder, file) {
  return `${path.basename(folder)} holds ${path.basename(file)}, a link; voiceoverfit takes a folder's line files only as files of their own in that folder, never through a link, so that a link left there brings no other recording into the fit: put the file itself in the folder, or give the line files by their names`;
}

// A folder's line files, each opened as a file of its own in it and held
// from that look to the run's end, on Linux, where every ffprobe and ffmpeg
// reads it through that descriptor (see media's tellFile `hold`): each look
// by a line file's name before a read found the file told, and ffmpeg then
// opened the name, so a link put in its place and taken out again between
// two reads laid another recording, a private one, as that line of
// voice.wav. All are held before any is probed, and then the descriptors
// the run's work needs have to be left (see media's roomLeft): a folder of
// more line files than this process may have open is refused before any
// work, in words that say why, where it would have run out part way, with
// ffprobe or ffmpeg not started or its work folder not removed (kit-lessons
// 5.25).
async function holdLines(folder, files) {
  let short;
  try {
    for (const f of files) await tellFile(f, lineHow(folder, f, true));
    short = roomLeft();
  } catch (err) {
    if (!err.shortOf || err.shortOf === "ENOMEM") throw err;
    short = err.shortOf;
  }
  if (!short) return;
  await releaseAll();
  const why = short === "ENFILE" ? "the system has too many files open now to keep them: run it again once fewer are" : "this process may not have that many open beside the ones its work needs (ulimit -n): raise that limit and run it again";
  throw new ArgumentError(`${folder ? `${path.basename(folder)} holds ${files.length} line files` : `The fit is given ${files.length} line files`}, and voiceoverfit keeps each open from the look that tells it to the end of the run, so that a file put in a line file's place while the run works brings no other recording into the fit; ${why}`);
}

// How a line file is opened: one in a folder as a file of its own there,
// never through a link, and one given by its name as the user gave it, held
// where the reads go through the descriptor (`held`), else looked at by its
// name before each call (see media's toldOf).
const lineHow = (folder, file, held) => (folder ? { follow: false, hold: held, folder, refuse: () => lineLink(folder, file) } : { given: true, hold: held });

// A level (dB) at a gain: digital silence stays that at any loudness.
const atGain = (level, gain) => (level <= -100 ? level : level + gain);

// The note on a split by pauses where, once the lines are measured, one
// holds far more than it should and another far less: it may have gone by
// pauses that are not where the lines end. That happens over a loud steady
// sound, where a reader's soft words can read as a pause, and over music,
// whose notes can, so the note is given only over a room within NEAR_VOICE
// dB of the voice (`near`) or over music or another sound under the voice
// (`bed`); in a quiet take a script can have one long line and one short
// one, and the split be right. With the script (`texts`), each line is
// weighed against its share of the script's letters, as the split weighs it
// (see split's weight): one over twice its share and another under half of
// its own, however much of the take the first holds, since a split that went
// by the wrong pauses gives a line its neighbour's words wherever it is
// (long 4min split by its script over its drone: line 6 at 2.6 times its
// share and line 5 at 0.28 of its own, none of them half of the take).
// Without one, a line that holds half of the speech the lines hold or more
// beside one under a second, or under a fifth of an even share of it, where
// the pauses leave room for doubt (`doubt`, see doubtful): a "Thanks." or an
// "Okay." after a sentence of eight seconds, cut at pauses far longer than
// any left inside them, is split right (see splitShort for the rest).
// `lengths` are how long each line's words last as measured (a line laid
// whole, all of it), in seconds. Null otherwise.
function splitOff(lengths, duration, { texts = null, near = true, bed = false, doubt = true } = {}) {
  if (lengths.length < 3 || !(near || bed)) return null;
  const over = bed ? "music or another sound" : "a loud, steady sound";
  if (texts) {
    const { weight } = require("./split");
    const w = texts.map(weight);
    const all = w.reduce((s, x) => s + x, 0);
    const laid = lengths.reduce((s, x) => s + x, 0);
    const ratio = (i) => lengths[i] / ((laid * w[i]) / all);
    const most = lengths.reduce((m, _, i) => (ratio(i) > ratio(m) ? i : m), 0);
    const brief = lengths.reduce((m, _, i) => (i !== most && (m < 0 || ratio(i) < ratio(m)) ? i : m), -1);
    if (brief < 0 || !(ratio(most) > 2 && ratio(brief) < 0.5)) return null;
    return `Line ${most + 1} holds ${r1(ratio(most))} times its share of the script's letters, and line ${brief + 1} ${Math.round(ratio(brief) * 100)} % of its own: the pauses the split went by may not be where the lines end, as over ${over} left under the voice. Listen to where the lines start in wave.png, and give the word times with --words.`;
  }
  if (!doubt) return null;
  const said = lengths.reduce((s, l) => s + l, 0);
  const most = lengths.reduce((m, l, i) => (l > lengths[m] ? i : m), 0);
  if (lengths[most] < 0.5 * said) return null;
  const share = said / lengths.length;
  const brief = lengths.reduce((m, l, i) => (i !== most && (m < 0 || l < lengths[m]) ? i : m), -1);
  if (brief < 0 || !(lengths[brief] < 1 || lengths[brief] < share / 5)) return null;
  const short = lengths[brief] < 1 ? "is under a second" : `holds only ${r1(lengths[brief])} s`;
  return `Line ${most + 1} holds ${Math.round((lengths[most] / said) * 100)} % of the ${r1(said)} s the lines hold, and line ${brief + 1} ${short}: the pauses the split went by may not be where the lines end, as over ${over} left under the voice. Listen to where the lines start in wave.png, and give the script with --script, and with it the word times with --words if the split is still off.`;
}

// The note on a split by pauses with no script, over a room within
// NEAR_VOICE dB of the voice or over music (`near`, `bed`), where splitOff
// gave none: one line holding more than an even share of the take and
// another under half of one, where the pauses leave room for doubt
// (`doubt`, see doubtful). The last sound of a sentence, a breath or a
// decay a few dB over that room, can make the pause after it read shorter
// than one inside a sentence, as where the noise reduction took the room
// down and left that sound standing, so a line can hold a sentence and a
// half and the next half of one, whether or not a line then runs over. A
// line under half of an even share beside none over one is a short line of
// the script, which a split by the longest pauses gives right; so is one
// that runs over only for a cue that leaves it little time, and so are a
// long line and a short one cut at pauses far longer than any left inside
// them, as a "Thanks." after a sentence of seven seconds is. `lengths` as
// for splitOff, their share of the take read against the speech they hold,
// not the take with its silences. The note, or null.
function splitShort(lengths, duration, { near = true, bed = false, doubt = true } = {}) {
  if (lengths.length < 2 || !(near || bed) || !doubt) return null;
  const share = lengths.reduce((s, l) => s + l, 0) / lengths.length;
  const small = lengths.reduce((m, l, i) => (l < 0.5 * share && (m < 0 || l < lengths[m]) ? i : m), -1);
  const big = lengths.reduce((m, l, i) => (l > share && (m < 0 || l > lengths[m]) ? i : m), -1);
  if (small < 0 || big < 0) return null;
  return `Line ${big + 1} holds ${r1(lengths[big])} s, more than an even share of the ${r1(share * lengths.length)} s the lines hold, while line ${small + 1} holds only ${r1(lengths[small])} s, under half of one: the pauses the split went by may not be where the lines end. Over ${bed ? "music or another sound" : "a loud, steady sound"} under the voice, the last sound of a sentence can make the pause after it read shorter than one inside a sentence. Listen to where the lines start in wave.png, and give the script with --script, and with it the word times with --words if the split is still off.`;
}

// Whether a split by pauses leaves room for doubt: a pause left inside a
// line as long as, or near, the shortest one it was cut at, within a factor
// of DOUBT. A take whose sentences are cut at pauses well over those inside
// them is split right, however its lines differ in length (`cuts` and
// `pauses` as byPauses gives them).
const DOUBT = 1.5;
function doubtful(cuts, pauses) {
  const shortest = cuts.reduce((m, p) => Math.min(m, p.to - p.from), Infinity);
  const inside = pauses.filter((p) => !cuts.includes(p)).reduce((m, p) => Math.max(m, p.to - p.from), 0);
  return inside * DOUBT >= shortest;
}

// The pauses the take as recorded holds (`recorded`, { from, to } in
// seconds) inside a line of a split (`parts`) that the reading the split went
// by does not hold (`kept`): none of its pauses covers half of one. On ffmpeg
// 4.4, typing in a gap of 2 s that the noise reduction spread over it lost
// that gap, and the split cut inside a line at a pause of 1.46 s with no note
// that it may be off.
function lostInside(parts, kept, recorded) {
  return recorded.filter((p) => parts.some((part) => p.from >= part.from && p.to <= part.to) && !kept.some((q) => q.from < p.to && q.to > p.from && q.to - q.from >= 0.5 * (p.to - p.from)));
}

// How far apart a line's first stretch of sound can stand from the next,
// or its last from the one before, seconds, and still be read as a word of
// it without a word of warning: a breath, a click or a keystroke before the
// first word or after the last that holds 40 ms over the threshold reads as
// a word, as a word on its own that far from the rest can be one too. Such
// a stretch is under SHORT seconds long (a breath 0.35 s, four keystrokes
// 0.4 s), where a phrase before a pause of its own is longer, and never
// comes within CLEAR dB of the line's voice for 40 ms, as a word said at
// the line's own level does: a reader's first word before a pause of its
// own had 33 of the 67 fits the table's runs flagged so.
const APART = 0.5;
const SHORT = 0.6;

// Where a line's reading (`m`, see measure, on `audio`) starts with a
// sound under SHORT seconds long APART seconds or more before the rest of
// its words, or ends with one that far after them, that holds 40 ms over its
// threshold, as a word does and a soft syllable over a loud room does not,
// and is not said at the line's own level (see firstClear): { first, last },
// the gap in seconds or 0, or null. Such a sound is the stretches before the
// first gap of APART seconds or more, or after the last, as many as there
// are, their sound together under SHORT seconds: a cluster of keystrokes can
// read as several stretches, and on ffmpeg 4.4 a line that ended 1.4 s after
// its last word, on four keystrokes a fifth of a second after a burst of
// the room, got no note, the gap before the last stretch alone being
// weighed. A line that runs on to its file's last sound (`soft`) ends where
// that sound does, as its note says. Given `recorded` ({ spans }, in the
// time of `audio`), the stretches are where the take reads them as recorded,
// between the line's edges: on ffmpeg 4.4, whose runs over their own output
// leave the room in bursts that stand between the words and such a sound
// once cleaned, a split line that ended on a breath 1.38 s after its last
// word got no note.
function standsApart(m, audio, recorded = null) {
  const spans = recorded && recorded.spans ? recorded.spans : m && m.sp ? m.sp.spans : null;
  const s = m && !m.whole && m.sp && spans && Number.isFinite(m.sp.threshold) ? spans.filter((x) => x.to > m.from + 0.005 && x.from < m.to - 0.005) : [];
  if (s.length < 2) return null;
  const levels = levelsOf(audio);
  const loud = (x) => {
    for (let i = Math.max(0, Math.round(x.from / STEP)), run = 0; i < Math.min(levels.length, Math.round(x.to / STEP)); i++) if ((run = levels[i] > m.sp.threshold ? run + 1 : 0) >= 4) return true;
    return false;
  };
  const clear = (x) => {
    const at = firstClear(levels, m.sp.voice, x.from);
    return at !== null && at < x.to;
  };
  // The stretches from a to b (inclusive) as one sound, apart from the rest
  // by `gap` seconds.
  const alone = (a, b, gap) => {
    const x = { from: s[a].from, to: s[b].to };
    let sound = 0;
    for (let k = a; k <= b; k++) sound += s[k].to - s[k].from;
    return gap >= APART && sound < SHORT && loud(x) && !clear(x);
  };
  let a = 0;
  while (a < s.length - 1 && s[a + 1].from - s[a].to < APART) a++;
  const first = a < s.length - 1 && alone(0, a, s[a + 1].from - s[a].to) ? s[a + 1].from - s[a].to : 0;
  let b = s.length - 1;
  while (b > 0 && s[b].from - s[b - 1].to < APART) b--;
  const last = !m.soft && b > 0 && alone(b, s.length - 1, s[b].from - s[b - 1].to) ? s[b].from - s[b - 1].to : 0;
  return first || last ? { first: r2(first), last: r2(last) } : null;
}

// A line's sound apart from its words (see standsApart) beside how long
// before its first word that stands out clearly a line file over a sound
// that stays starts (`early`): a start the note on an early start accounts
// for is no start with a sound apart too, which said it twice and
// otherwise (lead-br12's first file, 1.64 s early, its start also 0.59 s
// apart, a breath, a click or a keystroke).
const besideEarly = (apart, early) => (apart && early && apart.first ? (apart.last ? { first: 0, last: apart.last } : null) : apart);

// The first 10 ms frame from `from` seconds on that starts 40 ms of 50 ms
// levels within CLEAR dB of `voice` (`levels` every 10 ms), the line's voice
// as its reading gives it, in seconds: where its first word stands out
// clearly, said at the line's own level. Null where none is.
const CLEAR = 6;
function firstClear(levels, voice, from = 0) {
  if (!levels || !Number.isFinite(voice)) return null;
  const at = voice - CLEAR;
  const n = levels.length;
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  for (let i = Math.max(0, Math.round(from / STEP)), run = 0; i < n; i++) if ((run = smooth(i) >= at ? run + 1 : 0) >= 4) return (i - 3) * STEP;
  return null;
}

// How the take is to be split again, in words, with a script or without:
// word times go with the script's words.
const byTheWords = (hasText) => (hasText ? "word times with --words" : "the script with --script, and with it the word times with --words");

// All of a take's sound (see analyse), from its first 10 ms of sound to its
// last, past the digital silence at its ends and where a video's file has
// none, and past the near silence a recorder or a codec leaves before the
// room starts or after it stops: what sits UNDER_ROOM dB or more under the
// room, where the room was read in dBFS, else what reads as near silence
// against the quietest moments between the words (see nearSilence). A line
// laid from it would hold that near silence, and check of the fit's track,
// or of what a clean made of it, read it as the room, far under the one the
// take has. { from, to } in seconds.
function soundOf(a) {
  const p = a.scan.peak;
  const levels = a.map.levels;
  const floor = a.roomKnown && Number.isFinite(a.noise) && a.noise > -100 ? a.noise - UNDER_ROOM : nearSilence(levels, a.speech, { absent: a.absent, silent: a.silence, peaks: p });
  const none = (i) => !(p[i] > -90) || Boolean(a.absent && a.absent[i]) || (floor !== null && levels[i] <= floor);
  let first = 0;
  while (first < p.length - 1 && none(first)) first++;
  let last = p.length - 1;
  while (last > first && none(last)) last--;
  return { from: first * STEP, to: Math.min(a.duration, (last + 1) * STEP) };
}

// The 10 ms frames of a take of `n` frames that are the near silence a
// recorder or a codec leaves at its ends, outside all of its sound but over
// digital silence (see soundOf), and where a video's file has no sound, as
// a mask, for a reading of the cleaned take to take for no room: else its
// quietest 5 % can be that near silence, and a drone near the voice read as
// words from where it starts. Digital silence stays the room it is for a
// line of text to speech (see silenceIn).
function outsideSound(a, n) {
  const s = soundOf(a);
  const mask = new Uint8Array(n);
  const from = Math.round(s.from / STEP);
  const to = Math.round(s.to / STEP);
  const p = a.scan.peak;
  for (let i = 0; i < n; i++) mask[i] = ((i < from || i >= to) && p[i] > -90) || (a.absent && a.absent[i]) ? 1 : 0;
  return mask;
}

// How far the room a noise reduction left swings where the take as
// recorded held its room, dB: the middle of the cleaned take's 50 ms levels
// (from `levels`, its 10 ms levels above 80 Hz) over their quietest 5 %, in
// the quiet stretches the take's room was read in (`a.runs`), leaving out
// the frames its reading as recorded took for words (`a.spoken`) and the
// first and last 30 ms of each stretch, where a word may decay into it. A
// room's own 50 ms levels hold within about 3.5 dB of it (see scan's RISE),
// half that from their quietest 5 % to their middle, and so does what one
// run of a noise reduction leaves of most rooms, 0.3 to 1.4 dB apart there
// on ffmpeg 8 (a room that swings as recorded, as long 4min's, 5 dB);
// ffmpeg 4.4's runs over their own output leave a pink room 3 to 9 dB apart
// there, its 50 ms levels swinging by 15 to 25 dB. Null with under 19 such
// frames.
function floorSwing(levels, a) {
  const n = levels.length;
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  const words = a.spoken && a.spoken.on;
  const at = [];
  for (const r of a.runs) for (let i = Math.max(0, Math.round(r.from / STEP) + 3); i < Math.min(n, Math.round(r.to / STEP) - 3); i++) if (!(words && words[i])) at.push(smooth(i));
  return at.length >= 19 ? percentile(at, 0.5) - percentile(at, 0.05) : null;
}

// How far from their quietest 5 % to their middle the 50 ms levels of what
// a noise reduction left of a room can be and still hold as a room does,
// dB (see floorSwing): past that, a reading held to the room around each
// frame (see speech's `held`) takes the room's swings 4 dB over its
// quietest moments for words.
const SWINGS = RISE / 2;

// Whether the room the noise reduction left in a take or a line file swings
// past what a reading held to the room around each frame takes as a room
// (see floorSwing), where the room sat within NEAR_VOICE dB of the voice as
// recorded, was read in dBFS, and the noise reduction ran over its own
// output (`st`, see clean's settings and passesFor): such a reading takes
// the swings 4 dB over the room's quietest moments for words, as on ffmpeg
// 4.4 after its runs. A room that swings as recorded, as long 4min's does
// by 4 to 5 dB with one run or none, is read as it was: there the reading
// held to the room around each frame keeps the lines a split of it made.
const swingsOf = (a, levels, st) => Boolean(st && st.denoise && st.denoise.passes > 1) && nearRoom(a) && a.roomKnown && a.noise > -100 && floorSwing(levels, a) > SWINGS;

// Whether a reading of a cleaned take (`sp`, see speech, on `levels`, its
// 10 ms levels) misses a pause the take as recorded holds between its words
// (`a.spoken`) where the room changed level: a pause of a second or more in
// which its longest stretch of pause is under half of it, and in which the
// cleaned take's 50 ms levels stand LEFT_OVER dB or more over its room for
// four fifths of the time. A room that steps up part way, as when an air
// conditioner comes on, is taken down where the noise reduction learned it
// and left 15 to 18 dB over the rest in its louder part, which then reads
// as speech: on ffmpeg 8 a fit by its script was refused with too few
// pauses for a take with two of 3 s, and a clean kept the louder part's 3 s
// pause while VOICE.md gave a second. Soft words at a sentence's end, which
// the take as recorded can read as part of the pause after it, leave the
// rest of that pause at the room's level. Such pauses are read as recorded
// (see voice-clean's asRecordedWords, and the split).
//
// So too, over a room the take as recorded shows changing level part way
// (see scan's roomSteps, `a.spoken.rooms`), where the cleaned reading takes
// a second or more of the louder part's room for speech that the take as
// recorded reads as pause, standing LEFT_OVER dB or more over the cleaned
// room: before the first word, after the last, or any part of a pause.
// Where the room steps down part way, the noise learned after the step
// leaves the room before it standing; where it rises in the last pause, the
// room after the last word; and where it rises late in a pause, under half
// of it. Each was kept by clean, a line laid over it from the take's start
// or to its end, while VOICE.md gave the longest pause as a second.
const LEFT_OVER = 10;
function lostPause(sp, a, levels) {
  const said = a.spoken;
  if (!sp || !sp.on || !said || !said.pauses || !levels || a.bed || a.underWords || a.lines) return false;
  const n = Math.min(sp.on.length, levels.length);
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  if (said.rooms && said.on) {
    const louder = said.room + STEP_UP - 2;
    let lost = 0;
    for (let i = 0; i < n; i++) if (said.rooms[i] >= louder && !said.on[i] && sp.on[i] && !(a.absent && a.absent[i]) && smooth(i) >= sp.room + LEFT_OVER) lost++;
    if (lost * STEP >= 1) return true;
  }
  for (const p of said.pauses) {
    if (p.to - p.from < 1) continue;
    const a0 = Math.max(0, Math.round(p.from / STEP));
    const b0 = Math.min(n, Math.round(p.to / STEP));
    let run = 0;
    let longest = 0;
    const at = [];
    for (let i = a0; i < b0; i++) {
      run = sp.on[i] ? 0 : run + 1;
      longest = Math.max(longest, run);
      at.push(smooth(i));
    }
    if (at.length && longest * STEP < 0.5 * (p.to - p.from) && percentile(at, 0.2) >= sp.room + LEFT_OVER) return true;
  }
  return false;
}

// Whether a take or a line file over a room that changes level part way
// (see roomChanges) was cleaned so that its louder part's room reads as
// speech (see lostPause), as a reading of the cleaned sound (`levels`, its
// 10 ms levels, cleaned with `st`) held to the room around each frame and
// to the room there has it.
function steppedOf(a, levels, st) {
  if (!levels || !roomMayChange(a)) return false;
  const sp = speech(levels, { absent: a.absent, silent: a.silence, most: PAUSE_UNDER_VOICE, held: true, wasNear: nearRoom(a), cleaned: Boolean(st && st.denoise), brief: a.brief, steps: true });
  return lostPause(sp, a, levels);
}

// Whether a take's room changes level part way, as its own quiet as
// recorded shows it (see scan's roomSteps): a room that steps up or down,
// or comes on and goes off again. The take as recorded reads the louder
// part's pauses against the room there, but where that room sits within
// 12 dB of the voice they read as speech all the same, so a split by pauses
// has too few.
function roomChanges(a) {
  return !a.bed && !a.underWords && !a.lines && a.roomKnown && a.noise > -100 && Boolean(a.spoken && a.spoken.rooms);
}

// Whether the take's room changes level part way by a few dB or more, short
// of what its reading as recorded is held to (see scan's CHANGE_UP): what a
// noise reduction learned in one part leaves of the other can stand further
// over the rest once cleaned, so the cleaned take's pauses are read against
// the room there (see scan's roomSteps).
function roomMayChange(a) {
  return !a.bed && !a.underWords && !a.lines && a.roomKnown && a.noise > -100 && Boolean(a.spoken && a.spoken.changes);
}

// Whether that room's louder part sits within PAUSE_UNDER_VOICE dB of the
// voice as recorded, its quietest moments within two more, where its pauses
// read as speech as over any room that near (see scan's roomSteps). A take
// over a louder room far under the voice that holds too few pauses holds too
// few for its words, not for the room. Where held syllables gave that part
// its level, its pauses reading 6 dB or more under it (`pauses`, see
// changeBetween), as where they are each under half a second, those pauses
// read as pauses, as check says: the note and the refusal that name the
// room for them said so of a take whose louder part's pauses sat 15 dB
// under the voice.
function roomNearVoice(a) {
  if (!roomChanges(a)) return false;
  // Louder between the first word and the last (see clean's changeBetween):
  // music before the first word or after the last, which can read as such a
  // room there, holds no pause to read.
  const c = changeBetween(a);
  return Boolean(c && c.near && c.pauses === undefined);
}

// The take's own reading as recorded (`a.spoken`, held to the room around
// each frame where the room sat within NEAR_VOICE dB of the voice, where a
// room holds) over the stretch of it from `from` to `to` seconds: { from,
// to, pauses, spans } in that stretch's own time, or null where it finds no
// word there.
function spokenIn(a, from = 0, to = a.duration) {
  const on = a.spoken && a.spoken.on;
  if (!on) return null;
  const a0 = Math.max(0, Math.round(from / STEP));
  const b0 = Math.min(on.length, Math.round(to / STEP));
  if (b0 <= a0) return null;
  const sp = spansOf(on.subarray(a0, b0));
  if (!sp.spans.length) return null;
  return { from: sp.spans[0].from, to: sp.spans[sp.spans.length - 1].to, pauses: sp.pauses, spans: sp.spans };
}

// How high the room the noise reduction left reaches, dB: the 95th
// percentile of the cleaned take's 50 ms levels (from `levels`, its 10 ms
// levels) in the frames floorSwing reads it in, or, where the take's
// reading as recorded found the room swinging past RISE (`a.spoken.rise`,
// see speech), wherever that reading finds no word within 0.15 s, missing
// sound and digital silence left out: a room that swings is read at its
// crests as well as its troughs there, where a pink room swinging 5 dB at
// half a hertz had a line file run on 1.3 s past its last word, while over
// a steady one soft words the runs left standing over what they took the
// room down to reach over its troughs' 95th percentile alone. A click or a
// keystroke the take as recorded holds over the room for under 40 ms
// (`a.brief`, see scan's briefMask) is none of the room: on ffmpeg 4.4,
// four keystrokes before each sentence raised it so a take's soft last
// words were cut 0.8 s sooner. Null with under 19 such frames.
function roomTop(levels, a) {
  const n = levels.length;
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  const words = a.spoken && a.spoken.on;
  const at = [];
  if (words && a.spoken.rise > RISE) {
    const away = Math.round(0.15 / STEP);
    let last = -Infinity;
    const next = new Int32Array(n).fill(2 ** 30);
    for (let i = n - 1, k = 2 ** 30; i >= 0; i--) next[i] = k = i < words.length && words[i] ? i : k;
    for (let i = 0; i < n; i++) {
      if (i < words.length && words[i]) last = i;
      else if (i - last > away && next[i] - i > away && !(a.absent && a.absent[i]) && !(a.silence && a.silence[i]) && !(a.brief && a.brief[i])) at.push(smooth(i));
    }
  } else for (const r of a.runs) for (let i = Math.max(0, Math.round(r.from / STEP) + 3); i < Math.min(n, Math.round(r.to / STEP) - 3); i++) if (!(words && words[i]) && !(a.brief && a.brief[i])) at.push(smooth(i));
  return at.length >= 19 ? { top: percentile(at, 0.95), smooth } : null;
}

// How long a stretch of the cleaned take can go without standing over the
// room the noise reduction left (see roomTop) and still be part of the soft
// end of a line read as recorded, seconds: a reader's soft words falling
// within a few dB of the room come and go over it, while what ffmpeg 4.4's
// runs leave of a room reaches over its own 95th percentile seldom, a
// twentieth of its 50 ms frames.
const SOFT_GAP = 0.5;

// A reading of a line once cleaned (`m`, see measure), as the take's own
// reading as recorded over the stretch of it the line holds (see spokenIn),
// with the cleaned line's room and voice; its edges kept, and moved with
// the speed where it plays faster. `m` where that finds no word. Given the
// cleaned take's 10 ms levels (`levels`), the line runs on after its last
// word as recorded through the frames that stand over the room the noise
// reduction left, with no gap of SOFT_GAP seconds: the soft words a reader
// lets a line fall to, a few dB over the room as recorded, which that
// reading takes for it, that the noise reduction left standing over what
// it took the room down to (t-u12-s10 on ffmpeg 4.4.2: the soft end of its
// last sentence, 17.14 to 18.79 s, reaches -44 to -51 dBFS there against the
// room's -52; lead-p20's room after its words stays under its own). It
// starts at its first word as recorded: run back so, lead-p20's third line
// started 0.33 s into the room before it, which reaches over its own 95th
// percentile in places.
function heldAsRecorded(m, a, from = 0, to = a.duration, levels = null) {
  const r = spokenIn(a, from, to);
  if (!r) return m;
  let spans = r.spans;
  const room = levels ? roomTop(levels, a) : null;
  if (room) {
    const lo = Math.max(0, Math.round(from / STEP));
    const hi = Math.min(levels.length, Math.round(to / STEP));
    const gap = Math.round(SOFT_GAP / STEP);
    const last = lo + Math.round(r.to / STEP);
    let end = last;
    for (let i = last; i < hi && i - end < gap; i++) if (room.smooth(i) > room.top) end = i + 1;
    if (end > last) spans = spans.map((x, k) => (k === spans.length - 1 ? { from: x.from, to: (end - lo) * STEP } : x));
  }
  const pauses = spans.slice(1).map((x, k) => ({ from: spans[k].to, to: x.from }));
  return { ...(m || { sp: {} }), from: spans[0].from, to: spans[spans.length - 1].to, pauses, sp: { ...(m ? m.sp : {}), spans, pauses }, kept: true };
}

// A reading of a line file, or of a take fitted as one line, once cleaned
// (`m`, see measure, on `levels`, its 10 ms levels, with `st` the settings
// it was cleaned with), held to how the file as recorded (`a`, see analyse)
// reads, where its room sat within NEAR_VOICE dB of the voice and was read
// in dBFS: a line file or a take is not bounded by the pauses a split went
// by. Where the room the noise reduction left does not hold (see
// swingsOf), a frame 4 dB over the room around it is no word, and the
// reading is the take's own as recorded (see heldAsRecorded): read on the
// cleaned take, a line file with a second and
// a half of its room before and after its words was laid with most of
// that room, its words starting up to 1.6 s after the line did. Where it
// holds, a stretch the reading finds before the first word as recorded,
// shorter than 0.15 s and inside a quiet stretch the room was read in
// there, is a swing of that room, as over pink noise one frame cluster
// stood out 0.7 s before the first word; one after the last word stays,
// where softer words a noise reduction left standing over what it took the
// room down to sit.
function asRecorded(m, a, levels, st) {
  if (!m || m.whole) return m;
  // Over a room that changes level part way, where what the cleaning left
  // of its louder part still reads as speech (see steppedOf), the line's
  // words are where the file reads them as recorded, with no run on after
  // the last: that part's room stands over what was left of the rest.
  if (steppedOf(a, levels, st)) return heldAsRecorded(m, a, 0, a.duration);
  const lone = leadSwing(a);
  if (!lone) return m;
  if (swingsOf(a, levels, st)) return heldAsRecorded(m, a, 0, a.duration, levels);
  const spans = m.sp.spans.filter((x) => !lone(x));
  if (!spans.length || spans.length === m.sp.spans.length) return m;
  const pauses = spans.slice(1).map((x, i) => ({ from: spans[i].to, to: x.from }));
  return { ...m, from: spans[0].from, pauses, sp: { ...m.sp, spans, pauses } };
}

// A line of a split read on the cleaned take (`m`, see measure, in the
// time of its stretch of the take, `from` to `to` seconds), its pauses
// where the take reads them as recorded (see spokenIn) between its edges:
// where ffmpeg 4.4's runs over their own output leave the room swinging, a
// sentence's end that fades into its pause stands over what they left of
// the room, and the pause after it reads shorter on the cleaned take than
// where the room holds as recorded, so a line that has to be tightened
// keeps more of it (fading-ends' lines ran over by 0.5 s where tightened
// so they fit 7.6 % faster).
function pausesAsRecorded(m, a, from, to) {
  const r = m && !m.whole ? spokenIn(a, from, to) : null;
  if (!r) return m;
  const pauses = r.pauses.filter((p) => p.from > m.from && p.to < m.to);
  return { ...m, pauses, sp: { ...m.sp, pauses } };
}

// Whether a stretch ({ from, to }, in the take's time) that a reading held
// to the room around each frame of a cleaned take or line file finds is a
// swing of the room before its first word (see asRecorded): shorter than
// 0.15 s, before the first word the take reads as recorded (`a.spoken`) and
// inside a quiet stretch its room was read in there. Null where the take
// was not read so: its room not within NEAR_VOICE dB of the voice, or not
// read in dBFS. That reading smooths each frame with the 20 ms on either
// side of it, so its first word starts up to 30 ms before the quiet
// stretch ends.
function leadSwing(a) {
  if (!nearRoom(a) || !a.roomKnown || !(a.noise > -100) || !a.spoken || !a.spoken.spans.length) return null;
  const first = a.spoken.spans[0].from;
  const lead = a.runs.filter((r) => r.to <= first + 0.05);
  return (x) => x.to - x.from < 0.15 && x.to <= first && lead.some((r) => x.from >= r.from - 0.015 && x.to <= r.to + 0.015);
}

// Whether a stretch ({ from, to }, in the take's time) that a reading held
// to the room around each frame of a cleaned take (`levels`, its 10 ms
// levels) finds is a swing of the room the noise reduction left, and no
// word: shorter than 0.15 s, inside a quiet stretch the take's room was read
// in as recorded (`a.runs`), where the take as recorded reads no word
// (`a.spoken`), and standing under twice RISE dB over the quietest 5 % of
// the cleaned take's 50 ms levels within 3 s of it. One run of ffmpeg 8's
// noise reduction leaves 50 ms of a pink room here and there 5 to 6 dB over
// its quietest moments, which that reading takes for a word: with the
// script, a split started a take's first line at one 0.7 s before its first
// word, and ended a line at one 0.75 s after its last. A soft word the
// noise reduction left standing stands 10 dB or more over what it took the
// room down to, and stays. Null where the take was not read so (see
// leadSwing).
function roomSwing(a, levels) {
  if (!leadSwing(a)) return null;
  const n = levels.length;
  const smooth = (i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      p += 10 ** (levels[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c + 1e-30);
  };
  const said = a.spoken.on;
  const reach = Math.round(3 / STEP);
  return (x) => {
    if (x.to - x.from >= 0.15 || !a.runs.some((r) => x.from >= r.from - 0.015 && x.to <= r.to + 0.015)) return false;
    const i0 = Math.max(0, Math.round(x.from / STEP));
    const i1 = Math.min(n, Math.round(x.to / STEP));
    if (i1 <= i0) return false;
    for (let i = i0; i < i1; i++) if (said && said[i]) return false;
    let top = -Infinity;
    for (let i = i0; i < i1; i++) top = Math.max(top, smooth(i));
    const around = [];
    for (let i = Math.max(0, i0 - reach); i < Math.min(n, i1 + reach); i++) around.push(smooth(i));
    return top < percentile(around, 0.05) + 2 * RISE;
  };
}

// A take read (see analyse), refused when it holds no voice or is too long.
// One whose voice does not stand out from the steady sound under it (see
// analyse's `faint`) is laid whole where it is one line (`whole`), a line
// file or a take on one cue, as one a reading of the cleaned take finds no
// words in is (see usable); a take to be split at its pauses has none to
// show, and is refused, the refusal saying so.
async function readTake(file, { log, info = null, whole = false, beside = true }) {
  info = info || (await probe(file));
  if (info.duration > MAX_SECONDS + 1) throw new ArgumentError(`${path.basename(file)} is ${span(info.duration)} long; voiceoverfit places up to ${BOUND} of voice. Clean a long recording with voiceoverfit clean.`);
  const a = await analyse(file, { log, info });
  if (a.silent && a.faint && !whole) throw new Error(`${path.basename(file)} holds no voice that stands out: nothing in it rises 10 dB over the steady sound under it, as words can sit that near a loud fan or noise, so it shows no pause to split at. Give one file per line, which are laid whole, or a take in a quieter room${otherTracks(info, { beside })}`);
  if (a.silent && !a.faint) throw new Error(`${path.basename(file)} holds no voice: it is silent, or nothing in it rises above its own background${otherTracks(info, { beside })}`);
  if (a.duration > MAX_SECONDS) throw new ArgumentError(`${path.basename(file)} is ${span(a.duration)} long; voiceoverfit places up to ${BOUND} of voice. Clean a long recording with voiceoverfit clean.`);
  return a;
}

// How near the voice a steady sound that stays under a take once cleaned
// has to sit, read in the take's pauses, for a split with no script to go
// by held pauses too (see split's candidates), dB: there the plain
// reading's threshold, 8 dB over that sound, sits within 12 dB of the
// voice, and a reader's words, not only the softest, sink under it and
// read as pause, as a 10 s pause in continuous narration over a drone 14 dB
// under it. Further from the voice the plain reading keeps the pauses
// between sentences longer than those inside them, a sentence's last sound
// fading into the pause after it, where held pauses bring them near each
// other in length.
const SPLIT_HELD = 20;

// A cleaned take as one channel at 48 kHz in memory, with its 10 ms levels
// and the room after the cleaning (`roomFloor`, see clean's roomAfter), from
// the take as read (`a`), or read here. A noise reduction that left a loud
// room as it was is left out (see cleanRun). A line file learns its noise
// before its first word where it can (see settings).
async function cleanTake(file, { clean, skip, log, info = null, a = null, lineFile = false, whole = false, beside = true }) {
  a = a || (await readTake(file, { log, info, whole, beside }));
  const st = settings(a, { skip: clean ? skip : STEPS, fit: true, lineFile });
  const r = await cleanRun(a, st);
  return { a, st, raw: r.raw, audio: await r.raw.all(), levels: r.levels, roomFloor: r.roomFloor };
}


// A hum in line files too short to look for one in alone, with no pause
// long enough and under 4 s of speech each (see hum), a file whose silence
// around its words the reading takes for a model's aside, as the rules
// have it; the note on line files no hum was looked for in names that one
// too, the guess standing for no measurement (see fitVoice). Another line file's
// hum, heard in its own pauses or speech, is the same mains' and is theirs
// too; else it is looked for under the speech of all of them together, as
// one take's is under its speech: up to 8 s of it, a second at a time from
// each file in turn. A file with music or another sound under the voice is
// never one of them: it takes quiet stretches to tell that, and they are
// where a hum is looked for. Returns { hum (the hum, or null), short (those files' readings),
// together (whether it was found over them together), looked (whether
// there was enough speech to look in) }, or null when no file is that
// short.
async function humAcross(reads) {
  const short = reads.filter((a) => !a.hum.found && !a.hum.seconds && !a.modelRoom);
  if (!short.length) return null;
  const heard = reads.find((a) => a.hum.found);
  if (heard) return { hum: heard.hum, short, together: false, looked: true };
  // Each file's speech in seconds, one after another: its stretches of
  // speech of 0.2 s or more, cut into pieces of a second at most.
  const seconds = short.map((a) => {
    const out = [];
    for (const s of a.humUnder || a.speech.spans) for (let t = s.from; s.to - t >= 0.2; t += 1) out.push({ a, from: t, to: Math.min(s.to, t + 1) });
    return out;
  });
  const pieces = [];
  let total = 0;
  for (let round = 0; total < 8 - 1e-9 && seconds.some((list) => list.length > round); round++) {
    for (const list of seconds) {
      const x = list[round];
      if (!x || total >= 8 - 1e-9) continue;
      const to = Math.min(x.to, x.from + 8 - total);
      pieces.push(await pieceOf(x.a.file, x.from, to, { map: x.a.map, timeline: x.a.timeline }));
      total += to - x.from;
    }
  }
  if (total < 4 - 1e-9) return { hum: null, short, together: false, looked: false };
  const h = humPieces(pieces, { fromPauses: false });
  // A voice held at one pitch has lines of its own there (see heldPitch).
  const voice = Math.max(...short.map((a) => a.speech.voice));
  return { hum: h.found && !heldPitch(h, voice) ? { ...h, words: true } : null, short, together: true, looked: true };
}

// Everything a fit can tell before any sound is read: the voice files and
// their lengths, the cues, the video and its length, the script on the
// cues, and the folder. Every mistake found here is an argument's, and the
// dry run makes the same plan. A refusal lets go of the files held for the
// run (see media's tellFile `hold`).
async function planFit(inputs, options) {
  try {
    return await planning(inputs, options);
  } catch (err) {
    await releaseAll();
    throw err;
  }
}

async function planning(inputs, options) {
  const { files, folder } = voiceFiles(inputs);
  // A folder of line files has one file per line, and no take to split by
  // its words: refused as the same files given one by one are.
  if (options.words && files.length > 1) throw new ArgumentError("--words splits one take; with one file per line there is nothing to split");
  // What can be told wrong before any sound is read.
  if (options.words && !fs.existsSync(options.words)) throw new ArgumentError(`Cannot read ${options.words}: no such file`);
  if (options.music) await musicTrack(options.music);
  // The musicfit that would run, there and new enough.
  if (options.music) command();
  const fps0 = options.fps || null;
  // The cues first: they may name the video, and its frame rate is what
  // frames count at. This first reading is made before that rate is known.
  // A dry run has read them so already (`cuesRead`).
  const first = readCues(options.cues, { fps: fps0, ordered: false, again: options.cuesRead });
  // The video the cues file names, where the fit takes it: an earlier fit's
  // where that fit had it only by the hash of all of it (see cues'
  // vouchVideo), and none that is a link or a file of more names next to
  // the cues file (see cues' beside), refused in the dry run too.
  if (!options.video) await vouchVideo(first);
  if (!options.video && first.namedRefused) throw new ArgumentError(first.namedRefused);
  const videoFile = options.video ? path.resolve(options.video) : first.video;
  const videoFound = !options.video && Boolean(videoFile);
  // A video steps.json names that is not next to it: said, and the folder
  // is still named after it, as it will be once the video is there.
  const missingVideo = !options.video && !first.video && first.named ? first.named : null;
  // Opened once as a file of its own when the cues file names it next to
  // it, so a link that came in its place since is refused too, and held for
  // the run: every read after is through that descriptor (see media's
  // tellFile `hold`), as is a video an earlier fit's cues.json vouched for
  // and one given with --video.
  const besideVideo = !options.video && first.besideVideo;
  // Its sound tracks are the ones --sound-tracks names, where the voice is that
  // video as well. None is measured where the mix leaves its sound out.
  const tracks = { tracks: options.soundTracks, unheard: options.dryRun || (options.videoSound ? options.videoSound === "drop" : Boolean(options.music)) };
  const video = videoFile ? await probe(videoFile, besideVideo ? { ...tracks, follow: false, oneName: true, hold: true, refuse: (why) => besideWords(why, { where: path.basename(first.file), name: path.basename(videoFile), timeline: first.kind === "timeline" }) } : { ...GIVEN, ...tracks }) : null;
  // How the cues file goes with the video it names, in words: a launch-film
  // timeline sits next to the film it is named after (see missingVideoNote).
  const namedAs = (name) => (first.kind === "timeline" ? `${path.basename(first.file)} is the timeline of ${name}` : `${path.basename(first.file)} names ${name} as its video`);
  if (video && !video.video) {
    // What was read, as ffprobe gives it: an FLV whose Sorenson Spark
    // picture starts more than 100 s after its sound has that picture missed
    // altogether (see ANALYZE), and the refusal said such a file had none
    // and sent the user to give the video with --video, as the run had
    // (fix step 3 of the lead's last step of v13). A cover in an MP3 or an
    // M4A, which probe leaves out, is a picture ffprobe lists, so the words
    // are of a moving picture, where they said ffprobe finds no picture in
    // such a file (fix step 4 of the lead's last step of v13, item 0 of its
    // review).
    if (options.video) throw new ArgumentError(`ffprobe finds no moving picture in ${path.basename(videoFile)}; --video takes a video`);
    // Named by the cues file, it is refused as a still so named is, where
    // the fit laid the voice on the cues alone with no word of that file,
    // and so of no mix.wav or mix.mp4 (fix step 4 of the lead's last step of
    // v13, item 1 of its review).
    throw new ArgumentError(`${namedAs(path.basename(videoFile))}, and ffprobe finds no moving picture in it; give the video with --video`);
  }
  const videoInfo = video && video.video ? video : null;
  if (options.soundTracks && !videoInfo) throw new ArgumentError(TRACKS_OF_NONE);
  // The rate the video's frames count at with no --fps, and whether that
  // rate varies, by the one rule the check's fit again goes by too (see
  // voice-check's frameRate): a rate that varies counted at the nominal
  // rate, a raw DV at its header's with no note of a rate that varies.
  const { rate: videoRate, varies: vfr } = frameRate(videoInfo, videoFile);
  // Frames count at the video's rate when voiceoverfit counts frames at it:
  // a slide show of a frame every few seconds, or a rate past 240, counts
  // at the cues file's rate, else 30, and is said to, so every cues.json a
  // fit writes reads back as cues, as --fps takes them.
  const fps = fps0 || (counts(videoRate) ? videoRate : null) || first.fps || 30;
  // Every time written in frames counts at that rate: the cues (a file of
  // cuts with its own rate keeps it), --length and --hit.
  const cueSet = readCues(options.cues, { fps, again: first });
  // The picture's length on the video's timeline, whatever its sound's.
  const picture = videoInfo ? videoInfo.video.end || videoInfo.duration : null;
  // A still is not a video: easyscreenshotkit leaves poster.png next to
  // demo.mp4.
  if (videoInfo && videoInfo.video.still) {
    const name = path.basename(videoFile);
    throw new ArgumentError(options.video ? `${name} is a still picture, not a video, so it has no timeline for the lines: give the moving video with --video, or leave --video out and lay voice.wav under the picture` : `${namedAs(name)}, and it is a still picture; give the video with --video`);
  }
  if (videoInfo && !(picture > 0)) throw new ArgumentError(`${path.basename(videoFile)} has a picture, but ffprobe finds no length for it`);
  // A fit's mix.mp4 as the video (see voice-check's fitMix), given as
  // --video or named by the cues file, as a fit laid on that mix's picture
  // names it in its cues.json: its sound holds that fit's voice. Refused
  // below wherever the mix keeps the video's own sound.
  const mixOf = videoInfo ? fitMix(videoFile, videoInfo) : null;
  if (videoInfo && options.length !== undefined) throw new ArgumentError(`voice.wav is as long as ${path.basename(videoFile)} (${r2(picture)} s) when a video is given or named by the cues file; leave out --length`);
  const asked = options.length !== undefined ? toSeconds("--length", options.length, fps) : undefined;
  if (asked !== undefined && !(asked >= 1 && asked <= MAX_SECONDS)) throw new ArgumentError(`--length takes 1 second to 30 minutes, not ${options.length}${typeof options.length === "string" && /f$/i.test(options.length) ? ` (${r2(asked)} s at ${fps} fps)` : ""}`);
  const warnings = [];
  const notes = [];
  if (missingVideo) warnings.push(missingVideoNote(first, missingVideo, Boolean(options.music)));
  if (vfr && !fps0 && counts(videoRate)) warnings.push(`${path.basename(videoFile)} changes its frame rate as it plays (${r2(videoInfo.video.fps)} fps on average, ${r2(videoInfo.video.baseFps)} at most), so the frame numbers in cues.json count at ${r2(videoInfo.video.baseFps)} fps, the rate an editor conforms it to. The seconds are exact.`);
  const length = asked !== undefined ? asked : videoInfo ? picture : cueSet.length;
  if (videoInfo && cueSet.length && Math.abs(picture - cueSet.length) > 0.5) warnings.push(`${path.basename(videoFile)} is ${r2(picture)} s long and ${path.basename(cueSet.file)} says ${r2(cueSet.length)} s; the video's length is the one used.`);
  if (length !== null && length !== undefined && length > MAX_SECONDS) throw new ArgumentError(`The timeline is ${span(length)} long; voiceoverfit places voice on up to ${BOUND} of video${videoInfo && videoInfo.video.stands !== null ? `. Only the length ${path.basename(videoFile)} states says so: its last frame starts at ${r2(videoInfo.video.stands)} s, and a copy of it that ffmpeg makes with -c copy ends with that frame` : ""}`);
  const late = cueSet.cues.find((c) => c.time > MAX_SECONDS);
  if (late) throw new ArgumentError(`Cue ${late.n} is at ${r2(late.time)} s; voiceoverfit places voice on up to ${BOUND} of video`);
  const past = cueSet.cues.filter((c) => length && c.time >= length);
  if (past.length) throw new ArgumentError(`Cue ${past[0].n} starts at ${r2(past[0].time)} s, past the end of the ${videoInfo ? "video" : "timeline"} (${r2(length)} s)`);
  const hit = options.hit !== undefined ? toSeconds("--hit", options.hit, fps) : undefined;
  if (hit !== undefined && length && hit > length - 0.5) throw new ArgumentError(`--hit lands at ${r2(hit)} s and has to leave at least half a second before the end (${r2(length)} s)`);
  const script = options.script ? readScript(options.script, { text: options.scriptText !== false }) : null;
  const plan = assign(script, cueSet, { voices: files.length > 1 ? files.length : null, names: files.map((f) => path.basename(f)) });
  // A rate frames do not count at, and the one they count at instead.
  const bounds = `the ${FPS_LOW} to ${FPS_HIGH} fps voiceoverfit counts frames at`;
  const counted = `so the frame numbers in cues.json${plan.lines.some((l) => l.text) ? " and phrases.json" : ""} count at ${fps} fps. The seconds are exact.`;
  if (!fps0 && videoRate && !counts(videoRate)) notes.push(`${path.basename(videoFile)} shows ${videoRate < FPS_LOW ? `a frame every ${r2(1 / videoRate)} s` : `${r2(videoRate)} frames a second`}, ${videoRate < FPS_LOW ? "slower" : "faster"} than ${bounds}, ${counted}`);
  else if (!fps0 && !videoRate && cueSet.fpsStated) notes.push(`${path.basename(cueSet.file)} gives its frame rate as ${cueSet.fpsStated}, outside ${bounds}, ${counted}`);
  if (options.words && files.length === 1 && plan.lines.length > 1 && !plan.lines.every((l) => l.text)) throw new ArgumentError("--words splits the take by the script's words, and there is no script: give --script, or step notes in steps.json");
  // Each file's length before any is read; line files hold up to 30
  // minutes of voice between them.
  // A folder's line files are opened as files of their own in it, never
  // through a link, which a folder from someone else can hold: a link named
  // 02.wav laid another recording, a private one, as line 2 of voice.wav.
  // On Linux each is held from that look to the run's end (see holdLines),
  // as line files given by their names are, and a take anywhere.
  if (THROUGH && (folder || files.length > 1)) await holdLines(folder, files);
  const infos = [];
  // Whether a voice file is the video itself, by the files the run holds.
  const isVideo = (f) => Boolean(videoFile) && sameFile(f, videoFile);
  for (const f of files) infos.push(await probe(f, { ...(files.length > 1 || folder ? lineHow(folder, f, false) : GIVEN), unheard: options.dryRun, ...(options.soundTracks && isVideo(f) ? { tracks: options.soundTracks } : {}) }));
  const voiceIsVideo = files.length === 1 && isVideo(files[0]);
  infos.forEach((info, i) => {
    if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${path.basename(files[i])}${otherTracks(info, { beside: !voiceIsVideo })}`);
  });
  // Each voice file by the sum the report beside it keeps, hashed without
  // holding the main thread, before anything reads it by that report; and a
  // single take whole (see voiceSum below), as a fit on an earlier fit's
  // mix.mp4 reads it to tell that fit's own voice (see voice-check's
  // fitOwnVoice), where it was read in one go before any work: one the
  // length its file states refuses below is not read at all.
  for (const f of files) await primeSums(f);
  if (!folder && files.length === 1 && !(infos[0].duration > MAX_SECONDS + 1)) await writtenSumOf(files[0]);
  // A fit's mix with music or the video's own sound under the voice, as its
  // cues.json or its mark says (see voice-check's timelineOf), given as the
  // voice: a fit takes that sound for the take's own, cleans it as a room,
  // splits by the pauses it leaves and keeps it in each line, under which a
  // mix puts the video's sound again. Clean refuses the same file.
  // In a folder of line files it is said so, with the way out a folder
  // has, where it asked for the take that fit was made from of a folder a
  // fit with a video had written its files into (v9 round).
  infos.forEach((info, i) => {
    const sat = madeOn(files[i], info);
    if (sat && sat.by === "fit" && sat.bed) throw new ArgumentError(folder ? `${path.basename(files[i])} in ${path.basename(folder)} is a fit's mix, the voice over ${sat.bed}, which a fit of it would take for the take's own sound and keep in its lines: move it out of ${path.basename(folder)}, and the other files that fit wrote there, or give the line files a folder of their own.` : `${path.basename(files[i])} is a fit's mix, the voice over ${sat.bed}, which a fit of it would take for the take's own sound and keep in its lines: give the take that fit was made from.`);
  });
  // musicfit's fit of the music in a fit's music/, the music alone, as
  // check refuses it (see voice-check's fitAbove): a fit would split it at
  // its rests as a take.
  if (files.some((f) => path.basename(f) === "fitted.wav" && fitAbove(f))) throw new ArgumentError("fitted.wav is musicfit's fit of the music for the fit in the folder above it: the music alone, with no voice in it. Give the take that fit was made from, or that fit's voice.wav.");
  // A fit's mix.mp4 as the video: its sound holds that fit's voice, which
  // would go under this take's lines, ducked 10 dB under them and at its
  // own level where they end sooner, wherever the mix keeps the video's own
  // sound, as it does with --video-sound duck and by default without --music
  // (see videoSoundHow below). A run that leaves that sound out, with
  // --video-sound drop or --music, takes its picture alone, as VOICE.md
  // says, and so does a copy of its picture with no sound. So does a run by
  // default whose voice is that fit's own, its voice.wav, the take it was
  // made from or a clean of its voice.wav (see voice-check's fitOwnVoice):
  // the mix's sound holds that voice, and is left out whole, as a voice
  // that is a video's own sound leaves it, whatever a match of the two
  // finds (the match left it out only where it found 95 % of that sound in
  // the voice, else kept it whole, the earlier narration in it, or refused
  // the take and the clean, the reason it gave false for them). A video the
  // cues file names, as a fit laid on such a mix's picture does in its
  // cues.json, is refused as one given with --video is, naming where the
  // cues file has it.
  // That fit's voice.wav, where the voice given is a clean of it, hashed
  // first without holding the main thread (see voice-check's primeOwnVoice).
  if (mixOf && files.length === 1 && !options.videoSound && !options.music) await primeOwnVoice(files[0], videoFile);
  const ownVoice = mixOf && files.length === 1 && !options.videoSound && !options.music ? fitOwnVoice(files[0], infos[0], videoFile, videoInfo) : null;
  const keepsSound = Boolean(videoInfo && videoInfo.audio) && (options.videoSound ? options.videoSound !== "drop" : !options.music && !voiceIsVideo && !ownVoice);
  if (mixOf && keepsSound) {
    const give = `give ${mixOf.video ? `${mixOf.video} itself` : "the video that fit laid its lines on"} as --video, or --video-sound drop to lay this take on its picture alone.`;
    if (options.video) throw new ArgumentError(`${path.basename(videoFile)} is a fit's mix${mixOf.video ? ` of ${mixOf.video}` : ""}, and its sound holds that fit's voice, which would go under this take's lines: ${give}`);
    const at = path.relative(path.dirname(path.resolve(cueSet.file)), videoFile).split(path.sep).join("/");
    throw new ArgumentError(`${path.basename(cueSet.file)} names ${at} as its video, which is a fit's mix${mixOf.video ? ` of ${mixOf.video}` : ""}, and its sound holds that fit's voice, which would go under this take's lines: ${give}`);
  }
  if (files.length === 1 && infos[0].duration > MAX_SECONDS + 1) throw new ArgumentError(`${path.basename(files[0])} is ${span(infos[0].duration)} long; voiceoverfit places up to ${BOUND} of voice. Clean a long recording with voiceoverfit clean.`);
  const held = infos.reduce((sum, i) => sum + (i.duration || 0), 0);
  if (files.length > 1 && held > MAX_SECONDS + 1) throw new ArgumentError(`The ${files.length} line files hold ${span(held)} of sound; voiceoverfit places up to ${BOUND} of voice`);
  // The words file, read now so one that holds no words, or another take's,
  // is told before any work; a script too long for the take, before it is read.
  const wordsAt = options.words && files.length === 1 ? { words: path.basename(options.words), take: path.basename(files[0]), duration: infos[0].duration } : null;
  if (wordsAt) scriptFits(plan, wordsAt);
  const wordsRead = wordsAt ? wordsInside(readWords(path.resolve(options.words)), plan, wordsAt) : null;
  // A take that is the video itself (a screen recording with its narration)
  // is not mixed over its own sound again.
  const fromVideo = Boolean(videoInfo) && voiceIsVideo;
  const name = defaultName(cueSet.file, cueSet.kind, folder || files[0]);
  const dir = options.out || defaultDir(`voiceoverfit-${name}`, "fit");
  dropsMix(cueSet, dir, missingVideo);
  const scriptFile = options.script && !/\n/.test(String(options.script)) ? options.script : null;
  const writes = ["voice.wav", "cues.json", "wave.png", "VOICE.md", ...(videoInfo || options.music ? ["mix.wav"] : []), ...(videoInfo ? ["mix.mp4"] : []), ...(plan.lines.some((l) => l.text) ? ["phrases.json", "captions.srt", "captions.vtt"] : []), ...(options.music ? ["music"] : [])];
  // The cues file is read whole by now, so an earlier fit's cues.json in
  // the folder this fit writes to (a new take on that fit's cues) is one it
  // may write over.
  const folderPlan = await claim(dir, { kind: "fit", music: Boolean(options.music), writes, inputs: [folder, ...files, scriptFile, cueSet.file, videoFile, options.music, options.words], read: [cueSet.file] });
  // The job: the voice and the cues, where they are from the folder, or the
  // cue times typed in. An earlier fit there of another job, or a clean, is
  // replaced, and the summary says whose.
  // A single take's size and a hash of all of it (`voiceSum`, see cues'
  // wholeSumOf): a later fit on this fit's mix.mp4 takes that take as this
  // fit's own voice only while it holds the same (see voice-check's
  // fitOwnVoice).
  const voiceSum = !folder && files.length === 1 ? wholeSumOf(files[0]) : null;
  const job = { voice: jobOf(folder ? [folder] : files, dir), cues: jobOf(cueSet.file ? [cueSet.file] : [cueSet.cues.map((c) => r3(c.time))], dir), ...(voiceSum ? { voiceSum } : {}) };
  const jobNames = { voice: folder ? path.basename(folder) : files.map((f) => path.basename(f)), cues: cueSet.file ? path.basename(cueSet.file) : "--cues" };
  const replaces = earlierRun(dir, { kind: "fit", job, names: jobNames });
  // What that fit's mix held under its lines goes with its sound, and a
  // warning says so, with what keeps it, made here so the dry run gives it
  // too, where it gave --duck among the settings the run goes by and no word
  // that the mix's sound is left out.
  const beds = ownVoice ? mixBeds(videoFile, videoInfo) : null;
  if (beds && beds.length) {
    const of = mixOf && mixOf.video ? mixOf.video : null;
    const said = list(beds);
    const own = beds.some((b) => / own sound$/.test(b));
    const music = beds.includes("the music");
    const keep = own ? `Give ${of ? `${of} itself` : "the video that fit laid its lines on"} as --video to keep ${of ? "its" : "that video's"} own sound under these lines${music ? ", or --music with a track to put music under them" : ""}.` : "Give --music with a track to put music under these lines.";
    warnings.push(`${path.basename(videoFile)}'s own sound is an earlier fit's mix of this voice over ${said}: it is left out of the mix, so the voice is not heard twice, and ${said} under that fit's lines ${beds.length === 1 ? "goes" : "go"} with it. ${keep}`);
  }
  // Each file given by its name that is a link out of its own folder.
  notes.unshift(...linkNotes([...(folder ? [{ folder: inputs[0] }] : files), cueSet.file, scriptFile, options.video, options.music, options.words]));
  return { files, folder, first, videoFile, videoFound, missingVideo, video, videoInfo, vfr, fps, cueSet, picture, length, hit, script, plan, infos, wordsRead, fromVideo, mixOf, ownVoice, ...(beds ? { beds } : {}), name, dir, writes, folderPlan, job, jobNames, replaces, warnings, notes };
}

// The lines of a fit (`lines`, as placed) that hold the louder part of a room
// that changes level (`louder`, [[from, to], ...] in seconds of the take),
// by their numbers: each holds what its own tightening cuts (`cuts`, in its
// own time from `source.at`) leave of that part, and one that holds under
// UNHEARD seconds of it holds too little to hear (see clean's UNHEARD),
// where a line whose pause over the louder room was tightened to 0.15 s,
// outside that room, was named as lying over it.
function louderLinesOf(lines, louder) {
  const held = (l) => {
    const cuts = (l.cuts || []).map((c) => ({ from: l.source.at + c.from, to: l.source.at + c.to }));
    return louder.reduce((t, [f, e]) => t + keptOf(Math.max(f, l.source.from), Math.min(e, l.source.to), cuts).reduce((s, [a, b]) => s + b - a, 0), 0);
  };
  return lines.filter((l) => l.source && Number.isFinite(l.source.from) && Number.isFinite(l.source.to) && Number.isFinite(l.source.at) && held(l) >= UNHEARD).map((l) => l.n);
}

// The lines of a fit over the louder part of a room that changes level
// (`change`, see clean's levelChange), as louderLinesOf gives them, or null:
// a change the reading gives as a range, as under a sentence, says only
// that the room changed in it, so the louder part can reach across it, as
// clean counts what stays of it (see voice-clean's louderLeft), and where no
// line lies over the louder part as read but one lies over such a range, no
// line is named and the reports do not say that none lies over it: the row
// then says only that the louder part came down less.
function louderLinesFor(lines, change) {
  const named = louderLinesOf(lines, change.louder);
  if (named.length) return named;
  const ranges = change.changes.filter((c) => c.till !== undefined).map((c) => [c.at, c.till]);
  return ranges.length && louderLinesOf(lines, unionOf([...change.louder, ...ranges])).length ? null : named;
}

// A hum found over line files together given to a file too short to find
// it in alone (see humAcross): the file's room was read with the hum in it,
// so it is read again through notches on its lines before the noise
// reduction is set from it.
async function humGiven(a, hum) {
  const { base, hz, harmonics, level, seconds, words } = hum;
  a.hum = { found: true, base, hz, harmonics, level, seconds, fromPauses: false, noise: null, ...(words ? { words } : {}) };
  const under = a.runs.length ? await roomUnderHum(a.file, a.runs, a.hum, { map: a.map, timeline: a.timeline }) : null;
  if (under !== null) {
    a.noise = Math.max(-120, Math.min(a.noise, under));
    a.hum = { ...a.hum, noise: under, spans: a.runs };
  }
}

// A words file's words for a take `duration` seconds long, as the take is
// split by them: those that start inside it, since the words file of a
// session a take was cut from holds the words of what came after it too.
// Before any work, a words file none of whose words inside the take is a
// word of the script is refused as another take's, and so is a script, or
// a words file inside the take, with more words than the take can hold (8
// a second, as a fast reader or a words file that times each character of
// Chinese or Japanese has them, and 20 more), or more pairs of the two than
// the split holds (see split's MOST_PAIRS).
const PER_SECOND = 8;
const mostWords = (duration) => Math.ceil(PER_SECOND * duration) + 20;
// Whether the take is split by the script's words: lines from one take,
// each with its words.
const splitsByWords = (plan) => plan.lines.length > 1 && plan.lines.every((l) => l.text);
function scriptFits(plan, { take, duration }) {
  if (!Number.isFinite(duration) || !(duration > 0) || !splitsByWords(plan)) return;
  const said = require("./split").saidOf(plan.lines.map((l) => l.text));
  const most = mostWords(duration);
  if (said.length > most) throw new ArgumentError(`The script has ${said.length} words and ${take} is ${r2(duration)} s long, too short to say more than about ${most} of them: give the script of that take.`);
}
function wordsInside(read, plan, { words: name, take, duration }) {
  if (!Number.isFinite(duration) || !(duration > 0)) return read;
  const inside = read.words.filter((w) => w.start < duration);
  if (splitsByWords(plan)) {
    const { saidOf, heardOf, MOST_PAIRS } = require("./split");
    const said = saidOf(plan.lines.map((l) => l.text));
    const heard = heardOf(inside);
    const known = new Set(heard.map((h) => h.t));
    const first = read.words[0].start;
    const last = read.words.reduce((m, w) => Math.max(m, w.end), -Infinity);
    if (!said.some((s) => known.has(s.t))) throw new ArgumentError(`${name} times its words from ${r2(first)} s to ${r2(last)} s${read.unit === "ms" ? " (its times read as milliseconds)" : ""} and ${take} is ${r2(duration)} s long: none of the script's words is among those inside it. Give the words file of that take.`);
    const most = mostWords(duration);
    if (heard.length > most) throw new ArgumentError(`${name} has ${heard.length} words inside ${take}, which is ${r2(duration)} s long, more than about ${most} that can be said in it: give the words file of that take.`);
    if ((said.length + 1) * (heard.length + 1) > MOST_PAIRS) throw new ArgumentError(`The script has ${said.length} words and ${name} ${heard.length} inside ${take}: splitting by them would hold more than the ${MOST_PAIRS / 1e6} million pairs of words voiceoverfit takes. Split the take in two, or give one file per line.`);
  }
  return { ...read, words: inside };
}

// The music track, read as the voice and the video are, before any work: a
// folder, a file ffmpeg cannot read and one with no sound are wrong
// arguments, in the dry run too, rather than musicfit's error once the
// voice is cleaned and placed. Held for the run, whose copy for musicfit is
// read from that descriptor (see musicfit's handOver).
async function musicTrack(file) {
  const info = await probe(file, { ...GIVEN, unheard: true });
  if (!info.audio) throw new ArgumentError(`ffprobe finds no sound in ${path.basename(file)}; --music takes a music track`);
  return info;
}

// The name a fit's folder takes without --out, as voiceoverfit-<name>: the
// folder easyscreenshotkit or launch-film wrote the cues file in, which is
// that job's own (a demo is always demo.mp4, a film film.mp4), without the
// tool's name, so voiceoverfit-demo-acme.com for
// easyscreenshotkit-demo-acme.com/steps.json; else the voice. A cues file
// not read yet (a dry run of files that are not there) is taken for one of
// theirs by its name.
function defaultName(cuesFile, kind, voice) {
  const theirs = cuesFile && (kind ? kind === "steps" || kind === "timeline" : /(^|[\\/])steps\.json$|\.timeline\.json$/i.test(String(cuesFile)));
  if (theirs) {
    const folder = path.basename(path.dirname(path.resolve(String(cuesFile)))).replace(/^(easyscreenshotkit|launch-film)-(?=.)/i, "");
    const name = wordsOf(folder).normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60).replace(/[-.]+$/, "");
    if (name) return name;
  }
  return slug(voice);
}

// Which of a video's sound tracks that are heard as one the voice comes from,
// as a voice cleaned from the microphone's of a Mac's recorder does: the
// others hide it in their sum, so the voice is held to each by itself.
// `heldTo` gives same's match with the sound an info describes, and `sum` is
// the one with all of them. The tracks nearly all of whose sound is found in
// the voice go (`gone`, their places), and the others stay (`rest`): one of
// those that holds the voice beside more is named by a warning, with what
// leaves it out. Null where the match with the sum says what goes: a voice made
// from all of them holds the others too, and is more alike to their sum than to
// any of them. The sound is held to the voice up to the second `until`, and a
// track that only begins after that has nothing to look in.
async function amongTracks(info, sum, heldTo, { name, duck, until }) {
  const some = (tracks) => heldTo({ ...info, audio: { ...tracksSound(tracks), only: tracks.map(({ place }) => place) } });
  const each = [];
  for (const track of info.audio.several) if (track.from < until) each.push({ ...track, m: await some([track]) });
  const gone = each.filter(({ m }) => m.covers >= 0.7);
  const rest = each.filter((track) => !gone.includes(track));
  const part = rest.filter(({ m }) => m.share >= 0.25 || m.covers >= 0.25);
  const free = rest.filter((track) => !part.includes(track));
  const theirs = gone.length > 1 ? await some(gone) : gone.length ? gone[0].m : null;
  const alone = Math.max(0, ...[...gone, ...part].map(({ m }) => m.same), ...(theirs ? [theirs.same] : []));
  if (sum.covers >= 0.7 && sum.same > 1.002 * alone) return null;
  if (!rest.length || !(gone.length || (part.length && free.length))) return null;
  const numbers = (tracks) => tracks.map(({ place }) => place + 1);
  const its = (tracks) => `sound track${tracks.length > 1 ? "s" : ""} ${inWords(numbers(tracks))} of ${name}`;
  const pct = (x) => Math.max(1, Math.round(x * 100));
  const more = (m, many) => `which ${many ? "hold" : "holds"} more than the voice: ${pct(1 - m.covers)} % of what is heard in ${many ? "them" : "it"} is not in the voice`;
  const warnings = [];
  if (gone.length) {
    const many = gone.length > 1;
    const out = `${many ? "those tracks are" : "that track is"} left out of the mix`;
    const why = theirs.covers >= 0.95 ? `so ${out}${part.length ? "" : " and the voice is not heard twice"}` : `${more(theirs, many)}, and ${out} all the same${part.length ? "" : ", so the voice is not heard twice"}`;
    const { heard = [], levels = null } = info.tracks || {};
    const stay = tracksWords(rest.map(({ place, channels }) => ({ track: place + 1, channels })), levels && rest.map(({ place }) => levels[heard.findIndex(({ track }) => track === place + 1)]));
    warnings.push(`The voice comes from ${its(gone)}, ${why}. Sound track${rest.length > 1 ? "s" : ""} ${stay} ${rest.length > 1 ? "stay" : "stays"}, ducked ${duck} dB under each line. --video-sound duck keeps them all.`);
  }
  for (const track of part) {
    const holds = track.m.share >= 0.95 ? "The voice" : `${pct(track.m.share)} % of the voice's speech`;
    warnings.push(`${holds} ${gone.length ? "is in" : "comes from"} ${its([track])}${gone.length ? " too" : ""}, ${more(track.m)}. It stays in the mix, ducked ${duck} dB under each line, so what the two share is heard twice; ${free.length ? `--sound-tracks ${numbers(free).join(",")}` : "--video-sound drop"} leaves it out.`);
  }
  return { warnings, ...(gone.length ? { gone: gone.map(({ place }) => place), rest: rest.map(({ place }) => place) } : {}) };
}

// A fit, whose held files go as it ends, however it ends (see media's
// tellFile `hold`).
async function fitVoice(inputs, options) {
  try {
    return await fitting(inputs, options);
  } finally {
    await releaseAll();
  }
}

async function fitting(inputs, options) {
  const log = options.log || (() => {});
  const p = await planFit(inputs, options);
  const { files, folder, videoFile, videoFound, videoInfo, fps, cueSet, picture, length, hit, script, plan, infos, folderPlan, warnings } = p;
  // How the notes and steps name each line file (see fileLabels).
  const labels = fileLabels(files);
  // A take that is the video itself (a screen recording with its narration)
  // is not mixed over its own sound again; nor is one that holds the same
  // sound, which is known once it is read; nor is an earlier fit's own voice
  // over that fit's mix (see planFit), whose sound holds it.
  let fromVideo = p.fromVideo || Boolean(p.ownVoice);
  let fromVideoBy = p.fromVideo ? "file" : p.ownVoice ? "fit" : null;
  // Where the voice is found in the video's own sound, which holds more
  // than the voice: left out of the mix there alone.
  let narration = null;
  // Music or a steady sound under all of that narration, which goes with it.
  let soundUnder = null;
  // Of several of its sound tracks heard as one, those the voice comes from,
  // by their numbers: left out of the mix, where the others stay.
  let voiceTracks = null;
  const clean = options.clean !== false;
  const skip = options.skip || [];

  // The lines' sound.
  const lines = plan.lines.map((l, i) => ({ ...l, n: i + 1 }));
  const texts = lines.map((l) => l.text);
  const hasText = texts.every((t) => t);
  let take = null;
  let splitAt = [];
  let splitBy = "files";
  // Each line's words in the words file, when the take was split by them.
  let byWord = null;
  const splitNotes = [];
  // A take that is a video with moving pictures, given with no video: the
  // fit lays the voice on the timeline of the cues alone, as long as
  // --length or the cues file says, else to half a second past its last
  // line, not as long as that video, and mixes it with the music alone, if
  // any. Said as it was written: with --length the note said voice.wav ends
  // with its last line, and with --music that no mix was made.
  const moving = !videoInfo && files.length === 1 && infos[0] && infos[0].video && !infos[0].video.still ? path.basename(files[0]) : null;
  if (moving) {
    const ends = options.length !== undefined ? `as long as --length asks, ${r2(length)} s` : cueSet.length ? `as long as ${path.basename(cueSet.file)} says, ${r2(cueSet.length)} s` : "ending half a second after its last line";
    const mixed = options.music ? "mix.wav has the voice over the music alone, with no mix.mp4" : "no mix was made";
    splitNotes.push(`${moving} has moving pictures, and no video was given, so voice.wav is on the timeline of the cues alone, ${ends}, and ${mixed}. Give that video as --video too${options.length !== undefined ? ", and leave out --length," : ""} to have the voice laid under it, as long as it, with its own sound left out of the mix.`);
  }
  let roomAfter = null;
  // Whether a hum was found over line files together (see humAcross).
  let humTogether = false;
  // The note on words within about 4 dB of a steady sound that stays under
  // the take, where the lines' edges were read over it (see below).
  let edgesNear = null;
  // Whether a note already says the split by pauses may be off, and
  // whether its pauses leave room for doubt (see doubtful).
  let splitShown = false;
  let doubt = true;
  // Whether a split went by the pauses as recorded, the cleaned take
  // reading the louder part of a room that changes level as speech (see
  // lostPause).
  let stepped = false;
  // The room at each frame of the cleaned take, where it changes level part
  // way (see scan's roomSteps).
  let cleanedRooms = null;
  // Whether the split goes by a reading that leaves the louder part of a
  // room that changes level as the take has it: as recorded, or cleaned with
  // no noise reduction to take it down.
  let splitNear = false;
  if (files.length === 1) {
    take = await cleanTake(files[0], { clean, skip, log, info: infos[0], whole: lines.length === 1, beside: !p.fromVideo });
    // A take known to come from a voiceoverfit fit, its voice.wav or mix of
    // the voice alone (see voice-check's fromFit): its digital silence
    // between the lines is that fit's, which this reading can take for the
    // room (see laidByFit).
    take.fromFit = fromFit(files[0], infos[0]);
    take.laidLines = take.fromFit ? laidLinesOf(files[0], infos[0]) : null;
    // A take no hum search listened in: said, as of line files (see clean's
    // humUnlooked).
    if (clean && humUnheard(take.a, skip)) splitNotes.push(humUnlooked(take.a));
    // The room after cleaning, measured before the lines are cut from the
    // take and faded at their edges in place.
    if (clean) roomAfter = take.roomFloor;
    // The video's own sound in another file, taken out of it or cleaned
    // from it, its pauses cut or not, is the same narration: its stretches
    // of speech are found in the video's sound one after another. Left in
    // the mix it would be heard twice, out of step with the lines placed
    // again. It is left out whole when nearly all that is heard in the
    // video's sound is found in the voice.
    // When most of it is, the sound holds more (an intro, music under part
    // of it): it stays, and is left out only from where the voice is first
    // found in it to where it is last found, with a warning that says so. A
    // sound that holds more still stays whole, with a warning, as it does
    // when only part of the voice comes from it. Music or a steady sound
    // under all of the narration lies under every stretch the voice is
    // found in, so it does not count against the voice: it is told by what
    // the video's sound holds where the voice pauses (see bedUnder), goes
    // where the narration goes, so the voice is not heard twice, and is
    // named with its level in a warning. The video's sound is read only as
    // far as the picture goes, and the ten seconds a stretch may be looked
    // for past it.
    if (!fromVideo && videoInfo && videoInfo.audio && !options.videoSound && !options.music) {
      const { envelope, match, bedUnder } = require("./same");
      // Each of more than two channels read through the downmix every
      // reading of it takes, as the mix reads the video's (see below), the
      // video's peaks read as far as its sound is here.
      const own = await envelope(files[0], { timeline: clockOf(infos[0]), seconds: infos[0].duration, filter: await downmixOf(files[0], infos[0]) });
      const heldTo = async (info) => match(own, await envelope(videoFile, { timeline: clockOf(info), until: picture + 10, filter: await downmixOf(videoFile, info, picture + 10), only: info.audio.only }), { within: picture });
      let m = await heldTo(videoInfo);
      const name = path.basename(videoFile);
      const among = videoInfo.audio.several ? await amongTracks(videoInfo, m, heldTo, { name, duck: options.duck, until: picture + 10 }) : null;
      if (among) {
        warnings.push(...among.warnings);
        if (among.gone) {
          voiceTracks = among.gone.map((place) => place + 1);
          videoInfo.audio = hearOnly(videoFile, videoInfo, among.rest);
          // The warning names them, where the note would say that all are in the mix.
          videoInfo.tracks = null;
        }
        m = { share: 0, covers: 0, from: null };
      }
      const pct = (x) => Math.max(1, Math.round(x * 100));
      // A take voiceoverfit clean made (its clean.json next to it, or the
      // mark it wrote on it), unless that clean took no room down and
      // notched no hum out: a steady sound under the voice is what it took out.
      const made = madeBy(files[0], infos[0]);
      const cleaned = Boolean(made && made.by === "clean" && (made.denoised !== false || made.notched !== false));
      const found = m.covers >= 0.7 && m.from !== null ? bedUnder(m.bed, { cleaned }) : null;
      if (found) soundUnder = { level: r1(found.level), under: Math.round(found.under), steady: found.steady };
      const beneath = soundUnder ? `${soundUnder.steady ? "a steady sound" : "music or another sound"} under all of the voice` : "";
      if (m.covers >= 0.95) {
        fromVideo = true;
        fromVideoBy = "sound";
        if (soundUnder) warnings.push(`The voice comes from ${name}'s own sound, which has ${beneath}: where the voice pauses that sound is at about ${Math.round(soundUnder.level)} dBFS, ${soundUnder.under} dB under the voice, ${found.silent ? "while the voice is silent in its own pauses" : `while the voice's own pauses are ${Math.round(found.take)} dB under it`}. That sound is left out of the mix all the same, so the voice is not heard twice, and what is under the voice is lost with it. --video-sound duck keeps that sound, ducked ${options.duck} dB under each line, though the voice in it is then heard twice; --music puts a track under the voice instead.`);
      } else if (m.covers >= 0.7 && m.from !== null) {
        narration = { from: r2(m.from), to: r2(Math.min(picture, m.to)) };
        warnings.push(`The voice comes from ${name}'s own sound, which holds more than the voice: ${pct(1 - m.covers)} % of what is heard in it is not in the voice. That sound is left out of the mix from ${narration.from.toFixed(2)} s to ${narration.to.toFixed(2)} s, where the voice is found in it, so the voice is not heard twice${m.inside >= 0.02 ? `, and ${pct(m.inside)} % of what is heard in it, which is not in the voice but falls in that stretch, goes with it${soundUnder ? `, as does ${beneath} there, ${soundUnder.under} dB under the voice where it pauses` : ""}` : soundUnder ? `, and ${beneath} there, ${soundUnder.under} dB under the voice where it pauses, goes with it` : ""}; before and after that it stays, ducked ${options.duck} dB under each line. --video-sound duck keeps all of that sound, and --video-sound drop none of it.`);
      } else if (m.share >= 0.25 || m.covers >= 0.25) {
        const part = m.share >= 0.95 ? "The voice comes" : `${Math.max(1, Math.round(m.share * 100))} % of the voice's speech comes`;
        warnings.push(`${part} from ${path.basename(videoFile)}'s own sound, which holds more than the voice: ${Math.round((1 - m.covers) * 100)} % of what is heard in it is not in the voice. That sound stays in the mix, ducked ${options.duck} dB under each line, so what the two share is heard twice; --video-sound drop leaves it out.`);
      }
    }
    let parts = null;
    // A room within NEAR_VOICE dB of the voice as the take was read: a noise
    // reduction that took it down took a reader's soft words near it down
    // with it, so a pause is read on the cleaned take as over that room
    // (see speech's `wasNear`), and the cleaned line, though it can read as
    // on a quiet room, keeps its word times as over a loud one.
    const wasNear = nearRoom(take.a);
    // Whether a noise reduction ran on the take: the room it leaves swings
    // briefly, where one --skip denoise kept swings as recorded (see
    // speech's SWING).
    const reduced = Boolean(take.st && take.st.denoise);
    // Music or another sound under the voice is no steady sound: a reading
    // of it is taken as it comes (see the lines below).
    const music = Boolean(take.a.bed || take.a.underWords);
    // A room that changes level part way, as the take as recorded shows it
    // (see roomMayChange): the cleaned take's pauses are read against the
    // room there too (see scan's roomSteps).
    const steps = !music && roomMayChange(take.a);
    // Such a sound that stays under the words once cleaned, within
    // NEAR_VOICE dB of the voice, as --skip denoise or --no-clean keep it,
    // or a noise reduction left out (see cleanRun). Words within about 4 dB
    // of it cannot be told from it: a line can lose them at its edges, and a
    // split by pauses go by the wrong pauses, where no word times say where
    // they are.
    const cleanedRead = speech(take.levels, { absent: take.a.absent, silent: take.a.silence });
    const near = wasNear && !music && cleanedRead.voice - cleanedRead.room < NEAR_VOICE;
    // Where the room the noise reduction left swings, as ffmpeg 4.4's runs
    // over their own output leave it, a reading held to the room around
    // each frame sets those swings apart from the words and rises over them
    // (see speech), so each line of a split, bounded by the pauses it was
    // cut at, has its edges where the cleaned take reads them, where soft
    // words the runs left standing over what they took the room down to
    // stand out: read as recorded, soft20's lines on 4.4.2 ended a second
    // short of their sentences. Its pauses are the take's as recorded (see
    // pausesAsRecorded). The split goes by the cleaned take's pauses too.
    const swings = !music && swingsOf(take.a, take.levels, take.st);
    if (lines.length === 1) {
      // Where the take speaks as it was read (see analyse), which a reading
      // of the cleaned take has to cover half of to be its words, or stand
      // on a quiet room; with neither, the take holds no voice that stands
      // out from the sound under it, as over a loud steady sound with
      // --skip denoise, and all of its sound is the line (see below).
      const read = take.a.speech.spans;
      const said = read.length ? { from: read[0].from, to: read[read.length - 1].to } : soundOf(take.a);
      // Held to how the take reads as recorded, where the room the noise
      // reduction left does not hold (see asRecorded).
      const edges = outsideSound(take.a, Math.ceil(take.audio.length / 480));
      const m = take.a.faint ? null : [measure(take.audio, { held: !music, wasNear, absent: edges, cleaned: reduced, brief: take.a.brief, steps }), measure(take.audio, { room: speech(take.levels, { absent: edges, silent: take.a.silence }).room, held: !music, wasNear, absent: edges, cleaned: reduced, brief: take.a.brief })].map((x) => (music ? x : asRecorded(x, take.a, take.levels, take.st))).find((x) => (music ? fair(x, said.to - said.from) : usable(x, said.to - said.from)));
      // Over a steady sound that stays, its first word as the take reads as
      // recorded too (see the line files below).
      const first = near && m && take.a.spoken && take.a.spoken.spans.length ? take.a.spoken.spans[0].from : null;
      const one = m ? { from: first !== null && first > m.from + 0.05 && first < m.to ? first : m.from, to: m.to } : music ? said : soundOf(take.a);
      // Word times given with one line say where its words are as well:
      // over a loud room it keeps them all (see widen).
      const timed = p.wordsRead && p.wordsRead.words.length ? p.wordsRead.words : null;
      parts = [timed ? { from: Math.min(one.from, timed[0].start), to: Math.min(take.a.duration, Math.max(one.to, timed.reduce((t, w) => Math.max(t, w.end), 0))) } : one];
      splitBy = "one line";
      if (near && !timed && m) edgesNear = "Words within about 4 dB of the steady sound under this take cannot be told from it, so the line can lose them at its start or end. Listen at its edges in wave.png, and give the word times with --words to keep every word.";
    } else if (options.words) {
      const { words } = p.wordsRead;
      const matched = byWords(words, texts);
      if (!matched) throw new Error(`The words in ${path.basename(options.words)} do not follow the script closely enough to split the take by them`);
      parts = matched.ranges.map((r) => ({ from: words[r.first].start, to: words[r.last].end }));
      byWord = matched.ranges.map((r) => words.slice(r.first, r.last + 1));
      splitBy = "words";
      splitNotes.push(`Split by the word times in ${path.basename(options.words)} (${matched.matched} of ${matched.of} script words found).`);
      // An SRT or VTT times its captions, not its words: a line that starts
      // or ends inside a caption does so at a time estimated by length.
      const inside = matched.ranges.map((r, i) => ({ n: i + 1, r })).filter(({ n, r }) => (n > 1 && words[r.first].estimated && !words[r.first].opens) || (n < matched.ranges.length && words[r.last].estimated && !words[r.last].closes)).map(({ n }) => n);
      if (inside.length) splitNotes.push(`${inside.length === 1 ? "Line" : "Lines"} ${list(inside.map(String))} ${inside.length === 1 ? "starts or ends" : "start or end"} inside a caption of ${path.basename(options.words)}, which times its captions and not its words, so ${inside.length === 1 ? "that edge is" : "those edges are"} estimated from the words' lengths: listen there in wave.png, or give a JSON words file with a time for each word.`);
    } else {
      // With a script, over a loud steady sound the pauses are where that
      // sound holds, so a reader's soft words at a sentence's end neither
      // lengthen the pause after it nor pass for one between lines: the
      // shares of the script's letters carry the choice. Without one the
      // split has the pauses' lengths alone to go by, and the plain reading,
      // which counts a sentence's last sound fading into its pause, keeps the
      // pauses between sentences ahead of those inside them; but over a
      // steady sound that stays within SPLIT_HELD dB of the voice, its
      // threshold swallows a reader's words as pause, and the pauses are
      // where that sound holds there too.
      const held = hasText || (near && take.a.speech.voice - take.a.noise < SPLIT_HELD);
      // A swing of the room the noise reduction left, which that reading of
      // the cleaned take takes for a word, is pause (see roomSwing).
      const drop = held && !music ? roomSwing(take.a, take.levels) : null;
      // Where the cleaned take misses a pause the take as recorded holds, as
      // over a room that steps up part way, the split goes by the pauses as
      // recorded (see lostPause).
      const heldRead = music ? null : speech(take.levels, { absent: take.a.absent, silent: take.a.silence, most: PAUSE_UNDER_VOICE, held: true, wasNear, cleaned: reduced, brief: take.a.brief, steps });
      cleanedRooms = heldRead && heldRead.rooms ? heldRead.rooms : null;
      stepped = !music && lostPause(heldRead, take.a, take.levels);
      splitNear = !music && (stepped || !reduced);
      const by = stepped ? { levels: take.a.map.levels, wasNear: false, drop: null, cleaned: false, brief: null } : { levels: take.levels, wasNear, drop, cleaned: reduced, brief: take.a.brief };
      const s = byPauses(by.levels, lines.length, hasText ? texts : null, { absent: take.a.absent, silent: take.a.silence, held, wasNear: by.wasNear, drop: by.drop, cleaned: by.cleaned, brief: by.brief, steps });
      if (!s) {
        const found = byPauses(by.levels, 1, null, { absent: take.a.absent, silent: take.a.silence, held, wasNear: by.wasNear, drop: by.drop, cleaned: by.cleaned, brief: by.brief, steps });
        const heard = found ? found.pauses.length : 0;
        // A room that changes level part way (see roomChanges): --skip
        // denoise reads the pauses as recorded, as the split already does
        // where the noise reduction lost one (see lostPause), and as
        // recorded a room 9 dB or more louder still reads as speech.
        if (!music && roomNearVoice(take.a)) throw new Error(`The take has ${heard} ${heard === 1 ? "pause" : "pauses"} for ${lines.length} lines, too few${heard >= lines.length - 1 ? " with speech between them" : ""} to split it: its room changes level part way, as when an air conditioner comes on, and the pauses of its louder part can read as speech. Give ${byTheWords(hasText)}, or one file per line`);
        throw new Error(`The take has ${heard} ${heard === 1 ? "pause" : "pauses"} for ${lines.length} lines, too few${heard >= lines.length - 1 ? " with speech between them" : ""} to split it. Give one file per line, a take with a clear pause between lines, or ${byTheWords(hasText)}`);
      }
      parts = s.parts;
      // A pause the take as recorded holds inside a line, which the reading
      // the split went by does not, counts as one left inside it (see
      // lostInside).
      const lost = by.levels === take.a.map.levels || !take.a.spoken ? [] : lostInside(s.parts, s.pauses, take.a.spoken.pauses);
      doubt = doubtful(s.cuts, [...s.pauses, ...lost]);
      splitBy = hasText ? "pauses and the script" : "pauses";
      if (near) edgesNear = `Words within about 4 dB of the steady sound under this take cannot be told from it, so a line can lose them at its start or end, and the split can go by the wrong pauses. Listen at the lines' edges in wave.png, and give ${hasText ? "the script's word times with --words" : "the script with --script, and its word times with --words,"} to keep every word.`;
      // A cut at a short pause while a longer one is left inside a line
      // that is one sentence: the split may be off there.
      const weakest = s.cuts.reduce((m, p) => Math.min(m, p.to - p.from), Infinity);
      const inside = s.pauses.filter((p) => !s.cuts.includes(p) && p.to - p.from > 0.3 && p.to - p.from > 2 * weakest);
      const suspect = inside.find((p) => {
        const k = s.parts.findIndex((part) => p.from >= part.from && p.to <= part.to);
        return k >= 0 && !(hasText && /[.!?;:,\u3001\u3002\uff0c\uff01\uff1f]\s*\S/u.test(texts[k].trim()));
      });
      if (weakest < 0.1) splitNotes.push(`A line starts at a gap of only ${r2(weakest)} s in the take, between two words rather than at a pause: listen to where the lines start in wave.png, or give ${byTheWords(hasText)}.`);
      else if (suspect) splitNotes.push(`One line ends at a pause of ${r2(weakest)} s while a pause of ${r2(suspect.to - suspect.from)} s (at ${r2(suspect.from)} s in the take) stays inside a line: listen to where the lines start in wave.png, and give ${byTheWords(hasText)} if one is off.`);
    }
    // The room of the cleaned take, for a line that shows none of its own.
    let cleanedRoom = null;
    const takeRoom = () => {
      if (cleanedRoom === null) cleanedRoom = speech(take.levels, { absent: take.a.absent, silent: take.a.silence }).room;
      return cleanedRoom;
    };
    // Each line's stretch of the take, margins included, never reaching
    // into the middle of the pause it shares with the next. With a script,
    // over a loud steady sound the split went by pauses where that sound
    // holds (see split's candidates), so a reader's soft words at a line's
    // end are in its stretch.
    // Music or another sound under the voice is no steady sound: its notes
    // would read as words, so its lines are read as they come, a reading
    // that covers half of a line's stretch standing for its words.
    parts.forEach((p, i) => {
      const prev = i > 0 ? (parts[i - 1].to + p.from) / 2 : 0;
      const next = i + 1 < parts.length ? (p.to + parts[i + 1].from) / 2 : take.a.duration;
      const from = Math.max(prev, p.from - HEAD);
      const to = Math.min(next, p.to + TAIL);
      const audio = take.audio.subarray(Math.round(from * RATE), Math.round(to * RATE));
      // Against its own quietest moments, else the take's: a line cut from a
      // loud steady sound may hold nothing that stands out from the rest of
      // itself, or a stray syllable or two (see usable). With no reading
      // either way it is kept whole, where its words are not being known,
      // unless it is a sliver, which holds no words. Over a loud room the
      // line keeps at least what the split gave it, its words by their word
      // times or the speech between the pauses it was cut at: a reader's
      // soft word at a line's start or end can sink into that sound and
      // read as a pause (see widen). On a quiet room its reading is where
      // its words are, even where word times put the first of them earlier,
      // and reaches as far into its word times as there is sound there (see
      // reachTimed), unless the noise reduction made that room quiet.
      const spoken = p.to - p.from;
      const ok = (x) => (music ? fair(x, spoken) : usable(x, spoken));
      const brief = take.a.brief ? take.a.brief.subarray(Math.min(take.a.brief.length, Math.round(from / STEP))) : null;
      // Over a room that changes level part way, against the room the
      // reading of all of the cleaned take found there (see roomSteps): a
      // line's own stretch tells too little of a room that ramps up.
      const rooms = steps && cleanedRooms ? cleanedRooms.subarray(Math.min(cleanedRooms.length, Math.round(from / STEP))) : null;
      const own = measure(audio, { held: !music, wasNear, cleaned: reduced, brief, rooms });
      const against = ok(own) ? null : measure(audio, { room: takeRoom(), held: !music, wasNear, cleaned: reduced, brief });
      const cleanRead = take.a.faint ? null : ok(own) ? own : ok(against) ? against : null;
      // Where the split went by the pauses as recorded, the cleaned take
      // reading the louder part of a room that changes level as speech, the
      // line's edges and pauses are where the take reads them as recorded
      // too (see heldAsRecorded). That, and the line's own reading against
      // the room of all of the cleaned take (`rooms`, above), move a line's
      // edges by a few hundredths of a second at most on the takes tried
      // (ac8's line 2 by 0.03 s on ffmpeg 4.4, r6-ramp's line 3 by 0.02 s):
      // with `rooms` left out, ac8's and ac12's lines start at their words
      // as with it, by default and with --skip denoise, though line 2 of
      // each started where the room rose, 1.4 s before its words, before
      // the room was read at two levels. No take tried needs either,
      // r6-ramp's ramping room among them.
      const read = stepped ? heldAsRecorded(cleanRead, take.a, from, to) : swings ? pausesAsRecorded(cleanRead, take.a, from, to) : cleanRead;
      // Its pauses as recorded, which a tightening cuts (see below).
      if (swings && read && read !== cleanRead) lines[i].recordedPauses = true;
      const timed = Boolean(options.words) && (splitBy === "words" || splitBy === "one line");
      const onQuiet = (x) => (timed ? reachTimed(x, audio, p.from - from, p.to - from) : x);
      const m = read ? (music ? read : quiet(read) && !(timed && wasNear) ? onQuiet(read) : widen(read, p.from - from, p.to - from)) : spoken >= 0.2 && to - from >= 0.2 ? whole(audio, takeRoom()) : null;
      if (!m) throw new Error(`Line ${i + 1} (${r2(p.from)} to ${r2(p.to)} s in the take) is too short to hold speech: the split left it none. ${options.words ? `The word times in ${path.basename(options.words)} put it where the take has no speech: check that they are this take's and that line's times, or give one file per line` : hasText ? "Give the word times with --words, or one file per line" : "Give the script with --script, the word times with --words along with it, or one file per line"}`);
      if (m.whole) {
        lines[i].whole = true;
        splitNotes.push(`Line ${i + 1} (${r2(p.from)} to ${r2(p.to)} s in the take) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of that stretch of the take was laid as the line.`);
      }
      // On ffmpeg 4.4, whose runs leave the room in bursts once cleaned, a
      // sound apart from the words is told as the take was recorded.
      lines[i].apart = standsApart(m, audio, swings ? spokenIn(take.a, from, to) : null);
      const t = trim(audio, m, { copy: false });
      lines[i].audio = t.audio;
      // The room the line was cut with, and the reading it was cut by, which
      // it is placed by (see place).
      lines[i].room = m.sp.room;
      lines[i].m = within(m, t.head);
      lines[i].source = { file: path.basename(files[0]), from: r3(from + Math.max(0, m.from - HEAD)), to: r3(from + Math.min(m.to + TAIL, audio.length / RATE)), at: from + Math.max(0, m.from - HEAD) };
      lines[i].laid = m.to - m.from;
    });
    splitAt = parts.slice(1).map((p, i) => (parts[i].to + p.from) / 2);
    // A loud room that --no-clean left as it was, said as clean says one.
    if (!clean && wasNear && !music) splitNotes.unshift(`The room is loud, ${Math.floor(take.a.speech.voice - take.a.noise)} dB under the voice, and stays under the words: --no-clean left the take as it was.`);
    // Whether the pauses the take was split by may be the wrong ones, told
    // by the lines as measured, which a line cut at the wrong place shows.
    if (splitBy === "pauses" || splitBy === "pauses and the script") {
      const offNote = splitOff(
        lines.map((l) => l.laid),
        take.a.duration,
        { texts: hasText ? texts : null, near: nearRoom(take.a), bed: Boolean(take.a.bed), doubt },
      );
      // With no script, one line over an even share of the take beside one
      // under half of one says so too (see splitShort).
      const shortNote = !offNote && splitBy === "pauses" ? splitShort(lines.map((l) => l.laid), take.a.duration, { near: nearRoom(take.a), bed: Boolean(take.a.bed), doubt }) : null;
      if (offNote || shortNote) splitNotes.push(offNote || shortNote);
      // Over a room that changes level part way, where a note says the split
      // may be off, that may be why: within 12 dB of the voice its louder
      // part's pauses read as speech, and the words are the way out, as a
      // split refused for it says (see roomChanges). With no script, such a
      // take was split at a gap of 0.08 s between two words, its notes
      // naming the script alone, and with the script refused for the room.
      const odd = offNote || shortNote || splitNotes.some((n) => /^(A line starts at a gap of only|One line ends at a pause of)/.test(n));
      // So too where the reading it went by leaves that louder part near the
      // voice, as with --skip denoise, however the lines came out: by the
      // script, a line over a room 12 dB louder from the second pause on ran
      // from the rise to the take's end, 2 s before its words, with no word
      // of it.
      const changed = (Boolean(odd) || splitNear) && !take.a.bed && roomNearVoice(take.a);
      if (changed) splitNotes.push(`The take's room changes level part way, as when an air conditioner comes on, and where it is loud near the voice its pauses can read as speech, so the split and a line's start or end can go by the wrong ones: give ${byTheWords(hasText)} to split it by the words.`);
      // The note on words near a steady sound that stays says the split can
      // go by the wrong pauses too: on ffmpeg 4.4, which leaves long 4min's
      // drone as it was, its split by the script was up to 15 s off its
      // words, every line within its share of the letters.
      splitShown = Boolean(offNote || shortNote || edgesNear || changed);
    }
  } else {
    // One file per line, each cleaned and brought to the same loudness, so
    // takes made apart sound as one. Every file is read before any is
    // cleaned, so a hum in files too short to look for one in alone is
    // looked for in them together (see humAcross), and notched out of them.
    const reads = [];
    for (let i = 0; i < files.length; i++) {
      log(`Reading line ${i + 1}: ${path.basename(files[i])}`);
      reads.push(await readTake(files[i], { log: () => {}, info: infos[i], whole: true }));
    }
    // Each file as the notes and steps name it (see fileLabels).
    reads.forEach((a, i) => (a.name = labels[i]));
    const across = await humAcross(reads);
    if (across && across.hum) for (const a of across.short) await humGiven(a, across.hum);
    humTogether = Boolean(across && across.hum && across.together);
    // None looked for at all: said, naming the files. Why only where it
    // holds of each file as check reads it: no pause of STRETCH seconds or
    // more between its words, and under 4 s of speech in them all; else no
    // more than that none was looked for, as check's hum row has it (v9
    // round: it said no pause in a file was long enough beside one of
    // 0.45 s).
    // Every file no search heard is named, a file whose silence the reading
    // takes for a model's among them, which humAcross leaves out of its own
    // search: that guess stands for no measurement (D24 of the v10
    // decisions), where the note named one of two gated line files over a
    // 50 Hz hum and VOICE.md said nothing of the other's.
    const unheard = reads.filter((a) => !a.hum.found && !a.hum.seconds && !(across && across.looked && across.short.includes(a)));
    if (unheard.length && clean && !skip.includes("hum")) {
      const of = unheard.map((a) => a.name);
      // Its share of speech is of the sound it holds, the near silence at
      // its ends left out, as check's voice row counts it (v9 round: it
      // was taken of all of the file's length).
      const sound = (a) => Math.max(0, a.duration - (a.absent ? a.absent.reduce((t, v) => t + (v ? 1 : 0), 0) : 0) * STEP);
      const spoken = unheard.reduce((t, a) => t + (a.spoken ? Math.max(a.spoken.spans.reduce((u, x) => u + x.to - x.from, 0), a.spoken.share * sound(a)) : 0), 0);
      const why = !unheard.some((a) => a.spoken && pausedFor(a.spoken.pauses)) && spoken < 4;
      // A hum found in the others, over them together, given to them from
      // another, or by a file's own search, is not notched out of these,
      // which no search heard and none was given to: said so wherever one
      // was found in another line file, where the note said only that none
      // was looked for and the summary that the hum was notched out (D28 of
      // the v11 decisions), and where a long line file's own search found
      // the hum and the only file left out was one whose silence the
      // reading takes for a model's (v11 round, item 1 of its first
      // rechecks: the clause came only where a search over line files too
      // short to look in alone gave one). Two hums, on 50 and on 60 Hz, are
      // said as two.
      const heard = reads.filter((a) => a.hum.found);
      const hums = new Set(heard.map((a) => a.hum.base)).size;
      const others = heard.length === 1 ? "the other line file" : "the others";
      const kept = heard.length ? `, and the ${hums > 1 ? "hums" : "hum"} found in ${others} ${hums > 1 ? "were" : "was"} not notched out of ${of.length === 1 ? "it" : "them"}` : "";
      splitNotes.push(!why ? `${of.length === 1 ? `Line file ${of[0]}: no hum was looked for in it` : `Line files ${list(of)}: no hum was looked for in them`}${kept}.` : `${of.length === 1 ? `Line file ${of[0]}: no pause in it is long enough to look for a hum in, and it holds` : `Line files ${list(of)}: none has a pause long enough to look for a hum in, and together they hold`} under 4 s of speech, too little to tell a hum from the voice's own lines, so none was looked for${kept}.`);
    }
    // Files too short to look for a hum in alone, given the hum the first
    // line file whose own search found one heard, where the line files'
    // hums sit on both 50 and 60 Hz: each can hold the other mains' hum,
    // which stays in its line, as the README's Limits say. Said naming
    // them and that file, which the run knows, where no report said which
    // line that could be (v12 round, item 16 of the v11 second rechecks).
    const giver = across && across.hum && !across.together ? reads.find((a) => a.hum.found && !across.short.includes(a)) : null;
    if (giver && clean && !skip.includes("hum") && new Set(reads.filter((a) => a.hum.found).map((a) => a.hum.base)).size > 1) {
      const given = across.short.filter((a) => a.hum.found).map((a) => a.name);
      const one = given.length === 1;
      if (given.length) splitNotes.push(`${one ? `Line file ${given[0]}: no hum was looked for in it alone, as it is` : `Line files ${list(given)}: no hum was looked for in them alone, as they are`} too short, and ${one ? "it was" : "they were"} given the ${giver.hum.base} Hz hum found in line file ${giver.name}, while the line files hold hums on 50 and 60 Hz: a hum of ${one ? "its" : "their"} own can be the other one and stay in ${one ? "its line" : "their lines"}.`);
    }
    let at = 0;
    // The files whose lines run on to their last sound, over a steady sound
    // that stays under their words (see below).
    const bySound = [];
    // Those of them whose line starts well before its first word that
    // stands out clearly (see firstClear).
    const early = [];
    for (let i = 0; i < files.length; i++) {
      log(`Line ${i + 1}: ${path.basename(files[i])}`);
      const t = await cleanTake(files[i], { clean, skip, log: () => {}, info: infos[i], a: reads[i], lineFile: true });
      t.fromFit = fromFit(files[i], infos[i]);
      t.laidLines = t.fromFit ? laidLinesOf(files[i], infos[i]) : null;
      const music = Boolean(reads[i].bed || reads[i].underWords);
      const wasNear = nearRoom(t.a);
      const edges = outsideSound(t.a, Math.ceil(t.audio.length / 480));
      const cleaned = measure(t.audio, { held: !music, wasNear, absent: edges, cleaned: Boolean(t.st.denoise), brief: t.a.brief, steps: !music && roomMayChange(t.a) });
      // A file the take as read finds words in, whose cleaned reading finds
      // none past the near silence at its ends, its voice under 10 dB over
      // the sound under it, is laid whole (see below): with that near
      // silence for its room, a sentence over a drone 9 dB under the voice
      // was read as all speech, and without it as none.
      if (!cleaned && !reads[i].speech.spans.length && !reads[i].faint) throw new Error(`${path.basename(files[i])} holds no speech`);
      // Held to how the file reads as recorded, where the room the noise
      // reduction left does not hold (see asRecorded).
      const own = !cleaned || music ? cleaned : asRecorded(cleaned, t.a, t.levels, t.st);
      // Where the file speaks as it was read (see analyse), which the reading
      // of the cleaned file has to cover half of, or stand on a quiet room,
      // to be where its words are; else all of the file's sound is the line,
      // as a line of a take is laid whole (see usable), past the digital
      // silence and the near silence a recorder leaves at its ends (see
      // soundOf). A file with music under its voice is read as it comes.
      const read = reads[i].speech.spans;
      const sound = soundOf(t.a);
      const last = Math.min(sound.to, t.audio.length / RATE);
      let m = own && !reads[i].faint && (music || usable(own, read.length ? read[read.length - 1].to - read[0].from : 0)) ? own : whole(t.audio, own ? own.sp.room : speech(t.levels, { absent: edges, silent: t.a.silence }).room, { from: sound.from, to: last });
      // A steady sound within NEAR_VOICE dB of the voice that stays under the
      // file once cleaned, as --skip denoise, --no-clean or a noise reduction
      // left out keep it: words within about 4 dB of it cannot be told from
      // it, and a reading of the file's end can leave out the softer words a
      // reader lets a line fall to. The file was cut around its line, so the
      // line runs on after its last word that stands out to the file's last
      // sound (`soft`), its pauses as read inside it, and gives that stretch
      // up first where it is too long for its time (see place's endSooner). It
      // starts at its first word that stands out: the room recorded before
      // it would put the words that much after their cue.
      const stays = wasNear && !music && !m.whole && (() => {
        const sp = speech(t.levels, { absent: t.a.absent, silent: t.a.silence });
        return sp.voice - sp.room < NEAR_VOICE;
      })();
      if (stays) {
        // Its first word as the file reads as recorded too, where nothing
        // took that sound down: the compression can bring the words within
        // 12 dB of it, and a reading of the cleaned file then takes the sound
        // before the first word for words, as from where a drone 14 dB under
        // the voice starts, 0.4 s before them.
        const said = t.a.spoken && t.a.spoken.spans.length ? t.a.spoken.spans[0].from : null;
        if (said !== null && said > m.from + 0.05 && said < m.to) m = { ...m, from: said, pauses: m.pauses.filter((x) => x.from >= said) };
        if (last > m.to + 0.005) m = { ...m, to: last, soft: last - m.to, kept: true };
        bySound.push(labels[i]);
        // Crests of that sound, or softer words, that reach the first word
        // that stands out clearly one from the next carry the line's start
        // back with them: said, where it is over APART seconds before it.
        const clear = firstClear(t.levels, m.sp.voice, m.from);
        if (clear !== null && clear - m.from > APART) {
          early.push({ name: path.basename(files[i]), shared: labels[i] !== path.basename(files[i]), n: i + 1, by: r2(clear - m.from) });
          lines[i].early = r2(clear - m.from);
        }
      }
      // A loud room that --no-clean left as it was, said as for one take.
      const fileNotes = !clean && wasNear && !music ? [`The room is loud, ${Math.floor(t.a.speech.voice - t.a.noise)} dB under the voice, and stays under the words: --no-clean left it as it was.`] : [];
      if (m.whole) {
        lines[i].whole = true;
        splitNotes.push(`Line ${i + 1} (${path.basename(files[i])}) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of the file's sound was laid as the line.`);
      }
      lines[i].apart = besideEarly(standsApart(m, t.audio), lines[i].early);
      const trimmed = trim(t.audio, m);
      const level = await loudness(trimmed.audio, { channels: 1, dualMono: true });
      // A line under 0.4 s has no integrated loudness; its speech's power
      // stands in.
      let heard = level.integrated;
      if (!Number.isFinite(heard)) {
        let e = 0;
        for (let k = 0; k < trimmed.audio.length; k++) e += trimmed.audio[k] * trimmed.audio[k];
        heard = 10 * Math.log10(e / Math.max(1, trimmed.audio.length) + 1e-30) + 3;
      }
      let gain = 0;
      if (Number.isFinite(heard) && heard > -90) {
        gain = -23 - heard;
        const g = 10 ** (gain / 20);
        for (let k = 0; k < trimmed.audio.length; k++) trimmed.audio[k] *= g;
      }
      lines[i].audio = trimmed.audio;
      lines[i].room = m.sp.room + gain;
      // The reading it was cut by, at the loudness it was brought to, which
      // it is placed by (see place).
      lines[i].m = within({ ...m, sp: { ...m.sp, room: m.sp.room + gain, ...(Number.isFinite(m.sp.voice) ? { voice: m.sp.voice + gain } : {}) } }, trimmed.head);
      // Where the line ends in its file (`end`), for where its source ends
      // once some of the stretch after its last word that stands out has
      // gone (see place's endSooner).
      lines[i].source = { file: path.basename(files[i]), from: r3(Math.max(0, m.from - HEAD)), to: r3(Math.min(m.to + TAIL, t.audio.length / RATE)), at, end: m.to, limit: t.audio.length / RATE };
      // How far the noise reduction took this file's room down, read as one
      // take's is (see clean's roomAfter), both at the loudness it was brought
      // to; the step that says so is made over all the files (see cleanSummary).
      // To the tenth cues.json keeps of the most of them (clean.roomDown),
      // which check of voice.wav rounds as the step does.
      let drop = null;
      if (clean && t.st.denoise && t.a.roomKnown && !t.a.bed && gain !== 0 && Number.isFinite(t.a.original.integrated)) {
        const after = t.roomFloor;
        if (after !== null) drop = r1(t.a.noise - t.a.original.integrated - 23 - (after + gain));
      }
      t.st.done = denoised(t.st, drop);
      // The file's loudness as given goes in the report; the cleaned one only
      // sets the gain that evens the lines out.
      // Whether the file is known to come from a voiceoverfit fit (see
      // fromFit above), for the silence that fit laid (see laidBy), where it
      // was left out here and a fit of fits' tracks kept no word of it.
      lines[i].take = { a: t.a, st: t.st, loudness: t.a.original ? t.a.original.integrated : null, drop, notes: fileNotes, fromFit: t.fromFit, laidLines: t.laidLines };
      at += trimmed.audio.length / RATE + 0.25;
    }
    // Said once, naming the files: over a steady sound that stays under
    // their words their lines run on to their last sound.
    if (bySound.length) {
      const one = bySound.length === 1;
      // A line that starts well before that word, where crests of the sound
      // or softer words reach it one from the next, is said so: as one
      // stretch, all of them were the line's start.
      // A file whose name another line file shares is said by its line
      // (see fileLabels).
      const others = early.slice(1).map((e) => `${e.shared ? `line ${e.n}` : e.name}'s ${e.by} s`);
      const before = early.length ? ` ${one ? "It" : early[0].shared ? `Line ${early[0].n}` : `${early[0].name}'s line`} starts ${early[0].by} s before that word all the same${others.length ? `, and ${list(others)}` : ""}: crests of that sound, or softer words, reach it one from the next there, so listen at ${early.length === 1 ? "its start" : "their starts"} in wave.png.` : "";
      edgesNear = one
        ? `Line file ${bySound[0]}: words within about 4 dB of the steady sound under its voice cannot be told from it. Its line starts at its first word that stands out from that sound, so a softer word before it can be lost, and runs on after the last such word to the file's last sound, which keeps softer words at its end; it gives that stretch up first where it is too long for its time, and its captions end at that last word.${before} A file with more than its words in it can be trimmed to them.`
        : `Line files ${list(bySound)}: words within about 4 dB of the steady sound under their voices cannot be told from it. Each line starts at its file's first word that stands out from that sound, so a softer word before it can be lost, and runs on after the last such word to its file's last sound, which keeps softer words at its end; a line gives that stretch up first where it is too long for its time, and its captions end at that last word.${before} A file with more than its words in it can be trimmed to them.`;
    }
  }
  // A line that starts with a stretch of sound APART seconds or more before
  // the rest of its words, or ends with one that far after them, is said so:
  // a breath, a click or a keystroke that holds 40 ms over the sound around
  // it reads as a word there, as a word on its own does.
  const apartLines = lines.filter((l) => l.apart);
  if (apartLines.length) {
    const parts = apartLines.map((l) => `line ${l.n} ${[...(l.apart.first ? [`starts with a sound ${r2(l.apart.first)} s before the rest of its words`] : []), ...(l.apart.last ? [`ends with ${l.apart.first ? "one" : "a sound"} ${r2(l.apart.last)} s after ${l.apart.first ? "them" : "the rest of its words"}`] : [])].join(" and ")}`);
    const said = list(parts);
    splitNotes.push(`${said[0].toUpperCase()}${said.slice(1)}: a breath, a click or a keystroke reads as a word where it holds 40 ms over the sound around it, as a word on its own does, so listen there in wave.png${splitBy === "files" ? ", and trim the file to its words where that sound is none" : ""}.`);
  }
  // Each take as cleaned, and the name of its file.
  const takes = take ? [take] : lines.map((l) => l.take);
  const takeNames = take ? files.map((f) => path.basename(f)) : labels;
  // A room read at a take's edges, or with its level taken from a stretch
  // there (see clean's edgeRead): said as clean says it, on every fit that
  // read it there, with --no-clean too, its way out a fit again; line files
  // read so are named in one note (see edgeFilesNote), the way out off
  // those files.
  for (const t of takes) {
    const edge = t.a.roomKnown && !t.a.bed ? edgeRead(t.a, t.st, { clean }) : null;
    if (!edge) continue;
    t.edge = edge;
    if (take) t.notes = [...(t.notes || []), edgeNote({ again: "fit" })];
  }
  const under = bedWarning(takes, takeNames);
  if (under) warnings.push(under);

  // What the report and the picture need of the take, before its sound is
  // let go: a long take is held once, in its lines.
  const takePeaks = take ? take.a.scan.peak : concatPeaks(lines);
  const takeSeconds = take ? take.a.duration : lines.reduce((s, l) => s + l.audio.length / RATE + 0.25, 0);
  if (take) take.audio = take.raw = take.levels = null;

  const out = stage(folderPlan);
  try {
    log(`Placing ${lines.length} ${lines.length === 1 ? "line" : "lines"} on ${cueSet.kind === "steps" ? "the steps" : cueSet.kind === "timeline" ? "the film's clips" : "the cues"}`);
    const placed = await place(lines, { lead: options.lead, gap: options.gap, maxSpeed: options.maxSpeed, end: length || null, tighten: !skip.includes("pauses") });
    // The lines as cut from the take go now: a line that had to be fitted
    // holds its own sound, so when every line was, the take goes too.
    for (const l of lines) l.audio = null;
    const lastEnd = placed.reduce((m, l) => Math.max(m, l.end), 0);
    // A room that swings past 6 dB under the lines, as read where it was set
    // apart from the words (see speech): words within that of it cannot be
    // told from it, at a line's start or end.
    const swing = lines.reduce((m, l) => Math.max(m, l.m && l.m.sp && l.m.sp.held && Number.isFinite(l.m.sp.rise) ? l.m.sp.rise : 0), 0);
    if (swing > 6) splitNotes.push(`The room left under the lines swings up to ${Math.round(swing)} dB over its quietest moments, as a room that varies does, or as ffmpeg 4.4's runs of the noise reduction leave one, so words said within that of it cannot be told from it and can be left out at a line's start or end: listen at the lines' edges in wave.png.`);
    // A line tightened by its pauses as the take was recorded, where ffmpeg
    // 4.4's runs leave the room swinging: a sentence's soft end inside it
    // reads as part of the pause after it there, and can go with it.
    const asRecordedCut = placed.filter((l) => l.recordedPauses && l.tightened > 0.005);
    if (asRecordedCut.length) splitNotes.push(`${asRecordedCut.length === 1 ? `Line ${asRecordedCut[0].n} was` : `Lines ${list(asRecordedCut.map((l) => String(l.n)))} were`} tightened by ${asRecordedCut.length === 1 ? "its" : "their"} pauses as the take was recorded, since ffmpeg 4.4's runs of the noise reduction leave the room swinging: a sentence's soft end inside a line reads as part of the pause after it there, and can go with that pause. Listen at the sentences' ends in wave.png.`);
    const seconds = length || Math.ceil((lastEnd + 0.5) * 10) / 10;
    if (seconds > MAX_SECONDS) throw new ArgumentError(`The lines run to ${span(seconds)}; voiceoverfit places voice on up to ${BOUND} of video`);
    // Lines that end past the end of the video the voice comes from, given
    // as the voice alone: laid on the cues, they would run past it under
    // that video, which the fit read the length of.
    if (moving) {
      const own = infos[0].video.end || infos[0].duration;
      const over = placed.filter((l) => l.fit !== "lost" && l.end > own + 0.005);
      if (over.length) warnings.push(`${over.length === 1 ? `Line ${over[0].n} ends ${r2(over[0].end - own)} s` : `Lines ${list(over.map((l) => String(l.n)))} end up to ${r2(Math.max(...over.map((l) => l.end)) - own)} s`} past the end of ${moving}, the video the voice comes from; give it as --video to fit the lines to it.`);
    }
    // Without a video or a length, the timeline ends where the lines do:
    // only now is the drop's place known to be inside it, or not.
    if (hit !== undefined && hit > seconds - 0.5) throw new ArgumentError(`--hit lands at ${r2(hit)} s and has to leave at least half a second before the end of the timeline, which is at ${r2(seconds)} s, just after the last line. Give an earlier --hit, or --length.`);
    let voice = lay(placed, seconds);
    const want = voice.length;
    // A line's decay may run a moment past the end: it fades out there. The
    // speech itself running past it is a cut worth a warning.
    if (reach(placed) > seconds + 1 / RATE) {
      const fade = Math.min(want, Math.round(0.05 * RATE));
      for (let i = 0; i < fade; i++) voice[want - 1 - i] *= i / fade;
    }
    // The lines are on the timeline now; their own sound is let go.
    for (const l of [...placed, ...lines]) l.audio = null;
    // A line that starts at the end of the timeline or after it is not
    // heard: voice.wav, the mix and the captions end before it. The last one
    // heard may be cut at the end.
    // Where a note says the split by pauses may be off, a line that runs
    // over, the lines it pushes and those it leaves past the end may hold
    // another line's words: the script, or with it the word times, comes
    // before shortening them.
    const mayHold = (who, them = false) => `The split may have given ${who} words of ${them ? "other lines" : "another line"}, as a note says: give ${hasText ? "the word times with --words" : "the script with --script"} before shortening ${them ? "them" : "it"}.`;
    // A line that runs over is told so only where it holds more than its
    // share, of the script's letters with a script, else of the speech the
    // lines hold: one that runs over for a cue that leaves it little time,
    // holding no more than that, is told to be shortened.
    const weights = hasText ? texts.map(require("./split").weight) : null;
    const laidAll = lines.reduce((t, x) => t + (Number.isFinite(x.laid) ? x.laid : 0), 0);
    const weightAll = weights ? weights.reduce((t, w) => t + w, 0) : 0;
    const holdsMore = (x) => Number.isFinite(x.laid) && laidAll > 0 && x.laid > (weights ? (laidAll * weights[x.n - 1]) / weightAll : laidAll / lines.length);
    const blames = (x) => splitShown && holdsMore(x);
    const lost = placed.filter((l) => l.start >= seconds - 0.0005);
    const heard = placed.filter((l) => !lost.includes(l));
    const lastHeard = heard.length ? heard[heard.length - 1] : null;
    const timeline = videoInfo ? "video" : "timeline";
    if (lost.length) {
      const which = lost.length === 1 ? `Line ${lost[0].n} starts` : `Lines ${lost[0].n} ${lost.length === 2 ? "and" : "to"} ${lost[lost.length - 1].n} start`;
      const heardIn = ["voice.wav", ...(videoInfo || options.music ? ["the mix"] : []), ...(lost.some((l) => l.text) ? ["the captions"] : [])];
      const cut = lastHeard && lastHeard.end > seconds + 0.005 ? ` Line ${lastHeard.n}, the last one heard, is cut there, ${r2(lastHeard.end - seconds)} s before its words end.` : "";
      // The lines before them hold another line's words only where one of
      // them holds more than its share (see blames).
      warnings.push(`${which} after the end of the ${timeline}, at ${r2(seconds)} s, and ${lost.length === 1 ? "is" : "are"} not heard: ${list(heardIn)} ${heardIn.length === 1 ? "ends" : "end"} before ${lost.length === 1 ? "it" : "them"}.${cut} ${heard.some(blames) ? `${mayHold(`the lines before ${lost.length === 1 ? "it" : "them"}`, true).replace(/\.$/, "")}, or hold the last scenes longer.` : `Hold the last scenes longer, or shorten the lines before ${lost.length === 1 ? "it" : "them"}.`}`);
    } else if (lastEnd > seconds + 0.005) warnings.push(`The last line's words run ${r2(lastEnd - seconds)} s past the end of the ${timeline} and were cut there. ${lastHeard && blames(lastHeard) ? `${mayHold("it").replace(/\.$/, "")}, or hold the last scene longer.` : "Hold the last scene longer, or shorten the line."}`);
    log(`Loudness to ${options.lufs} LUFS`);
    // A long timeline is leveled into the work folder, so the voice is not
    // held twice; the mix likewise.
    const onDisk = seconds > 120;
    const level = await normalize(new Raw({ data: voice }), { lufs: options.lufs, peak: -1, file: onDisk ? out.tempFile("voice.f32") : null });
    // The voice as laid goes before the leveled one is read back, and the
    // leveled one's file once it is.
    voice = null;
    const voiceOut = await level.raw.all();
    if (level.raw.file) fs.rmSync(level.raw.file, { force: true });
    // The mark that tells check, wherever the file is copied, that its gaps
    // are where the lines were placed, where each line has its words, which
    // steps --skip left out of the cleaning, whether the take had music or
    // another sound under the voice, and whether the fit cleaned at all
    // (see markTail). It names no file of the user's, as kit-lessons 3.16
    // asks of every tag a kit writes: voice.wav, mix.wav and mix.mp4 go out
    // to people, and a copy keeps the tag. The video is "its video", which
    // cues.json beside the file names, where the mark named it, and a copy
    // of this fit's mix.mp4 refused as a video names no video (v12 second
    // round, items 2, 7, 12 and 19 of the v12 first rechecks).
    const on = `on the timeline of ${videoInfo ? "its video" : "its cues"}${markTail({ lines: placed.filter((l) => !lost.includes(l)).map((l) => ({ from: l.start, to: Math.min(seconds, l.end) })), skipped: clean ? [...new Set(takes.flatMap((t) => t.st.skipped))] : [], bed: Boolean(take && take.a.bed), cleaned: clean })}`;
    await writeWav(voiceOut, out.file("voice.wav"), { channels: 1, stereo: true, comment: `voiceoverfit fit: the voice alone, ${on}` });
    // What it wrote, its size and a hash of all of it (`outputSum`, see
    // cues' wholeSumOf): a later fit on this fit's mix.mp4 takes this
    // voice.wav, or a copy of it known by its mark, as this fit's own voice
    // only while it holds the same (see voice-check's sameFitVoice), where
    // another recording saved over it was fitted with the mix's sound left
    // out and the reports saying the mix held this voice. Read without
    // holding the main thread, so a stop is heard meanwhile (see cues'
    // writtenSumOf).
    const outputSum = await writtenSumOf(out.file("voice.wav"));

    // Captions from the script. A take split by its words times each
    // line's phrases by them, where they land on the timeline.
    let caps = null;
    if (byWord) placed.forEach((l, i) => (l.heard = byWord[i].map((w) => ({ text: w.text, start: landed(l, w.start - l.source.at), end: landed(l, w.end - l.source.at) }))));
    if (placed.some((l) => l.text)) {
      caps = build(placed, { end: seconds });
      fs.writeFileSync(out.file("captions.srt"), srt(caps.captions));
      fs.writeFileSync(out.file("captions.vtt"), vtt(caps.captions));
      const frame = (t) => Math.round(r3(t) * fps);
      // A last line cut at the end of the timeline: its phrase ends there,
      // and the words estimated past it are left out, as they are not heard.
      const end = r3(seconds);
      const phraseOf = (p) => {
        const words = wordTimes(p.text, p.start, p.end)
          .filter((w) => w.start < end)
          .map((w) => ({ ...w, end: Math.min(w.end, end) }));
        const until = Math.min(p.end, end);
        return { line: p.line, text: p.text, start: r3(p.start), end: r3(until), startFrame: frame(p.start), endFrame: frame(until), words, ...(p.end > end + 0.0005 ? { cut: r3(p.end - end) } : {}) };
      };
      const phrases = {
        voiceoverfit: version,
        file: "voice.wav",
        fps,
        length: end,
        words: "estimated from each word's length inside its phrase",
        phrases: caps.phrases.map(phraseOf),
      };
      fs.writeFileSync(out.file("phrases.json"), `${toJson(phrases, 2)}\n`);
    }

    // The mix: the voice over the video's own sound and the music.
    const spans = placed.map((l) => ({ from: l.start, to: Math.min(seconds, l.end) }));
    let mix = null;
    let music = null;
    let videoSoundUsed = null;
    if (videoInfo || options.music) {
      // The bed: the voice alone, or musicfit's mix of it with the music,
      // built in the work folder for a long timeline.
      let bed;
      const bedFile = onDisk ? out.tempFile("bed.f32") : null;
      if (options.music) {
        const musicDir = out.file("music");
        const m = await runMusicfit(options.music, { voice: out.file("voice.wav"), length: seconds, lufs: options.lufs, fps, duck: options.duck, hit, dir: musicDir, look: out.look, log });
        music = { dir: "music", track: path.basename(options.music), musicfit: { version: m.version, from: m.from }, cues: m.cues };
        bed = await bedOf({ from: path.join(musicDir, "mix.wav"), frames: want, file: bedFile });
      } else bed = await bedOf({ voice: voiceOut, frames: want, file: bedFile });
      const videoSoundHow = options.videoSound || (options.music || fromVideo ? "drop" : "duck");
      let cut = 0;
      if (videoInfo && videoInfo.audio && videoSoundHow !== "drop") {
        // A sound of more than two channels is mixed down to two as check
        // reads it, by its layout (see scan's downmixOf), where through
        // Matroska ffmpeg took a 3.0 for 2.1 and left its centre out; its
        // peaks are read only as far as the search for the voice reads it. One
        // of one channel that stays of several goes to both sides as it is, as
        // it did among them, where ffmpeg takes 3 dB from it.
        const stereo = voiceTracks && !videoInfo.audio.several && videoInfo.audio.channels === 1 ? onTwoSides(videoInfo.audio) : await downmixOf(videoFile, videoInfo, picture + 10);
        const ownLevel = await videoLoudness(videoFile, seconds, clockOf(videoInfo), stereo);
        // Never louder than the voice's target; a quiet one stays quiet.
        cut = Number.isFinite(ownLevel.integrated) ? Math.min(0, options.lufs - ownLevel.integrated) : 0;
        // Added in as it is read, ducked under the lines, never held whole.
        const added = await addVideoSound(bed, videoFile, { seconds, start: clockOf(videoInfo), gain: 10 ** (cut / 20), spans, depth: options.duck, mute: narration, stereo });
        // Samples that are not numbers in it stop the fit as check stops on
        // that video, with its count of them, before anything is moved into
        // the out folder: the meter read no further than the first, so the
        // loudness of that sound and of the mix came from the part before
        // it, and they went into mix.wav at full scale (v12 seventh round,
        // item 0 of the v12 sixth rechecks).
        // They are counted as far as the mix takes that sound, to the end
        // of the picture (v12 eighth round, items 1 and 5 of the v12 seventh
        // rechecks).
        if (added.bad.count) {
          const counted = await notNumbers(videoFile, videoInfo, seconds);
          throw notNumbersError(path.basename(videoFile), counted.count ? counted : added.bad, "--video-sound drop leaves that sound out of the mix.", seconds);
        }
        videoSoundUsed = { loudness: r1(ownLevel.integrated), turnedDown: r1(-cut), duck: options.duck, ...(voiceTracks ? { voiceTracks } : {}), ...(narration ? { leftOut: narration } : {}), ...(narration && soundUnder ? { beneath: soundUnder } : {}) };
      } else if (videoInfo && videoInfo.audio) {
        const why = options.videoSound ? "asked" : options.music ? "music" : "voice";
        // What lay under all of the voice in that sound, left out with it;
        // and an earlier fit's mix, whose picture alone was taken (`fitMix`,
        // the video that fit laid its lines on where it is known).
        videoSoundUsed = { left: true, why, ...(why === "voice" && soundUnder ? { beneath: soundUnder } : {}), ...(p.mixOf ? { fitMix: { video: p.mixOf.video } } : {}) };
      }
      // The voice is at the loudness asked for already. The video's own
      // sound under it can bring the mix a little over that, and the mix is
      // then brought down to it; a quiet one would leave the mix under it,
      // and the mix is not lifted, which would lift the voice past its
      // loudness into the limiter. musicfit's mix of the voice and the
      // music is at that loudness as it comes.
      const mixed = await normalize(bed, { lufs: options.lufs, peak: -1, file: onDisk ? out.tempFile("mix.f32") : null, ...(options.music ? {} : { most: 0 }) });
      // The bed's file goes once the mix is made from it.
      if (bed.file && mixed.raw !== bed && mixed.raw.file !== bed.file) fs.rmSync(bed.file, { force: true });
      bed = null;
      // The video's own sound as it is in mix.wav, the mix's gain included.
      if (videoSoundUsed && !videoSoundUsed.left) videoSoundUsed.turnedDown = r1(-(cut + mixed.gain));
      // Named by no file of the user's either (see the mark above).
      const beds = [...(options.music ? ["the music"] : []), ...(videoSoundUsed && !videoSoundUsed.left ? ["its video's own sound"] : [])];
      const mark = `voiceoverfit fit: ${beds.length ? `the voice over ${beds.join(" and ")}` : "the voice alone"}, ${on}`;
      await writeWav(mixed.raw.data || mixed.raw.file, out.file("mix.wav"), { channels: 2, comment: mark });
      // Under the loudness asked for, and under the voice's own, since the
      // video's own sound under the voice is quieter than the voice and the
      // mix was not lifted. A voice the peaks held short leaves the mix
      // short with it, which shortOf says apart.
      const voiceLevel = Number.isFinite(level.after.integrated) ? level.after.integrated : options.lufs;
      const quiet = Boolean(mixed.held) && Number.isFinite(mixed.after.integrated) && mixed.after.integrated < options.lufs - 0.5 && mixed.after.integrated < voiceLevel - 0.5 && Boolean(videoSoundUsed && !videoSoundUsed.left);
      mix = { file: "mix.wav", loudness: { integrated: r1(mixed.after.integrated), truePeak: r1(mixed.after.truePeak), ...(quiet ? { quietVideoSound: true } : {}) } };
      if (videoInfo) {
        // A last screen that only the file's length keeps up (see probe's
        // `stands`) stands to the end of mix.mp4 as well (see mux's `until`).
        const { stands } = videoInfo.video;
        log("Putting the mix under the picture");
        const put = await mux(videoFile, out.file("mix.wav"), out.file("mix.mp4"), { seconds, comment: mark, ceiling: -1, start: videoInfo.start, pictureAt: videoInfo.video.offset, until: stands === null && !videoInfo.video.open ? null : seconds, over: videoInfo.video.over, codec: videoInfo.video.codec, untimed: videoInfo.video.untimed, whole: () => wholeFrames(videoFile, videoInfo), times: () => frameClock(videoFile, videoInfo) });
        mix.video = { file: "mix.mp4", ...(stands === null ? {} : { stands: standsNote(path.basename(videoFile), stands, seconds, put.held) }), picture: put.picture, told: await copiedNote("mix.mp4", out.file("mix.mp4"), put, videoInfo, seconds), lowered: put.lowered, ...(Number.isFinite(put.truePeak) ? { truePeak: put.truePeak } : {}), ...(put.over ? { over: true } : {}) };
      }
    }

    const frame = (t) => Math.round(r3(t) * fps);
    // A take or a video with more than one sound track: which of them were
    // read, and which are in mix.mp4, or were held against the voice where the
    // mix leaves the video's own sound out as that voice.
    const isVideo = (f) => Boolean(videoInfo) && sameFile(f, videoFile);
    // Each line file by its label, its line beside its name where two share
    // it (see fileLabels), where the note named it by its name alone.
    const voiceNotes = files.flatMap((f, i) => tracksNotes(infos[i], "the voice was read from", isVideo(f) ? {} : { name: labels[i] }));
    const matched = Boolean(videoSoundUsed && videoSoundUsed.left && videoSoundUsed.why === "voice");
    const ownNotes = videoInfo && !p.fromVideo && (videoSoundUsed ? !videoSoundUsed.left || matched : !videoInfo.audio) ? tracksNotes(videoInfo, matched ? "the match with the voice read" : "mix.mp4 has") : [];
    const streamNotes = [...voiceNotes, ...ownNotes, ...(videoInfo && mix && mix.video ? [streamsLine(path.basename(videoFile), videoInfo, "mix.mp4")] : [])].filter(Boolean);
    const over = placed.filter((l) => l.fit === "over");
    const unitName = cueSet.kind === "steps" ? "step" : cueSet.kind === "timeline" ? "clip" : "cue";
    for (const l of over) {
      const nextDistinct = placed.find((m) => m.time >= l.time + 0.1);
      const before = nextDistinct ? `${unitName} ${nextDistinct.cue}` : "the end";
      const shared = placed.filter((m) => Math.abs(m.time - l.time) < 0.1 && m.n !== l.n).map((m) => m.n);
      const share = shared.length ? `, its share of the time before ${before} that it shares with ${shared.length === 1 ? "line" : "lines"} ${list(shared.map(String))}` : ` before ${before}`;
      const faster = l.speed > 1.0005 ? `, even ${Math.round((l.speed - 1) * 100)} % faster` : "";
      // A line the one before pushed past its cue: how late it starts, and
      // how far it runs over by itself, from its own cue, apart from that.
      const prev = placed[placed.indexOf(l) - 1];
      // The line that pushed the chain, which runs over on its own cue: a
      // line the one before pushed in turn does not hold another's words
      // for that (see blames). A line that shares its moment with the one
      // before plays after it there, which pushes it.
      // A line of the chain that runs over from its own cue as well would
      // push the lines after it once the lines before it were shortened:
      // each such line is named, the nearest first.
      const ownOver = (x) => (x.pushed > 0.005 ? x.end - x.start - (x.fromCue !== null ? x.fromCue : Math.max(0, x.room + (x.start - x.time))) : x.over);
      let first = prev;
      const overs = [];
      if (prev && Math.abs(prev.time - l.time) >= 0.1) {
        let k = placed.indexOf(l) - 1;
        for (; ; k--) {
          if (ownOver(placed[k]) > 0.005) overs.push(placed[k]);
          if (!(k > 0 && placed[k].pushed > 0.005 && Math.abs(placed[k - 1].time - placed[k].time) >= 0.1)) break;
        }
        first = overs.length ? overs[0] : placed[k];
      }
      const also = overs.slice(1).sort((x, y) => x.n - y.n);
      const ahead = first ? [first, ...also].sort((x, y) => x.n - y.n) : [];
      const named = ahead.length === 1 ? `line ${first.n}` : `lines ${list(ahead.map((x) => String(x.n)))}`;
      const after = !prev ? "" : `${first === prev ? `after line ${prev.n}, which runs over` : `after line ${first.n}, which runs over and pushes the lines after it`}${also.length ? `, as ${also.length === 1 ? `line ${also[0].n} does` : `lines ${list(also.map((x) => String(x.n)))} do`}` : ""}`;
      // One that shares its moment with the line before, pushed past where
      // its share of it starts: what it runs over in its share, apart from that.
      if (l.pushed > 0.005 && prev && l.share !== null && Math.abs(prev.time - l.time) < 0.1) {
        const own = l.over - l.pushed;
        warnings.push(`Line ${l.n} starts ${r2(l.pushed)} s late, after line ${prev.n}, which runs over, and runs ${r2(l.over)} s over. ${own > 0.005 ? `Started where its share begins, it would need ${r2(l.end - l.start)} s and have ${r2(l.share.length)} s${share}${faster}: ${r2(own)} s too little. ${blames(prev) || blames(l) ? mayHold(`lines ${prev.n} and ${l.n}`, true) : `Shorten lines ${prev.n} and ${l.n}, or give their ${unitName} more time.`}` : `Started where its share begins, it would fit. ${blames(prev) ? mayHold(`line ${prev.n}`) : `Shorten line ${prev.n}, or give its ${unitName} more time.`}`}`);
        continue;
      }
      // The first of the lines that share a moment, or any of them once the
      // line before ran past the moment, which the line before pushed: on
      // its cue it would have had its share of the whole moment.
      if (l.pushed > 0.005 && prev) {
        const room = l.fromCue !== null ? l.fromCue : Math.max(0, l.room + (l.start - l.time));
        const own = l.end - l.start - room;
        const all = list([...new Set([...ahead.map((x) => x.n), l.n, ...shared])].sort((a, b) => a - b).map(String));
        warnings.push(`Line ${l.n} starts ${r2(l.pushed)} s late, ${after}, and runs ${r2(l.over)} s over. ${own > 0.005 ? `Started on its ${unitName}, it would need ${r2(l.end - l.start)} s and have ${r2(room)} s${share}${faster}: ${r2(own)} s too little. ${ahead.some(blames) || blames(l) ? mayHold(`lines ${all}`, true) : `Shorten lines ${all}, or give their ${unitName}s more time.`}` : `Started on its ${unitName}, it would fit. ${ahead.some(blames) ? mayHold(named, ahead.length > 1) : `Shorten ${named}, or give ${ahead.length > 1 ? `their ${unitName}s` : `its ${unitName}`} more time.`}`}`);
        continue;
      }
      // A line file laid whole holds the sound before and after its words
      // as well: trimmed to them, or recorded where the voice stands out,
      // it may fit as it is.
      const trimFirst = l.whole && splitBy === "files" && l.source ? `${l.source.file} was laid whole, the sound before and after its words with them: trim it to its words, or record it where the voice stands out from the sound under it, before shortening the line, or give its ${unitName} more time.` : null;
      warnings.push(`Line ${l.n} needs ${r2(l.end - l.start)} s and has ${r2(Math.max(0, l.room))} s${share}${faster}: it runs ${r2(l.over)} s over. ${trimFirst || (blames(l) ? mayHold("it") : `Shorten the line, or give its ${unitName} more time.`)}`);
    }
    // The take before and voice.wav after, as clean reports them: the room
    // the fit read in its cleaned take, at the new loudness, digital silence
    // only where that is no sound at all, as check takes it (at most -100
    // dB), with no bound of the fit's own, which gave digital silence after
    // where it read up to -85 dBFS (D23 of the v10 decisions). Check of
    // voice.wav takes this reading from cues.json where the lines hold no
    // steady pause of their own (see voice-check's fitOf). The take's room
    // as recorded stays beside it (`before.roomRecorded`): the reports give
    // the take's room as digital silence only where that reading took its
    // pauses for no sound, where a quiet room the loudness asked for brought
    // under -100 dBFS was given so (D25 of the v11 decisions).
    const roomBefore = take && take.a.roomKnown && !take.a.bed && Number.isFinite(take.a.original.integrated) ? atGain(take.a.noise, level.after.integrated - take.a.original.integrated) : null;
    // How far the denoiser took the take's room down, as measured, from the
    // tenths cues.json keeps of the room before and after (before.room and
    // before.roomAfter), as check of voice.wav reads it: from the figures as
    // measured, the step could give a dB less than check.
    if (take && clean) take.st.done = denoised(take.st, roomBefore !== null && roomAfter !== null ? r1(r1(roomBefore) - r1(atGain(roomAfter, level.gain))) : null, { edge: Boolean(take.edge), number: false });
    // A room that changes level part way, as clean says it (see clean's
    // levelChange): the Room row gives the part the noise was learned in,
    // and says when the room changes level and how the other part fared,
    // and check of voice.wav says so beside its room tone.
    const change = take && clean && roomBefore !== null ? levelChange(take.a, take.st) : null;
    // The lines laid from where the room read louder (see clean's
    // levelChange), by their words in the take, which VOICE.md's Room row
    // and check of voice.wav name, and that part's room as recorded, at the
    // new loudness, which check gives beside the room it reads. None of them
    // is said so (`louderLines` empty), as where an air conditioner ran only
    // while the reader waited between two lines: voice.wav holds none of that
    // part, where the row said it came down less and check warned of it. A
    // line holds what its tightening left of that part (see louderLinesOf).
    // A change the reading gives as a range leaves them unsaid where only
    // that range holds a line (see louderLinesFor).
    const louderLines = change ? louderLinesFor(placed.filter((l) => !lost.includes(l)), change) : [];
    const changed = change ? { changesAt: r2(change.at), changes: change.changes.map((c) => ({ up: c.up, at: r2(c.at), ...(c.till !== undefined ? { till: r2(c.till) } : {}) })), learnedIn: change.learnedIn, ...(Number.isFinite(change.level) ? { louder: r1(atGain(change.level, level.after.integrated - take.a.original.integrated)) } : {}), ...(louderLines === null ? {} : { louderLines }) } : {};
    const fileLevels = take ? [] : lines.map((l) => l.take.loudness).filter(Number.isFinite);
    // Where the noise reduction took a room within NEAR_VOICE dB of the
    // voice down, and words said softer than it with it (see clean's
    // denoised): the lines' edges are where their words stand out from what
    // it left.
    const softDown = clean && takes.some((t) => t.st.loud && t.st.loud.down);
    // Line files whose room is not measured, holding no pause long enough
    // to hear it in, and none whose voice stands out from the sound under
    // it (see analyse's `faint`), digital silence and music aside, by name.
    // One that holds a pause of STRETCH seconds or more between its words,
    // as its reading as recorded gives them, is not named so: the reason
    // would say it has none (see report's pausedFor, D18 of the v9
    // decisions).
    const unmeasuredOf = (l) => !l.take.a.roomKnown && !l.take.a.faint && !l.take.a.bed && !l.take.a.onlySilence && !l.take.a.modelRoom && !(l.take.a.spoken && pausedFor(l.take.a.spoken.pauses));
    const unmeasured = take ? [] : lines.filter(unmeasuredOf).map((l) => l.source.file);
    const faintFiles = take ? [] : lines.filter((l) => l.take.a.faint).map((l) => l.source.file);
    // Line files whose room was read at their edges, every one of them (see
    // clean's edgeRead), by name: a note names them, and check of voice.wav
    // gives the trim of those files as its way out, where it asked for a
    // second of the room's own sound before the first word, and named only
    // those whose pauses sat 6 dB or more over that stretch.
    const edgeFiles = take ? [] : lines.filter((l) => l.take.edge && l.source).map((l) => ({ file: l.source.file }));
    // Where two line files share a name, as two fits' voice.wav do, the
    // lines of those files too, so VOICE.md and check name them by line
    // (see fileLabels), where check said a line laid whole of another file
    // of that name and "Line files line.wav and line.wav" named neither.
    const shared = !take && labels.some((x, i) => x !== path.basename(files[i]));
    const linesOf = (keep) => lines.filter((l) => l.source && keep(l)).map((l) => l.n);
    const sharedLines = shared ? { ...(unmeasured.length ? { unmeasuredLines: linesOf((l) => unmeasuredOf(l)) } : {}), ...(faintFiles.length ? { faintLines: linesOf((l) => l.take.a.faint) } : {}), ...(edgeFiles.length ? { edgeLines: linesOf((l) => l.take.edge) } : {}) } : {};
    // The silence an earlier voiceoverfit fit laid between its lines, read
    // as the room of a take, or a line file, known to come from such a fit
    // (see voice-check's fromFit): VOICE.md says so once, plainly, and
    // cues.json keeps it (`before.fitSilence`), so check of this fit's
    // voice.wav, and a clean of it, pass no such room, where a fit given an
    // earlier fit's voice.wav over a room 26 dB under the voice said "The
    // room tone is the digital silence between the words" (D11).
    const laidOf = (t) => Boolean(t.fromFit) && !t.a.bed && ((t.a.roomKnown && t.a.noise <= -100) || t.a.onlySilence);
    const laidBy = takes.filter(laidOf).map((t) => t.fromFit);
    const laidByFit = laidBy.length ? (laidBy.every((x) => x === "laid") ? "laid" : "named") : null;
    // The fewest lines any of those fits laid, as a report the kit wrote
    // that still vouches for each track gives them, never a fit's mark
    // alone (see voice-check's laidLinesOf, D26 of the v11 decisions), null
    // where one does not say: VOICE.md, check of voice.wav and a clean of
    // it say the silence between those lines is those fits' only where each
    // laid more than one, where it named a fit on one cue as what laid a
    // mute inside its line (D22 of the v10 decisions, v10 round).
    const laidCounts = takes.filter(laidOf).map((t) => t.laidLines);
    const laidCount = laidCounts.length && laidCounts.every((n) => Number.isInteger(n) && n > 0) ? laidCounts.reduce((m, n) => Math.min(m, n), Infinity) : null;
    // Line files that are such tracks, by name, as VOICE.md names them, and
    // by line, as it names them where two line files share a name, as two
    // fits' voice.wav do, where it said "Line files voice.wav and
    // voice.wav" (v8 round).
    const laidFiles = take ? [] : lines.filter((l) => laidOf(l.take) && l.source).map((l) => l.source.file);
    const laidLines = take ? [] : lines.filter((l) => laidOf(l.take) && l.source).map((l) => l.n);
    // A take whose room is not measured that holds a pause of STRETCH
    // seconds or more between its words, as its reading as recorded gives
    // them: VOICE.md says no more than that its room tone is not measured,
    // where it said the take had no pause long enough to hear the room in
    // (see report's pausedFor, D18 of the v9 decisions).
    const longPause = Boolean(take) && roomBefore === null && !take.a.bed && !take.a.onlySilence && !take.a.faint && Boolean(take.a.spoken) && pausedFor(take.a.spoken.pauses);
    // Where the video is from this folder, for a new take on this cues.json
    // to find it: a relative path, which names no home folder, and none for
    // a video on another drive; with the video's size and a hash of all of
    // it, read without holding the main thread, so that take finds that
    // video there and no other file (see cues' vouchVideo). A video over
    // 8 GiB keeps no hash, so a take on this cues.json is given it again.
    const videoAt = videoFile && !path.isAbsolute(path.relative(out.dir, videoFile)) ? path.relative(out.dir, videoFile).split(path.sep).join("/") : null;
    const held = videoFile ? heldHandle(videoFile) : null;
    const videoSum = videoAt ? await (held ? handleSum(held) : writtenSumOf(videoFile)) : null;
    const written = ["voice.wav", ...(mix ? ["mix.wav"] : []), ...(mix && mix.video ? ["mix.mp4"] : []), "cues.json", ...(caps ? ["phrases.json", "captions.srt", "captions.vtt"] : []), "wave.png", "VOICE.md", ...(music ? ["music"] : [])];
    const result = {
      voiceoverfit: version,
      kind: "fit",
      file: "voice.wav",
      mix: mix ? "mix.wav" : null,
      video: mix && mix.video ? "mix.mp4" : null,
      // How mix.mp4's picture went in ("copied", or the encoder), how much
      // lower than mix.wav its AAC sound is, to keep its true peak under -1
      // dBTP, and that true peak as measured, with `mp4Over` where the tries
      // to bring it under ran out (see mux's lowerUnder).
      ...(mix && mix.video ? { picture: mix.video.picture, mp4Lowered: mix.video.lowered, ...(Number.isFinite(mix.video.truePeak) ? { mp4TruePeak: mix.video.truePeak } : {}), ...(mix.video.over ? { mp4Over: true } : {}) } : {}),
      files: written,
      fps,
      length: r3(seconds),
      frames: frame(seconds),
      source: {
        voice: folder ? path.basename(folder) : files.map((f) => path.basename(f)),
        split: files.length === 1 ? splitBy : "one file per line",
        cues: cueSet.file ? path.basename(cueSet.file) : "--cues",
        // Where the voice and the cues are, as a hash (see jobOf): a later
        // fit in this folder tells by it whether it is of the same job. With
        // the size and a hash of the voice.wav it wrote (`outputSum`).
        job: { ...p.job, ...(outputSum ? { outputSum } : {}) },
        cueKind: cueSet.kind,
        lines: plan.by,
        script: plan.from === "script" ? (script.file ? path.basename(script.file) : "--script") : plan.from === "notes" ? "the step notes" : plan.from === "cues" ? "the cues' text" : null,
        videoFile: videoFile ? path.basename(videoFile) : null,
        // Where the video is from this folder, and its size and hash (see
        // videoAt above).
        ...(videoAt ? { videoAt, ...(videoSum ? { videoSum } : {}) } : {}),
        // A picture that starts after the video's sound, as an MPEG-TS can
        // have it: the timeline starts with the sound, and the picture this
        // far in (a frame or more, else a codec's priming).
        ...(videoInfo && videoInfo.video.offset >= Math.max(0.02, videoInfo.video.fps > 0 ? 1 / videoInfo.video.fps : 0.04) - 1e-6 ? { pictureStarts: r3(videoInfo.video.offset) } : {}),
        videoFound,
        fromVideo,
        ...(fromVideoBy ? { fromVideoBy } : {}),
        // An earlier fit's own voice over that fit's mix: its voice.wav, the
        // take it was made from, or a clean of its voice.wav (see planFit).
        ...(p.ownVoice ? { ownVoice: p.ownVoice } : {}),
        // The voice is a video with moving pictures, given with no video:
        // voice.wav is on the cues' timeline alone, not that video's.
        ...(moving ? { voiceIsVideo: true } : {}),
      },
      // A line that starts after the end is not on the timeline: its fit is
      // lost, and it has no start or end there. The last line heard may be
      // cut at the end, by `cut` seconds.
      lines: placed.map((l) => ({
        n: l.n,
        cue: l.cue,
        label: l.label,
        text: l.text || null,
        cueTime: r3(l.time),
        cueFrame: frame(l.time),
        start: lost.includes(l) ? null : r3(l.start),
        end: lost.includes(l) ? null : r3(l.end),
        startFrame: lost.includes(l) ? null : frame(l.start),
        endFrame: lost.includes(l) ? null : frame(l.end),
        length: r3(l.end - l.start),
        slot: { start: r3(l.slot.start), end: l.slot.end === null ? null : r3(l.slot.end) },
        // Of lines that share a moment too short for them, each one's share
        // of it, which its `over` counts to, and a later one's `pushed` from.
        ...(l.share !== null && !lost.includes(l) ? { share: { start: r3(l.share.start), end: r3(l.share.end) } } : {}),
        fit: lost.includes(l) ? "lost" : l.fit,
        ...(!lost.includes(l) && l.end > seconds + 0.0005 ? { cut: r3(l.end - seconds) } : {}),
        // What a line file over a sound that stays gave up of the stretch
        // after its last word that stands out, to fit its time (see place's
        // endSooner).
        ...(l.endCut > 0.005 ? { endCut: r3(l.endCut) } : {}),
        // A stretch of sound half a second or more apart from the rest of
        // its words, at its start or its end (see standsApart).
        ...(l.apart ? { apart: l.apart } : {}),
        // How long before its first word that stands out clearly a line file
        // over a sound that stays starts, where that sound's crests or softer
        // words reach the word one from the next (see firstClear).
        ...(l.early ? { early: l.early } : {}),
        tightened: r3(l.tightened),
        speed: Math.round(l.speed * 1000) / 1000,
        over: r3(l.over),
        pushed: r3(l.pushed),
        source: l.source ? { file: l.source.file, from: l.source.from, to: l.endCut > 0.005 && Number.isFinite(l.source.end) ? r3(Math.min(l.source.end - l.endCut + TAIL, l.source.limit)) : l.source.to } : null,
      })),
      // A voice under 0.4 s has no integrated loudness: leveled by its power.
      loudness: { target: options.lufs, integrated: r1(Number.isFinite(level.after.integrated) || !level.estimated ? level.after.integrated : level.estimated.after), ...(level.estimated ? { estimated: true } : {}), truePeak: r1(level.after.truePeak), range: r1(level.after.range), limited: level.limited, mix: mix ? mix.loudness : null },
      before: take
        ? { loudness: r1(take.a.original.integrated), truePeak: r1(take.a.original.truePeak), ...(edgesNear ? { edgesNear: true } : {}), ...(softDown ? { softDown: true } : {}), ...(take.a.faint ? { faint: true } : {}), room: r1(roomBefore), ...(roomBefore !== null ? { roomRecorded: r1(take.a.noise) } : {}), roomAfter: r1(!clean ? roomBefore : roomAfter === null ? null : atGain(roomAfter, level.gain)), ...(roomBefore !== null && take.a.roomWhere ? { where: take.a.roomWhere } : {}), ...(roomBefore !== null && take.a.edgeFloor ? { levelFrom: "edges" } : {}), ...changed, ...(roomBefore !== null && take.a.underWords ? { underWords: r1(atGain(take.a.underWords.level, level.after.integrated - take.a.original.integrated)) } : {}), hum: take.a.hum.found ? { base: take.a.hum.base, level: take.a.hum.level, notched: take.st.notches.length > 0 } : null, ...(take.a.bed ? { bed: take.a.bed.below } : {}), ...(take.a.onlySilence ? { onlySilence: true } : {}), ...(laidByFit ? { fitSilence: laidByFit, ...(laidCount !== null ? { laidLines: laidCount } : {}) } : {}), ...(longPause ? { longPause: true } : {}) }
        : { files: lines.length, loudness: fileLevels.length ? [r1(fileLevels.reduce((m, v) => Math.min(m, v), Infinity)), r1(fileLevels.reduce((m, v) => Math.max(m, v), -Infinity))] : null, ...(roomsSilent(lines) ? { room: -120, roomAfter: -120 } : {}), ...(edgeFiles.length ? { edgeFiles } : {}), ...(edgesNear ? { edgesNear: true } : {}), ...(softDown ? { softDown: true } : {}), ...(unmeasured.length ? { unmeasured } : {}), ...(faintFiles.length ? { faint: faintFiles } : {}), ...sharedLines, ...(laidByFit ? { fitSilence: laidByFit, fitSilenceFiles: laidFiles, fitSilenceLines: laidLines, ...(laidCount !== null ? { laidLines: laidCount } : {}) } : {}) },
      clean: clean ? cleanSummary(take ? [take] : lines.map((l) => l.take)) : null,
      captions: caps ? { srt: "captions.srt", vtt: "captions.vtt", phrases: "phrases.json", count: caps.captions.length } : null,
      videoSound: videoSoundUsed,
      music,
      settings: { lead: options.lead, gap: options.gap, maxSpeed: options.maxSpeed, duck: options.duck, ...(skip.includes("pauses") ? { pauses: "kept" } : {}), ...(options.soundTracks ? { soundTracks: tracksText(options.soundTracks) } : {}) },
      // The note on words near a steady sound that stays comes after the one
      // that says the room is loud.
      notes: [...p.notes, ...(mix && mix.video && mix.video.stands ? [mix.video.stands] : []), ...(mix && mix.video ? mix.video.told : []), ...splitNotes, ...takeNotes(takes, takeNames, clean), ...(edgeFiles.length ? [edgeFilesNote(lines.filter((l) => l.take.edge && l.source).map((l) => labels[l.n - 1]))] : []), ...(edgesNear ? [edgesNear] : []), ...streamNotes],
      warnings,
    };
    // The room tone of the voice.wav this fit wrote, as check's reading of it
    // gives it, by check's own code and bounds with this cues.json beside it
    // (`room`, dB, at most -100 for digital silence, null where check does
    // not measure it), beside the take's (`before.room`), as `loudness` is
    // beside `before.loudness`: what VOICE.md gives of it (D23 of the v10
    // decisions), where it gave the fit's reading of its cleaned take, -66
    // dBFS beside check's -71. That reading stays as `before.roomAfter`,
    // which check gives as the fit read it where the lines hold no pause.
    // Digital silence as check's reading calls it (`read.digital`), as it
    // gives the fit's reading of a take whose room it read at a level as
    // that level, however far the loudness asked for brought it down (D25
    // of the v11 decisions).
    const read = await roomReadOf(out.file("voice.wav"), { fit: fitFromCues(JSON.parse(JSON.stringify(result)), "voice.wav") });
    result.room = read.room === null ? null : read.digital ? -120 : r1(read.room);
    // The hum the fit found, as check's reading of voice.wav gives it
    // (`hum`, beside `before.hum` as `room` is beside `before.room`): its
    // level (`after`), or none, not measured where check's search counts
    // none (`afterNotMeasured`), by check's own gate (D27 of the v11
    // decisions), where VOICE.md and the summary said "notched out" of a
    // voice.wav whose check found the hum left at -62 dBFS.
    // Where check hears a hum after on a base the fit notched none on, or
    // the fit notched hums on both, that base is kept with it (`afterBase`),
    // so VOICE.md and the summary say whose level it is, where they gave
    // check's trace of the 60 Hz hum as the level after of the 50 Hz one
    // (v11 round, item 0 of its first rechecks).
    const heardHum = takes.find((t) => t.a.hum.found);
    const notchedOf = takes.filter((t) => t.st.notches.length);
    const fitBases = humBases(notchedOf.length ? notchedOf : takes.filter((t) => t.a.hum.found));
    if (heardHum) result.hum = { after: read.hum.found ? r1(read.hum.level) : null, ...(read.hum.found && !(fitBases.length === 1 && fitBases[0] === read.hum.base) ? { afterBase: read.hum.base } : {}), ...(!read.hum.found && !read.hum.measured ? { afterNotMeasured: true } : {}) };
    // An ffmpeg or ffprobe that will not open the voice.wav this fit wrote,
    // as one kept to formats without WAV, gives check of it nothing to read:
    // its room tone and hum are not measured, and a note says why, naming
    // the program that refused it (v12 fifth round, item 0 of the v12 fourth
    // rechecks; v12 sixth round, item 4 of the v12 fifth).
    if (read.unread) result.notes.push(unreadNote({ hum: Boolean(heardHum), after: false, tool: read.unread }));
    // VOICE.md shows check's own readings rounded once, as check's rows show
    // them, cues.json keeping them to the tenth: rounded from that tenth, a
    // room check read at -58.53 dBFS read -58 here beside check's -59 (v11
    // round, item 2 of its first rechecks).
    // A voice that is a video given with no video: the fit again with it as
    // its video too, into this folder (see report's fitParams), a script
    // given as text by the lines it gave.
    const again = moving ? fitParams({ ...options, inputs: files, ...(script && !script.file ? { script: scriptOf(plan.lines, plan.by === "tags") } : {}) }, { video: files[0], out: folderPlan.target }) : null;
    fs.writeFileSync(out.file("VOICE.md"), fitMarkdown(result, { unread: Boolean(read.unread), roomDigital: read.digital, roomShown: read.room === null ? null : read.digital ? -120 : read.room, humShown: read.hum.found ? read.hum.level : null, again, folder: folderPlan.target }));
    // The picture: the take as given (or the line files one after another)
    // over the voice on the timeline.
    const voicePeaks = peaksOf(voiceOut);
    const counts = { fits: 0, tightened: 0, faster: 0, over: 0, lost: 0 };
    for (const l of result.lines) counts[l.fit]++;
    const info = `${placed.length} LINES ON ${cueSet.cues.length} ${cueSet.kind === "steps" ? "STEPS" : cueSet.kind === "timeline" ? "CLIPS" : "CUES"}   ${counts.fits} FIT${counts.tightened ? `   ${counts.tightened} TIGHTENED` : ""}${counts.faster ? `   ${counts.faster} SPED UP` : ""}${counts.over ? `   ${counts.over} OVER` : ""}${counts.lost ? `   ${counts.lost} PAST THE END` : ""}   ${result.loudness.estimated ? "ABOUT " : ""}${result.loudness.integrated} LUFS`;
    fs.writeFileSync(
      out.file("wave.png"),
      fitWave({
        name: videoInfo ? path.basename(videoFile) : folder ? path.basename(folder) : path.basename(files[0]),
        info,
        take: { label: take ? "TAKE" : "LINE FILES", peaks: takePeaks, seconds: takeSeconds },
        voice: { peaks: voicePeaks, seconds },
        lines: placed.map((l) => ({ ...l, source: l.source })),
        cues: placed.map((l) => ({ time: l.time, n: l.cue })),
        split: take ? splitAt : lines.slice(1).map((l) => l.source.at - 0.125),
        video: Boolean(videoInfo),
      }),
    );
    // cues.json last, with the size and a hash of every file the fit wrote
    // and of itself (see out's writeReport).
    await out.report("cues.json", result, result.files);
    // Whose fit or clean this one replaces is told as the files go in, so
    // one that ended there while this fit worked is named too.
    const folderChanges = await out.finish({ kind: "fit", job: p.job, names: p.jobNames });
    // The hum, as the summary gives it: what was done with it, for line
    // files whether it was found over them together, and what check of
    // voice.wav reads after (D27 of the v11 decisions), "notched out" only
    // where it reads none there, where the line opened "notched out" of a
    // voice.wav whose check found the hum at -62 dBFS; a hum notched out of
    // only some line files names them (D28), where the line said it was
    // notched out, naming no file, beside a line laid from a file the
    // search left out that kept it.
    const notchedTakes = takes.filter((t) => t.st.notches.length);
    const someNotched = !take && notchedTakes.length > 0 && notchedTakes.length < takes.length;
    const named = `${notchedTakes.length === 1 ? "line file" : "line files"} ${list(notchedTakes.map((t) => t.a.name))}`;
    // Every base a hum sat on, as the steps give each (see cleanSummary),
    // and the one check hears after said with it where the line names
    // another or two (`afterBase`), where the line gave the first line
    // file's 50 Hz beside check's trace of the 60 Hz hum another file held
    // (v11 round, item 0 of its first rechecks). The figure is check's own
    // reading, rounded once, as its row shows it (item 2).
    const bases = humBases(notchedTakes.length ? notchedTakes : takes.filter((t) => t.a.hum.found));
    const hz = `${list(bases.map(String))} Hz`;
    const which = result.hum && Number.isFinite(result.hum.afterBase) ? `the ${result.hum.afterBase} Hz hum at ` : "";
    const humAfter = !result.hum ? "" : Number.isFinite(result.hum.after) ? `, ${which}${dbfs(read.hum.level)} after` : result.hum.afterNotMeasured ? ", not measured after" : "";
    const humLine = !heardHum ? null : !notchedTakes.length ? `${hz}, left in on request` : someNotched ? `${hz}, ${humTogether ? `found over ${named} together, notched out of them` : `notched out of ${named}`}${humAfter}` : `${hz}, ${humTogether ? "found over the line files together, " : ""}${humAfter ? `notched${humAfter}` : "notched out"}`;
    return { dir: out.dir, result, folder: folderChanges, hum: humLine };
  } catch (err) {
    // The held files go first, so their descriptors are free for the
    // removal of the work folder (kit-lessons 5.25).
    await releaseAll();
    out.abort();
    throw err;
  }
}

function peaksOf(x) {
  const n = Math.ceil(x.length / 480);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let p = 0;
    for (let i = k * 480; i < Math.min(x.length, (k + 1) * 480); i++) if (Math.abs(x[i]) > p) p = Math.abs(x[i]);
    out[k] = p > 0 ? 20 * Math.log10(p) : -120;
  }
  return out;
}

// The line files one after another, a quarter second apart.
function concatPeaks(lines) {
  const parts = [];
  for (const l of lines) {
    parts.push(peaksOf(l.audio));
    parts.push(new Float32Array(25).fill(-120));
  }
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// Whether every line file has digital silence for its room, as text to
// speech leaves it (see silenceIn): the room of those line files.
const roomsSilent = (lines) => lines.length > 0 && lines.every((l) => l.take && l.take.a.roomKnown && !l.take.a.bed && l.take.a.noise <= -100);

// The bases the hums found in these takes sat on, 50 Hz before 60, each
// once.
const humBases = (takes) => [...new Set(takes.filter((t) => t.a.hum.found).map((t) => t.a.hum.base))].sort((x, y) => x - y);

// What the cleaning did, over every take, and the steps --skip left out
// that a take would have had. The times a take's cleaning gives, where the
// noise was learned and where a hum was heard, are the take's, not the
// timeline's, and go. Pauses too uneven to learn the room from are the
// fit's reason only where no line file had no pause at all, which a second
// of the room before its first word would let the noise reduction learn
// (check's fix gives that way out then).
function cleanSummary(takes) {
  // Each take's steps in its own order: a step one line file has and the
  // one before it lacks, a noise reduction or a notch, goes after the step
  // it follows there, not after the compression.
  const steps = [];
  const skipped = new Set();
  let hum = null;
  for (const t of takes) {
    let at = -1;
    for (const d of t.st.done) {
      // The compression's settings and the like go; why the noise reduction
      // ran more than once, on ffmpeg 4.4, stays, as a clean of the take says
      // it: a fit of one take said only that it ran three times.
      const s = d.replace(/,? learned from the quiet stretch at \d+(\.\d+)? s/, "").replace(/, heard (?:in the pauses|under the speech) from \d+(\.\d+)? s to \d+(\.\d+)? s/, "").replace(/\s*\((?!ffmpeg 4\.4's denoiser)[^)]*\)/g, "").trim();
      const i = steps.indexOf(s);
      if (i >= 0) at = i;
      else steps.splice(++at, 0, s);
    }
    for (const k of t.st.skipped) skipped.add(k);
  }
  // The hum notched out, on each base it sat on: line files recorded on
  // two mains can hold one on 50 Hz and another on 60, each notched out of
  // the files it was found in, and `hum` then names both ("50 and 60 Hz"),
  // where it named the last file's alone, which check of the fit's track
  // gave as the hum of every file (v11 round, item 0 of its first
  // rechecks).
  const hummed = takes.filter((t) => t.a.hum.found && t.st.notches.length);
  const bases = humBases(hummed);
  hum = bases.length ? `${list(bases.map(String))} Hz` : null;
  // A hum notched out of only some line files, as a hum found over them
  // together is not out of one whose silence the reading takes for a
  // model's, which that search leaves out: the step names those it was
  // notched out of, and cues.json keeps their lines (`humLines`), by which
  // check of the fit's track names the others (D28 of the v11 decisions),
  // where the step said the hum was notched out, naming no file. Each
  // base's step names the files of that base, where one step named every
  // file notched under the last file's base and left the other base's step
  // as it was (v11 round, item 0 of its first rechecks).
  // Each base's step names its files too where the hums sat on both bases,
  // each notched out of some of the files alone, where both steps named
  // none and read as if each hum was notched out of every line file (v12
  // round, items 5, 9 and 16 of the v11 second rechecks); cues.json keeps
  // the lines only where a file had none notched out of it, as before.
  const notched = takes.map((t, i) => (t.a.hum.found && t.st.notches.length ? i + 1 : 0)).filter(Boolean);
  const some = takes.length > 1 && hum !== null && notched.length < takes.length;
  if (some || (takes.length > 1 && bases.length > 1)) {
    for (const base of bases) {
      const at = steps.indexOf(`Notched out the ${base} Hz hum.`);
      const names = hummed.filter((t) => t.a.hum.base === base).map((t) => t.a.name);
      if (at >= 0) steps[at] = `Notched out the ${base} Hz hum in ${names.length === 1 ? "line file" : "line files"} ${list(names)}.`;
    }
  }
  // Line files each have their own figure: one step gives them over all,
  // and those whose noise reduction was left out for leaving a loud room as
  // it was (see cleanRun) are counted in the step after it.
  const drops = takes.filter((t) => t.st.denoise).map((t) => t.drop);
  const roomDown = takes.length > 1 && drops.some(Number.isFinite) ? r1(Math.max(...drops.filter(Number.isFinite))) : undefined;
  if (takes.length > 1 && drops.length) {
    const ran = /^Took the room noise down|^Ran noise reduction/;
    const first = steps.findIndex((d) => ran.test(d));
    // The files whose drop the step gives where their room tone was read,
    // in the quiet stretch before the first word or after the last (see
    // clean's edgeRead), by name.
    const edges = takes.filter((t) => t.st.denoise && t.edge && Number.isFinite(t.drop) && t.drop >= 1).map((t) => t.a.name);
    steps[first] = denoiseAcross(drops, takes.filter((t) => t.st.denoise).reduce((m, t) => Math.max(m, t.st.denoise.passes || 1), 1), edges);
    for (let i = steps.length - 1; i > first; i--) if (ran.test(steps[i])) steps.splice(i, 1);
    const out = steps.findIndex((d) => /^Left out the noise reduction/.test(d));
    if (out >= 0) {
      const left = takes.filter((t) => t.st.left).length;
      steps.splice(out, 1);
      steps.splice(steps.findIndex((d) => ran.test(d)) + 1, 0, `Left the noise reduction out of ${left === 1 ? "one line file" : `${left} line files`}, where it left the room tone no quieter.`);
    }
  }
  return { steps, skipped: [...skipped], hum, ...(some ? { humLines: notched } : {}), room: takes.length === 1 && takes[0].a.roomKnown && !takes[0].a.bed ? r1(takes[0].a.noise) : null, ...(roomDown !== undefined ? { roomDown } : {}), ...(takes.length === 1 && takes[0].edge && takes[0].edge.reduced ? { atEdge: true } : {}), ...(takes.some((t) => t.st.uneven) && !takes.some((t) => t.st.noPause) ? { uneven: true } : {}) };
}

// The noise reduction over line files, each with its own drop (dB, or null
// when its room was not measured): how far the room came down in those it
// came down in, in one step. No figure known is said as such. The files
// whose room tone was read in the quiet stretch before the first word or
// after the last (`edges`, names, of those it came down in) are named as
// one take's step names that stretch (see clean's denoised), where the step
// gave their drop as the room's.
function denoiseAcross(drops, passes = 1, edges = []) {
  // Where ffmpeg 4.4's denoiser ran over its own output in a line file, as
  // a take's step says of it.
  const runs = passes > 1 ? `, running up to ${passes === 2 ? "twice" : `${passes} times`} over its own output in a line file (ffmpeg 4.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down)` : "";
  const known = drops.filter(Number.isFinite);
  if (!known.length) return `Ran noise reduction on the line files${runs}.`;
  const down = known.filter((d) => d >= 1).sort((a, b) => a - b);
  if (!down.length) return `Ran noise reduction${runs}, but the room tone is no quieter after it in any line file.`;
  const lo = Math.round(down[0]);
  const hi = Math.round(down[down.length - 1]);
  const by = lo === hi ? `${hi} dB` : `${lo} to ${hi} dB`;
  const rest = known.length - down.length;
  const named = edges.length === 1 ? `line file ${edges[0]}` : `line files ${list(edges)}`;
  const where = !edges.length ? "" : edges.length === down.length ? ` ${EDGE_DROP}, in ${named}` : `, as measured where each file's room tone was read: in ${named}, in the quiet stretch before the first word or after the last`;
  return `Took the room noise down by ${by}${where}${runs}${rest ? `, and in ${rest === 1 ? "one line file" : `${rest} line files`} the room tone is no quieter after it` : ""}.`;
}

// The note on line files whose room was read at their edges (see clean's
// edgeRead), naming them, with the way out off those files: written for a
// take, it said "the take" of a fit that has none.
function edgeFilesNote(names) {
  return `${names.length === 1 ? `Line file ${names[0]}` : `Line files ${list(names)}`}: the room tone was read in the quiet stretch before the first word or after the last. ${edgeWay({ again: "fit", files: names.length })}`;
}

// How a fit's notes and steps name each of its line files: by its name,
// and where two of them share a name, as two fits' voice.wav do, with its
// line beside it, "line.wav (line 2)", where "Line files line.wav and
// line.wav" named neither (v8 round). cues.json keeps the plain names, and
// the lines beside them where names repeat (see the fit's `before`).
function fileLabels(files) {
  const names = files.map((f) => path.basename(f));
  return names.map((n, i) => (names.indexOf(n) !== names.lastIndexOf(n) ? `${n} (line ${i + 1})` : n));
}

// What each take's reading and cleaning say they left out, and why (see
// settings), with the channel its voice was taken from, and what the fit
// says of a line file itself (`notes`): once for one take, and for line
// files each note once, naming the files it is about. A fit given
// --no-clean cleaned nothing, and says nothing of its cleaning.
// A take or a line file whose only pauses are digital silence, known to
// hold an earlier fit's lines (see voice-check's fromFit), has that said in
// place of the note on digital silence and its advice for a recording (D22
// of the v10 decisions): in the summary that note was the only word of such
// a line file, and it said an edit or text to speech had made its silence.
function takeNotes(takes, names, clean) {
  const by = new Map();
  takes.forEach((t, i) => {
    const own = (n) => (n === ONLY_SILENCE && t.fromFit ? fitLinesNote(takes.length === 1 ? "The take" : "It", t.fromFit === "laid") : n);
    for (const n of [...(t.a.map.note ? [t.a.map.note] : []), ...(clean ? t.st.notes.map(own) : []), ...(t.notes || [])]) by.set(n, [...(by.get(n) || []), names[i]]);
  });
  if (takes.length === 1) return [...by.keys()];
  // A note that says of one file that it holds an earlier fit's lines says
  // of several that share it that each does, where it said "Line files
  // mix.mp4, mix.wav and voice.wav: it holds ..." (v10 round).
  return [...by].map(([n, of]) => `${of.length === 1 ? `Line file ${of[0]}` : `Line files ${list(of)}`}: ${of.length > 1 && /^It (holds|can hold) /.test(n) ? `each ${n.slice(3)}` : `${n[0].toLowerCase()}${n.slice(1)}`}`);
}

// A take with music or another sound under the voice (see analyse): the
// fit cuts each line out of it, so that sound is cut at each line's edges
// and voice.wav is silent between the lines. The voice without it is what
// fits, and the warning says so. Null when no take has such a sound.
function bedWarning(takes, names) {
  const of = takes.map((t, i) => (t.a.bed ? names[i] : null)).filter(Boolean);
  if (!of.length) return null;
  const one = takes.length === 1;
  const subject = one ? `${of[0]} has` : of.length === 1 ? `Line file ${of[0]} has` : `Line files ${list(of)} have`;
  return `${subject} music or another sound under the voice: ${of.length === 1 ? "its" : "their"} quiet moments between the words are not at one level, as a room's are. The fit cuts that sound at the edges of ${one ? "each line" : of.length === 1 ? "that line" : "those lines"} and leaves voice.wav silent between the lines, so what fits is the voice without it. Fit the voice alone where you have it, and give the music with --music.`;
}

// What a fit says of a video its cues file goes with that is not next to
// it: steps.json and a fit's cues.json name theirs; launch-film writes
// film.timeline.json beside film.mp4, which it is named after.
function missingVideoNote(cueSet, video, music) {
  // Plain text, as every warning is: VOICE.md writes it as prose.
  const cues = path.basename(cueSet.file);
  const name = path.basename(video);
  const which = cueSet.kind === "timeline" ? `${cues} is the timeline of ${name}, which is not next to it` : `${cues} names ${namedVideo(cueSet, name)} as its video, and it is not ${whereNot(cueSet)}`;
  return `${which}: without it there is ${music ? "no mix.mp4, and mix.wav has the voice over the music alone" : "no mix.wav or mix.mp4"}. Give ${giveFor(cueSet)} with --video to have ${music ? "it" : "them"}.`;
}

// The video an earlier fit's cues.json names, in words: by its name, or
// why it is not said (see cues' namedUnsaid), and for an earlier fit's mix
// that fit laid its lines on the picture of, as that (see cues' namedFitMix).
function namedVideo(cueSet, name) {
  const said = cueSet.namedUnsaid ? `a file whose name ${cueSet.namedUnsaid}` : name;
  if (!cueSet.namedFitMix) return said;
  return `${said}, an earlier fit's mix${cueSet.namedFitMix.video ? ` of ${cueSet.namedFitMix.video}` : ""},`;
}

// Where that video is not: next to the cues file, and where that fit had
// it; a video named mix.mp4 is never the one next to it, that fit's own.
function whereNot(cueSet) {
  const cues = path.basename(cueSet.file);
  if (cueSet.namedMix) return cueSet.namedAt ? `${cueSet.namedUnvouched ? "taken " : ""}at ${cueSet.namedAt} from ${cues}, where that fit had it${whyNot(cueSet)}` : "where that fit had it";
  return `next to ${cues}${namedAt(cueSet)}`;
}

// The video to give in its place: for an earlier fit's mix, the video that
// mix was of, where it is known, as its own sound holds that fit's voice.
function giveFor(cueSet) {
  if (!cueSet.namedFitMix) return "the video";
  return cueSet.namedFitMix.video ? cueSet.namedFitMix.video : "the video that earlier fit laid its lines on";
}

// Where an earlier fit's cues.json says that fit had its video, which is
// not there, or not the file that fit was on, in words.
function namedAt(cueSet) {
  if (!cueSet.namedAt) return "";
  return `, nor ${cueSet.namedUnvouched ? "taken " : ""}at ${cueSet.namedAt} from there, where that fit had it${whyNot(cueSet)}`;
}

// Why the file where that fit had its video is not taken (see cues'
// vouchVideo): it is another file, or that cues.json keeps no hash of all
// of the video, as one of voiceoverfit 0.1 kept a hash of its ends alone.
function whyNot(cueSet) {
  if (cueSet.namedUnvouched) return ", as that cues.json keeps no hash of all of it to know it by";
  return cueSet.namedOther ? " (the file there is not the one that fit was on)" : "";
}

// A new take on an earlier fit's cues.json, into that fit's own folder,
// with that fit's video found nowhere: it would replace the mix.mp4 there
// with none, so it is refused before any work.
function dropsMix(cueSet, dir, video) {
  if (!cueSet.mixed || !video || cueSet.tool !== "voiceoverfit") return;
  const here = identity(path.resolve(dir));
  if (!here || here !== identity(path.dirname(cueSet.file))) return;
  const cues = path.basename(cueSet.file);
  throw new ArgumentError(`${cues} names ${namedVideo(cueSet, path.basename(video))} as its video, which is not ${whereNot(cueSet)}: this fit would replace the mix.mp4 in ${dir} with none. Give ${giveFor(cueSet)} with --video, or the fit another folder with --out.`);
}

module.exports = { fitVoice, planFit, tellThere, humGiven, edgeFilesNote, louderLinesOf, louderLinesFor, standsApart, besideEarly, lostPause, lostInside, roomNearVoice, voiceFiles, musicTrack, missingVideoNote, dropsMix, defaultName, denoiseAcross, cleanSummary, splitOff, splitShort, doubtful, asRecorded, heldAsRecorded, pausesAsRecorded, floorSwing, swingsOf, roomSwing, humAcross, NAMES };
