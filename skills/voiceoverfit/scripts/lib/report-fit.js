"use strict";

// VOICE.md for a fit: where each line landed and what was done to make it
// fit, for people and coding agents.

const path = require("path");
const { sec, lufs, dbtp, dbfs, otherHum, leveled, silentAsRecorded, plural, prose, noted, named, params, RUNS, launchCheck, scriptInWords, words, list, LIMITS, ROOM_CHANGES, ROOM_CHANGES_FILES, NOT_READ, NOT_MEASURED, roomSentence, silenceAfter, afterCell, checkedAfter, roomPartAfter, edgeWay, isEdgeNote, roomChange, mp4Peak, fitSilenceSaid } = require("./report");

// Whether the steps a run names hold a noise reduction that ran, rather
// than one left out for leaving a loud room as it was (see clean's denoised).
const ranDenoise = (steps) => steps.some((x) => /room noise|noise reduction/i.test(x) && !/^Left out the noise reduction/.test(x));

const STATUS = {
  fits: "fits",
  tightened: "pauses tightened",
  faster: "sped up",
  over: "does not fit",
  lost: "not heard",
};

function what(l) {
  const parts = [];
  if (l.early) parts.push(`starts ${sec(l.early)} before its first word that stands out clearly`);
  if (l.apart && l.apart.first) parts.push(`starts with a sound ${sec(l.apart.first)} before the rest of its words`);
  if (l.apart && l.apart.last) parts.push(`ends with a sound ${sec(l.apart.last)} after the rest of its words`);
  if (l.endCut > 0.005) parts.push(`its end ${sec(l.endCut)} sooner, past its last word that stands out`);
  if (l.tightened > 0.005) parts.push(`pauses ${sec(l.tightened)} shorter`);
  if (l.speed > 1.0005) parts.push(`${((l.speed - 1) * 100).toFixed(1)} % faster`);
  if (l.fit === "over" || (l.fit === "lost" && l.over > 0.005)) parts.push(`runs ${sec(l.over)} over`);
  if (l.pushed > 0.005) parts.push(`starts ${sec(l.pushed)} late, after the line before`);
  else if (l.start !== null && l.start < l.slot.start - 0.005) parts.push("starts on its cue");
  if (l.cut > 0.005) parts.push(`its last ${sec(l.cut)} cut at the end`);
  return parts.length ? parts.join(", ") : "fits as it is";
}

// Whether mix.wav, and so mix.mp4, holds the voice alone: no music, and no
// sound of the video's own, or that sound left out, as VOICE.md's opening
// says.
const voiceAlone = (c) => Boolean(c.mix) && !c.music && !(c.videoSound && !c.videoSound.left);
// The stretches such a mix is silent in, as launch-film's allow takes
// them, from where the fit laid its lines, as their rows give them: from
// the timeline's start to the first line's start, from each line's end to
// the next line's start, and from the last line's end to the timeline's
// end, where launch-film's check of it warned of the first and of those
// between the lines and failed it where they filled half of it (v12
// round, items 2, 8 and 14 of the v11 second rechecks). "" where there is
// none. With `toEnd`, whether the last of them runs to the timeline's end,
// where the last line ends before it does.
function silentStretches(c, { toEnd = false } = {}) {
  const heard = c.lines.filter((l) => Number.isFinite(l.start) && Number.isFinite(l.end)).sort((a, b) => a.start - b.start);
  const out = [];
  let from = 0;
  for (const l of heard) {
    if (l.start - from >= 0.005) out.push(`${from.toFixed(2)}-${l.start.toFixed(2)}`);
    from = Math.max(from, l.end);
  }
  const last = Number.isFinite(c.length) && c.length - from >= 0.005;
  if (last) out.push(`${from.toFixed(2)}-${c.length.toFixed(2)}`);
  return toEnd ? last : out.join(",");
}

// A table cell, from the script's words: as VOICE.md quotes them (see
// report's words), as text, its bars escaped with every other ASCII
// punctuation character that means something there. Cut to its first 67
// characters where it has more than 70, never between the two halves of an
// emoji or another character past the first 65,536, which would come out
// as a replacement character.
const cell = (text) => words(String(text || "").replace(/\s+/g, " "));
const cut = (text) => (text.length > 70 ? `${text.slice(0, /[\ud800-\udbff]/.test(text[66]) ? 66 : 67)}...` : text);

// What a fit whose lines have no words says of its captions.
const NO_CAPTIONS = "No line has its words, so there are no captions: a fit given the script with `--script` (or step notes in steps.json) writes captions.srt, captions.vtt and phrases.json.";

// A loudness more than 0.5 LU under the one asked for: the true-peak
// ceiling stopped it there.
const under = (x, target) => Number.isFinite(x) && x < target - 0.5;

// The step that set the loudness, by the loudness it reached.
function reached(x, target) {
  return under(x, target) ? `Brought the loudness to ${lufs(x)}, short of the ${target} LUFS asked for` : `Set the loudness to ${target} LUFS`;
}

// Which of voice.wav and mix.wav stopped short of the loudness asked for,
// and why, as sentences without their full stop: the peaks, or for a mix
// over a quiet sound of the video's own, that sound.
function shortOf(c) {
  const t = c.loudness.target;
  const mix = c.loudness.mix;
  const quiet = Boolean(mix && mix.quietVideoSound);
  const v = under(c.loudness.integrated, t);
  const m = mix && !quiet && under(mix.integrated, t);
  const out = [];
  if (v || m) {
    const which = [...(v ? [`voice.wav at ${lufs(c.loudness.integrated)}`] : []), ...(m ? [`mix.wav at ${lufs(mix.integrated)}`] : [])];
    out.push(`The loudness stopped short of ${t} LUFS, ${list(which)}: any louder and the peaks would pass -1 dBTP`);
  }
  if (quiet) {
    const own = c.source.videoFile ? `${c.source.videoFile}'s own sound` : "the video's own sound";
    out.push(`mix.wav is at ${lufs(mix.integrated)}, under the ${t} LUFS asked for, since ${own} under the voice is quieter than the voice${c.videoSound && Number.isFinite(c.videoSound.loudness) ? ` (${lufs(c.videoSound.loudness)})` : ""} and fills the time between the lines. The mix is not lifted to make up for it, which would lift the voice past its loudness: the voice in it is at ${lufs(c.loudness.integrated)}, as in voice.wav`);
  }
  return out;
}

// The hum in a fit's voice.wav as its cues.json gives check's reading of it
// (`hum`, see the fit's humAfter), by the hum the fit read in the take
// (`hum`, its before.hum): left in where the fit notched none of it and
// check hears none, else its level, not found or not measured; a report
// that keeps no such reading says what the fit did.
// `shown`: that reading as the fit read it, which cues.json keeps to the
// tenth, shown rounded once, as check's row shows it. A hum check hears on
// another base than the take's (`afterBase`) is given with its base, where
// the 50 Hz hum's row gave check's 60 Hz hum after as its level.
function humAfter(c, hum, shown = null) {
  const read = c.hum && typeof c.hum === "object" ? c.hum : null;
  if (read && Number.isFinite(read.after)) return `${otherHum(read.afterBase, hum.base)}${dbfs(Number.isFinite(shown) ? shown : read.after)}`;
  if (!hum.notched) return "left in";
  if (!read) return "notched out";
  return read.afterNotMeasured ? "not measured" : "not found";
}

// The script and the cues as VOICE.md names them: a file by its name, and
// what was given as text, as that.
const scriptName = (c) => (c.source.script === "--script" ? "the script given as text" : c.source.script);

// `roomDigital`: whether check's reading of voice.wav (`room`) is digital
// silence, which a figure of -100 dB or under is but for the fit's reading
// of a take whose room it read at a level as recorded, which check gives
// as that level where it stands in for the room (see voice-check's roomOf,
// D25 of the v11 decisions).
// `roomShown` and `humShown`: check's readings of voice.wav's room tone and
// hum as the fit read them (dB, the room -120 for digital silence, null
// where not measured), which cues.json keeps to the tenth (`room`,
// `hum.after`): shown rounded once, as check's rows show them, where the
// tenth rounded again read a dB apart from check (v11 round, item 2 of its
// first rechecks). `unread`: the ffmpeg in use would not open that
// voice.wav (see report's checkedAfter). `again`: for a voice that is a
// video given with no video, the parameters of this fit with that video as
// its video too (see report's fitParams), which Using it gives.
function fitMarkdown(fit, { roomDigital = Number.isFinite(fit.room) && fit.room <= -100, roomShown = fit.room, humShown = null, unread = false, again = null, folder = "." } = {}) {
  // The names in it as its sentences write them (see report's named), but
  // the words that stand for cues or a script given as text, step notes or
  // a cues file's own words, which the sentences below look for.
  const s = fit.source;
  const nameOf = (v) => (["--cues", "--script", "the step notes", "the cues' text"].includes(v) ? v : named(v));
  const c = {
    ...fit,
    source: { ...s, videoFile: s.videoFile ? named(s.videoFile) : s.videoFile, voice: Array.isArray(s.voice) ? s.voice.map(named) : named(s.voice), cues: nameOf(s.cues), script: s.script ? nameOf(s.script) : s.script },
    music: fit.music ? { ...fit.music, track: named(fit.music.track) } : fit.music,
  };
  const lines = [];
  const unit = c.source.cueKind === "steps" ? "step" : c.source.cueKind === "timeline" ? "clip" : "cue";
  const voiceName = Array.isArray(c.source.voice) ? (c.source.voice.length === 1 ? c.source.voice[0] : `${c.source.voice.length} line files`) : c.source.voice;
  lines.push(`# ${c.source.videoFile ? `Voice on ${c.source.videoFile}` : `${voiceName} on ${c.source.cues === "--cues" ? "its cues" : c.source.cues}`}`, "");
  const intro = [`\`voice.wav\` is the voice on the ${c.source.videoFile ? "video's" : "cues'"} timeline: ${sec(c.length)} (${c.frames} frames at ${c.fps} fps), 48 kHz, the voice on both channels, at ${lufs(c.loudness.integrated)} with true peaks at ${dbtp(c.loudness.truePeak)}. ${c.source.pictureStarts ? `It starts where ${c.source.videoFile}'s own sound does, ${sec(c.source.pictureStarts)} before its first frame, so it goes under the video as that sound does.` : c.source.voiceIsVideo ? `It is on the cues' timeline alone, not on that of ${voiceName}, the video the voice comes from, as a note below says.` : "It starts at frame 0 of the video, so it goes under it as it is."}`];
  if (c.mix) {
    const beds = [];
    if (c.music) beds.push(`the music musicfit fitted to ${sec(c.length)} and ducked under the voice (in \`music/\`)`);
    if (c.videoSound && !c.videoSound.left) beds.push(`the video's own sound, ducked ${c.videoSound.duck} dB under the voice${c.videoSound.voiceTracks ? `, without its sound track${c.videoSound.voiceTracks.length > 1 ? "s" : ""} ${list(c.videoSound.voiceTracks.map(String))}, which the voice comes from` : ""}${c.videoSound.leftOut ? ` and left out from ${sec(c.videoSound.leftOut.from)} to ${sec(c.videoSound.leftOut.to)}, where the voice comes from it` : ""}`);
    if (beds.length) intro.push(`\`mix.wav\` has the voice over ${list(beds)}, at ${lufs(c.loudness.mix.integrated)}.`);
    else intro.push(`\`mix.wav\` is the voice alone${c.videoSound && c.videoSound.left ? "" : `, as ffprobe finds no sound in ${c.source.videoFile}`}, at ${lufs(c.loudness.mix.integrated)}.`);
    if (c.video) {
      const picture = !c.picture || c.picture === "copied" ? "its picture copied as it was" : `its picture encoded again with ${c.picture}, since ${c.source.videoFile}'s cannot be copied into an MP4 as it was`;
      // A launch-film timeline names no video: it sits next to the film.
      const found = !c.source.videoFound ? "" : c.source.cueKind === "timeline" ? ` (next to ${c.source.cues}, its timeline)` : ` (the video ${c.source.cues} names)`;
      intro.push(`\`mix.mp4\` is ${c.source.videoFile} with that mix as its sound${found}, ${picture}.${mp4Peak(c.mp4Lowered || 0, c.mp4Over ? c.mp4TruePeak : null, "mix.wav")}`);
    }
    // An earlier fit's mix given as the video, its sound left out: its
    // picture alone was used, and its sound, which holds that fit's voice,
    // could not be kept (the fit refuses that), but where the voice given
    // here is that fit's own, its voice.wav, the take it was made from or a
    // clean of its voice.wav (`ownVoice`, see planFit), which is why.
    if (c.videoSound && c.videoSound.left && c.videoSound.fitMix) {
      const of = c.videoSound.fitMix.video ? ` of ${named(c.videoSound.fitMix.video)}` : "";
      const own = { voice: "that voice is the one given here", take: "that voice was made from the take given here", clean: "the voice given here is a clean of it" }[c.source.ownVoice] || `that voice is the one given here${c.source.fromVideoBy === "sound" ? " (the same recording is found in both)" : ""}`;
      const why = { music: ", and the music takes its place", voice: `, since ${own}` }[c.videoSound.why] || " (--video-sound drop)";
      intro.push(`${c.source.videoFile} is an earlier fit's mix${of}, so only its picture is used: its own sound, which holds that fit's voice, was left out${why}.`);
    } else if (c.videoSound && c.videoSound.left) {
      const why = {
        music: "The video's own sound was left out, since the music takes its place (--video-sound duck keeps it).",
        voice: `The video's own sound was left out, since the voice is ${c.source.videoFile}'s own sound${c.source.fromVideoBy === "sound" ? " (the same recording is found in both)" : ""}, placed again line by line${c.videoSound.beneath ? `. ${c.videoSound.beneath.steady ? "The steady sound" : "The music or other sound"} under all of the voice in that sound went with it, as a warning below says; --video-sound duck keeps all of it under the lines.` : " (--video-sound duck keeps it under the lines as well)."}`,
      }[c.videoSound.why];
      intro.push(why || "The video's own sound was left out (--video-sound drop).");
    }
  }
  if (c.captions) intro.push(`The captions, from ${scriptName(c)}, are in \`captions.srt\` and \`captions.vtt\` (${plural(c.captions.count, "caption", "captions")}), and \`phrases.json\` has each phrase's time.`);
  else intro.push(NO_CAPTIONS);
  lines.push(intro.join(" "), "");
  for (const short of shortOf(c)) lines.push(`${short}.`, "");

  lines.push("## Where each line landed", "", `| # | ${unit[0].toUpperCase() + unit.slice(1)} | Starts | Ends | Text | What was done |`, "| --- | --- | --- | --- | --- | --- |");
  for (const l of c.lines) {
    // A line past the end is on no frame of the timeline.
    const at = (t, f) => (l.fit === "lost" ? "after the end" : `${sec(t)} (frame ${f})`);
    lines.push(`| ${l.n} | ${cell(`${l.cue} at ${sec(l.cueTime)}`)} | ${at(l.start, l.startFrame)} | ${at(l.end, l.endFrame)} | ${cell(l.text ? cut(l.text) : "")} | ${STATUS[l.fit] === "fits" ? what(l) : `${STATUS[l.fit]}: ${what(l)}`} |`);
  }
  // Over a steady sound that stays under the take, where its soft words
  // cannot be told from it, and for a line laid whole, the edges are said
  // as far as they are known.
  const whole = c.notes.some((n) => / was laid as the line\.$/.test(n));
  const byFile = c.source.split === "one file per line";
  // Line files over a steady sound that stays under their words run on
  // after their last word that stands out to their last sound, as a note
  // says.
  // Where the noise reduction took a loud room down and words said softer
  // than it with it (`softDown`), the edges are where the words stand out
  // from what it left.
  const down = c.before && c.before.softDown;
  const taken = byFile ? " Where the noise reduction took a loud room down, words said softer than that room went down with it, and a line's edges are where its words stand out from what it left, as a note says." : "";
  const edges = c.before && c.before.edgesNear ? (byFile ? `Starts and ends are where the first word starts and the last one ends, but for a line file whose words sit over a steady sound that stays under them: words within about 4 dB of that sound cannot be told from it, so that line starts at its first word that stands out from it${c.lines.some((l) => l.early) ? ", or where its row says before it," : ""} and runs on after its last such word to its file's last sound where it has the time, as a note says, and its captions end at that word.${down ? taken : ""}` : "Starts and ends are where the words stand out from the steady sound under the take: softer words, within about 4 dB of it, can be left out at a line's start or end, as a note says.") : down ? "Starts and ends are where the words stand out from what the noise reduction left of the loud room under them: words said softer than that room went down with it, as a note says." : "Starts and ends are where the first word starts and the last one ends.";
  const of = byFile ? "all of its file's sound" : "all of its stretch of the take";
  // A line whose row says it starts or ends with a short sound apart from
  // its words starts or ends there: a breath or a keystroke read as a word.
  const apart = c.lines.some((l) => l.apart);
  const edged = !apart ? edges : edges === "Starts and ends are where the first word starts and the last one ends." ? "Starts and ends are where the first word starts and the last one ends, or, where a row says so, at a short sound apart from them." : `${edges} Where a row says so, a line starts or ends at a short sound apart from its words, as a note says.`;
  lines.push("", `${edged}${whole ? ` A line laid whole is ${of}, as its note says, since where its words start and end is not known.` : ""}`, "");

  const b = c.before;
  if (b && (b.loudness !== undefined || b.files)) {
    lines.push("## Before and after", "", `| | ${b.files ? `The ${b.files} line files` : "The take"} | voice.wav |`, "| --- | --- | --- |");
    if (b.files) {
      lines.push(`| Loudness | ${b.loudness ? (b.loudness[0] === b.loudness[1] ? lufs(b.loudness[0]) : `${lufs(b.loudness[0])} to ${lufs(b.loudness[1])}`) : "silent"} | ${lufs(c.loudness.integrated)} |`);
      // Line files whose rooms are all digital silence, as text to speech or
      // a noise gate leaves them: no room tone, so the row is named for where it lies,
      // with what check of voice.wav reads there (D17 of the v9 decisions: it
      // gave digital silence after as the room tone; D23 of the v10: it gave
      // none measured where check of that voice.wav gave digital silence).
      if (b.room !== null && b.room !== undefined) lines.push(`| Quiet stretches | digital silence | ${afterCell(roomShown)} |`);
    } else {
      lines.push(`| Loudness | ${lufs(b.loudness)} | ${lufs(c.loudness.integrated)} |`);
      lines.push(`| True peak | ${dbtp(b.truePeak)} | ${dbtp(c.loudness.truePeak)} |`);
      // A take whose quiet stretches are digital silence has no room tone:
      // the row is named for where it lies (D17). voice.wav's figure is what
      // check of it reads (`room`, D23 of the v10 decisions), where it was
      // the fit's reading of its cleaned take, -66 dBFS beside check's -71;
      // that reading stays in cues.json (`before.roomAfter`), which check
      // gives as the fit read it where the lines hold no pause of their own.
      // What the row says of a room that changes level goes beside the
      // figure it is said of (see report's roomPartAfter).
      // The take's room is digital silence only where the take's own reading
      // took its pauses for no sound (`roomRecorded`, see report's leveled),
      // where a quiet room the loudness asked for brought under -100 dBFS was
      // called digital silence (D25 of the v11 decisions).
      const changeAfter = roomPartAfter({ after: c.room }, b.roomAfter);
      if (silentAsRecorded(b.room, b.roomRecorded)) lines.push(`| Quiet stretches | digital silence | ${afterCell(roomShown)} |`);
      else if (b.room !== null && b.room !== undefined) lines.push(`| ${Number.isFinite(c.room) && roomDigital ? "Quiet stretches" : "Room tone at the new loudness"} | ${leveled(b.room, b.roomRecorded)}${changeAfter ? "" : roomChange(b)} | ${afterCell(roomShown, roomDigital)}${changeAfter ? roomChange(b) : ""} |`);
      // The hum in voice.wav as check of it reads it (`hum` in cues.json, D27
      // of the v11 decisions): its level, not found where a search that
      // counts heard none, not measured, or left in where the fit notched
      // none of it; "notched out" stays the step in What was done, where the
      // row gave it of a voice.wav whose check found the hum at -62 dBFS.
      if (b.hum) lines.push(`| ${b.hum.base} Hz hum | ${dbfs(b.hum.level)} | ${humAfter(c, b.hum, humShown)} |`);
    }
    // Why there is no room tone, when there is none: music or another sound
    // under the voice, or no pause long enough to hear the room in.
    // The silence an earlier voiceoverfit fit laid between its lines, read
    // as the take's room, said so once, plainly (D11), and the sentence on
    // the row after it naming the room tone, which "It is shown" after that
    // sentence left to no word before it.
    // Digital silence is no room tone, so nothing is shown as one (D17).
    const changes = c.clean && ranDenoise(c.clean.steps) ? ` ${ROOM_CHANGES}` : "";
    const room = silentAsRecorded(b.room, b.roomRecorded) ? `${b.fitSilence ? fitSilenceSaid({ of: "take", sure: b.fitSilence === "laid", many: b.laidLines > 1 }) : silenceAfter(b.where, roomShown)}${changes}` : b.room !== null && b.room !== undefined ? `${roomSentence(b.levelFrom === "edges" ? "edges" : b.where, Number.isFinite(b.roomRecorded) ? b.roomRecorded : b.room, c.notes)} It is shown as it would be at the new loudness had only the level changed, ${checkedAfter(roomShown, roomDigital, unread)}.${changes}` : b.bed !== undefined ? "The quiet moments between the words hold music or another sound under the voice, as a warning below says, so the room tone is not measured." : b.onlySilence ? (b.fitSilence ? fitSilenceSaid({ only: true, sure: b.fitSilence === "laid" }) : "The take's only pauses are digital silence, so its room tone is not measured.") : b.faint ? "No voice in the take rises 10 dB over the steady sound under it, so the room cannot be told from the words and its room tone is not measured." : b.longPause ? NOT_MEASURED : NOT_READ;
    const denoised = Boolean(c.clean && ranDenoise(c.clean.steps));
    // Line files whose room is not measured are named, as one take's room
    // not measured is said.
    const filesSaid = (of, one, many) => (of.length === 1 ? `Line file ${of[0]} ${one}` : `Line files ${list(of)} ${many}`);
    // Where two line files share a name, as two fits' voice.wav do, each
    // such name with its line beside it, as cues.json keeps the lines (see
    // the fit's fileLabels), where "Line files line.wav and line.wav"
    // named neither.
    // Each name as the sentences write it (see report's named), told apart
    // by the names as the fit was given them.
    const voices = Array.isArray(fit.source.voice) ? fit.source.voice : [];
    const labelled = (names, ns) => names.map((n, i) => (voices.indexOf(n) !== voices.lastIndexOf(n) && Array.isArray(ns) && ns.length === names.length && Number.isInteger(ns[i]) && ns[i] > 0 ? `${named(n)} (line ${ns[i]})` : named(n)));
    const unmeasured = Array.isArray(b.unmeasured) && b.unmeasured.length ? ` ${filesSaid(labelled(b.unmeasured, b.unmeasuredLines), "has no pause between its words long enough to hear the room in, and the stretches before its first word and after its last were not read as its room, so its room tone is not measured.", "have no pause between their words long enough to hear the room in, and the stretches before their first word and after their last were not read as their room, so their room tone is not measured.")}` : "";
    // Line files whose room was read at their edges, by name, with the way
    // out off those files, as the note on them says (see the fit's
    // edgeFilesNote).
    const edgeList = Array.isArray(b.edgeFiles) ? b.edgeFiles : [];
    const edgeNames = edgeList.every((e) => e && typeof e.file === "string") ? labelled(edgeList.map((e) => e.file), b.edgeLines) : edgeList.filter((e) => e && typeof e.file === "string").map((e) => named(e.file));
    const atEdges = edgeNames.length ? ` ${filesSaid(edgeNames, "has its room tone read in the quiet stretch before the first word or after the last.", "have their room tone read in the quiet stretch before the first word or after the last.")} ${edgeWay({ again: "fit", files: edgeNames.length })}` : "";
    const faint = Array.isArray(b.faint) && b.faint.length ? ` ${filesSaid(labelled(b.faint, b.faintLines), "has no voice that rises 10 dB over the steady sound under it, so its room tone is not measured.", "have no voice that rises 10 dB over the steady sound under them, so their room tone is not measured.")}` : "";
    // Line files that are earlier fits' tracks, by name (D11): their digital
    // silence is that fit's, not text to speech's. Where two of the fit's
    // line files share a name, as two fits' voice.wav do, by their lines,
    // where "Line files voice.wav and voice.wav" named neither (v8 round).
    const fitFiles = Array.isArray(b.fitSilenceFiles) ? b.fitSilenceFiles.filter((f) => typeof f === "string") : [];
    const fitLines = new Set(voices).size < voices.length && Array.isArray(b.fitSilenceLines) && b.fitSilenceLines.length && b.fitSilenceLines.every((n) => Number.isInteger(n) && n > 0) ? b.fitSilenceLines : null;
    // Such line files' digital silence is no room the reports can name: it
    // is said once as those fits' silence, where VOICE.md also said every
    // line file has digital silence for its room, false where their take's
    // room sat 26 dB under the voice (D16). Other line files whose rooms are
    // all digital silence keep a sentence that their words lie on it, which
    // no longer calls it their room (D17), nor text to speech's, which the
    // reading cannot tell from a noise gate's (v9 round: it was said of
    // recorded line files a gate left silent between their words).
    const files = `Each line file was brought to the same loudness before the lines were placed.${b.room !== null && b.room !== undefined && !b.fitSilence ? " Every line file's words lie on digital silence, in which no room can be heard." : ""}${b.fitSilence ? ` ${fitSilenceSaid({ of: "files", files: fitLines ? [] : fitFiles, lines: fitLines || [], sure: b.fitSilence === "laid", many: b.laidLines > 1 })}` : ""}${unmeasured}${faint}${atEdges}${denoised ? ` ${ROOM_CHANGES_FILES}` : ""}`;
    lines.push("", b.files ? files : `${room} The gaps between lines on the timeline are silence.`, "");
  }

  lines.push("## What was done", "");
  const steps = [];
  const voice = Array.isArray(c.source.voice) ? c.source.voice : [c.source.voice];
  if (c.source.split === "one file per line") steps.push(`Took one file per line (${voice.length === 1 ? voice[0] : `${voice.length} files`}), each brought to the same loudness first so takes made apart sound as one.`);
  else if (c.source.split === "one line") steps.push(`Took ${voice[0]} as one line.`);
  else steps.push(`Split ${voice[0]} into ${plural(c.lines.length, "line", "lines")} ${c.source.split === "words" ? "by its word times" : c.source.split === "pauses" ? "at its longest pauses" : "at the pauses that best match the script's lines"}.`);
  const by = { notes: "the steps they were written for", "cue texts": "the cues they were written for", tags: "the [n] each line starts with", "the steps with notes": "the steps that have notes", "the steps": "the steps (a step that starts with the one before it counts as one)", "the pages": "the pages the demo shows", moments: "the steps (a step that starts with the one before it counts as one)", cues: `the ${unit}s` }[c.source.lines] || c.source.lines;
  const given = c.source.cues === "--cues";
  // Lines that come with their cues, as an earlier fit's cues.json has them,
  // are matched to nothing: each is taken with its cue.
  if (c.source.lines === "notes") steps.push(`Took the step notes in ${c.source.cues} as the script, each line on the step it was written for.`);
  else if (c.source.script === "the cues' text") steps.push(`Took each line's words and cue from ${given ? "the cues given" : c.source.cues}.`);
  else steps.push(`Matched the lines${c.source.script ? ` of ${scriptName(c)}` : ""} to ${by}${given ? (by === "the cues" ? " given" : " in the cues given") : ` in ${c.source.cues}`}.`);
  // The steps --skip left out are named, as clean names them, so a reader
  // tells them from what the take did not need.
  const skipped = c.clean && Array.isArray(c.clean.skipped) ? c.clean.skipped : [];
  // A step can name line files (see voice-fit's denoiseAcross), whose names
  // go through prose as every name here does: one with a backtick opened
  // code in this list, and one with line breaks ended it and wrote
  // headings of its own.
  if (c.clean) steps.push(`Cleaned the voice: ${c.clean.steps.length ? c.clean.steps.map((s) => prose(s).replace(/\.$/, "").replace(/^./, (x) => x.toLowerCase())).join("; ") : "it needed nothing"}${skipped.length ? `; left out on request: ${list(skipped)}` : ""}.`);
  else steps.push("Left the voice as it was recorded (--no-clean).");
  // --max-speed 1 plays no line faster, and --skip pauses tightens none.
  const kept = c.settings.pauses === "kept";
  const faster = c.settings.maxSpeed > 1.0005 ? `played faster (pitch kept) by up to ${Math.round((c.settings.maxSpeed - 1) * 100)} %` : null;
  const then = kept ? (faster ? `it keeps its pauses (--skip pauses) and is ${faster}` : "it keeps its pauses (--skip pauses) and its speed (--max-speed 1)") : faster ? `its pauses are tightened (to 0.15 s at the least), then it is ${faster}` : "its pauses are tightened (to 0.15 s at the least), and it keeps its speed (--max-speed 1)";
  steps.push(`Placed each line ${sec(c.settings.lead)} after its cue, to end at least ${sec(c.settings.gap)} before the next. A line too long for that starts on its cue and ends up to ${c.settings.lead < 0.05 ? `${sec(0.15 - c.settings.lead)} before the next, so the next can start on its cue` : "0.1 s before the next"}; then ${then}.`);
  steps.push(`${reached(c.loudness.integrated, c.loudness.target)}${c.loudness.limited ? ", with a limiter holding the true peaks under -1 dBTP" : " with one gain change"}.`);
  if (c.music) steps.push(`Ran musicfit${c.music.musicfit && c.music.musicfit.version ? ` ${prose(c.music.musicfit.version)}` : ""}${c.music.musicfit ? ` (${c.music.musicfit.from})` : ""} on ${c.music.track} and voice.wav: it fitted the track to ${sec(c.length)} and ducked it under the voice. Its own report is \`music/FIT.md\`.`);
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  lines.push("");

  // Warnings and notes are plain text that can name an input: as prose.
  if (c.warnings.length) {
    lines.push("## Warnings", "");
    for (const w of c.warnings) lines.push(`- ${prose(w)}`);
    lines.push("");
  }
  // The note on a room read at the edges is the room sentence's above.
  const edgeSaid = Boolean(b && ((b.room !== null && b.room !== undefined && (b.where === "edges" || b.levelFrom === "edges")) || (Array.isArray(b.edgeFiles) && b.edgeFiles.length)));
  const notes = edgeSaid ? c.notes.filter((n) => !isEdgeNote(n)) : c.notes;
  if (notes.length) {
    lines.push("## Notes", "");
    for (const n of notes) lines.push(`- ${noted(n)}`);
    lines.push("");
  }
  lines.push("## Using it", "");
  // The fit again with that video as its video too, as its parameters
  // (see report's params), where it named the video in words to type.
  // A script given as text that goes in no run has the fit again said in
  // words (see report's scriptInWords).
  const run = again && !scriptInWords(again) ? again : null;
  if (c.source.voiceIsVideo) lines.push(`- \`${c.mix ? "mix.wav" : "voice.wav"}\` follows the cues' timeline, not ${voiceName}'s: ${run ? `fit again with it as the video too, the fit ${params(run)},` : `fit again with ${voiceName} as the video too${again ? ", with the script and the cues this fit was given," : ""}`} before laying it under that video.${run ? ` ${RUNS}` : ""}`);
  else lines.push(`- Put \`${c.video ? "mix.mp4" : c.mix ? "mix.wav" : "voice.wav"}\` in the edit as it is: it is exactly as long as the ${c.source.videoFile ? "video" : "timeline"}.`);
  lines.push(`- \`cues.json\` has every line's start and end in seconds and in frames at ${c.fps} fps, its cue and how it was fitted${c.lines.some((l) => l.fit === "lost") ? `; a line whose fit is lost starts after the end of the ${c.source.videoFile ? "video" : "timeline"} and has no start or end there` : ""}.`);
  // A take split by a words file has its phrases timed by its word times.
  if (c.captions && c.source.split === "words") lines.push("- The captions' phrases are timed from the word times in the words file, where each line landed, not from recognizing the words here; the word times inside a phrase in `phrases.json` are estimates. Read them once against the sound.");
  else if (c.captions) lines.push("- The captions' timing comes from the script and the pauses in the voice, not from speech recognition, so read them once against the sound. Word times in `phrases.json` are estimates.");
  // launch-film's check of the finished video, by its path in `folder`, the
  // fit's own. Its lufs is said beside the check, which runs as it is given.
  // A mix left under the loudness asked for, over a quiet sound of the
  // video's own, fails it where it is more than launch-film's 1 LU under:
  // no loudness is given then. launch-film's
  // allow passes whatever its stretches hold, a black or a still picture
  // too (its check reads one list for all three), which its check without
  // it shows (v12 second round, item 20 of the v12 first rechecks), and the
  // end of a video ffmpeg decodes only in part, whose picture stops before
  // the length its header states, which the fit lays the voice on and the
  // last stretch runs to: they were given "as meant", which the fit cannot
  // tell of such an end, and launch-film then passed a download cut short
  // that it failed with no --allow (v12 sixth round, item 13 of the v12
  // fifth rechecks). That end is named only where the last stretch runs to
  // the timeline's end: where the last line does, the last stretch lies
  // between two lines, and the sentence put a video's end there (v12
  // seventh round, item 6 of the v12 sixth rechecks).
  const gaps = c.video ? silentStretches(c) : "";
  const passes = `passes them, and whatever they hold: a black or still picture, which launch-film's check without \`allow\` shows${c.video && silentStretches(c, { toEnd: true }) ? ", or the end of a video cut short, whose picture stops before the end its header states, where the last of them ends" : ""}`;
  // Over a sound of the video's own that is silent between the lines, or
  // under launch-film's own bound for silence, as a screen recording's
  // muted track is, its mix is as silent there as one of the voice alone,
  // and launch-film failed it with no word here of what to allow: the
  // stretches where the fit laid no line are given for that case, which
  // holds whatever that sound is (v12 second round, items 3, 13 and 21 of
  // the v12 first rechecks).
  const overSound = c.video && gaps && !c.music && c.videoSound && !c.videoSound.left ? ` Where the video's own sound is silent before the first line, between the lines or after the last, or so quiet there that launch-film calls it silence, launch-film warns of those stretches and fails a video they fill half of: \`"allow": "${gaps}"\`, where the table above has no line, ${passes}.` : "";
  const check = "- launch-film's check measures the finished video's sound and picture:";
  const film = path.join(folder, "mix.mp4");
  if (c.video && c.loudness.mix && c.loudness.mix.quietVideoSound) lines.push(`${check} ${launchCheck(film)}. Leave its \`lufs\` out: mix.mp4 is under the ${c.loudness.target} LUFS asked for here on purpose, as said above, and launch-film fails a video more than 1 LU from the loudness it is given.${overSound}`);
  else if (c.video && voiceAlone(c) && gaps) lines.push(`${check} ${launchCheck(film, { allow: gaps })}. mix.mp4 holds the voice alone, silent from the video's start to the first line, between the lines and after the last, where the table above has them: launch-film warns of such stretches and fails a video they fill half of, and \`allow\` ${passes}. Add \`"lufs": ${c.loudness.target}\` to hold its sound to the loudness asked for here.`);
  else if (c.video) lines.push(`${check} ${launchCheck(film)}. Add \`"lufs": ${c.loudness.target}\` to hold its sound to the loudness asked for here.${overSound}`);
  lines.push("", "## What classic filters cannot remove", "", LIMITS, "");
  lines.push("`wave.png` shows the take (or the line files) on top and the voice on the timeline below, with each cue, each line's room and how it was fitted.");
  return lines.join("\n") + "\n";
}

module.exports = { fitMarkdown, humAfter, shortOf, reached, NO_CAPTIONS };
