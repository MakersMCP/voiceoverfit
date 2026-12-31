"use strict";

// VOICE.md and CHECK.md: what was done and what was found, in words, for
// people and coding agents.

const path = require("node:path");
const { fillerOf } = require("./words");
const { wordsOf, partOf, terminal, oneLine } = require("./text");
const { tracksWords, inWords, lateWords } = require("./tracks");
const { toJson } = require("./json");
const { COMMAND } = require("./players");
// cues.js takes oneLine from this file as it loads, so this file takes its
// typed() when a report is written, not as it loads. So does stretches.js,
// which takes cues.js.
const typedCues = (value) => require("./cues").typed(value);

const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
// Seconds as r2 rounds them, so a time reads the same here as where r2 gives
// it: toFixed alone reads 0.245 as 0.24, and r2 as 0.25.
const sec = (t) => {
  const x = Number(t);
  return `${(Number.isFinite(x) ? Math.round(x * 100) / 100 : x).toFixed(2)} s`;
};
const lufs = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "silent" : `${x.toFixed(1)} LUFS`);
const dbtp = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "none" : `${x.toFixed(1)} dBTP`);
const dbfs = (x) => (x === null || x === undefined ? "none" : x <= -100 ? "digital silence" : `${Math.round(x)} dBFS`);
// The base of the hum check hears after (`after`, a report's afterBase),
// said before its level where it is not the base the row or the line
// names, as over a take that holds a hum on 50 Hz and another on 60 Hz.
const otherHum = (after, base, the = false) => (Number.isFinite(after) && after !== base ? `${the ? "the " : ""}${after} Hz hum at ` : "");
// A take's room at the new loudness (`x`) as the take's own reading gave it
// (`recorded`, dB as recorded): digital silence only where that reading
// took its pauses for no sound, else the figure as a level, also where the
// loudness asked for brings a quiet room to -100 dBFS or under, where the
// reports called dwarven_blacksmith.wav's room, read at -94 dBFS, digital
// silence at --lufs -23, the figure the table shows being -101 dBFS (D25
// of the v11 decisions). With no reading as recorded kept, as dbfs gives it.
const leveled = (x, recorded) => (x === null || x === undefined ? "none" : !Number.isFinite(recorded) ? dbfs(x) : recorded <= -100 ? "digital silence" : `${Math.round(x)} dBFS`);
// Whether that room is digital silence by the take's own reading (see
// leveled), else, with none kept, by the figure.
const silentAsRecorded = (x, recorded) => x !== null && x !== undefined && (Number.isFinite(recorded) ? recorded <= -100 : x <= -100);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// A name an input gave, a file's or a folder's, or one a report or a mark
// from anyone gives, as VOICE.md and CHECK.md write it in their own
// sentences: a code span it cannot close, its fence one backtick longer
// than any run of backticks in it and a space inside each end where it
// starts or ends with a backtick or a space, which CommonMark takes off
// again, on one line, each character that acts on a terminal, turns text
// around or is one no screen shows as ?, as the terminal shows it (see
// text's oneLine), where a name's U+202E went into VOICE.md and CHECK.md as
// it was and turned the rest of a line around where makersmcp shows them
// (v12 round, item 15 of the v11 second rechecks). Nothing in a code span
// is markup:
// a name's image, link, emphasis, raw HTML or entity stays its text, where
// they went into the reports as they were and a viewer fetched the image a
// name gave and ran an img tag's onerror (V18 and V27 of the injection
// audit). Not for a table cell, where a bar inside a code span still ends
// the cell.
function named(text) {
  const shown = oneLine(text);
  if (!shown) return "(blank)";
  const fence = "`".repeat(Math.max(0, ...(shown.match(/`+/g) || []).map((run) => run.length)) + 1);
  const pad = /^[ `]|[ `]$/.test(shown) ? " " : "";
  return `${fence}${pad}${shown}${pad}${fence}`;
}

// Text written as CommonMark's text, by its own escapes: a backslash
// before every ASCII punctuation character, which CommonMark reads as the
// character itself, but those that mean nothing where they stand, so the
// reports still read as words. Anywhere but first: an apostrophe, a quote,
// a comma, a semicolon, a question or exclamation mark, a round bracket
// and a hyphen (a link or an image needs a square bracket, escaped, and a
// list or a rule a hyphen first); a percent sign with no other beside it;
// a period before a space, another period or the end, and a colon before a
// space or the end (an address or a domain needs one before more of it);
// and a period, a comma or a colon between two digits and a minus before
// one, also first, as numbers and times write them. A period or a bracket
// right after the digits that start the text, before a space or the end,
// is escaped, as it would start a numbered list. So no text from outside
// makes a link, an image, an autolink, emphasis, a heading, a list, raw
// HTML, an entity or code, nor ends a table's cell, in CommonMark or
// GitHub's Markdown, and a renderer's linkify finds no address in it (V18
// and V27 of the injection audit).
const PUNCTUATION = /[!-/:-@[-`{-~]/g;
// The kit's own files, which its notes and steps name in their own words:
// the period in such a name is no address, so it stands as the kit's own
// sentences write it, where the raw VOICE.md read wave\.png (D7 of the
// round 1 review). A name of the same spelling from outside is that name,
// which makes no link either; one that is part of another name, an
// address or a domain keeps its escapes, and so do VOICE.md and CHECK.md,
// whose .md a renderer's linkify reads as a country's domain.
const OWN_FILES = /(?<![\p{L}\p{N}._-])(?:voice\.wav|mix\.wav|mix\.mp4|clean\.mp4|cues\.json|clean\.json|clean-words\.json|check\.json|phrases\.json|captions\.srt|captions\.vtt|wave\.png|fitted\.wav)(?![\p{L}\p{N}_-])/gu;
function asText(text) {
  const own = new Set(Array.from(text.matchAll(OWN_FILES), (m) => m.index + m[0].indexOf(".")));
  const lead = /^\d+/.exec(text);
  return text.replace(PUNCTUATION, (ch, i) => {
    if (own.has(i)) return ch;
    const before = text[i - 1];
    const after = text[i + 1];
    const digit = (c) => c !== undefined && c >= "0" && c <= "9";
    const space = (c) => c === undefined || /\s/.test(c);
    if (ch === "-" && digit(after)) return ch;
    if ((ch === "." || ch === "," || ch === ":") && digit(before) && digit(after)) return ch;
    if (i === 0) return `\\${ch}`;
    if (lead && i === lead[0].length && (ch === "." || ch === ")") && space(after)) return `\\${ch}`;
    if ("'\",;?!()-".includes(ch)) return ch;
    if (ch === "%" && before !== "%" && after !== "%") return ch;
    if (ch === "." && (space(after) || after === ".")) return ch;
    if (ch === ":" && space(after)) return ch;
    return `\\${ch}`;
  });
}

// Text that comes from an input, or names what an input gave (what a words
// file or a cues file says, a warning, a note or a step that names a file),
// as VOICE.md's or CHECK.md's prose writes it: on one line, each character
// that acts on a terminal, turns text around or is one no screen shows as
// ? (see text's oneLine), so it cannot start a heading or a list of its
// own, and as text (see asText), with no white space first, which four
// spaces after a list's dash would make code of.
const prose = (text) => asText(oneLine(text).replace(/^\s+/, ""));
// A note, the command of a copy at its end (see players.js) as code, to be copied as it stands.
const noted = (text) => text.split(COMMAND).map((part, i) => (i % 2 ? `\`${part}\`` : prose(part))).join("");
// That a name the user gave is a link out of its own folder, and what it led
// to, by its name alone, for the summary, the dry run and the reports (see
// led's ledTo): [the note] for each such file of `given`, by its path or,
// for a folder of line files, { folder }, each path once.
function linkNotes(given) {
  const { ledTo } = require("./led");
  const seen = new Set();
  return given.filter(Boolean).flatMap((g) => {
    const at = typeof g === "object" ? g.folder : g;
    const full = path.resolve(String(at));
    const to = seen.has(full) ? null : ledTo(full);
    seen.add(full);
    if (to === null) return [];
    const name = path.basename(full);
    return [typeof g === "object" ? `${name} is a link to ${to.name === null ? "a folder" : `the folder ${to.name}`} elsewhere, and its line files are the ones read.` : `${name} is a link to ${to.name === null ? "a file" : to.name} in another folder, and that file is the one read.`];
  });
}
// The words of a script, a step's note or a words file as VOICE.md quotes
// them: as a screen shows them (see text's partOf), on one line, and as
// text (see asText), so they stand there as the captions, phrases.json and
// cues.json have them. A joiner inside a Persian word or an emoji made of
// others and the flags of England, Scotland and Wales are kept whole, where
// each stood as ? and misquoted the line (v12 second round, item 6 of the
// v12 first rechecks; v12 third round, items 1 and 5 of the v12 second
// rechecks).
const words = (text) => asText(partOf(text).replace(/\s+/g, " ").trim());
// A path as a run a report suggests gives it, and as check.json keeps the
// paths of such a run: from the folder the run was started in, as the
// summaries name the folder a run wrote, never by its whole path, which
// names every folder above that one. A hosted job runs in a folder of its
// own, and the runs its kept CHECK.md gave named that folder as the
// worker's disk has it, where that CHECK.md cannot be written again to hide
// it, as check.json keeps its size and hash (note 1 of the hosted API's
// verify). It starts with ./, or with ../ where it leads out of that
// folder, so no name reads as an option, a home folder, cues typed in or an
// address to a reader that takes the value as it is; the folder itself is
// ., and a path on another drive, which no relative path leads to, stays
// whole.
// The folder the run started in is the real one the system gives
// (process.cwd()), and a file's whole path can reach it through a link, as
// makersmcp starts a kit in its base folder and gives it its files by whole
// paths through that folder as it names it, a link where its out folder is
// one. A route from the real folder by the path's own names goes up and
// back down through that link, as ../a/b/c/link/take.wav: it leads to the
// file from the real folder, but makersmcp reads a relative path from its
// base folder as it names it, up from the link, and finds no file there
// (should 1 of the scoped verify of 0.2.1). So a path that lies under the
// start folder by its own names is given by them, and any other by the
// highest folder on its way, its own folder or one above it, whose real
// place is the start folder or lies under it: the route to that place, then
// the path's own names below it, the file's name and any link below that
// place kept. Such a route never goes up, so it leads to the file from the
// start folder by any name of it; a path to the start folder itself,
// through a link too, is the dot that stands for that folder. A path with
// no such folder on its way lies outside the start folder, and is given by
// the route from there to the real folder of its own folder, its name kept,
// as the system walks it. Windows gives the start folder by the name the run
// was started with, as a short one, C:\Users\RUNNER~1: the route goes from its
// real place too, where it led up to the drive and down again.
function fromStart(file) {
  const full = path.resolve(String(file));
  const up = (rel) => path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`);
  const shown = (rel) => (!rel ? "." : up(rel) ? rel : `.${path.sep}${rel}`);
  const named = path.relative(process.cwd(), full);
  if (!up(named)) return shown(named);
  const { realOf } = require("./out");
  const start = realOf(process.cwd());
  if (realOf(full) === start) return ".";
  let under = null;
  for (let at = path.dirname(full); ; at = path.dirname(at)) {
    const rel = path.relative(start, realOf(at));
    if (!up(rel)) under = path.join(rel, path.relative(at, full));
    if (path.dirname(at) === at) break;
  }
  if (under !== null) return shown(under);
  const rel = path.relative(start, path.join(realOf(path.dirname(full)), path.basename(full)));
  return path.isAbsolute(rel) ? full : shown(rel);
}

// A run a report suggests, as its parameters: the JSON object that
// `voiceoverfit --params-once <file>` reads, the command and the voice
// first and each option by its flag's name, with the paths of the files
// the kit found given from the folder the run was started in (see
// fromStart), written on one line in a code span. Every character JSON
// leaves as it is that would end the span or act on what shows it, a
// backtick, a control character, a line or paragraph separator and one
// that turns text around or that no screen shows, is written as its \u
// escape, which JSON reads as that character (see json's toJson), so a path
// keeps whatever its name holds and no name an input gave stands in a
// command line, where the commands CHECK.md suggested named a file as it
// was given, and a folder named --cues=zz turned the check one suggested
// into a fit that read a file outside the folder, and a clean.json from
// anyone chose what the clean one suggested read and where it wrote (V31
// and V32 of the injection audit).
const params = (object) => `\`${toJson(object).replace(/`/g, "\\u0060")}\``;
// How a reader makes such a run, said once in a report that gives one, with
// the folder its paths are given from. launch-film's check, given as its own
// parameters, says how it is run where it stands (see launchCheck).
const RUNS = "Each run of voiceoverfit given here is written as its parameters, a JSON object: write it to a file of its own and run `voiceoverfit --params-once <that file>`, which reads that file and removes it once it takes the parameters, before it starts, and leaves a file it refuses as it was. The paths in it are given from the folder this run was started in, so start it from that folder.";
// The launch-film whose check VOICE.md and CHECK.md give for the finished
// video, by its exact version, as SKILL.md and the README give it too:
// named with @latest, npx ran whatever release npm served that day, never
// the release these words were written for (kit lessons 9.2; skills.sh's
// audit failed the skill on such runs, E004). texts.test.js holds every run
// of launch-film in SKILL.md and the README to this one.
const LAUNCH_FILM = "launch-film@0.6.5";
// That check, in the words easycaptionkit gives it in: launch-film's own
// parameters, which it takes from a file since 0.4.0 as voiceoverfit does,
// the film by its path from the folder the run was started in (see
// fromStart) and `more` after it. So no name an input gave stands in a
// command line, and nobody goes into a folder whose name came from anyone
// else, which a shell acts on, as on one named proj$(echo INJECTED) (D6 of
// the round 1 review): up to 0.3.5 launch-film took its file on its command
// line alone, and the reports gave its check as mix.mp4, to be run in the
// fit's folder only by one who had named that folder.
const launchCheck = (film, more = {}) => `write ${params({ command: "check", film: fromStart(film), ...more })} to a new file and run \`npx -y ${LAUNCH_FILM} --params-once <that file>\` from the folder this run was started in`;

// The most characters of a script given as text that a run VOICE.md or
// CHECK.md gives may carry: such a script goes into the run whole, on its
// one line, and one of 138 KB made a VOICE.md line of 138,559 characters,
// a report SKILL.md has an assistant read first (W4 of the whole review).
// Past it, the report says that run in words, as it does where no text reads
// as the script's lines (`script` null, see cues' scriptOf).
const SCRIPT_MOST = 4096;
const scriptInWords = (run) => run.script === null || (typeof run.script === "string" && /\n/.test(run.script) && run.script.length > SCRIPT_MOST);

// The parameters of a fit like the one `options` describe (as voiceoverfit's
// command line or its --params give them), with `more` in place of what
// they give: the voice, a cues file, a script file, the video, the music,
// the words file and the folder (`more`'s video and out among them) given
// from the folder the run was started in (see fromStart), the cues and the
// script given as text kept as text, as a screen shows them (see text's
// wordsOf), where a sentence no screen shows stood in VOICE.md's run as
// escapes, and each other option only where it is not its default. `script`
// given as text is the text of its lines, or null (see cues' scriptOf).
function fitParams(options, more = {}) {
  const voice = (options.inputs || []).map(fromStart);
  const out = { voice: voice.length === 1 ? voice[0] : voice };
  if (options.cues !== undefined) out.cues = typedCues(options.cues) ? wordsOf(options.cues).replace(/\s+/g, " ").trim() : fromStart(options.cues);
  if (options.script !== undefined) out.script = options.script === null ? null : /\n/.test(String(options.script)) ? wordsOf(options.script) : fromStart(options.script);
  if (options.video !== undefined) out.video = fromStart(options.video);
  if (options.music !== undefined) out.music = fromStart(options.music);
  if (options.hit !== undefined) out.hit = options.hit;
  if (options.length !== undefined) out.length = options.length;
  if (options.lead !== undefined && options.lead !== 0.2) out.lead = options.lead;
  if (options.gap !== undefined && options.gap !== 0.3) out.gap = options.gap;
  if (options.maxSpeed !== undefined && options.maxSpeed !== 1.1) out["max-speed"] = options.maxSpeed;
  if (options.duck !== undefined && options.duck !== 10) out.duck = options.duck;
  if (options.videoSound !== undefined) out["video-sound"] = options.videoSound;
  if (options.soundTracks) out["sound-tracks"] = tracksText(options.soundTracks);
  if (options.words !== undefined) out.words = fromStart(options.words);
  if (options.fps !== undefined && options.fps !== null) out.fps = options.fps;
  if (options.lufs !== undefined && options.lufs !== -16) out.lufs = options.lufs;
  if (Array.isArray(options.skip) && options.skip.length) out.skip = options.skip.join(",");
  if (options.noClean) out["no-clean"] = true;
  const run = { command: "fit", ...out, ...more };
  for (const k of ["video", "out"]) if (typeof more[k] === "string") run[k] = fromStart(more[k]);
  return run;
}

const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
// Up to `most` times as shown, each once: two clips in the same hundredth
// of a second read as one time.
function times(values, most = 3) {
  const shown = [];
  for (const t of values) {
    const s = sec(t);
    if (!shown.includes(s)) shown.push(s);
    if (shown.length === most) break;
  }
  return shown;
}

const LIMITS =
  "Classic filters take out steady noise, hum, rumble and harsh esses. Reverb, other voices, and music or other sounds under the voice change the way speech does, so they stay; steady music under the voice can read as a room, and noise reduction learned from it would take it down wherever it is soft, which `--skip denoise` leaves out. A take with any of them is better recorded again in a quieter, softer room, or put through a speech model made for it. Clipped peaks stay clipped too.";

// What an MP4 the run writes (`mp4`) leaves out of a file with subtitles: it
// holds the picture and one track of sound. Null when nothing is.
function streamsLine(name, info, mp4) {
  const subs = info.subtitles || 0;
  return subs ? `${mp4} holds the picture and one track of sound, without ${name}'s ${subs === 1 ? "subtitles" : `${subs} subtitle streams`}.` : null;
}

// The notes on the sound of a file with more than one track of it (see
// probe's `tracks`): which of them hold nothing, and which were taken, whether
// as the run was asked or as a player plays them, with the loudness of each of
// several. `has` is what took them, as "clean.mp4 has" or "the check read".
// `name` is a voice or a line the run was given beside the video, whose tracks
// --sound-tracks does not name: a clean of it takes others.
function tracksNotes(info, has, { name = null } = {}) {
  const t = info.tracks;
  if (!t) return [];
  const it = name || (info.video ? "the video" : "the recording");
  const begin = (text) => text.replace(/^the /, "The ");
  const notes = [];
  const give = name ? "clean it first with" : "give its number, as";
  const { others } = t;
  if (t.empty.length) notes.push(`Sound track${t.empty.length > 1 ? "s" : ""} ${inWords(t.empty)} of ${it} ${t.empty.length > 1 ? "hold" : "holds"} nothing.${!t.heard.length && others.length ? ` For another ${give} --sound-tracks ${others[0]}.` : ""}`);
  if (!t.heard.length) return notes;
  const which = tracksWords(t.heard, t.heard.length > 1 ? t.levels : null);
  // The second of them, which is the microphone's of a Mac's recorder, unless
  // nothing is heard in it.
  const one = t.heard.find((h, n) => n > 0 && (!t.levels || t.levels[n] !== null)) || t.heard[0];
  if (t.asked) notes.push(t.heard.length > 1 ? `${begin(has)} ${it}'s sound tracks ${which} as one, as --sound-tracks says.` : `${begin(has)} ${it}'s sound track ${which}, as --sound-tracks says.`);
  else if (t.heard.length > 1) notes.push(`${begin(it)} has ${t.of} sound tracks, and ${t.heard.length < t.of ? `${t.heard.length} of them` : t.of > 2 ? "they all" : "both"} play together: ${which}. ${begin(has)} them as one. For one alone ${give} --sound-tracks ${one.track}.`);
  else notes.push(`${begin(it)} has ${t.of} sound tracks, and ${has} one of them, ${which}.${others.length ? ` For another ${give} --sound-tracks ${others[0]}, or --sound-tracks ${[t.heard[0].track, others[0]].sort((a, b) => a - b).join(",")} for two as one.` : ""}`);
  if (t.late) notes.push(`${lateWords(t.late.tracks, t.late.till, it)}.`);
  return notes;
}
// What a refusal of a file with no voice in what was read of it says of its
// other tracks, "" where it has none. `beside` is a voice as `name` has it there.
function otherTracks(info, { beside = false } = {}) {
  const { others } = info.tracks || { others: [] };
  if (!others.length) return "";
  const read = [...info.tracks.empty, ...info.tracks.heard.map(({ track }) => track)].sort((a, b) => a - b);
  return `. Sound track${read.length > 1 ? "s" : ""} ${inWords(read)} of its ${info.tracks.of} ${read.length > 1 ? "were" : "was"} read: for another ${beside ? "clean it first with" : "give its number, as"} --sound-tracks ${others[0]}`;
}
// The tracks --sound-tracks named, as its text gives them.
const tracksText = (tracks) => tracks.map((n) => n + 1).join(",");
// What a fit with no video says of them.
const TRACKS_OF_NONE = "--sound-tracks takes sound tracks of the video the voice goes on, and this fit has none: give it with --video. To take those of the voice's own file, clean it with --sound-tracks first, and fit what that makes";

// The notes of a clean of a video's sound read on its timeline: where the
// file holds no sound (`gaps`, see ffmpeg's soundGaps, after its start),
// and where its picture ends (`end`) before the sound as read (`length`,
// voice.wav's). A gap that runs past the end of what was read, as where
// ffmpeg could not get the memory to fill a jump in a damaged file's times
// and went on, leaves the sound after it out of voice.wav, which ends
// inside it: the notes said that sound stayed in step and that voice.wav
// had all of it (item 13 of the v12 eighth rechecks). It is the first gap
// that runs past what was read, as the gaps are in order, and voice.wav
// holds none of the sound after it and none of the gaps after it: with two
// jumps, voice.wav ended inside the first, and the notes said it ended
// inside the last, that it had silence in both and that the sound ran on
// to where voice.wav ends (items 1, 7 and 9 of the v13 first rechecks). Null
// where there is nothing to say.
// Of a video that was cut (`cut`), the gaps are those the cuts left, at their
// times in voice.wav.
const cutAt = (gaps, length) => gaps.find((g) => g.to > length + 0.1) || null;
function gapsNote(gaps, length, { cut: wasCut = false } = {}) {
  if (!gaps.length) return null;
  const which = gaps.length === 1 ? `a gap of ${r2(gaps[0].to - gaps[0].from)} s at ${r2(gaps[0].from)} s` : `${gaps.length} gaps, ${r2(gaps.reduce((t, g) => t + g.to - g.from, 0))} s in all, the first at ${r2(gaps[0].from)} s`;
  const head = `${wasCut ? `Once cut, the sound has ${which} of voice.wav` : `The sound has ${which}`}, where the file holds no sound`;
  const cut = cutAt(gaps, length);
  if (!cut) return `${head}; voice.wav has silence there, so what comes after stays in step with the picture.`;
  const gap = gaps.length === 1 ? "that gap" : `the gap at ${r2(cut.from)} s`;
  if (!(cut.from < length)) return `${head}; voice.wav ends at ${sec(length)}, before ${gap}, so the sound after ${sec(length)} is not in voice.wav.`;
  if (gaps.length === 1) return `${head}; voice.wav has silence there, and ends at ${sec(length)}, inside that gap, so the sound after it is not in voice.wav.`;
  return `${head}; voice.wav has silence there up to its end at ${sec(length)}, inside ${gap}, so the sound after that gap is not in voice.wav.`;
}
function pictureEndNote(end, length, gaps = [], { cut: wasCut = false } = {}) {
  const cut = cutAt(gaps, length);
  if (wasCut) return `clean.mp4 ends with its picture at ${sec(end)}, and voice.wav runs on to ${sec(length)}${cut ? "" : ", with all of the sound that was not cut"}.`;
  return `The picture ends at ${sec(end)} and ${cut ? "voice.wav" : "the sound"} runs on to ${sec(length)}: clean.mp4 ends with the picture${cut ? "" : ", and voice.wav has all of the sound"}.`;
}
// The same where the sound runs on only for so long that clean.mp4 holds the picture's last
// frame under it, or its player does where this ffmpeg could not write that (`held`).
function pictureHeldNote(end, length, held, { cut: wasCut = false } = {}) {
  const way = held ? "" : " This ffmpeg has no way to write that into the file: Chrome shows that frame until the sound is over, and another player may not.";
  return wasCut ? `clean.mp4's picture ends at ${sec(end)} and its sound runs on to ${sec(length)}: its last frame is held to there.${way}` : `The picture ends at ${sec(end)} and the sound runs on to ${sec(length)}: clean.mp4 holds its last frame to there.${way}`;
}

// The note of a fit on a silent recording whose last screen only the file's
// length keeps up (see probe's `stands`): from where to where it stands, and
// whether mix.mp4's picture is as long as its sound (see mux's `until`).
function standsNote(name, from, to, held) {
  return `${name}'s last screen stands from ${sec(from)} to the end at ${sec(to)}, and only the length the file states says so. ${held ? "It stands to there in mix.mp4 too." : "This ffmpeg has no way to write that into mix.mp4, whose picture ends with its last frame: Chrome shows that frame until the sound is over, and another player may not."}`;
}

function clippingLine(clipping) {
  if (!clipping || !clipping.places) return null;
  return `The recording is clipped in ${plural(clipping.places, "place", "places")} (first at ${list(times(clipping.first, 5))}${clippedIn(clipping)}): the tops of those waves were lost when it was recorded, and no filter here brings them back. Record it again with the input level lower.`;
}

// The clipped places of a file (see scan's clipFinder) for the reports:
// how many, and for a file of more than two channels, read on each as
// recorded, which of its `count` channels they are in, from 1. Of a file
// whose sound is several tracks heard as one, which of those they are in.
function clippingOf(clips, count) {
  const channels = count > 2 && clips.length ? [...new Set(clips.flatMap((c) => c.channels || []))].sort((a, b) => a - b).map((c) => c + 1) : null;
  const tracks = [...new Set(clips.flatMap((c) => c.track || []))].sort((a, b) => a - b);
  return { places: clips.length, ...(channels ? { channels, of: count } : {}), ...(tracks.length ? { tracks } : {}) };
}

// Where clipped places are, in words behind their times: ", in channel 1 of 3",
// ", in sound track 2".
function clippedIn({ channels = null, of, tracks = null }) {
  if (channels) return `, in ${channels.length === 1 ? "channel" : "channels"} ${list(channels.map(String))} of ${of}`;
  return tracks ? `, in sound track${tracks.length > 1 ? "s" : ""} ${inWords(tracks)}` : "";
}

// How the sound of an MP4 a run wrote stands against -1 dBTP, in VOICE.md:
// how much lower than `of` (voice.wav, mix.wav) it is where it was lowered,
// and that the AAC in it keeps its true peak under -1 dBTP, as measured
// after the last encode, or where the tries to bring it under ran out
// (`over`, its true peak as measured), that it does not. Empty where it
// needed no lowering, its true peak under -1 dBTP as encoded.
function mp4Peak(lowered, over, of) {
  if (Number.isFinite(over)) return ` Its sound is ${lowered.toFixed(1)} dB lower than ${of}'s, and the AAC in it still has true peaks at ${dbtp(over)}, over -1 dBTP.`;
  return lowered > 0 ? ` Its sound is ${lowered.toFixed(1)} dB lower than ${of}'s, so the AAC in it keeps its true peak under -1 dBTP.` : "";
}

// Where the room tone was read, in a sentence: between the words, in a
// stretch at the edge of a take, in a fit's lines, or for digital silence,
// where it lies. Read at the edges, or with its level taken from a stretch
// there (see clean's edgeFloor), it says so as the run's note on it does
// (`notes`, see edgeNote), with that note's way out, a condition the run
// does not claim.
// Where the run said no place, every stretch it read the room in not lying
// before the first word or after the last of the speech it counts (see
// clean's edgeRead), the sentence gives none either: no note on it is there.
// The silence a voiceoverfit fit laid between its lines, read as a take's
// room, said once, plainly, in VOICE.md and CHECK.md (D11), in words that
// hold by construction: that silence is the fit's and no room, and a
// reading can take it for the room, whatever the take's own pauses held,
// where these said the room the reading found was that silence, false for
// a fit of text to speech, whose own pauses are digital silence too. Of a
// track read as a take, as one changed since the fit wrote it is (`of`
// null); `only` where it is all of the take's pauses; of a fit whose take
// held an earlier fit's lines, as its room the fit read (`of` "fit"), or
// in its lines (`of` "lines"); in the VOICE.md of a fit given such a take
// (`of` "take") or such line files (`of` "files", by name). Such a file
// holds that fit's lines: the fit's track, a copy of it, or what a clean
// made of it with its timing kept or cut, which is no fit's track (see
// voice-check's fromFit), where these words called each a fit's track.
// `sure` where it is known to by its mark, or by the report beside it and
// what it holds; where that report names it but it changed since and it
// carries no fit's mark, it can be another recording saved in its place,
// whose silence is its own, and that is said as can be, naming no report,
// as a clean's clean.json can be the one that names it.
function fitSilenceSaid({ only = false, of = null, sure = true, files = [], lines = [], lineFiles = false, many = false } = {}) {
  // What the report or mark says, and no more where that fit laid no
  // silence between lines: a fit that laid one line, as a report the kit
  // wrote that still vouches for the track gives the lines (`many` true
  // only where that report gives more than one, never by the fit's mark
  // alone, see voice-check's laidLinesOf, D26 of the v11 decisions), where
  // these named a fit as what laid the silence the reading found, a mute
  // inside that fit's one line (D22 of the v10 decisions, v10 round). Where they are all of the take's pauses, the
  // reading says that, whatever made them (`only`), where it said a fit
  // lays them between its lines.
  const take = sure ? "The take holds an earlier voiceoverfit fit's lines" : "The take can hold an earlier voiceoverfit fit's lines";
  if (only) return `${take}, and its only pauses are digital silence, so its room tone is not measured.`;
  // A fit of line files had no take: its line files held those lines
  // (`lineFiles`), where the words said the fit's take held them (v8 round),
  // one of them or more, in words that hold for one file or all of them,
  // where they said every line file held an earlier fit's lines, false of a
  // recording beside one fit's voice.wav, whose room sat 17 dB under the
  // voice.
  const heldFiles = sure ? "One or more of the fit's line files held an earlier voiceoverfit fit's lines" : "One or more of the fit's line files can have held an earlier voiceoverfit fit's lines";
  const heldTake = sure ? "The fit's take held an earlier voiceoverfit fit's lines" : "The fit's take can have held an earlier voiceoverfit fit's lines";
  if ((of === "fit" || of === "lines") && !many) return `${lineFiles ? heldFiles : heldTake}.`;
  if (of === "fit" && lineFiles) return sure ? "One or more of the fit's line files held an earlier voiceoverfit fit's lines: the silence between them is such a fit's, not those files' room, and the fit can have taken it for the room." : "One or more of the fit's line files can have held an earlier voiceoverfit fit's lines: the silence between them can be such a fit's, not those files' room, and the fit can have taken it for the room.";
  if (of === "fit") return sure ? "The fit's take held an earlier voiceoverfit fit's lines: the silence between them is that earlier fit's, not the take's room, and the fit can have taken it for the room." : "The fit's take can have held an earlier voiceoverfit fit's lines: the silence between them can be that fit's, not the take's room, and the fit can have taken it for the room.";
  if (of === "lines" && lineFiles) return sure ? "One or more of the fit's line files held an earlier voiceoverfit fit's lines: this track's lines can hold the silence such a fit laid between them, not those files' room, and this reading can take it for the room." : "One or more of the fit's line files can have held an earlier voiceoverfit fit's lines: this track's lines can hold the silence such a fit laid between them, not those files' room, and this reading can take it for the room.";
  if (of === "lines") return sure ? "The fit's take held an earlier voiceoverfit fit's lines: this track's lines can hold the silence that earlier fit laid between them, not the take's room, and this reading can take it for the room." : "The fit's take can have held an earlier voiceoverfit fit's lines: this track's lines can hold the silence that fit laid between them, not the take's room, and this reading can take it for the room.";
  if (of === "take") return !many ? `${take}.` : sure ? "The take holds an earlier voiceoverfit fit's lines: the silence between them is that fit's, not the take's room, and this reading can take it for the room." : "The take can hold an earlier voiceoverfit fit's lines: the silence between them can be that fit's, not the take's room, and this reading can take it for the room.";
  if (of === "files") {
    // By line where the files share a name (see fitMarkdown).
    const one = (lines.length ? lines.length : files.length) <= 1;
    const which = lines.length ? `${one ? "The file of line" : "The files of lines"} ${list(lines.map(String))}` : `${one ? "Line file" : "Line files"}${files.length ? ` ${list(files.map(named))}` : ""}`;
    const held = `${which} ${one ? (sure ? "holds" : "can hold") : sure ? "hold" : "can hold"} ${one ? "an earlier voiceoverfit fit's lines" : "earlier voiceoverfit fits' lines"}`;
    return !many ? `${held}.` : `${held}: the silence between them ${sure ? "is" : "can be"} ${one ? "that fit's" : "those fits'"}, not ${one ? "its" : "their"} room, and this reading can take it for the room.`;
  }
  // A track read as a take, known to come from a fit: where that fit laid
  // one line, no more than that it holds that fit's lines.
  if (!many) return `${take}.`;
  // What a clean cut in time made of a fit of line files' track, read as a
  // take (`lineFiles`): that fit had no take, where these words named its
  // take's room (v8 round).
  if (lineFiles) return sure ? "The silence between its lines is digital silence a voiceoverfit fit laid there, not the room of the line files that fit was made of, and this reading can take it for the room." : "The silence between its lines can be digital silence a voiceoverfit fit laid there, not the room of the line files that fit was made of, and this reading can take it for the room.";
  // Any other track read as a take, a fit's track changed since among them,
  // whose maker this reading does not know to have had a take or line
  // files: words that hold for both, where "not the take's room" was said
  // of a fit of line files changed in place, which had no take (item 9 of
  // the v8 rechecks).
  return sure ? "The silence between its lines is digital silence a voiceoverfit fit laid there, not the room of the take or line files that fit was made of, and this reading can take it for the room." : "The silence between its lines can be digital silence a voiceoverfit fit laid there, not the room of the take or line files that fit was made of, and this reading can take it for the room.";
}

// Digital silence is no room, whatever made it: the sentence says what the
// take's quiet stretches hold, and that no room can be heard in them, where
// it said the room tone was that silence, which a copy of what a clean cut
// in time made of a fit's track, its pauses the silence that fit laid
// between its lines over a room 26 dB under the voice, was said to have
// (D17 of the v9 decisions).
function roomSentence(where, recorded, notes = []) {
  if (recorded <= -100) return where === "ends" ? "The voice fades into digital silence at both ends, so no room can be heard there." : where === "between" || where === "lines" ? "The pauses between the words are digital silence, so no room can be heard in them." : "The take's quiet stretches are digital silence, so no room can be heard in them.";
  if (where === "edges") {
    const note = Array.isArray(notes) ? notes.find((n) => typeof n === "string" && n.startsWith(`${EDGE_READ}. `)) : undefined;
    if (!note) return "The room tone is the level of the take's quiet stretches.";
    return `The room tone is the level of the quiet stretch before the first word or after the last. ${note.slice(EDGE_READ.length + 2)}`;
  }
  if (where === "lines") return "The room tone is the level of the steady pauses inside the lines.";
  return "The room tone is the level of the quiet stretches between the words.";
}

// Digital silence as recorded beside what check of voice.wav reads in the
// voice.wav a clean or a fit wrote (`after`, dB at the new loudness, at most
// -100 for digital silence, null where check does not measure it), where
// that is not digital silence: both, each said with what it was read in,
// and never a label check contradicts (D23 of the v10 decisions), where
// VOICE.md gave digital silence after by a bound of the run's own while
// check of that voice.wav read a room at -91 dBFS and passed it, and a fit
// gave what it read in its cleaned take.
function silenceAfter(where, after) {
  const said = roomSentence(where, -120);
  if (Number.isFinite(after) && after <= -100) return said;
  return `As recorded, ${said[0].toLowerCase()}${said.slice(1)} ${Number.isFinite(after) ? `Check of voice.wav reads its room tone at ${dbfs(after)}.` : "In voice.wav its room tone is not measured."}`;
}

// The After of a room tone row, what check of the voice.wav a clean or a fit
// wrote reads there (D23 of the v10 decisions): a level, digital silence,
// or none measured.
// `digital`, whether that reading is digital silence, -100 dB or under but
// for a fit's reading of a take whose room it read at a level as recorded,
// which check gives as that level (D25 of the v11 decisions).
const afterCell = (after, digital = Number.isFinite(after) && after <= -100) => (!Number.isFinite(after) ? "not measured" : digital ? "digital silence" : `${Math.round(after)} dBFS`);

// What After is beside the take's room tone, in the sentence under the
// table, as check of voice.wav reads it (D23).
// `unread`: the ffmpeg in use would not open the voice.wav the run wrote,
// so nothing was read of it (see voice-check's roomReadOf), where this said
// check of voice.wav does not measure the room tone, which another ffmpeg's
// check of it does.
const checkedAfter = (after, digital = Number.isFinite(after) && after <= -100, unread = false) => (unread ? "and voice.wav was not read back to measure it, as a note below says" : !Number.isFinite(after) ? "and check of voice.wav does not measure the room tone" : digital ? "and check of voice.wav reads its quiet stretches as digital silence, in which no room can be heard" : "beside the room tone check of voice.wav reads");

// The note of a clean or a fit whose voice.wav the ffmpeg or ffprobe in
// use will not open, as one kept to formats without WAV (see voice-check's
// roomReadOf): which of them refused it (`tool`, as the call says), what
// that leaves not measured, the hum where the run reports one (`hum`),
// "after" for a clean (`after`), and what a check of voice.wav needs, both
// of them opening WAV (v12 fifth round, item 0 of the v12 fourth rechecks:
// such a clean and fit stopped with exit code 1, where a0b6d21 wrote them;
// v12 sixth round, item 4 of the v12 fifth rechecks: an ffprobe kept so was
// said to be the ffmpeg).
const unreadNote = ({ hum = false, after = true, tool = "ffmpeg" } = {}) => `The ${tool === "ffprobe" ? "ffprobe" : "ffmpeg"} this run uses will not open WAV, as its whitelist of formats leaves it out ("Format not on whitelist"), so voice.wav was not read back to measure it: its room tone${hum ? " and its hum" : ""}${after ? " after" : ""} ${hum ? "are" : "is"} not measured, and a check of voice.wav needs an ffmpeg and an ffprobe that open WAV.`;

// Whether what a clean's or a fit's Room tone row says of a room that changes
// level (see roomChange) goes after After: where check of voice.wav reads it
// within 3 dB of the part the run read it in once cleaned (`cleanedTake`,
// a fit's `roomAfter`), as check's own row holds it to that part; else it
// goes after Before, which is that part's, where it was said after a
// figure check read in the other part (D23 of the v10 decisions: -41 dBFS
// after "where it is quieter", the quieter part reading -65 once cleaned).
function roomPartAfter(room, own = room && room.cleanedTake) {
  return Boolean(room) && Number.isFinite(room.after) && room.after > -100 && Number.isFinite(own) && own > -100 && Math.abs(room.after - own) <= 3;
}

// The note on a room read at a take's edges, in the quiet stretch before its
// first word or after its last, or with its level taken from such a stretch
// (see clean's edgeRead), on every clean and fit that read it there: where
// it was read, and one way out, a condition the run does not claim, as that
// stretch can be a recorder's near silence before the room comes in, or a
// quieter room. No reason why it was read there: "as the take has none
// between its words" was false where the room reading's words end before
// those check counts. The level of the pauses between the words held
// against that stretch, which said how far over it they sat, is not read:
// an edit's mutes, the frames of a word at a pause's edge, a hum's notches
// and line files each bent it, and it read nothing the run goes by.
const EDGE_READ = "The room tone was read in the quiet stretch before the first word or after the last";
function edgeNote({ again = "clean", video = false } = {}) {
  return `${EDGE_READ}. ${edgeWay({ again, video })}`;
}

// That way out: trim the stretch off and run again (`again`, "clean", "fit"
// or "check"), off the take (`take`) where the run was of a file made from
// it, off line files (`files`, how many), or for a video's sound, which goes
// with its picture, out of both with --cut, or off its sound alone, cleaned
// on its own.
function edgeWay({ again = "clean", files = 0, take = false, video = false } = {}) {
  const cond = "Where that stretch is a recorder's near silence and not the room";
  if (video) return `${cond}, cut it out of the video with clean's --cut, picture and sound together, or clean the video's sound alone with that stretch trimmed off.`;
  return `${cond}, trim it off${files > 1 ? " those files" : files === 1 ? " that file" : take ? " the take" : ""} and ${again} again.`;
}

// Whether a note is the one on a room read at the edges (see edgeNote), for
// one take or for line files, which VOICE.md's room sentence gives.
const isEdgeNote = (n) => typeof n === "string" && (n.startsWith(EDGE_READ) || /^Line files? .+?: the room tone was read in the quiet stretch before the first word or after the last\./s.test(n));

// What a noise reduction learned in one stretch leaves, said wherever one
// ran. The other part comes down too, by another amount: over a room that
// steps up 10 dB part way, the part it was learned in 22 dB and the louder
// part about 5, where this said the other part kept its level.
const ROOM_CHANGES = "The room is read near the take's quietest moments, and the noise is learned in one stretch of it, so where a room changes level during the take, the part it was learned in and the other come down by different amounts.";
// The same for line files, each cleaned alone.
const ROOM_CHANGES_FILES = "Each line file's room is read near its quietest moments, and its noise is learned in one stretch of it, so where a room changes level during a file, the part it was learned in and the other come down by different amounts.";

// A cut of the stretch before the first word or after the last as the
// Cuts table names it: where it is, and how far under the voice and over
// or under the room tone its loudest moment sat as recorded (`under`,
// `overRoom`), or that it was digital silence. Music that stands only a few
// dB over the room, as a soft bed does, is cut with the room there: the
// 7.39 s of a bed after a real voice's last word rose 3 dB over the room
// tone, and on ffmpeg 4.4 the 6 s of one before its first word 7, where the
// second of the room alone there rose 1. A fade, or the near silence a
// recorder leaves at a take's ends, sits under the room tone, where this
// said it was within a dB of it 6 to 22 dB under it. Over a hum it is held
// to the room as read with the hum's lines (`withHum`), as that moment is.
function endCut(x) {
  const where = x.kind === "head" ? "before the first word" : "after the last word";
  if (x.silent) return `${where}, digital silence`;
  if (!Number.isFinite(x.under)) return where;
  const tone = x.withHum ? "the room tone with its hum" : "the room tone";
  const over = !Number.isFinite(x.overRoom) ? "" : x.overRoom >= 1 ? ` and ${Math.floor(x.overRoom)} dB over ${tone}` : x.overRoom > -1 ? `, within a dB of ${tone}` : `, ${Math.floor(-x.overRoom)} dB under ${tone}`;
  return `${where}, its loudest moment ${x.under >= 1 ? `${Math.floor(x.under)} dB under the voice` : "as loud as the voice"}${over}`;
}

// What became of the edges of the stretches a clean's --cut asked out, by its
// clean.json (`c`): `moved`, those that went more than a tenth of a second
// from the time asked to a pause near it, and `open`, those no pause was found
// near, each { of, side, asked, at, words }: the stretch, its start or its end,
// the time asked and the one it went to, and the words beside it where a words
// file gave them. An edge at the take's own start or end is neither.
function askedEdges(c) {
  const moved = [];
  const open = [];
  for (const s of (c.asked || []).filter((x) => x.from !== null)) {
    for (const [key, side] of [["from", "start"], ["to", "end"]]) {
      const edge = { of: s, side, asked: s.asked[key], at: s[key], words: (s.words && s.words[key]) || null };
      if (s.edges[key]) open.push(edge);
      else if (edge.asked !== null && Math.abs(edge.at - edge.asked) > 0.1 + 1e-6 && edge.at > 0 && edge.at < c.length.before - 0.001) moved.push(edge);
    }
  }
  return { moved, open };
}

// The cuts clean made by itself in a cut video's picture, the longest first:
// what was shown there is gone too, so a person looks at them. One that was
// asked out is what the person wanted gone, and --keep cannot hold it, and
// where one lies past the picture's end (`shown` false) nothing was shown.
const longestCuts = (c) => c.cuts.filter((x) => x.kind !== "asked" && x.shown !== false).sort((x, y) => y.seconds - x.seconds);

// Stretches as a person writes them, three by themselves and more as the first
// and the last of so many.
function stretchesSaid(stretches) {
  const { onClock } = require("./stretches");
  const said = stretches.map((s) => onClock({ from: s.from, to: s.to === null ? Infinity : s.to }));
  return said.length > 3 ? `${said.length} stretches from ${said[0]} to ${said[said.length - 1]}` : list(said);
}

// The stretches asked out that a cut of the kind asked holds, and which of
// their edges moved.
function askedIn(x, c, moved) {
  const of = c.asked.filter((s) => s.from !== null && s.from >= x.from - 0.0015 && s.to <= x.to + 0.0015);
  return { of, went: moved.filter((e) => of.includes(e.of)) };
}
const wentTo = (e) => `moved from ${sec(e.asked)} to ${sec(e.at)}`;
// How many moved edges a row of the Cuts table takes: more of them stand
// under it (see askedLines).
const IN_ROW = 4;

// A cut of the kind asked, as the Cuts table names it: as it was asked, the
// edges that moved, and what clean cut by itself beside the stretches in it,
// and between them.
function askedCut(x, c, moved) {
  const { of, went } = askedIn(x, c, moved);
  const said = went.map((e) => `${of.length > 1 ? `the ${e.side} of ${stretchesSaid([e.of.asked])}` : `its ${e.side}`} ${wentTo(e)}`);
  const own = of.length ? x.seconds - of.reduce((t, s) => t + s.to - s.from, 0) : 0;
  return `asked as ${stretchesSaid(of.map((s) => s.asked))}${went.length > IN_ROW ? `, ${went.length} edges moved to a pause, as listed below` : went.length ? `, ${list(said)}` : ""}${own > 0.0055 ? `; ${sec(own)} beside ${of.length > 1 ? "or between them" : "it"} went as clean cuts by itself` : ""}`;
}

// What the Cuts table cannot say of the stretches asked out, a line for each:
// those of which nothing was cut, those that became one cut, the edges that
// moved where a row holds too many of them, and the edges no pause was found
// near, between the words a words file gave.
function askedLines(c, open, moved) {
  const lines = [];
  for (const s of c.asked) {
    if (s.from !== null) continue;
    lines.push(`Of ${stretchesSaid([s.asked])} nothing was cut, as too little of it lies clear of the words beside it. The nearest pauses are ${list(s.near.map((p) => `${sec(p.from)} to ${sec(p.to)}`))}.`);
  }
  const cut = c.asked.filter((s) => s.from !== null);
  cut.forEach((s, i) => {
    if (i && s.from - cut[i - 1].to < 0.0015) lines.push(`${stretchesSaid([cut[i - 1].asked])} and ${stretchesSaid([s.asked])} came to touch, with only silence between them, so they are one cut.`);
  });
  for (const x of c.cuts.filter((y) => y.kind === "asked")) {
    const { of, went } = askedIn(x, c, moved);
    if (went.length <= IN_ROW) continue;
    for (const s of of) {
      const edges = went.filter((e) => e.of === s);
      if (edges.length) lines.push(`${stretchesSaid([s.asked])}: ${list(edges.map((e) => `its ${e.side} ${wentTo(e)}`))}.`);
    }
  }
  const beside = (w) => (!w ? "" : w[0] !== null && w[1] !== null ? `, between ${named(w[0].slice(0, 40))} and ${named(w[1].slice(0, 40))}` : w[0] !== null ? `, after ${named(w[0].slice(0, 40))}` : w[1] !== null ? `, before ${named(w[1].slice(0, 40))}` : "");
  for (const s of new Set(open.map((e) => e.of))) {
    const edges = open.filter((e) => e.of === s);
    lines.push(`${stretchesSaid([s.asked])}: no pause was found within reach of ${list(edges.map((e) => `its ${e.side} at ${sec(e.at)}${beside(e.words)}`))}, so the cut may go into a word: listen there.`);
  }
  return lines;
}

// What the Room tone row of clean's VOICE.md and its summary, and a fit's,
// add where the room changes level part way (`changesAt`, `changes`, see
// clean's levelChange): the part their figures are, when it changes, in
// seconds of the take, and how the other part fared, and in a fit, which
// lines lie over the louder part (`louderLines`), where they gave the
// quieter part's -44 to -65 dBFS alone and its louder part came down
// about 5 dB (q10 on ffmpeg 8).
// A louder part that lay inside pauses a clean cut (`louderCut`), or that no
// line of a fit lies over (`louderLines` empty), is not in what the run
// made, and the row says so, where it said that part came down less. One
// the cuts cut into or moved (`louderLeft`) says how long what stays of it
// is and where it is in voice.wav, which the take's times do not lead to.
function roomChange(room) {
  if (!room || !Number.isFinite(room.changesAt)) return "";
  const when = changesSaid(room);
  const none = Array.isArray(room.louderLines) && !room.louderLines.length;
  const lines = Array.isArray(room.louderLines) && room.louderLines.length ? linesSaid(room.louderLines) : null;
  const gone = room.louderCut === true ? (room.louderEnd === true ? ", all of its louder part in what was cut, the end of the take included" : ", all of its louder part inside a pause that was cut") : none ? ", and no line lies over its louder part" : null;
  const left = !gone && leftOf(room.louderLeft) ? `; ${leftSaid(room.louderLeft, "voice.wav")}` : "";
  if (room.learnedIn === "louder") return `, where it is louder, the noise learned there; ${when}${gone || left}`;
  return `, where it is quieter; ${when}${gone || `, ${lines ? `so ${lines} ${room.louderLines.length === 1 ? "lies" : "lie"} over its louder part, which came down less` : "and its louder part came down less"}${left}`}`;
}

// What a clean's cuts left of a louder part, as its clean.json gives it
// ({ seconds, at, more, upTo }, see voice-clean's louderLeft), or null: a
// file from anyone says nothing it does not hold. Up to three places, of
// any length.
function leftOf(left) {
  const num = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1e5;
  return left && typeof left === "object" && num(left.seconds) && left.seconds > 0 && Array.isArray(left.at) && left.at.length && left.at.length <= 3 && left.at.every(num) ? { seconds: left.seconds, at: left.at, ...(left.more === true ? { more: true } : {}), ...(left.upTo === true ? { upTo: true } : {}) } : null;
}

// What stays in words: "0.22 s of it stays, at 16.82 s of voice.wav", where
// it stays in more than three places, that it does, and where the room
// changed in a range the reading gives, at most that much ("up to").
const leftSaid = (left, of) => `${left.upTo ? "up to " : ""}${left.seconds.toFixed(2)} s of it stays, at ${list(times(left.at))} of ${of}${left.more ? ", and in more places after those" : ""}`;

// When a room that changes level part way does so, in seconds of the take
// (see clean's levelChange): "it gets louder at 7.57 s of the take", or
// "louder at 8.98 s and quieter at 17.02 s", and where the reading took
// more than half a second to go from one level to the other, "between"
// the ends of that stretch, as over a sentence the room changed under.
// A report of a run before these were written gives the first time alone.
function changesSaid(room, subject = "it") {
  const ok = (c) => c && typeof c === "object" && Number.isFinite(c.at) && (c.till === undefined || Number.isFinite(c.till));
  const changes = Array.isArray(room.changes) && room.changes.length && room.changes.every(ok) ? room.changes : null;
  if (!changes) return `${subject} changes level at ${sec(room.changesAt)} of the take`;
  return `${subject} gets ${list(changes.map((c) => `${c.up ? "louder" : "quieter"} ${c.till !== undefined ? `between ${sec(c.at)} and ${sec(c.till)}` : `at ${sec(c.at)}`}`))} of the take`;
}

// Lines by their numbers: "line 2", "lines 2 and 3", "lines 2 to 6" where
// they run on, else "lines 1, 3 and 5".
function linesSaid(ns) {
  const n = [...new Set(ns)].sort((x, y) => x - y);
  if (n.length === 1) return `line ${n[0]}`;
  if (n.length > 2 && n[n.length - 1] - n[0] === n.length - 1) return `lines ${n[0]} to ${n[n.length - 1]}`;
  return `lines ${list(n.map(String))}`;
}

// Why a take's room tone is not measured where it shows no stretch to read
// it in, in words that hold whatever lies before its first word and after
// its last: no pause between the words is long enough, and the stretches
// there were not read as its room, as a recorder's near silence a little
// past the bound, before a take with no pause, keeps them from being (see
// scan's nearEdges), where it said only that no pause was long enough of a
// take with a second of its room before its first word.
const NOT_READ = "The take has no pause between its words long enough to hear the room in, and the stretches before its first word and after its last were not read as its room, so its room tone is not measured.";

// How long a quiet stretch the room is read in lasts at the least, s (see
// scan's quietRuns). Where a pause that long lies between the words, as
// the run reads them, a room tone not measured is said so alone, with no
// reason that says no pause is long enough, a consistency gate between two
// values the run has (D18 of the v9 decisions): over the pauses a clean
// leaves of a take that held a DC offset alone in them, near -93 dBFS, the
// reports gave that reason beside a longest pause of 14.08 s.
// A pause's length is taken to the hundredth, as the longest pause rows give
// it, so a pause those rows give as 0.25 s is one, where 25 frames of 10 ms
// came to 0.2499... s and check gave the reason beside its own row of
// 0.25 s (v9 round).
const STRETCH = 0.25;
const pausedFor = (pauses) => Array.isArray(pauses) && pauses.some((p) => p && r2(p.to - p.from) >= STRETCH);
// How far a line's span, as a fit's cues.json or its mark gives the lines,
// may reach into a pause that is still a gap between lines where the fit
// placed them, s: a line's margin around its words (see check's longest
// pause row).
const GAP_INTO = 0.1;
// Whether a pause of STRETCH seconds or more lies inside a fit's line, as
// one a line's span reaches more than GAP_INTO seconds into, which the
// longest pause row then does not call a gap the fit placed: where one
// does, no report of that fit's track says no pause inside a line is long
// enough to hear the room in, nor to learn its sound from, a consistency
// gate between two values the run has, as D18 of the v9 decisions put on a
// take (v9 round: check of a fit's track whose one line held a pause of
// 0.42 s gave that reason beside it, and so did the note of a clean of
// it, beside its own longest pause of 0.41 s).
const pausedInLines = (pauses, lines) => Array.isArray(pauses) && Array.isArray(lines) && pauses.some((p) => p && r2(p.to - p.from) >= STRETCH && lines.some((l) => l && Math.min(l.to, p.to) - Math.max(l.from, p.from) > GAP_INTO));
const NOT_MEASURED = "The take's room tone is not measured.";

// What became of the picture of a clean's clean.mp4 (`video`, its clean.json's),
// for VOICE.md and the summary.
function pictureHow(video) {
  if (video.cut) return `encoded anew with ${video.encoder} at ${Math.round((100 * video.rate[0]) / video.rate[1]) / 100} frames a second, as a cut asks for${video.hdr ? ", its HDR colors turned into ordinary ones" : ""}`;
  return video.picture === "copied" ? "copied as it was" : `encoded again with ${video.picture}, since it cannot be copied into an MP4 as it was`;
}

// `inLine`: a pause of 0.25 s or more lies inside a line of the fit's track
// that was cleaned (see clean's inLinePause). `after`: check's reading of
// the room of the voice.wav the clean wrote as it read it, dB, at most -100
// for digital silence, null where not measured, which clean.json keeps to
// the tenth (`room.after`): shown rounded once, as check's row shows it.
// `recorded`: the take's room as read, which clean.json keeps to the tenth
// (`room.recorded`), shown rounded once too, as check of the take shows it.
// `unread`: the ffmpeg in use would not open that voice.wav (see
// checkedAfter).
function cleanMarkdown(given, { inLine = false, after: roomAfter = given.room.after, recorded: roomRecorded = given.room.recorded, unread = false } = {}) {
  // The names in it as its sentences write them (see named).
  const c = { ...given, input: named(given.input), fillers: given.fillers ? { ...given.fillers, file: named(given.fillers.file) } : given.fillers };
  const lines = [];
  lines.push(`# ${c.input} cleaned`, "");
  const shorter = c.length.after < c.length.before - 0.01 ? ` (it was ${sec(c.length.before)})` : "";
  // A take under 0.4 s has no integrated loudness; it was leveled by its power.
  const est = c.loudness.estimated && c.loudness.after.integrated === null ? c.loudness.estimated : null;
  const level = Number.isFinite(c.loudness.after.integrated) ? `, at ${lufs(c.loudness.after.integrated)} with true peaks at ${dbtp(c.loudness.after.truePeak)}` : est ? `, at about ${Math.round(est.after)} LUFS by its power (it is too short for an integrated loudness) with true peaks at ${dbtp(c.loudness.after.truePeak)}` : "";
  const how = c.video ? pictureHow(c.video) : "";
  // Where clean.mp4 ends, and no more: the notes say what voice.wav holds
  // of the sound past it, where the opening said voice.wav had all of it
  // of a voice.wav that ended inside a jump in the sound's times, which
  // the notes said it did not (item 0 of the v13 first rechecks).
  const mp4 = !c.video ? "" : c.video.still ? ` \`clean.mp4\` is the still picture of ${c.input} with this sound under it, as long as voice.wav; the picture was ${how}.` : ` \`clean.mp4\` is the video${c.video.cut ? ", cut in the same places," : ""} with this sound under it${c.video.ends !== undefined ? `, and ends with its picture at ${sec(c.video.ends)}` : ""}; its picture was ${how}.`;
  lines.push(`\`voice.wav\` is ${sec(c.length.after)} long${shorter}, 48 kHz, the voice on both channels${level}.${mp4}${c.video ? mp4Peak(c.video.lowered, c.video.over ? c.video.truePeak : null, "voice.wav") : ""}`, "");
  if (c.loudness.after.integrated !== null && c.loudness.after.integrated < c.loudness.target - 0.5) lines.push(`The loudness stopped at ${lufs(c.loudness.after.integrated)}, short of ${c.loudness.target}: any louder and the peaks would pass -1 dBTP.`, "");

  lines.push("## Before and after", "", "| | Before | After |", "| --- | --- | --- |");
  const short = "too short to measure";
  lines.push(`| Loudness | ${est && c.loudness.before.integrated === null ? short : lufs(c.loudness.before.integrated)} | ${est ? `about ${Math.round(est.after)} LUFS by its power` : lufs(c.loudness.after.integrated)} |`);
  lines.push(`| True peak | ${dbtp(c.loudness.before.truePeak)} | ${dbtp(c.loudness.after.truePeak)} |`);
  // After is what check of voice.wav reads there, a level, digital silence
  // or none measured, by check's own code with this clean.json beside it
  // (D23 of the v10 decisions), where it was this clean's reading of the
  // same stretches of the cleaned take, -71 dBFS beside check's -89 of a
  // voice.wav nothing was cut from. Digital silence is no room tone: its
  // row is named for where it lies, and none is given where this clean
  // read nothing, as of a fit's track whose lines hold no pause, whose
  // digital silence is the fit's reading of the take or its line files
  // (`byFit`), where the row gave that reading before and after as the
  // room tone (D17). Where the room changes level, what the row says of it
  // goes beside the figure it is said of (see roomPartAfter). Before is
  // digital silence only where the take's own reading took its pauses for
  // no sound (see leveled), where a quiet room the loudness asked for
  // brought under -100 dBFS was called digital silence before (D25 of the
  // v11 decisions).
  const change = roomChange(c.room);
  const changeAfter = roomPartAfter(c.room);
  const silentBefore = silentAsRecorded(c.room.before, c.room.recorded);
  if (silentBefore) {
    if (!c.room.byFit) lines.push(`| Quiet stretches | digital silence | ${afterCell(roomAfter)} |`);
  } else if (c.room.before !== null) lines.push(`| ${Number.isFinite(roomAfter) && roomAfter <= -100 ? "Quiet stretches" : "Room tone at the new loudness"} | ${leveled(c.room.before, c.room.recorded)}${changeAfter ? "" : change} | ${afterCell(roomAfter)}${changeAfter ? change : ""} |`);
  // The hum after as check of voice.wav hears it: its level, with its base
  // where that is not the row's (`afterBase`), none found by a search that
  // counts, not measured where none could, or, where this clean notched
  // none of it, left in.
  if (c.hum) lines.push(`| ${c.hum.base} Hz hum | ${dbfs(c.hum.before)} | ${Number.isFinite(c.hum.after) ? `${otherHum(c.hum.afterBase, c.hum.base)}${dbfs(c.hum.after)}` : !c.hum.notched.length ? "left in" : c.hum.afterNotMeasured ? "not measured" : "not found"} |`);
  // No pause between the words, as check says of such a take.
  const pause = (t) => (t > 0 ? sec(t) : "none");
  // Where no pause could be told from the steady sound under the words, the
  // longest pause after is the take's own as check reads it: none was cut,
  // and a raised tempo plays it that much faster.
  const faster = c.fit && c.fit.tempo > 1.0005 ? `${((c.fit.tempo - 1) * 100).toFixed(1)} % faster` : null;
  lines.push(`| Longest pause | ${pause(c.pauses.longestBefore)} | ${pause(c.pauses.longestAfter)}${c.pauses.asChecked ? (faster ? `, the take's own played ${faster}` : ", as in the take") : ""} |`);
  lines.push(`| Length | ${sec(c.length.before)} | ${sec(c.length.after)} |`, "");
  const askedOut = (c.asked || []).filter((s) => s.from !== null);
  if (askedOut.length) lines.push("Before is what `--cut` left of the take, but for its length: what was asked out counts in no other number.", "");
  if (c.pauses.asChecked) lines.push(`No pause was cut, so the longest pause after is the take's own, as check reads the take${faster ? `, played ${faster}` : ""}: check of voice.wav itself reads no pause between the words, since they rise less than 12 dB over the steady sound under them once cleaned and compressed.`, "");
  // A take's digital silence can be a gate's; line files' is a model's,
  // those of a gate being too short to tell (see the fit's roomsSilent).
  // The silence a voiceoverfit fit laid between its lines, read as the
  // room, is said so once, plainly, with why the track was read as a take
  // where it changed since (see voice-clean's fitSilence).
  if (c.room.fitSilence) lines.push(`${c.room.changedSince ? `${c.input} ${c.room.keptNoSum ? `is named by a ${c.room.changedSince} that keeps no size and hash of it` : `has changed since voiceoverfit wrote it, as the size and hash its ${c.room.changedSince} keeps tell`}, so it was cleaned as ${c.video && !c.video.still ? "any video's sound is, not by that report" : "a take"}. ` : ""}${fitSilenceSaid({ only: Boolean(c.room.onlySilence), of: c.room.byFit ? "fit" : c.room.inLines ? "lines" : null, sure: c.room.fitSilence === "laid", lineFiles: c.room.byFit === "line files" || c.room.fitFiles === true, many: c.room.laidLines > 1 })} Loudness is measured on the voice as it comes out of two speakers.`, "");
  // A fit's track whose lines hold no pause this clean read the room in:
  // what it read and no more, no pause inside a line long enough to hear
  // the room in only where none of 0.25 s or more lies there (see clean's
  // inLinePause), and no reason it cannot read in the track, as the note
  // below has it (D21 of the v10 decisions): it said the fit read the take's
  // pauses, or the line files' words, as digital silence, which the fit's
  // cues.json says and the track does not show.
  else if (c.room.byFit) lines.push(`${inLine ? "The room tone is not measured." : "No pause inside a line here is long enough to hear the room in, so the room tone is not measured."} Loudness is measured on the voice as it comes out of two speakers.`, "");
  // Keyed on the take's own reading, as its row is, so the two agree (D25).
  else if (c.room.before !== null) lines.push(`${silentBefore ? silenceAfter(c.room.where, roomAfter) : roomSentence(c.room.levelFrom === "edges" ? "edges" : c.room.where, c.room.recorded, c.notes)}${silentBefore ? "" : ` As recorded it was ${dbfs(roomRecorded)}; the table shows it as it would be at the new loudness had only the level changed, ${checkedAfter(roomAfter, undefined, unread)}.`}${c.room.underWords !== undefined ? ` A sound sits under the words at about ${dbfs(c.room.underWords)}, as a note below says.` : ""}${c.denoise && !c.denoise.left ? ` ${ROOM_CHANGES}` : ""} Loudness is measured on the voice as it comes out of two speakers.`, "");
  else if (c.room.bed !== undefined) lines.push("The quiet moments between the words hold music or another sound under the voice, as the notes say, so the room tone is not measured. Loudness is measured on the voice as it comes out of two speakers.", "");
  else if (c.room.onlySilence) lines.push("The take's only pauses are digital silence, so its room tone is not measured. Loudness is measured on the voice as it comes out of two speakers.", "");
  else lines.push(`${c.pauses.longestBefore >= STRETCH ? NOT_MEASURED : NOT_READ} Loudness is measured on the voice as it comes out of two speakers.`, "");

  lines.push("## What was done", "");
  const steps = [...c.steps];
  if (c.channels.used !== "mono" && c.channels.used !== "both") steps.unshift(`Used ${c.channels.used === "difference" ? "the two channels with one turned over" : `the ${c.channels.used} channel alone`}.`);
  const pauses = c.cuts.filter((x) => x.kind === "pause");
  const ends = c.cuts.filter((x) => x.kind === "head" || x.kind === "tail");
  const holds = c.settings && c.settings.keep ? require("./stretches").readStretches("--keep", [c.settings.keep]).stretches : [];
  if (askedOut.length) steps.push(`Cut ${stretchesSaid(askedOut.map((s) => s.asked))} out, as asked.`);
  // Where the run cut nothing by itself a note says --keep changed nothing.
  if (holds.length && !c.notes.some((n) => /^--keep holds stretches out of what clean cuts by itself, and this run cuts /.test(n))) steps.push(`Held ${stretchesSaid(holds)} whole, as \`--keep\` asked.`);
  // To fit --length only when it brought them under --max-pause.
  const byLength = Boolean(c.fit) && c.fit.pauses !== null && c.fit.pauses !== undefined;
  const bound = byLength ? c.fit.pauses : c.pauses.max;
  // The soft ends of the words go where --length cannot be met with them.
  const softCut = Boolean(c.fit && c.fit.softEnds === "cut");
  const near = [...(holds.length ? ["a stretch to keep"] : []), ...(softCut ? [] : ["the soft end of a word beside one"])];
  const longer = near.length && c.pauses.longestAfter * (c.fit ? c.fit.tempo : 1) > bound + 0.025 ? `, or as near to it as ${list(near)} ${near.length > 1 ? "let" : "lets"} it come` : "";
  const softToo = softCut ? `${longer ? "," : ""} and the soft ends of the words beside them with them` : "";
  const toFit = byLength || softCut ? `, to fit ${sec(c.fit.asked)}` : "";
  if (pauses.length) steps.push(`Shortened ${plural(pauses.length, "pause", "pauses")} to ${byLength ? sec(c.fit.pauses) : `${c.pauses.max} s`}${longer}${softToo}${toFit}, keeping half of what stays at each end, so the breath before a word and the fade of the last one are heard.`);
  // Down to a moment where a cut of the ends leaves what clean keeps there
  // by default or less; where a --length took only part of that silence,
  // how much went: "down to a moment" said so of 0.2 s cut from 1.5 s.
  // What came before the first word or after the last is cut as the room
  // is, whatever it holds: the Cuts table says how far under the voice it
  // sat (see endCut), where this said silence of 6 s of a soft music bed.
  const moment = (x) => !(Number.isFinite(x.left) && x.left > (x.kind === "head" ? 0.3 : 0.5) + 0.005);
  const end = (x) => (x.kind === "head" ? "before the first word" : "after the last word");
  if (ends.length && ends.every(moment)) steps.push(`Cut the stretch ${ends.length === 2 ? "before the first word and the one after the last" : ends[0].kind === "head" ? "before the first word" : "after the last word"} down to a moment.`);
  else if (ends.length) {
    const said = ends.map((x) => (moment(x) ? `the stretch ${end(x)} down to a moment` : `${sec(x.seconds)} of the stretch ${end(x)}, leaving ${sec(x.left)}`));
    // One that says what it leaves holds a comma of its own.
    const apart = ends.slice(0, -1).every(moment) ? list(said) : `${said.slice(0, -1).join(", ")}, and ${said[said.length - 1]}`;
    steps.push(`Cut ${apart}${c.fit ? `, to fit ${sec(c.fit.asked)}` : ""}.`);
  }
  // Each filler by the word it is (see fillerOf), not the words file's text.
  if (c.fillers && c.fillers.cut.length) steps.push(`Cut ${plural(c.fillers.cut.length, "filler", "fillers")} out (${list([...new Set(c.fillers.cut.map((f) => fillerOf(f.text)))])}) at ${c.fillers.cut.length === 1 ? "its" : "their"} edges, from the word times in ${c.fillers.file}.`);
  if (c.cuts.length) steps.push(`Each cut joins with a 20 ms crossfade; ${sec(c.pauses.removed)} came out in all.`);
  if (c.fit) {
    if (c.fit.tempo > 1.0005) steps.push(`Raised the tempo by ${((c.fit.tempo - 1) * 100).toFixed(1)} % (the pitch stays) to fit ${sec(c.fit.asked)}.`);
    if (c.fit.padded > 0.005) steps.push(`Added ${sec(c.fit.padded)} of silence at the end, so it is exactly ${sec(c.fit.asked)}.`);
    if (c.fit.trimmed > 0.005 && !c.fit.lost) steps.push(`Cut ${sec(c.fit.trimmed)} of the stretch after the last word, so it is exactly ${sec(c.fit.asked)}.`);
  }
  const shortOf = Number.isFinite(c.loudness.after.integrated) && c.loudness.after.integrated < c.loudness.target - 0.5;
  steps.push(`${shortOf ? `Brought the loudness to ${lufs(c.loudness.after.integrated)}, short of the ${c.loudness.target} LUFS asked for` : `Set the loudness to ${c.loudness.target} LUFS`}${c.loudness.limited ? ", with a limiter holding the true peaks under -1 dBTP" : " with one gain change"}.`);
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  if (c.skipped.length) lines.push("", `Left out on request: ${list(c.skipped)}.`);
  lines.push("");

  // Warnings and notes are plain text that can name an input: as prose.
  if (c.warnings && c.warnings.length) {
    lines.push("## Warnings", "");
    for (const w of c.warnings) lines.push(`- ${prose(w)}`);
    lines.push("");
  }
  // The note on a room read at the edges is the room sentence's above.
  const notes = c.room.before !== null && (c.room.where === "edges" || c.room.levelFrom === "edges") ? c.notes.filter((n) => !isEdgeNote(n)) : [...c.notes];
  const clip = clippingLine(c.clipping);
  if (clip) notes.push(clip);
  if (notes.length) {
    lines.push("## Notes", "");
    for (const n of notes) lines.push(`- ${noted(n)}`);
    lines.push("");
  }
  const cutVideo = Boolean(c.video && c.video.cut);
  const { moved, open } = askedEdges(c);
  if (c.cuts.length || (c.asked || []).length) lines.push("## Cuts", "");
  const look = cutVideo ? longestCuts(c) : [];
  if (look.length) {
    const { clock, onClock } = require("./stretches");
    const [longest, at] = [look.slice(0, 5), (t) => clock(r2(t))];
    lines.push(`Look at ${longest.length < look.length ? `these, the ${longest.length} longest of ${look.length} cuts${look.length < c.cuts.length ? " clean made in the picture by itself" : ""}` : longest.length === 1 ? "this one" : "these"}: what a silent part shows is gone too. \`--keep\` holds one.`, "");
    for (const x of longest) lines.push(`- ${onClock({ from: r2(x.from), to: r2(x.to) })} of ${c.input} (${sec(x.seconds)}), which joins at ${at(x.at)} of \`clean.mp4\``);
    lines.push("");
  }
  if (c.cuts.length) {
    lines.push(`Times in the ${cutVideo ? "video" : "take"} as it was given, and in the last column where the cut joins in \`voice.wav\`${cutVideo ? " and `clean.mp4`" : ""}.`, "", "| From | To | Length | What | Joins at |", "| --- | --- | --- | --- | --- |");
    for (const x of c.cuts) lines.push(`| ${sec(x.from)} | ${sec(x.to)} | ${sec(x.seconds)} | ${x.kind === "head" || x.kind === "tail" ? endCut(x) : x.kind === "asked" ? askedCut(x, c, moved) : { pause: "pause", filler: "filler" }[x.kind] || x.kind} | ${x.at === null ? "in the end that was cut off" : `${sec(x.at)}${x.shown !== false ? "" : c.video.ends !== undefined ? ", in `voice.wav` alone" : c.video.held !== undefined ? ", under the last frame" : ""}`} |`);
    lines.push("");
  }
  if ((c.asked || []).length) {
    const said = askedLines(c, open, moved);
    for (const line of said) lines.push(`- ${line}`);
    if (said.length) lines.push("");
  }
  lines.push("## What classic filters cannot remove", "", LIMITS, "");
  // The room tone is dashed only where it is -70 dBFS or louder, the
  // picture's floor (see draw's levelLine), where this said it was dashed
  // beside a header that called the room not heard (v9 round).
  lines.push("`wave.png` shows the take before and after, in decibels, with what was cut out in red and the room tone dashed where it is -70 dBFS or louder. `clean.json` has every number here.");
  if (c.words) lines.push("", `\`${c.words}\` has the words that stay, at their times in \`voice.wav\`${cutVideo ? ` and \`clean.mp4\`${c.video.ends !== undefined ? `, those past ${sec(c.video.ends)} in \`voice.wav\` alone` : ""}` : ""}, for captions made of ${cutVideo ? "them" : "it"}.`);
  return lines.join("\n") + "\n";
}

module.exports = { r1, r2, r3, sec, lufs, dbtp, dbfs, otherHum, leveled, silentAsRecorded, plural, prose, noted, named, asText, fromStart, params, RUNS, LAUNCH_FILM, launchCheck, SCRIPT_MOST, scriptInWords, fitParams, linkNotes, words, terminal, oneLine, list, times, LIMITS, ROOM_CHANGES, ROOM_CHANGES_FILES, NOT_READ, NOT_MEASURED, STRETCH, GAP_INTO, pausedFor, pausedInLines, clippingLine, clippingOf, clippedIn, streamsLine, tracksNotes, otherTracks, tracksText, TRACKS_OF_NONE, standsNote, gapsNote, pictureEndNote, pictureHeldNote, cleanMarkdown, askedEdges, longestCuts, stretchesSaid, pictureHow, roomSentence, silenceAfter, afterCell, checkedAfter, unreadNote, roomPartAfter, edgeNote, edgeWay, isEdgeNote, EDGE_READ, roomChange, changesSaid, linesSaid, leftOf, leftSaid, mp4Peak, fitSilenceSaid };
