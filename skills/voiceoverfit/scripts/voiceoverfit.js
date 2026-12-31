#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const version = require("./lib/version");
const { ArgumentError } = require("./lib/errors");

const USAGE = `Usage: voiceoverfit <voice> --cues <cues> [options]
       voiceoverfit clean <voice> [options]
       voiceoverfit check <voice> [options]
       voiceoverfit --params - | --params-once <file> | --params <file>

Fits a voice to a video. The voice is one take, split at its pauses into
the script's lines, or one file per line (several files, or a folder of
them in name order: its files whose names end in .wav, .wave, .w64,
.mp3, .m4a, .qta, .aac, .flac, .ogg, .oga, .opus, .webm, .aif, .aiff,
.caf, .amr, .wma, .3gp, .3ga, .mp4, .mov or .mkv, what a fit or a clean
wrote there among them, a fit's voice.wav, mix.wav and mix.mp4 and a
clean's voice.wav and clean.mp4, so give such a run another --out; one
of those names that is no file, as a folder or a named pipe, is
refused); a fit's mix.wav or mix.mp4 with music or the video's own sound
under the voice is refused as the voice, as that sound would go into the
lines: give the take that fit was made from, or move it out of a folder
of line files. So is musicfit's music/fitted.wav in a fit's folder, the
music alone. Each line is cleaned, placed on its step or scene so it
ends before the next one, tightened at its pauses or sped up a little
when it is too long, and the voice is written on the video's timeline as
voice.wav, with cues.json (where each line landed, in seconds and
frames), wave.png and VOICE.md, and with a script or step notes
captions.srt, captions.vtt and phrases.json. With a video it also writes
mix.wav and mix.mp4; with music, mix.wav and music/.

  --cues <cues>       where the lines go: easyscreenshotkit's steps.json,
                      launch-film's film.timeline.json, an earlier fit's
                      cues.json, a JSON list of seconds (a file, or the
                      list itself like "[0, 4.5, 9]"), a JSON file of cuts
                      in frames like {"fps": 30, "cuts": [96, 225]}, which
                      gives the opening shot a cue at 0 and each cut one,
                      or seconds like 0,4.5,9 (frames like 120f)
  --script <file>     the words, one line per cue; a line that starts with
                      [n] goes with cue n (default: the notes in steps.json).
                      On the command line a file: the words themselves,
                      with a line break in them, go as the script member
                      of the parameters (--params)
  --video <file>      the video the voice goes on (default: the video the
                      cues file goes with); writes mix.wav and mix.mp4. An
                      earlier fit's mix.mp4, given or named by the cues
                      file, is refused where the mix would keep its sound,
                      which holds that fit's voice: give the video that fit
                      was on, or --video-sound drop or --music to take its
                      picture alone. By default, that fit's own voice on
                      it, not changed since, its voice.wav or, not moved
                      either, the take it was made from or a clean of its
                      voice.wav, is fitted with all of that sound left
                      out (a copy of a mix away from its cues.json is
                      known by its mark alone, which cannot tell a
                      voice.wav edited since, and a take over 8 GiB keeps
                      no hash and is refused as another take)
  --music <file>      a music track: musicfit 0.3.0 or newer, the one
                      installed with voiceoverfit or the package
                      VOICEOVERFIT_MUSICFIT names, fits it to the video and
                      ducks it under the voice, into music/ and the mix
  --hit <time>        with --music: where the music's drop lands
  --length <time>     how long voice.wav is when there is no video, 1
                      second to 30 minutes, e.g. 30, 900f or 1:05
                      (default: the length the cues file states, else half
                      a second after the last line). With a video, given or
                      named by the cues file, voice.wav is as long as the
                      video and --length is refused
  --lead <s>          how long after its cue a line starts (default: 0.2)
  --gap <s>           the least time between a line's end and the next cue
                      (default: 0.3)
  --max-speed <n>     how much faster a line may play to fit, 1 to 1.25
                      (default: 1.1)
  --duck <dB>         how far the video's own sound dips under the voice
                      (default: 10); passed to musicfit too
  --video-sound <how> duck (the video's own sound stays, under the voice;
                      keep, as musicfit says it, is the same) or drop
                      (left out); default: duck, or drop with --music or
                      when the voice is the video's own sound
  --sound-tracks <n>  which of the video's sound tracks to use, such as 2, or
                      1,2 for two as one (default: those a player plays
                      together)
  --words <file>      word times for the take from a speech-to-text model
                      (JSON, SRT or VTT), to split it by the words of a
                      script or step notes
  --fps <n>           frame rate for frame numbers in cues.json and for
                      times in frames, 1 to 240 (default: the video's when
                      it is 1 to 240 fps, else the cues file's: steps.json,
                      an earlier fit's cues.json or a file of cuts; 25 on a
                      launch-film timeline, else 30)
  --lufs <n>          loudness target in LUFS, -40 to -5 (default: -16;
                      -14 for social video)
  --skip <steps>      leave out any of highpass, hum, denoise, deess,
                      compress, and pauses (a line too long for its room
                      keeps its pauses and is only played faster)
  --no-clean          place the lines as they are, without cleaning them
  --out <dir>         where to save (default: ./voiceoverfit-<name>, after
                      the folder easyscreenshotkit or launch-film wrote the
                      cues file in, as voiceoverfit-demo-acme.com for
                      easyscreenshotkit-demo-acme.com/steps.json, else after
                      the voice; with -2 after it when that folder holds a
                      clean)

Clean one recording (voiceoverfit clean <voice>), or a video's sound,
which is put back under the picture as clean.mp4. A video is cut in time
only where --max-pause, --words or --cut asks for it, picture and sound
together, the picture then encoded anew; the sound under a picture of one
frame (a podcast's cover given to ffmpeg once, without -loop 1) is cut as
a recording's:

  --lufs <n>          loudness target in LUFS, -40 to -5 (default: -16)
  --max-pause <s>     pauses longer than this are cut to it, 0 to 10; 0
                      keeps every pause and what comes before the first word
                      and after the last, unless --length needs them shorter
                      (default: 1; for a video none, so no pause of one is
                      cut unless this is given). Music there that stands
                      only a few dB over the room, as a soft bed does, reads
                      as the room and is cut with it unless this is 0. The
                      soft end of a word beside a pause stays, unless a
                      --length needs it, so a pause can stay a little
                      longer than this
  --cut <stretches>   stretches to take out, like 1:05-1:12 or 65-72.5,
                      several with a comma between them, 1:05- to the end
                      and -0:12 from the start; given twice, both count. An
                      edge goes into the pause beside it, looked for up to a
                      second away, or 0.1 s for a stretch with a fraction in
                      either of its times (1:05.0 too); one with no pause
                      that near stays, and VOICE.md names it, as it can go
                      into a word
  --keep <stretches>  stretches to leave whole, written as for --cut: clean
                      cuts nothing in one by itself, no pause, no um or uh
                      and neither end of the take, as for a silent part of a
                      video that shows something. One with no fraction holds
                      to the end of its last second. A --cut into one is
                      refused
  --length <time>     make it this long, 1 second to 4 hours, like 30, 1:05
                      or 1:30:00, and no more than a minute longer than the
                      take, by the length its file states before any sound
                      is read and by the length it decodes to once read:
                      shorter pauses first, the soft ends of the words beside
                      them too where it would play over 3 % faster with them,
                      or over --max-speed, then a faster tempo up to that,
                      then silence added. Where that does not do, the take is
                      cut at the length, and the summary and VOICE.md warn
                      how much is lost. Refused for a video, whose picture
                      cannot follow a faster tempo or silence added:
                      --max-pause and --cut make one shorter
  --max-speed <n>     with --length: how much faster it may play, 1 to 1.25
                      (default: 1.1)
  --words <file>      word times that keep the fillers, as JSON with a start
                      and an end for each word: um, uh, er and the like are
                      cut out at their edges, in an English take, and
                      clean-words.json has the words that stay, of any
                      language, at their new times. An SRT or VTT times only
                      its captions: no filler is cut and no clean-words.json
                      written. Refused when its words run past the end of
                      the take, or fall where it does not speak them, as
                      most of another take's do, and as a take's own can
                      where a filler they leave out, or a breath, sits in
                      most of their pauses: clean such a take without
                      --words. Another take's words whose pauses fall where
                      this take pauses can get through, and their fillers
                      are then cut out of this take's words: give its own
  --sound-tracks <n>  as for a fit, of the recording or the video given
  --skip <steps>      leave out any of highpass, hum, denoise, deess,
                      compress, and pauses (no pause or silence is cut,
                      unless --length needs it). With
                      highpass,hum,denoise,deess,compress the sound stays as
                      recorded but for its loudness
  --out <dir>         where to save (default: ./voiceoverfit-clean-<name>,
                      with the file's folder for voice.wav, mix.wav,
                      mix.mp4, clean.mp4, demo.mp4 and film.mp4, the names
                      the kits give every file of their kind; with -2 after
                      it when that folder holds a fit)

Check a voice track and change nothing (voiceoverfit check <voice>); it
exits with 1 when a check fails:

  --lufs <n>          the loudness it should have, give or take 1 LU
                      (default: none asked, the loudness is only reported)
  --max-pause <s>     the longest pause before a warning, 0.15 to 10
                      (default: 2)
  --sound-tracks <n>  as for a clean
  --out <dir>         where CHECK.md, check.json and wave.png go
                      (default: check-<name>/ next to the file, or
                      check-music-<name>/ next to a fit's music/)

  --json              print the report as JSON instead of a summary
  --dry-run           check the arguments and say what would be done,
                      without reading any sound
  -h, --help          show this help
  -v, --version       show the version

The options can come as one JSON object instead, alone on the command
line: --params - reads it from stdin, --params-once <file> reads it from
a file and removes the file once it takes the parameters, before any
other work, and leaves a file it refuses as it was, as the refusal says,
and --params <file> reads it and keeps the file. Such a file is read only
as a regular file, not a link, owned by the user who runs voiceoverfit,
which is not checked on Windows. Its members are command (fit, clean or
check), voice (a path, or a list of paths) and each option by its flag's
name without the two dashes, as {"voice": "take.wav", "cues": "0,4.5,9"},
skip takes its steps as text or as a list, as {"skip": ["denoise",
"deess"]}, sound-tracks a number, a text or a list of numbers, and cut
and keep take their stretches as text or as a list, as
{"cut": ["1:05-1:12", {"from": 130, "to": 133.5}]}. On the command
line -- ends the options: every word after it is a voice file, also one
whose name starts with a dash.

Times are seconds unless they end in f (frames at --fps, in a fit) or
are written as minutes like 1:05 or hours like 1:30:00. A file in WAV,
Wave64, AIFF, CAF, AU, FLAC, Ogg, MP3, AAC, MP4, M4A, MOV, 3GP,
Matroska, WebM, MXF, DV, WMA, WMV, MPEG-TS, MPEG-PS, FLV, AVI or AMR,
told by its first bytes, whose sound mixes down to one or two
channels, works given by its name, a video's sound included, but a
file, not an address, and not a list of other files such as an HLS
playlist. Needs Node 22 or newer and ffmpeg 4.4 or newer; set
FFMPEG_PATH to pick it. Before any work a run checks that ffmpeg and
ffprobe start and answer as themselves. Where VOICEOVERFIT_MAX_SECONDS
is set, clean refuses a take longer than that many seconds, as --length
is held to the take. A run into a folder an earlier run wrote replaces
or removes only the files that run's report lists with the size and a
hash of each, and is refused before any work when one of them, or the
report, changed since, as that size and hash tell (of a file over 8 GiB,
its size and its first and last 64 MiB), or when the report keeps none:
move that file elsewhere, or that run's files with the report, or give
another --out. An earlier fit's cues.json given as --cues is read whole
first, and may be replaced.
Exits with 1 when the run fails or a check fails, and with 2 when an
argument is wrong: a file that is not there, or that is no file, as a
named pipe, or that ffprobe cannot open, an --out it cannot write to,
or one that does not suit the run, like --length next to a video, and
when the ffmpeg, ffprobe or musicfit it would run is not there, is no
program this machine can start or does not answer as itself, or is a
musicfit older than 0.3.0, by the version its package.json gives or the
one it answers. A file ffprobe opens that ffmpeg then cannot read, as
one an ffmpeg kept to some formats will not open or one whose sound it
cannot decode at all, ends the run with 1, and one it decodes only in
part is read as that part, or refused so where a stretch the run reads
lies in the damage. Music given with --music in which ffprobe finds no
sound stream, or a video whose sound track holds nothing, is refused
with 2, in the dry run too; music whose sound stream ffprobe finds is
musicfit's to read, so music whose sound holds no samples, or only
silence, ends the run with 1, and music with samples that are not
numbers is not refused: musicfit can stop on it with 1, or fit it, such
samples in the part it uses then clicks in music/ and the mix. An
ffmpeg, ffprobe or musicfit the system has too few open files,
processes or memory to start, or that gives no answer in time, ends the
run with 1, as another try can work, and so does an environment too
large to start one with, which needs fewer or shorter environment
variables.`;

const STEPS = ["highpass", "hum", "denoise", "deess", "compress", "pauses"];
// Each option by its flag's name without the two dashes, as the parameters
// of --params name it too (see lib/params.js).
const VALUED_NAMES = ["cues", "script", "video", "music", "hit", "length", "lead", "gap", "max-speed", "duck", "video-sound", "sound-tracks", "words", "fps", "lufs", "skip", "max-pause", "cut", "keep", "out"];
// The options that add to the ones of their name before them, where another
// option given twice keeps the last.
const ADDED = new Set(["cut", "keep"]);
const SWITCH_NAMES = ["json", "dry-run", "no-clean"];
const VALUED = new Set(VALUED_NAMES.map((n) => `--${n}`));
const SWITCHES = { "--json": "json", "--dry-run": "dryRun", "--no-clean": "noClean" };
const ONLY = {
  fit: new Set(["--cues", "--script", "--video", "--music", "--hit", "--length", "--lead", "--gap", "--max-speed", "--duck", "--video-sound", "--sound-tracks", "--words", "--fps", "--lufs", "--skip", "--out", "--no-clean"]),
  clean: new Set(["--lufs", "--max-pause", "--cut", "--keep", "--length", "--max-speed", "--sound-tracks", "--words", "--skip", "--out"]),
  check: new Set(["--lufs", "--max-pause", "--sound-tracks", "--out"]),
};
const MAX_SECONDS = 30 * 60;
// A script file is read to 4 MB at most (see cues.js), and a script's text
// given in the parameters is held to the same; cues given as text to 1 MiB.
const SCRIPT_MOST = 4 * 1048576;
const CUES_TEXT_MOST = 1048576;
// No file's path is longer, as Linux takes no path of 4096 bytes (PATH_MAX
// counts its end), and no name in one is of more characters, on ext4 or
// NTFS: a value past either names no file. An --out leaves room for the
// paths a run makes in it (lib/out.js).
const { PATH_MOST, NAME_MOST, OUT_ROOM, OUT_MOST, longName, pastDisk } = require("./lib/out");
const { cut, cutJson } = require("./lib/params");
const { readStretches, refuseBoth } = require("./lib/stretches");
const { tracksAsked } = require("./lib/tracks");

function parseFps(value) {
  const m = /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(String(value).trim());
  const fps = m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : NaN;
  if (!(fps >= 1 && fps <= 240)) throw new Error(`--fps takes a frame rate from 1 to 240, such as 30, 29.97 or 30000/1001, not ${cut(value)}`);
  return fps;
}

const { parseTime, isTimes, typed, readCues, readScript, assign } = require("./lib/cues");

const inFrames = (value) => /^\s*\d+(?:\.\d+)?f\s*$/i.test(String(value));

// A number as JavaScript writes one: makersmcp gives a value under a
// millionth as 1e-7, which is as good as 0.0000001.
function number(name, value, min, max, unit = "") {
  const n = Number(String(value).trim());
  if (!/^-?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(String(value).trim()) || !(n >= min && n <= max)) throw new Error(`${name} takes ${min} to ${max}${unit}, not ${cut(value)}`);
  return n;
}

const COMMANDS = ["fit", "clean", "check"];

// The two readers of options, the command line's words (readArgv) and the
// parameters' JSON object (readObject), fill one record: the command, the
// raw values by option name, the switches, the voice files and the flags
// given, in order. build() checks that record and makes the options from
// it, so each value meets the same checks and the same words, and none goes
// back through a reader of words.
const record = (from) => ({ from, command: "fit", raw: new Map(), switches: new Set(), inputs: [], given: [], help: false, version: false });

function readArgv(argv) {
  const r = record("argv");
  let args = argv;
  // Everything after -- is a voice file, also a name that starts with a
  // dash, as a glob of such names gives.
  const end = argv.indexOf("--");
  const words = end < 0 ? argv : argv.slice(0, end);
  // The command is the first word that is no option or value of one, as
  // --dry-run clean take.wav has it too. A fit takes --cues and a clean or
  // a check never does, so with it clean or check there is a file's name,
  // as a folder of line files of that name, and fit is still the command.
  const fit = words.some((x) => x === "--cues" || x.startsWith("--cues="));
  for (let i = 0; i < words.length; i++) {
    const a = words[i];
    if (VALUED.has(a)) i++;
    else if (!a.startsWith("-") || /^-\d/.test(a) || a.length === 1) {
      if (COMMANDS.includes(a) && (a === "fit" || !fit)) {
        r.command = a;
        args = [...argv.slice(0, i), ...argv.slice(i + 1)];
      }
      break;
    }
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      r.inputs.push(...args.slice(i + 1));
      break;
    }
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (arg === "-h" || arg === "--help") r.help = true;
    else if (arg === "-v" || arg === "--version") r.version = true;
    // Its own names only: a file called constructor or __proto__ is a file.
    else if (Object.hasOwn(SWITCHES, arg)) {
      r.switches.add(arg.slice(2));
      r.given.push(arg);
    } else if (VALUED.has(name)) {
      const value = name !== arg ? arg.slice(eq + 1) : args[++i];
      if (value === undefined || value === "" || (name === arg && /^--[a-z]/.test(value))) throw new Error(`${name} needs a value`);
      const option = name.slice(2);
      r.raw.set(option, ADDED.has(option) ? [...(r.raw.get(option) || []), value] : value);
      r.given.push(name);
    } else if (arg.startsWith("-") && arg.length > 1 && !/^-\d/.test(arg)) throw new Error(`Unknown option: ${cut(eq > 0 ? arg.slice(0, eq) : arg)}`);
    else r.inputs.push(arg);
  }
  // On the command line --script takes a file. The script's text, which
  // an assistant would have to quote for its shell and every user of the
  // machine could read in its command line, goes in the parameters.
  if (/\n/.test(r.raw.get("script") || "")) throw new Error("--script takes a file on the command line: give the script as a file, or its text as the script member of the parameters, with --params-once or --params");
  return r;
}

// What each member of the parameters takes: the command, the voice, an
// option's value, the steps --skip leaves out, the stretches of --cut and
// --keep, the numbers of --sound-tracks, or a switch. A Map, so __proto__, constructor and toString are no
// members (kit lessons 3.5).
const MEMBERS = new Map([["command", "command"], ["voice", "voice"], ...VALUED_NAMES.map((n) => [n, n === "skip" ? "skip" : n === "sound-tracks" ? "tracks" : ADDED.has(n) ? "stretches" : "valued"]), ...SWITCH_NAMES.map((n) => [n, "switch"])]);

// A value of the parameters as a message shows it: as JSON writes it, a
// number as JavaScript writes it, cut.
const shown = (value) => (typeof value === "number" ? cut(String(value), 60) : cutJson(value, 60));

function readObject(object) {
  const r = record("params");
  for (const [name, value] of Object.entries(object)) {
    if (name === "help" || name === "version") throw new Error(`--${name} is not an option of the parameters; see voiceoverfit --${name}`);
    const kind = MEMBERS.get(name);
    if (!kind) throw new Error(/^-/.test(name) ? `Unknown option: ${cut(name)}; the parameters name each option by its flag without the two dashes` : `Unknown option: --${cut(name)}`);
    const label = kind === "command" || kind === "voice" ? name : `--${name}`;
    // A NUL ends a name for the system and is in no option's value.
    const strings = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
    if (strings.some((s) => s.includes("\0"))) throw new Error(`${label} holds a NUL character, which no file's name and no option's value holds`);
    if (kind === "command") {
      if (typeof value !== "string" || !COMMANDS.includes(value)) throw new Error(`command takes fit, clean or check, not ${shown(value)}`);
      r.command = value;
    } else if (kind === "voice") {
      if (typeof value === "string") r.inputs = [value];
      else if (Array.isArray(value) && value.length && value.every((v) => typeof v === "string")) r.inputs = [...value];
      else throw new Error(`voice takes a file's path, or a list of paths, not ${shown(value)}`);
    } else if (kind === "switch") {
      if (typeof value !== "boolean") throw new Error(`${label} takes true or false, not ${shown(value)}`);
      if (value) {
        r.switches.add(name);
        r.given.push(label);
      }
    } else if (kind === "stretches") {
      // What is in the list is read in build(), as the command line's texts are.
      if (value === "" || (Array.isArray(value) && !value.length)) throw new Error(`${label} needs a value`);
      if (typeof value !== "string" && !Array.isArray(value)) throw new Error(`${label} takes a text like 1:05-1:12 or a list of stretches, not ${shown(value)}`);
      r.raw.set(name, Array.isArray(value) ? [...value] : [value]);
      r.given.push(label);
    } else if (kind === "tracks") {
      // Read in build(), whatever it is.
      if (value === "") throw new Error(`${label} needs a value`);
      r.raw.set(name, value);
      r.given.push(label);
    } else {
      const list = kind === "skip" && Array.isArray(value) && value.every((v) => typeof v === "string");
      if (value === "") throw new Error(`${label} needs a value`);
      // --skip takes a text of steps or a list of them; every other option a
      // text or a finite number.
      if (!list && !(typeof value === "string" || (kind !== "skip" && typeof value === "number" && Number.isFinite(value)))) throw new Error(`${label} takes ${kind === "skip" ? "a text or a list of texts" : "a text or a finite number"}, not ${shown(value)}`);
      // A number as JavaScript writes it, as a flag's value is read.
      r.raw.set(name, typeof value === "number" ? String(value) : list ? [...value] : value);
      r.given.push(label);
    }
  }
  return r;
}

function build(r) {
  const { command } = r;
  const flags = { help: r.help, version: r.version, json: r.switches.has("json"), dryRun: r.switches.has("dry-run"), noClean: r.switches.has("no-clean") };
  if (flags.help || flags.version) return { command, ...flags };
  const rest = r.inputs;
  for (const g of r.given) {
    if (g === "--json" || g === "--dry-run") continue;
    if (!ONLY[command].has(g)) throw new Error(`${g} is not an option of ${command === "fit" ? "fitting lines to a video" : `voiceoverfit ${command}`}; see voiceoverfit --help`);
  }
  const raw = Object.assign(Object.create(null), Object.fromEntries(r.raw));
  // Bounded before any work. A path past PATH_MOST names no file, and a
  // script's or cues' text past what such a file may hold is refused as
  // that file would be; only the parameters carry values this long.
  const bytes = (value) => Buffer.byteLength(String(value));
  const long = (value) => bytes(value) > PATH_MOST;
  // A name in a path of more than NAME_MOST characters names no file or
  // folder either; how long a shorter one may be is for its disk to say
  // (see addresses()). An address given for a file, which often has a longer
  // part, as a signed one does, is told there to be one; a folder named like
  // an address is a folder like any other.
  const nameIn = (label, value, { kind = "file", says = "holds" } = {}) => {
    const name = kind === "file" && ADDRESS.test(String(value)) ? null : longName(value);
    if (name) throw new Error(`${label} ${says} a name of ${name.length} characters, longer than any ${kind}'s name (${NAME_MOST}): ${cut(name)}`);
  };
  // What --script and --cues take beside a file, said of a value that can
  // name none: a script given as text, which the parameters take, is told
  // by a line break in it.
  const scriptTakes = r.from === "params" ? "--script takes a file's path or the script's text, which has a line break in it, and" : "--script takes a file's path on the command line, and";
  const cuesTake = "--cues takes a file's path or the cues as text, and";
  for (const input of rest) {
    if (long(input)) throw new Error(`A voice file's name is ${bytes(input)} bytes, longer than any file's path: ${cut(input)}`);
    nameIn("A voice file's path", input);
  }
  for (const key of ["video", "music", "words"]) {
    if (raw[key] === undefined) continue;
    if (long(raw[key])) throw new Error(`--${key} takes a path, and was given ${bytes(raw[key])} bytes, longer than any file's path: ${cut(raw[key])}`);
    nameIn(`--${key}`, raw[key]);
  }
  // The folder to write in leaves room for the paths a run makes there: one
  // given from the folder the run starts in is held to it once made whole,
  // before any work (lib/out.js tooLong).
  if (raw.out !== undefined) {
    nameIn("--out", raw.out, { kind: "folder" });
    if (bytes(raw.out) > OUT_MOST) throw new Error(`--out is ${bytes(raw.out)} bytes, and a run writes files in that folder, and beside it, whose paths are up to ${OUT_ROOM} bytes longer, past the ${PATH_MOST} bytes a path may have: give a folder whose path is at most ${OUT_MOST} bytes`);
  }
  if (raw.script !== undefined && (/\n/.test(raw.script) ? bytes(raw.script) > SCRIPT_MOST : long(raw.script))) throw new Error(/\n/.test(raw.script) ? `--script's text is ${Math.ceil(bytes(raw.script) / 1024)} KB, more than the ${SCRIPT_MOST / 1024} KB a script may hold; give the words, one line per cue` : `${scriptTakes} was given a name of ${bytes(raw.script)} bytes, longer than any file's path: ${cut(raw.script)}`);
  if (raw.script !== undefined && !/\n/.test(raw.script)) nameIn(scriptTakes, raw.script, { says: "was given" });
  // Cues given as text are held to 1 MiB, a hundred thousand cues and more,
  // before any pattern meets them: a list of times past 2 MB took the
  // reading of times past its stack.
  if (raw.cues !== undefined && bytes(raw.cues) > CUES_TEXT_MOST) throw new Error(`--cues is ${Math.ceil(bytes(raw.cues) / 1024)} KB of text, more than the ${CUES_TEXT_MOST / 1024} KB cues given as text may hold; give them in a cues file`);
  // Told by its form alone: a value past PATH_MOST names no file, so cues
  // typed as times or as a JSON list need no look at the disk here.
  const cuesFile = raw.cues !== undefined && !isTimes(raw.cues) && !/^\[[\s\S]*\]$/.test(String(raw.cues).trim());
  // A list of times with one mistyped in it, longer than a file's name, is
  // told by that time, as looked() tells a shorter one no file is named by.
  if (cuesFile && (long(raw.cues) || longName(raw.cues)) && nearTimes(raw.cues)) refuseTimes(raw.cues);
  if (cuesFile && long(raw.cues)) throw new Error(`${cuesTake} was given a name of ${bytes(raw.cues)} bytes, longer than any file's path: ${cut(raw.cues)}`);
  if (cuesFile) nameIn(cuesTake, raw.cues, { says: "was given" });
  const options = { command, ...flags, inputs: rest };
  // A script given as text comes only in the parameters: on the command
  // line --script names a file (see readArgv).
  if (command === "fit") options.scriptText = r.from === "params";
  // An example run as the run itself came: a command line after flags, the
  // parameters' object after the parameters, which a reader writes to a file.
  const example = (argv, object) => (r.from === "params" ? object : argv);
  options.fps = raw.fps !== undefined ? parseFps(raw.fps) : null;
  // clean has no frame rate to count frames at.
  if (command === "clean" && raw.length !== undefined && inFrames(raw.length)) throw new Error(`clean's --length takes seconds, like 30, minutes, like 1:05, or hours, like 1:30:00, not frames (${cut(raw.length)})`);
  // Frames count at --fps. Without it, a fit counts them at the video's
  // rate (else the cues file's, 25 on a launch-film timeline, else 30),
  // known once the cues and the video are read, so a time in frames is kept
  // as written until then.
  const later = command === "fit" && !options.fps;
  const time = (name, value) => (later && inFrames(value) ? String(value).trim() : parseTime(name, value, options.fps || 30));
  options.lufs = raw.lufs !== undefined ? number("--lufs", raw.lufs, -40, -5) : command === "check" ? undefined : -16;
  if (raw.skip !== undefined) {
    // A text of steps, as the command line gives it, or a list of them, as
    // the parameters may: each item of a list is one step. Of the words that
    // are no step the first hundred fill what the message shows, as a word
    // is one character at least and the comma two, so the reading stops
    // there.
    options.skip = [];
    const bad = [];
    for (const item of Array.isArray(raw.skip) ? raw.skip : String(raw.skip).split(",")) {
      const step = item.trim().toLowerCase();
      if (STEPS.includes(step)) options.skip.push(step);
      else if (step && bad.push(step) === 100) break;
    }
    if (bad.length) throw new Error(`--skip takes any of ${STEPS.join(", ")}, not ${cut(bad.join(", "))}`);
  } else options.skip = [];
  if (raw.out !== undefined) options.out = raw.out;
  if (raw["max-pause"] !== undefined) options.maxPause = command === "check" ? number("--max-pause", raw["max-pause"], 0.15, 10, " seconds") : number("--max-pause", raw["max-pause"], 0, 10, " seconds");
  options.maxSpeed = raw["max-speed"] !== undefined ? number("--max-speed", raw["max-speed"], 1, 1.25) : 1.1;
  if (raw.length !== undefined) {
    // clean counts no frames, and names its own kinds of time.
    options.length = command === "clean" ? parseTime("--length", raw.length, 30, "30, 12.5, 1:05 or 1:30:00") : time("--length", raw.length);
    const most = command === "clean" ? 4 * 3600 : MAX_SECONDS;
    if (typeof options.length === "number" && !(options.length >= 1 && options.length <= most)) throw new Error(`--length takes 1 second to ${command === "clean" ? "4 hours" : "30 minutes"}, not ${cut(raw.length)}`);
  }
  if (raw["sound-tracks"] !== undefined) {
    options.soundTracks = tracksAsked(raw["sound-tracks"]);
    if (!options.soundTracks) throw new Error(`--sound-tracks takes the numbers of the video's sound tracks, counted from 1, such as 2 or 1,2, not ${typeof raw["sound-tracks"] === "string" ? cut(raw["sound-tracks"]) : shown(raw["sound-tracks"])}`);
  }
  if (raw.words !== undefined) options.words = raw.words;
  if (raw.cut !== undefined) options.cut = readStretches("--cut", raw.cut);
  if (raw.keep !== undefined) options.keep = readStretches("--keep", raw.keep);
  if (options.cut && options.keep) refuseBoth(options.cut, options.keep);

  if (command === "fit") {
    if (!rest.length) throw new Error(`Give the voice: one take, one file per line, or a folder of line files, for example: ${example("voiceoverfit take.wav --cues steps.json", '{"voice": "take.wav", "cues": "steps.json"}')}`);
    if (raw.cues === undefined) throw new Error("Give --cues: easyscreenshotkit's steps.json, launch-film's film.timeline.json, or seconds like 0,4.5,9");
    options.cues = raw.cues;
    // Times that are not all good, where no file has that name, are refused
    // once the options are built and the parameters taken (see looked()).
    if (isTimes(raw.cues)) {
      const items = String(raw.cues).split(",").map((s) => s.trim());
      // Seconds can be told now; frames without --fps once the rate is known.
      const known = items.map((item) => (later && inFrames(item) ? null : parseTime("--cues", item, options.fps || 30)));
      const far = known.find((t) => t !== null && t > MAX_SECONDS);
      // Rounded up, so a time just past the bound never reads as the bound.
      if (far !== undefined) throw new Error(`--cues reach ${Math.ceil(Math.round(far * 1000) / 100) / 10} s; voiceoverfit places voice on up to 1800 s (30 minutes) of video`);
      for (let i = 1; i < items.length; i++) {
        if (known[i] === null || known[i - 1] === null) continue;
        if (known[i] < known[i - 1]) throw new Error(`--cues go back in time at ${cut(items[i])}`);
      }
    }
    for (const key of ["script", "video", "music"]) if (raw[key] !== undefined) options[key] = raw[key];
    if (raw.hit !== undefined) {
      if (raw.music === undefined) throw new Error("--hit places the music's drop; give the music with --music");
      options.hit = time("--hit", raw.hit);
    }
    if (typeof options.length === "number" && typeof options.hit === "number" && options.hit > options.length - 0.5) throw new Error("--hit has to leave at least half a second before --length");
    options.lead = raw.lead !== undefined ? number("--lead", raw.lead, 0, 2, " seconds") : 0.2;
    options.gap = raw.gap !== undefined ? number("--gap", raw.gap, 0, 2, " seconds") : 0.3;
    options.duck = raw.duck !== undefined ? Math.abs(number("--duck", String(raw.duck).replace(/^-/, ""), 0, 40, " dB")) : 10;
    // Left unset, it is worked out once the voice and the video are known.
    if (raw["video-sound"] !== undefined) {
      options.videoSound = String(raw["video-sound"]).toLowerCase();
      // musicfit's word for its video's own sound staying; here it stays
      // ducked under the voice.
      if (options.videoSound === "keep") options.videoSound = "duck";
      if (!["duck", "drop"].includes(options.videoSound)) throw new Error("--video-sound takes duck (or keep, as musicfit says it) or drop");
    }
    if (options.words && rest.length > 1) throw new Error("--words splits one take; with one file per line there is nothing to split");
    // What a fit's plan tells from these values alone, after every check
    // above (see planned()).
    planned(options, raw);
  } else if (rest.length !== 1) throw new Error(`Give one ${command === "clean" ? "recording to clean" : "voice track to check"}, for example: ${example(`voiceoverfit ${command} take.wav`, `{"command": "${command}", "voice": "take.wav"}`)}`);
  return options;
}

// What a fit's plan (lib/voice-fit.js planFit), which the dry run makes
// too, refuses before any work from the values alone, refused here in its
// words and in the order it tells them, so a program that asks build()
// whether voiceoverfit takes a call, as makersmcp does before a hosted job
// counts, is told then, where the job started and was refused at once.
// Each check stays in the dry run and the plan, for a call made without
// build(), and comes here after build's own, so a call build refused is
// refused as it was. What needs a file stays there alone: a video the cues
// file names, cues in a file or given as a JSON list (a file of that name
// is read first), a script in a file, a folder of line files, which also
// words the refusal of --words with no script otherwise, voice files given
// one by one, which the plan counts against the cues and the lines once
// each is looked at, as a voice named clean or check that is no file is
// told first that clean and check take no --cues, and a time in frames
// that counts at a video's rate or a cues file's.
function planned(options, raw) {
  // Frames count at --fps, else at the video's rate, else at the cues
  // file's, else at 30 (see planFit): with cues typed as times and no
  // video given, at 30.
  const rate = options.fps || (raw.video === undefined && isTimes(raw.cues) ? 30 : null);
  // Cues typed as times, read as the plan reads them: at that rate where
  // it is known, refused where they go back in time; else as its first
  // reading holds them, each a number at 30, a time in frames too large to
  // be one refused, as it is that at any rate. `timed` where each time is
  // known: at a known rate, or with none in frames.
  let cueSet = null;
  let timed = false;
  if (isTimes(raw.cues)) {
    cueSet = readCues(raw.cues, rate ? { fps: rate } : { fps: 30, ordered: false });
    timed = Boolean(rate) || !cueSet.framesNeedFps;
  }
  // voice.wav is as long as a video given: the dry run's words, the name
  // the last part of the path given. A video the cues file names waits for
  // that file.
  if (options.soundTracks && raw.video === undefined && isTimes(raw.cues)) throw new ArgumentError(TRACKS_OF_NONE);
  if (raw.video !== undefined && raw.length !== undefined) throw new ArgumentError(`voice.wav is as long as ${path.basename(String(raw.video))} when a video is given or named by the cues file; leave out --length`);
  // A time in seconds, or undefined where a file's rate decides it, and a
  // time in frames too large to be a number refused, as at any rate.
  const seconds = (name, value) => {
    if (typeof value === "number") return value;
    const t = parseTime(name, value, rate || 30);
    return rate ? t : undefined;
  };
  // With no video given, --length ends the timeline.
  const length = options.length === undefined ? undefined : seconds("--length", options.length);
  // A length of no frames is none at any rate a file may give.
  if (length === undefined && options.length !== undefined && parseTime("--length", options.length, 30) === 0) throw new ArgumentError(`--length takes 1 second to 30 minutes, not ${cut(options.length)}`);
  if (length !== undefined && !(length >= 1 && length <= MAX_SECONDS)) throw new ArgumentError(`--length takes 1 second to 30 minutes, not ${cut(options.length)}${typeof options.length === "string" && /f$/i.test(options.length) ? ` (${r2(length)} s at ${rate} fps)` : ""}`);
  if (timed) {
    const late = cueSet.cues.find((c) => c.time > MAX_SECONDS);
    if (late) throw new ArgumentError(`Cue ${late.n} is at ${r2(late.time)} s; voiceoverfit places voice on up to 1800 s (30 minutes) of video`);
    const past = length ? cueSet.cues.find((c) => c.time >= length) : undefined;
    if (past) throw new ArgumentError(`Cue ${past.n} starts at ${r2(past.time)} s, past the end of the timeline (${r2(length)} s)`);
  }
  const hit = options.hit === undefined ? undefined : seconds("--hit", options.hit);
  if (hit !== undefined && length && hit > length - 0.5) throw new ArgumentError(`--hit lands at ${r2(hit)} s and has to leave at least half a second before the end (${r2(length)} s)`);
  // A script given as text, read as the plan reads it, and its lines put
  // on the cues as the plan puts them, as for one take: the plan counts the
  // voice files against them once it has looked at each. Where a file's
  // rate decides the times in frames, lines that start with [n] are held to
  // the order of their cues only where it is known at any rate: of two
  // times in seconds, or of two in frames. A script in a file the run reads.
  const script = raw.script !== undefined && /\n/.test(raw.script) ? readScript(raw.script) : null;
  const orderKnown = timed ? null : (a, b) => inFrames(a.label) === inFrames(b.label);
  if (cueSet && script) assign(script, cueSet, { orderKnown });
}

// Whether cues are typed as times of which some time is not one: figures,
// commas, colons and the letters of a time alone, as 0,2:75. refuseTimes
// refuses them by the first time that is none.
const nearTimes = (cues) => !isTimes(cues) && /^[\d\s,:.sSfF]+$/.test(cues) && /\d/.test(cues);
function refuseTimes(cues, fps = 30) {
  for (const item of String(cues).split(",")) parseTime("--cues", item, fps);
}

// The options a command line gives.
const parse = (argv) => build(readArgv(argv));

const { sec, terminal, oneLine, r2, tracksText, TRACKS_OF_NONE } = require("./lib/report");

// A name like https://example.com/take.wav. voiceoverfit reads files, each
// by its path, so an address that is no file is refused before any work,
// in the dry run too, as musicfit refuses one: the voice, the cues file,
// the video, the music, the words file and a script given as a file. So is
// a path that can be no file's on its disk, as a name in it is longer than
// that disk takes, or as it is longer than the system takes once made whole
// from the folder the run starts in, as the run makes it: such a file was
// said not to be there, or failed in the system's words (lib/out.js
// pastDisk).
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
function addresses(o) {
  const named = o.command === "fit" ? [o.cues && !typed(o.cues) ? o.cues : null, o.video, o.music, o.script && !/\n/.test(String(o.script)) ? o.script : null] : [];
  for (const name of [...o.inputs, ...named, o.words].filter(Boolean)) {
    if (ADDRESS.test(String(name)) && !fs.existsSync(name)) throw new ArgumentError(`Cannot read ${name}: voiceoverfit reads files, not addresses, so download it first`);
    const past = pastDisk(path.resolve(String(name)));
    if (past) throw new ArgumentError(`Cannot read ${cut(name)}: it ${past}`);
  }
}

// What a run would read and write, without reading any sound. With every
// file there, the run's own plan is made (voice-fit's planFit, clean's and
// check's): the files are probed, the script is matched to the cues, the
// video's length is held against the cues, --length and --hit, and the
// folder is looked at, so what the run would refuse before any sound is
// refused now. With a file missing, what can be told without it is.
// The dry run lets go of every file it held to tell it (see media's
// tellFile `hold`), a video a document names and a folder's line files,
// and the folder it judged (see out's holdHome), before it returns, where
// they stayed held to the process's end (W8 of the whole review).
async function dryRun(o) {
  try {
    return await planDry(o);
  } finally {
    await require("./lib/media").releaseAll();
    require("./lib/out").letPlansGo();
  }
}

// The notes on each name the user gave that is a link out of its own folder,
// for a dry run that cannot make the run's own plan, which has them, as a
// file is missing (see report's linkNotes).
const givenLinks = (o) => {
  const text = (v) => (v && !/\n/.test(String(v)) ? v : null);
  const folder = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  return require("./lib/report").linkNotes([...o.inputs.map((p) => (folder(p) ? { folder: p } : p)), o.cues && !typed(o.cues) ? o.cues : null, text(o.script), o.video, o.music, o.words]);
};

async function planDry(o) {
  const path = require("node:path");
  const { claim, removes } = require("./lib/out");
  const exists = (p) => (p ? fs.existsSync(p) : false);
  const inputs = [];
  const add = (role, p) => p && inputs.push({ role, path: p, exists: exists(p) });
  o.inputs.forEach((p) => add(o.command === "fit" ? "voice" : o.command === "clean" ? "recording" : "track", p));
  let named = null;
  let missingNamed = null;
  let noted = false;
  let stated = null;
  let cueSet = null;
  // The fit's own plan, when every file is there.
  let fitPlan = null;
  // What can only be held against the sound once it is read, and what the
  // run would say.
  const later = [];
  const notes = [];
  if (o.command === "fit") {
    const { readCues } = require("./lib/cues");
    if (!typed(o.cues)) add("cues", o.cues);
    if (typed(o.cues) || exists(o.cues)) {
      // Read as the run first reads it; what is wrong with it is said now.
      cueSet = readCues(o.cues, { fps: o.fps, ordered: false });
      // Its video as the run takes it (see voice-fit's planFit).
      if (!o.video) await require("./lib/cues").vouchVideo(cueSet);
      if (!o.video && cueSet.namedRefused) throw new ArgumentError(cueSet.namedRefused);
      if (!o.video) named = cueSet.video;
      if (!o.video && !cueSet.video && cueSet.named) missingNamed = cueSet.named;
      noted = cueSet.cues.some((c) => c.note || c.text);
      stated = cueSet.length;
    }
    if (o.script && !/\n/.test(o.script)) add("script", o.script);
    // One found nowhere whose name is not said (see cues' namedUnsaid) is
    // given in the note on it alone.
    add("video", o.video || named || (cueSet && cueSet.namedUnsaid ? null : missingNamed));
    add("music", o.music);
    add("words", o.words);
    // The music is read as the run reads it, when it is there.
    if (exists(o.music)) await require("./lib/voice-fit").musicTrack(o.music);
    // A folder of line files has nothing to split by its words, also with
    // a words file not there yet: refused as the run refuses it.
    if (o.words && o.inputs.length === 1 && exists(o.inputs[0]) && fs.statSync(o.inputs[0]).isDirectory() && require("./lib/voice-fit").voiceFiles(o.inputs).files.length > 1) throw new ArgumentError("--words splits one take; with one file per line there is nothing to split");
    if (o.music) require("./lib/musicfit").command();
  } else add("words", o.words);
  const video = o.command === "fit" ? o.video || named : null;
  // With a file missing the run's plan is not made, so the media files that
  // are there are told by their first bytes here, as the run tells them
  // before any work: a list of other files, or a file of no format
  // voiceoverfit reads, is refused in the dry run too (see lib/media.js).
  if (inputs.some((i) => !i.exists)) require("./lib/voice-fit").tellThere(o.command === "fit" ? o.inputs : [], o.command === "fit" ? [{ path: video, how: !o.video && cueSet && cueSet.besideVideo ? { follow: false, oneName: true } : {} }, { path: o.music }] : [{ path: o.inputs[0] }]);
  if (video && o.length !== undefined) throw new ArgumentError(`voice.wav is as long as ${path.basename(video)} when a video is given or named by the cues file; leave out --length`);
  const missing = inputs.filter((i) => !i.exists && !(i.role === "video" && i.path === missingNamed)).map((i) => i.path);
  if (missing.length) notes.push(...givenLinks(o));
  let out;
  let writes;
  // The folder as the run would find it: what it would replace there and
  // remove (see claim).
  let plan;
  // With a file missing, the names that file decides whether the run
  // writes, and when the run would not ([{ names, when }]): an earlier
  // run's file of one of those names is not said to go, only when it would.
  const undecided = [];
  if (o.command === "check") {
    if (!missing.length) {
      const p = await require("./lib/voice-check").planCheck(o.inputs[0], o);
      ({ dir: out, plan } = p);
      notes.push(...p.links);
    } else {
      out = o.out || require("./lib/voice-check").checkDir(path.resolve(o.inputs[0]));
      plan = await claim(out, { kind: "check", inputs: inputs.map((i) => i.path) });
    }
    writes = ["CHECK.md", "check.json", "wave.png"];
  } else if (o.command === "clean") {
    // The words that stay, which a run writes only where one went or moved.
    const kept = "clean-words.json";
    const keptWhen = `${kept} (when a cut or the tempo takes or moves a word)`;
    if (o.words) undecided.push({ names: [kept], when: "no cut and no tempo takes or moves a word" });
    if (!missing.length) {
      const p = await require("./lib/voice-clean").planClean(o.inputs[0], o);
      out = p.dir;
      writes = p.writes.map((n) => (n === kept ? keptWhen : n));
      plan = { ...p.plan, names: p.plan.names.filter((n) => n !== kept) };
      notes.push(...p.links, ...replacesNote(p.replaces, p.dir));
    } else {
      // A VOICEOVERFIT_MAX_SECONDS that is no number of seconds refuses the
      // run whatever the take is (see maxSeconds).
      require("./lib/voice-clean").maxSeconds();
      out = o.out || require("./lib/out").defaultDir(`voiceoverfit-clean-${require("./lib/voice-clean").cleanName(o.inputs[0])}`, "clean");
      plan = await claim(out, { kind: "clean", writes: ["voice.wav", "clean.json", "wave.png", "VOICE.md"], inputs: inputs.map((i) => i.path) });
      writes = ["voice.wav", "clean.json", "wave.png", "VOICE.md", "clean.mp4 (when the recording is a video)", ...(o.words ? [keptWhen] : [])];
      undecided.push({ names: ["clean.mp4"], when: `${path.basename(o.inputs[0])} is no video` });
    }
    const stretches = ["cut", "keep"].filter((k) => o[k]).map((k) => FLAGS[k]);
    if (stretches.length) later.push(`${stretches.join(" and ")} against the length and the pauses of ${path.basename(o.inputs[0])}, once it is read`);
  } else if (!missing.length) {
    const p = await require("./lib/voice-fit").planFit(o.inputs, { ...o, cuesRead: cueSet });
    fitPlan = p;
    out = p.dir;
    plan = p.folderPlan;
    writes = describe(p.writes);
    notes.push(...p.warnings, ...p.notes);
    // An earlier fit's own voice on that fit's mix.mp4 whose sound held the
    // voice alone: the warning on what that fit laid under its lines has
    // nothing to name, and the run leaves that sound out all the same.
    if (p.ownVoice && !(p.beds && p.beds.length)) notes.push(`${path.basename(p.videoFile)}'s own sound is an earlier fit's mix of this voice: it is left out of the mix, so the voice is not heard twice, and its picture alone is used.`);
    notes.push(...replacesNote(p.replaces, p.dir));
    // Without a video or a length, the timeline ends where the lines do.
    if (o.hit !== undefined && !p.length) later.push("--hit against the end of the timeline, where the lines end, once the sound is read");
  } else {
    out = o.out || require("./lib/out").defaultDir(`voiceoverfit-${require("./lib/voice-fit").defaultName(typed(o.cues) ? null : o.cues, cueSet ? cueSet.kind : null, o.inputs[0])}`, "fit");
    const captions = Boolean(o.script) || noted;
    const names = ["voice.wav", "cues.json", "wave.png", "VOICE.md", ...(captions ? ["phrases.json", "captions.srt", "captions.vtt"] : []), ...(video || o.music ? ["mix.wav"] : []), ...(video ? ["mix.mp4"] : []), ...(o.music ? ["music"] : [])];
    writes = describe(names);
    // A cues file not there yet may name a video, and hold step notes.
    if (!typed(o.cues) && !cueSet) {
      const cues = path.basename(String(o.cues));
      const mix = video ? [] : o.music ? ["mix.mp4"] : ["mix.wav", "mix.mp4"];
      const words = captions ? [] : ["phrases.json", "captions.srt", "captions.vtt"];
      if (mix.length) writes.push(`${require("./lib/report").list(mix)} (when ${cues} names a video)`);
      if (words.length) writes.push(`phrases.json, captions.srt and captions.vtt (when ${cues} has words for the lines)`);
      if (mix.length) undecided.push({ names: mix, when: `${cues} names no video` });
      if (words.length) undecided.push({ names: words, when: `${cues} has no words for the lines` });
    }
    if (o.hit !== undefined && o.length === undefined) {
      if (video) later.push(`--hit against the length of ${path.basename(video)}, once it is read`);
      else if (stated) {
        if (typeof o.hit === "number" && o.hit > stated - 0.5) throw new ArgumentError(`--hit lands at ${o.hit} s and has to leave at least half a second before the end (${stated} s)`);
      } else later.push("--hit against the end of the timeline, where the lines end, once the sound is read");
    }
    if (missingNamed) {
      require("./lib/voice-fit").dropsMix(cueSet, out, missingNamed);
      notes.push(require("./lib/voice-fit").missingVideoNote(cueSet, missingNamed, Boolean(o.music)));
    }
    // The folder as the run would find it, refused now as it would be then.
    plan = await claim(out, { kind: "fit", music: Boolean(o.music), writes: names, inputs: inputs.map((i) => i.path) });
  }
  // The settings the run goes by, each only where it applies: typed cues
  // (a cues file is an input), how far the video's own sound or the music
  // dips only when there is one to dip, clean's --max-speed only with its
  // --length.
  const settings = {};
  const applies = {
    cues: () => typed(o.cues),
    // With the video read, only one with a sound of its own that stays:
    // not when it has none, nor when the voice is that video's own file.
    // Nor when the voice is an earlier fit's own on that fit's mix.mp4, whose
    // sound the run leaves out whole (see voice-fit's planFit).
    duck: () => Boolean(o.music || (fitPlan ? fitPlan.videoInfo && fitPlan.videoInfo.audio && o.videoSound !== "drop" && !(fitPlan.fromVideo && !o.videoSound) && !fitPlan.ownVoice : video && o.videoSound !== "drop")),
    maxSpeed: () => o.command !== "clean" || o.length !== undefined,
  };
  const keys = { fit: ["cues", "fps", "lufs", "lead", "gap", "maxSpeed", "duck", "videoSound", "soundTracks", "length", "hit", "skip"], clean: ["lufs", "maxPause", "cut", "keep", "length", "maxSpeed", "soundTracks", "skip"], check: ["lufs", "maxPause", "soundTracks"] }[o.command];
  // A fit with --no-clean cleans nothing, so of --skip only pauses applies.
  // Stretches are given as the text their option takes.
  const value = (k) => (k === "skip" && o.noClean && Array.isArray(o.skip) ? o.skip.filter((s) => s === "pauses") : (k === "cut" || k === "keep") && o[k] ? o[k].text : k === "soundTracks" && o[k] ? tracksText(o[k]) : o[k]);
  for (const k of keys) {
    const v = value(k);
    if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length) && (!applies[k] || applies[k]())) settings[k] = v;
  }
  if (o.noClean) settings.clean = false;
  const gone = removes(plan);
  for (const u of undecided) {
    const maybe = gone.filter((n) => u.names.includes(n));
    if (maybe.length) later.push(`whether it removes ${require("./lib/report").list(maybe)}, which an earlier run wrote: only when ${u.when}`);
  }
  return { dryRun: true, command: o.command, inputs, out: path.resolve(out), writes, removes: gone.filter((n) => !undecided.some((u) => u.names.includes(n))), settings, later, notes, missing };
}

// What a dry run says of an earlier run of another job it would replace.
function replacesNote(replaces, dir) {
  if (!replaces) return [];
  return [replaces.fit ? `It replaces the fit in ${dir}, of ${replaces.fit}.` : `It replaces the clean in ${dir}, of ${replaces.clean}.`];
}

// The settings as the flags that give them.
const FLAGS = { cues: "--cues", fps: "--fps", lufs: "--lufs", lead: "--lead", gap: "--gap", maxSpeed: "--max-speed", duck: "--duck", videoSound: "--video-sound", soundTracks: "--sound-tracks", length: "--length", hit: "--hit", skip: "--skip", maxPause: "--max-pause", cut: "--cut", keep: "--keep" };

// The names a fit writes, as the dry run lists them.
function describe(names) {
  const has = (n) => names.includes(n);
  return ["voice.wav", "cues.json", "wave.png", "VOICE.md", ...(has("captions.srt") ? ["phrases.json, captions.srt and captions.vtt"] : []), ...(has("mix.mp4") ? ["mix.wav and mix.mp4"] : has("mix.wav") ? ["mix.wav"] : []), ...(has("music") ? ["music/ (musicfit's fit of the track)"] : [])];
}

function dryRunText(d) {
  const lines = [`Would ${d.command === "fit" ? "fit the voice to the cues" : d.command === "clean" ? "clean the recording" : "check the track"} into ${d.out}`];
  for (const i of d.inputs) lines.push(`  ${i.role.padEnd(9)} ${i.path}${i.exists ? "" : "  (not found)"}`);
  lines.push(`  writes    ${d.writes.join(", ")}`);
  // As the summary's Removed line words them.
  if (d.removes.length) lines.push(`  removes   ${require("./lib/report").list(d.removes.map((n) => (n === "music" ? "musicfit's files in music/" : n)))}, which an earlier run wrote and this one does not`);
  const s = Object.entries(d.settings).map(([k, v]) => (k === "clean" ? "--no-clean" : `${FLAGS[k] || k} ${Array.isArray(v) ? v.join(",") : v}`));
  if (s.length) lines.push(`  settings  ${s.join(" ")}`);
  if (d.later.length) lines.push(`  later     ${d.later.join("; ")}`);
  for (const n of d.notes || []) lines.push(`  note      ${n}`);
  lines.push("", d.missing.length ? `No sound was read. ${d.missing.length === 1 ? "One file is" : `${d.missing.length} files are`} not there yet.` : "No sound was read; the arguments are good as far as they can be told without the sound.");
  return lines.map(oneLine).join("\n");
}

// A summary's line under a label, every label padded to one width.
const row = (width) => (label, text) => `  ${label.padEnd(width)}${text}`;

// What the run found in an output folder that was there already.
function folderLines(dir, folder, width = 8) {
  const { list } = require("./lib/report");
  const at = row(width);
  const lines = [];
  if (folder && folder.replacedCheckOf) lines.push(`  Replaced the check of ${folder.replacedCheckOf}, which was in ${dir}`);
  if (folder && folder.replacedFitOf) lines.push(`  Replaced the fit of ${folder.replacedFitOf}, which was in ${dir}`);
  if (folder && folder.replacedCleanOf) lines.push(`  Replaced the clean of ${folder.replacedCleanOf}, which was in ${dir}`);
  if (folder && folder.removed.length) lines.push(`  Removed ${list(folder.removed.map((n) => (n === "music" ? "musicfit's files in music/" : n)))}, which an earlier run wrote and this one does not`);
  if (folder && folder.kept && folder.kept.length) {
    const kept = folder.kept.map((k) => path.relative(process.cwd(), k) || k);
    lines.push(at("Left", `${list(kept)} as ${kept.length === 1 ? "it was: it holds" : "they were: they hold"} files an earlier run could not put back`));
  }
  return lines;
}

// The last line of a summary, which an assistant follows: it names the
// report as the one in the out folder where the user named that folder with
// --out (`given`), and no word of the folder's name, which is the user's and
// could read as more to do; else as `own` names it, by the folder the run
// named itself, of letters, digits and dashes alone (see out's slug).
const readLine = (given, report, own, what) => `Read ${given ? `${report} in the out folder` : own} for ${what}.`;

function fitSummary({ dir, result: c, folder, hum = null, given = false }) {
  const v = c.source.voice;
  const of = Array.isArray(v) ? `of ${v.length === 1 ? v[0] : `${v.length} line files`}` : `from ${v}/`;
  const on = c.source.cues === "--cues" ? "the cues given" : c.source.cues;
  const lines = [`Placed ${c.lines.length} ${c.lines.length === 1 ? "line" : "lines"} ${of} on ${on} in ${dir} (${sec(c.length)}, ${c.fps} fps)`];
  // Each line's cue by the cues' own word, as VOICE.md's table has it.
  const unit = c.source.cueKind === "steps" ? "step" : c.source.cueKind === "timeline" ? "clip" : "cue";
  for (const l of c.lines) {
    const how = { fits: "fits", tightened: `pauses ${sec(l.tightened)} shorter`, faster: `${((l.speed - 1) * 100).toFixed(1)} % faster${l.tightened > 0.005 ? `, pauses ${sec(l.tightened)} shorter` : ""}`, over: `runs ${sec(l.over)} over`, lost: `not heard, runs ${sec(l.over)} over` }[l.fit];
    // A line file that gave up some of the stretch after its last word that
    // stands out, to fit its time.
    const sooner = l.endCut > 0.005 ? `, its end ${sec(l.endCut)} sooner, past its last word that stands out` : "";
    // A line the one before pushed past its cue starts late, fitting or not.
    const late = l.pushed > 0.005 ? `, starts ${sec(l.pushed)} late` : "";
    // The last line heard may be cut at the end; one past it is on no time.
    const cut = l.cut > 0.005 ? `, its last ${sec(l.cut)} cut at the end` : "";
    const when = l.fit === "lost" ? "after the end".padEnd(20) : `${sec(l.start).padStart(8)} to ${sec(l.end).padStart(8)}`;
    lines.push(`  ${String(l.n).padStart(2)}  ${when}  ${unit} ${l.cue}  ${how}${sooner}${late}${cut}`);
  }
  // Labels as wide as the widest, Captions, and a space.
  const at = row(9);
  lines.push(at("Voice", `voice.wav at ${c.loudness.integrated} LUFS, true peak ${c.loudness.truePeak} dBTP`));
  if (c.mix) lines.push(at("Mix", `${c.video ? "mix.mp4 and mix.wav" : "mix.wav"} at ${c.loudness.mix.integrated} LUFS${c.music ? ", with the music from musicfit in music/" : ""}`));
  // The hum the cleaning found, as clean's summary gives it.
  if (hum) lines.push(at("Hum", hum));
  if (c.video && c.picture && c.picture !== "copied") lines.push(at("Video", `mix.mp4's picture encoded again with ${c.picture}, since ${c.source.videoFile}'s cannot be copied into an MP4 as it was`));
  if (c.video && c.mp4Over && Number.isFinite(c.mp4TruePeak)) lines.push(at("Mix", `mix.mp4's sound ${(c.mp4Lowered || 0).toFixed(1)} dB lower than mix.wav's, and its AAC's true peak still ${c.mp4TruePeak.toFixed(1)} dBTP, over -1 dBTP`));
  else if (c.video && c.mp4Lowered > 0) lines.push(at("Mix", `mix.mp4's sound ${c.mp4Lowered.toFixed(1)} dB lower than mix.wav's, so its AAC keeps the true peak under -1 dBTP`));
  if (c.videoSound && c.videoSound.left && c.videoSound.fitMix) lines.push(at("Mix", `without ${c.source.videoFile}'s own sound, an earlier fit's mix${c.videoSound.fitMix.video ? ` of ${c.videoSound.fitMix.video}` : ""}${c.videoSound.why === "voice" ? (c.source.fromVideoBy === "fit" ? " that holds this voice" : ", since the voice comes from it") : ""}: its picture alone is used`));
  else if (c.videoSound && c.videoSound.left && c.videoSound.why === "voice") lines.push(at("Mix", `without ${c.source.videoFile}'s own sound, since the voice comes from it`));
  if (c.videoSound && c.videoSound.voiceTracks) lines.push(at("Mix", `without sound track${c.videoSound.voiceTracks.length > 1 ? "s" : ""} ${require("./lib/report").list(c.videoSound.voiceTracks.map(String))} of ${c.source.videoFile}, since the voice comes from ${c.videoSound.voiceTracks.length > 1 ? "them" : "it"}`));
  if (c.videoSound && c.videoSound.leftOut) lines.push(at("Mix", `${c.source.videoFile}'s own sound left out from ${sec(c.videoSound.leftOut.from)} to ${sec(c.videoSound.leftOut.to)}, where the voice comes from it`));
  if (c.captions) lines.push(at("Captions", `captions.srt and captions.vtt, ${c.captions.count} ${c.captions.count === 1 ? "caption" : "captions"}`));
  else lines.push(at("Captions", "none, since no line has its words; give the script with --script for them"));
  for (const short of require("./lib/report-fit").shortOf(c)) lines.push(at("Note", short));
  // The cleaning steps --skip left out, as VOICE.md names them.
  if (c.clean && c.clean.skipped && c.clean.skipped.length) lines.push(at("Note", `Left out of the cleaning on request: ${require("./lib/report").list(c.clean.skipped)}.`));
  for (const w of c.warnings) lines.push(at("Warning", w));
  for (const n of c.notes) lines.push(at("Note", n));
  lines.push(...folderLines(dir, folder, 9));
  lines.push("", readLine(given, "VOICE.md", `${dir}/VOICE.md`, "where each line landed"));
  return lines.map(oneLine).join("\n");
}

// `roomAfter`: check's reading of the voice.wav the clean wrote as the
// clean read it, which clean.json keeps to the tenth, shown rounded once,
// as check's row and VOICE.md show it (see cleanMarkdown).
function cleanSummary({ dir, result: c, folder, roomAfter = c.room.after, given = false }) {
  const lines = [`Cleaned ${c.input} into ${dir}`];
  const { dbfs, otherHum, leveled, silentAsRecorded, roomChange, roomPartAfter, askedEdges, longestCuts, stretchesSaid, pictureHow, list, r2 } = require("./lib/report");
  // What made it that long: the cuts and how much they took, and with
  // --length the tempo, the silence added and what was cut from its end.
  const how = [...(c.cuts.length ? [`${c.cuts.length} ${c.cuts.length === 1 ? "cut" : "cuts"}, ${sec(c.pauses.removed)} out`] : [])];
  if (c.fit && c.fit.tempo > 1.0005) how.push(`${((c.fit.tempo - 1) * 100).toFixed(1)} % faster`);
  if (c.fit && c.fit.padded > 0.005) how.push(`${sec(c.fit.padded)} of silence added`);
  if (c.fit && c.fit.trimmed > 0.005) how.push(`${sec(c.fit.trimmed)} cut from its end`);
  lines.push(`  Length  ${sec(c.length.before)} to ${sec(c.length.after)}${how.length ? ` (${how.join(", ")})` : ""}`);
  // What became of the stretches asked out (--cut): the edges that went to a
  // pause, those that found none, and the stretches nothing was cut of.
  const { moved, open } = askedEdges(c);
  const edges = (n) => (n === 1 ? "1 edge" : `${n} edges`);
  const whole = (c.asked || []).filter((s) => s.from === null).map((s) => s.asked);
  const became = [...(moved.length ? [`${edges(moved.length)} moved to a pause`] : []), ...(open.length ? [`${edges(open.length)} found no pause, so listen there`] : []), ...(whole.length ? [`nothing was cut of ${stretchesSaid(whole)}`] : [])];
  if (became.length) lines.push(`  Cuts    ${became.join("; ")} (VOICE.md has the times)`);
  // What a silent part of a video shows goes with it.
  const look = c.video && c.video.cut ? longestCuts(c) : [];
  if (look.length) {
    const { clock, onClock } = require("./lib/stretches");
    const longest = look.slice(0, 3);
    lines.push(`  Look    ${longest.length === c.cuts.length ? "what was cut" : longest.length === look.length ? "what clean cut out of the picture by itself" : look.length < c.cuts.length ? "the longest cuts clean made by itself" : "the longest cuts"}: ${list(longest.map((x) => `${onClock({ from: r2(x.from), to: r2(x.to) })} of ${c.input}, at ${clock(r2(x.at))} of clean.mp4`))}; what a silent part shows is gone too, and --keep holds one`);
  }
  const est = c.loudness.estimated;
  if (est && c.loudness.after.integrated === null) lines.push(`  Level   too short for an integrated loudness; leveled by its power to about ${Math.round(est.after)} LUFS, true peak ${c.loudness.after.truePeak} dBTP`);
  else lines.push(`  Level   ${c.loudness.before.integrated} to ${c.loudness.after.integrated} LUFS, true peak ${c.loudness.after.truePeak} dBTP`);
  // Digital silence is no room heard (D17), and the fit's reading of a
  // take or line files this clean read nothing of (`byFit`) none of its
  // own, which VOICE.md and the note say: no line, where it gave that
  // reading as the room before and after. After is what check of voice.wav
  // reads, as VOICE.md gives it (D23), "not heard" only where no room is
  // heard after either, where it opened a line whose after check passed as
  // a room; and what the row says of a room that changes level goes beside
  // the figure it is said of (see report's roomPartAfter). Before is digital
  // silence only where the take's own reading took its pauses for no sound
  // (see report's leveled, D25 of the v11 decisions).
  const after = roomAfter;
  const before = leveled(c.room.before, c.room.recorded);
  const change = roomChange(c.room);
  const changeAfter = roomPartAfter(c.room);
  if (c.room.before !== null && !c.room.byFit) lines.push(silentAsRecorded(c.room.before, c.room.recorded) ? (after === null ? "  Room    not heard: digital silence before, not measured after" : after <= -100 ? "  Room    not heard: digital silence, before and after" : `  Room    digital silence before, ${dbfs(after)} after at the new loudness`) : after === null ? `  Room    ${before} before at the new loudness${change}; not measured after` : after <= -100 ? `  Room    ${before} before at the new loudness${change}; digital silence after` : changeAfter || !change ? `  Room    ${before} to ${dbfs(after)} at the new loudness${change}` : `  Room    ${before} before at the new loudness${change}; ${dbfs(after)} after`);
  // The hum after as check of voice.wav reads it, as VOICE.md gives it (D27
  // of the v11 decisions): "notched out" only where it reads none there,
  // where the line said so beside a VOICE.md that gave the hum at -62 dBFS
  // after; a hum it hears on the other base said with its base
  // (`afterBase`).
  if (c.hum) lines.push(`  Hum     ${c.hum.base} Hz, ${!c.hum.notched.length ? "left in" : Number.isFinite(c.hum.after) ? `notched, ${otherHum(c.hum.afterBase, c.hum.base, true)}${dbfs(c.hum.after)} after` : c.hum.afterNotMeasured ? "notched, not measured after" : "notched out"}`);
  for (const s of c.steps) lines.push(`  Done    ${s}`);
  if (c.video) {
    const how = pictureHow(c.video);
    const what = c.video.still ? `the still picture of ${c.input} over the clean sound, ${how}` : `its picture ${how}${c.video.ends !== undefined ? `, ending with the picture at ${sec(c.video.ends)}` : ""}`;
    const peak = c.video.over && Number.isFinite(c.video.truePeak) ? `, its sound ${c.video.lowered.toFixed(1)} dB lower than voice.wav's and its AAC's true peak still ${c.video.truePeak.toFixed(1)} dBTP, over -1 dBTP` : c.video.lowered > 0 ? `, its sound ${c.video.lowered.toFixed(1)} dB lower than voice.wav's so its AAC keeps the true peak under -1 dBTP` : "";
    lines.push(`  Video   clean.mp4, ${what}${peak}`);
  }
  if (c.words) lines.push(`  Words   ${c.words}, the words that stay at their times in voice.wav${c.video && c.video.cut ? ` and clean.mp4${c.video.ends !== undefined ? `, those past ${sec(c.video.ends)} in voice.wav alone` : ""}` : ""}`);
  for (const w of c.warnings || []) lines.push(`  Warning ${w}`);
  for (const n of c.notes) lines.push(`  Note    ${n}`);
  if (c.clipping.places) lines.push(`  Note    Clipped in ${c.clipping.places} ${c.clipping.places === 1 ? "place" : "places"}${require("./lib/report").clippedIn(c.clipping)}; that cannot be undone here.`);
  lines.push(...folderLines(dir, folder));
  lines.push("", readLine(given, "VOICE.md", `${dir}/VOICE.md`, "the numbers before and after"));
  return lines.map(oneLine).join("\n");
}

// A check without --out writes next to the file it checked, or into the fit's
// folder for one in its music/ (`beside`, see voice-check's checkDir), in a
// folder whose place is the user's to name.
function checkSummary({ dir, result: r, folder, given = false, beside = true }) {
  const lines = [`${r.pass ? "PASS" : "FAIL"} ${r.file}${r.warnings.length ? `, ${r.warnings.length} ${r.warnings.length === 1 ? "warning" : "warnings"}` : ""}`];
  for (const c of r.checks) if (c.status !== "pass") lines.push(`  ${c.status.padEnd(5)} ${c.name}: ${c.expected && c.status !== "info" ? `${String(c.found).replace(/\.$/, "")} (asked for ${c.expected})` : c.found}`);
  for (const n of r.notes || []) lines.push(`  note  ${n}`);
  lines.push(...folderLines(dir, folder));
  lines.push("", readLine(given, "CHECK.md", `CHECK.md in ${path.basename(dir)}/ ${beside ? "next to the file" : "in the fit's folder"}`, "every check"));
  return lines.map(oneLine).join("\n");
}

// JSON as stdout gets it (see lib/json.js toJson).
const { toJson } = require("./lib/json");

// The report as JSON, with what was found in a folder that was there.
const asJson = (r) => toJson(r.folder && (r.folder.removed.length || r.folder.replacedCheckOf || r.folder.replacedFitOf || r.folder.replacedCleanOf || (r.folder.kept && r.folder.kept.length)) ? { ...r.result, folder: r.folder } : r.result, 2) + "\n";

// An error as the terminal shows it: after the kit's name, but for one
// made for a program the run cannot use (`unusable`), whose message names
// the kit itself first, as "voiceoverfit needs ffmpeg" does, where it
// printed "voiceoverfit: voiceoverfit could not start ffmpeg" (v9 round).
// That is told by what made the error, never by its words: a message that
// starts with a file's name, as "<name> holds no voice" does, always comes
// after the kit's name, where a soundless video named "voiceoverfit needs
// ffmpeg.mp4" printed a line that reads as a missing ffmpeg's (v12 third
// round, items 4, 7 and 12 of the v12 second rechecks). --json gives the
// message as it is. On one line, as a message is one, so a name in it
// starts no line of its own (see report's oneLine).
// `message` is the error's own, or its words with what became of a
// --params-once file after them (lib/params.js removedWords()).
const stated = (err, message = String(err && err.message !== undefined ? err.message : err)) => (err && err.unusable && /^voiceoverfit /.test(message) ? oneLine(message) : `voiceoverfit: ${oneLine(message)}`);

// Every name a run is given from the folder it was started in is made whole
// from it, so a folder the system does not give the path of ends the run
// before any work, a dry run too, with a --params-once file left: in one
// taken away since, the dry run said a run would work, and the run ended in
// the system's words, "uv_cwd", once its work was done.
function lostFolder() {
  try {
    process.cwd();
    return null;
  } catch (err) {
    if (err.code === "ENOENT") return new ArgumentError("The folder voiceoverfit was started in is not there any more: run it from one that is there");
    if (["ENOBUFS", "ERANGE", "ENAMETOOLONG"].includes(err.code)) return new ArgumentError("The folder voiceoverfit was started in has a path longer than the system takes: run it from a folder nearer the root");
    return new ArgumentError(`The system does not give the path of the folder voiceoverfit was started in (${err.code}): run it from another folder`);
  }
}
function startFolder() {
  const lost = lostFolder();
  if (lost) throw lost;
}

// The checks of the world the options call for before any work, made once
// the parameters are taken (lib/params.js takeParams()), so that no name the
// options give is looked at on the disk before a --params-once file is gone:
// cues typed as times that are not all good are refused by the time that is
// wrong, rather than as a file that is not there, unless a file has that
// name. build() checks the options' forms alone.
function looked(o) {
  if (o.command === "fit" && nearTimes(o.cues) && !fs.existsSync(o.cues)) refuseTimes(o.cues, o.fps || 30);
}

async function main() {
  // First, before any write: when a write to stdout or stderr fails, as
  // when whatever reads it went away (EPIPE: a pipe into head or true), a
  // terminal was closed (EIO) or the disk is full (ENOSPC, /dev/full), the
  // run goes on quietly to its end, and ends with its own exit code,
  // instead of failing half way in Node's trace of an unhandled error.
  // Touching both streams also makes a pipe's descriptor not wait, as
  // writeAll() needs to give up on a reader that never reads
  // (lib/params.js).
  let quiet = false;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", () => {
      quiet = true;
    });
  }
  const argv = process.argv.slice(2);
  const { spellingAt, paramsForm, takeParams, removedWords, cut } = require("./lib/params");
  let options;
  let form = null;
  // Asked for JSON by --json before any --, or by json in the parameters.
  let json = (argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv).includes("--json");
  // A run made with one of the parameters' spellings, which a program or an
  // assistant writes: its refusals come without the usage of the flags.
  const params = spellingAt(argv, VALUED) >= 0;
  // Whether the parameters were taken, and a --params-once file is gone.
  let taken = false;
  try {
    // The parameters as one JSON object, read and taken before any other
    // work: a --params-once file goes once they are taken, before any name
    // they give is looked at on the disk and before any program starts, and
    // stays where the kit refuses them (lib/params.js takeParams()). Before
    // that only the file itself and the folders and links on its way are
    // looked at, as it is taken through no link that leads elsewhere.
    form = paramsForm(argv, VALUED);
    if (form) {
      options = await takeParams(form, (object) => {
        json = object.json === true;
        const built = build(readObject(object));
        startFolder();
        return built;
      });
      taken = true;
    } else options = parse(argv);
    if (!options.help && !options.version) looked(options);
  } catch (failed) {
    // A file of parameters named from the folder the run was started in went
    // with that folder, or --params-once took none there, as no link on the way
    // can be told where the system does not give that folder's path (`told`):
    // the run says that of the two which keeps every run from working there.
    // Of a file it has read, what lib/params.js says stands: Node goes on
    // giving the path it once had, where the folder goes after that.
    const lost = (failed.missing || failed.told) && !path.isAbsolute(form.value) && lostFolder();
    const err = lost && failed.told ? new ArgumentError(`${lost.message}, and ${cut(form.value)} was left as it was`) : lost || failed;
    // Asked for JSON, a caller reading stdout gets it for a wrong argument
    // too, as for any other failure. The usage of the flags follows on
    // stderr after a run made with flags, for the person who typed them, and
    // not after one made with the parameters. The process ends once both
    // are written, as a reader that reads slowly gets all of a refusal (an
    // exit here cut stdout at 64 KiB). Refused once a --params-once file was
    // removed: the words say so.
    const message = taken ? removedWords(err.message, form) : err.message;
    if (json) process.stdout.write(toJson({ ok: false, error: message }) + "\n");
    process.stderr.write(params ? `${stated(err, message)}\n` : `${stated(err, message)}\n\n${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) return void process.stdout.write(`${USAGE}\n`);
  if (options.version) return void process.stdout.write(`${version}\n`);
  // Each progress line on one line, as it names a file the user gave.
  const log = options.json ? () => {} : (line) => {
    if (!quiet) process.stderr.write(`${oneLine(line)}\n`);
  };
  // A signal from here on stops the programs the run starts, and says so.
  require("./lib/out").hook({ json: options.json });
  try {
    startFolder();
    addresses(options);
    // Before any work, the ffmpeg and ffprobe the run uses are found and
    // asked their versions, and the musicfit --music runs is asked its
    // own: one that cannot be started or does not answer as itself stops
    // the run here, with what the system or the program said.
    await require("./lib/ffmpeg").ready();
    if (options.command === "fit" && options.music) await require("./lib/musicfit").musicfitReady();
    if (options.dryRun) {
      const d = await dryRun(options);
      process.stdout.write(options.json ? toJson(d, 2) + "\n" : terminal(dryRunText(d)) + "\n");
      return;
    }
    if (options.command === "check") {
      const { checkVoice } = require("./lib/voice-check");
      const r = await checkVoice(options.inputs[0], { lufs: options.lufs, maxPause: options.maxPause, soundTracks: options.soundTracks, out: options.out, log });
      const rel = path.relative(process.cwd(), r.dir) || ".";
      process.stdout.write(options.json ? asJson(r) : terminal(checkSummary({ dir: rel, result: r.result, folder: r.folder, given: options.out !== undefined, beside: path.dirname(r.dir) === path.dirname(path.resolve(options.inputs[0])) })) + "\n");
      if (!r.pass) process.exitCode = 1;
      return;
    }
    if (options.command === "clean") {
      const { cleanVoice } = require("./lib/voice-clean");
      const r = await cleanVoice(options.inputs[0], { lufs: options.lufs, maxPause: options.maxPause, length: options.length, maxSpeed: options.maxSpeed, soundTracks: options.soundTracks, words: options.words, cut: options.cut, keep: options.keep, skip: options.skip, out: options.out, log });
      const rel = path.relative(process.cwd(), r.dir) || ".";
      process.stdout.write(options.json ? asJson(r) : terminal(cleanSummary({ dir: rel, result: r.result, folder: r.folder, roomAfter: r.roomAfter, given: options.out !== undefined })) + "\n");
      return;
    }
    const { fitVoice } = require("./lib/voice-fit");
    const r = await fitVoice(options.inputs, {
      cues: options.cues,
      script: options.script,
      scriptText: options.scriptText,
      video: options.video,
      music: options.music,
      hit: options.hit,
      length: options.length,
      lead: options.lead,
      gap: options.gap,
      maxSpeed: options.maxSpeed,
      lufs: options.lufs,
      duck: options.duck,
      videoSound: options.videoSound,
      soundTracks: options.soundTracks,
      words: options.words,
      fps: options.fps,
      clean: !options.noClean,
      skip: options.skip,
      out: options.out,
      log,
    });
    const rel = path.relative(process.cwd(), r.dir) || ".";
    process.stdout.write(options.json ? asJson(r) : terminal(fitSummary({ dir: rel, result: r.result, folder: r.folder, hum: r.hum, given: options.out !== undefined })) + "\n");
  } catch (err) {
    // A --params-once file was removed once its parameters were taken, and
    // the message says so. The process ends once the words are written, as
    // a reader that reads slowly gets all of them (an exit here cut stdout
    // at 64 KiB).
    const message = removedWords(require("./lib/media").inWords(err.message), form);
    if (options.json) process.stdout.write(toJson({ ok: false, error: message }) + "\n");
    process.stderr.write(`${stated(err, message)}\n`);
    // A program the run started that is still going is stopped now, as the
    // exit that ended a failed run stopped it (lib/out.js hook()), so the
    // process ends once the words are written.
    require("./lib/children").stopAll();
    process.exitCode = err.exitCode === 2 ? 2 : 1;
  }
}

// The process ends once main's last words are written, or 10 s after the
// reader last took any of them (lib/params.js endInTime()).
if (require.main === module) main().finally(() => require("./lib/params").endInTime());

module.exports = { parse, readArgv, readObject, build, parseTime, parseFps, dryRun, USAGE, fitSummary, cleanSummary };
