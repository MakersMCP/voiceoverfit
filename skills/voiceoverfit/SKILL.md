---
name: voiceoverfit
description: Fit a voiceover to a video before it goes under the video, such as a product demo from easyscreenshotkit, a launch film, an ad, a tutorial or a Remotion composition. Cleans a recording or a text-to-speech take with classic filters (rumble, mains hum, room noise, sharp esses, long pauses), places each line of the script on its step or scene so it ends before the next one, tightening pauses or speeding a line up a little when it is too long, sets the loudness and writes captions from the script. Also cleans a single recording or a video's sound, and checks a voice track. Use it whenever a voice has to line up with a video's steps or scenes, or a voice recording needs cleaning, leveling or checking.
---

# voiceoverfit

A voiceover rarely lands where the video needs it. Text-to-speech reads a line faster or slower than planned, a recorded take carries hum and room noise, and every line has to be moved to the moment its step appears and then nudged when it runs into the next. voiceoverfit does that edit and says which lines still do not fit.

## Fit a voice to a video

```bash
node <skill>/scripts/voiceoverfit.js take.wav --cues easyscreenshotkit-demo-acme.com/steps.json --out audio/vo
```

`<skill>` is this skill's folder. The script needs Node 22 or newer and ffmpeg 4.4 or newer on the machine (6 or newer with `--music` and musicfit 0.1.2 or older), and no API key. It installs nothing, unless `--music` has to fetch musicfit through npx. A run takes a few seconds for a short take, and minutes for a long one.

- The voice is one take, which is split at its pauses into the script's lines, or one file per line: several files in the order given, or a folder of them in name order (2 before 10).
- `--cues` is easyscreenshotkit's steps.json (its step notes are the script unless you give one), launch-film's film.timeline.json, an earlier fit's cues.json (to place a new take on the same cues, with that fit's words and video; `--out` may be that fit's own folder, and the new fit replaces it there, unless that video is found nowhere and its mix.mp4 would go: then pass `--video`), a JSON list of seconds, or seconds like `0,4.5,9`.
- `--script script.md` has one line per cue. A line that starts with `[3]` goes on step 3 (or clip 3), so steps without narration can be skipped. Headings, comments and blank lines are not lines. Markdown emphasis, images, SSML tags and directions in square brackets like `[pause]` or `[laughs]` are taken out of a line, and a link keeps its text; other bracketed words like `[Save]` stay.
- `--video demo.mp4` also writes mix.wav and mix.mp4. The video steps.json names, the film.mp4 a launch-film timeline sits next to, or the video an earlier fit's cues.json was on (next to it, or where that fit had it), is used when it is there, and voice.wav is then as long as it (`--length` is refused). The voice keeps its loudness in the mix, and a quiet sound of the video's own keeps its level, so over a quiet sound with few lines, mix.wav is under the loudness asked for; VOICE.md says so, and voice.wav is the one to hold to it.
- With no video, voice.wav is as long as steps.json or the timeline says, and with seconds as cues it ends half a second after the last line: give `--length` with the video's length then (`--length 42`, `--length 1260f`, `--length 0:42`, from 1 second to 30 minutes), or voice.wav and the music end before the video does.
- `--music track.mp3` runs musicfit on the track with `--voice voice.wav`: it fits the track to the video and ducks it under the voice. The video's own sound is then left out, unless `--video-sound duck`. musicfit runs from PATH, else through `npx musicfit@latest`, which downloads it; `--musicfit` or VOICEOVERFIT_MUSICFIT picks a copy. musicfit 0.1.2 and older ask ffmpeg's loudness meter for an option FFmpeg added in 6.0, so with ffmpeg 4.4 or 5 a run with such a musicfit is refused before any work: use a newer musicfit or a newer ffmpeg, or put the music in afterwards.
- When the voice is the video's own sound (a screen recording with its narration), given as the video itself, as the sound taken out of it or as that sound cleaned, its pauses cut or not, that sound is left out of the mix, so the voice is not heard twice: the voice's stretches of speech are found in it one after another, the same recording, and make up nearly all of what is heard there. A sound that holds a little more, like an intro before the narration, stays and is left out only where the voice is found in it; the summary says from when to when. A warning that the voice comes from the video's own sound, which holds more than the voice, and that what the two share is heard twice, means the sound stayed whole; pass `--video-sound drop` when nothing else in that sound is needed. A warning that the video's own sound has music or a steady sound under all of the voice means that sound was left out with the voice, and what was under it is lost: tell the user, and pass `--video-sound duck` to keep it (the voice in it is then heard twice) or `--music` with the track. A hum or a rumble that voiceoverfit clean took out of the take, or a steady room, is no such sound and is not warned of.
- `--out` can be a folder that is there already. A run replaces only what an earlier voiceoverfit run wrote there, removes that run's files it does not write again (a clean in a fit's folder removes the fit's mix, captions, cues.json and music), keeps everything else, and says whose fit or clean it replaced when that was of another take or other cues. It is refused before any work when a file it writes (voice.wav, captions.srt, wave.png and the rest) is there already and no voiceoverfit report there lists it, when the folder's `music/` holds files that are not musicfit's or is a link (with `--music`), or when an input would be written over. Give each run a folder of its own, like `audio/vo`, rather than a project folder such as Remotion's `public/`, and copy what you need from it.
- `--lufs -14` for social video; the default -16 suits podcasts and most video.

## Use the result

1. Read `audio/vo/VOICE.md` first. It says where each line landed and which lines were tightened, sped up or do not fit.
2. A line that does not fit needs a change only you can make: a shorter line (generated or recorded again), or more time for its step (a longer `wait:` in the demo's steps, then record the demo again). Tell the user which line and by how much.
3. Show `wave.png` to the user: the take on top, the voice on the video's timeline below, each cue as a white line and each line colored by how it was fitted.
4. Use `mix.mp4` in place of the video, or put `voice.wav` (or `mix.wav`) under the video from frame 0. It is exactly as long as the video, or as `--length`; do not trim or stretch it.
5. Time the edit with `cues.json`: each line's `start` and `end` in seconds and `startFrame` and `endFrame` at the video's frame rate.
6. `captions.srt` and `captions.vtt` go to places that take a captions file. `phrases.json` has each phrase's time and estimated word times, for captions drawn into the picture. They are written only when the lines have their words, from `--script` or step notes; without them there are none, and VOICE.md says so. Their timing comes from the script and the pauses in the voice, not from speech recognition, so read them once against the sound.
7. Check the finished video with launch-film: `npx launch-film@latest check audio/vo/mix.mp4 --lufs -16`, with the loudness the fit was given. When VOICE.md says mix.wav is under that loudness on purpose, over a quiet sound of the video's own, leave `--lufs` out: launch-film would fail the mix for what the fit meant it to be.

## Clean a recording

```bash
node <skill>/scripts/voiceoverfit.js clean take.wav --out audio/clean
```

It cuts rumble under 80 Hz, notches out 50 or 60 Hz hum, takes out room noise it learns from a quiet stretch (none when the quiet stretches between the words are not at one level, as under music with rests, which it would take down where it is soft), softens sharp esses, evens the level with gentle compression, shortens pauses longer than a second, and sets the loudness with the true peak under -1 dBTP. The hum notches, the noise reduction and the de-essing run only when the reading of the take calls for them; VOICE.md says what was done and shows the numbers before and after.

- `--max-pause 0.6` shortens pauses to 0.6 s; `--max-pause 0` keeps them all.
- `--length 30` fits the take to 30 seconds (it takes 1 second to 4 hours): shorter pauses first, then up to 10 % faster (`--max-speed` up to 1.25), then silence added to the end. A take that still does not fit is cut at 30 seconds; the summary and VOICE.md warn how much was lost.
- `--words words.json` takes word times from a speech-to-text model that keeps fillers and cuts each um and uh out, in an English take only (um and er are words in German and Portuguese). It has to be JSON with a start and an end for each word; an SRT or VTT times only its captions, so no filler is cut from one.
- `--skip denoise,deess` leaves steps out. Give a take with steady music under the voice, whose soft passages read as a room, `--skip denoise`.
- Given a video, its sound is cleaned without cutting anything, on the video's timeline, so it stays in step also where it starts late, starts before the picture or has a gap, and `clean.mp4` is the video with the clean sound, as long as its picture. A still picture over a recording (a podcast's cover in an MP4) is cleaned as a recording, its pauses cut, and `clean.mp4` has that picture over the clean sound.

## Check a voice track

```bash
node <skill>/scripts/voiceoverfit.js check voice.wav --lufs -16
```

It measures loudness, true peak, clipping, the room tone, hum, the longest pause and how much is speech, changes nothing, and writes CHECK.md, check.json and wave.png to `check-<name>/` next to the file (`check-voice/` for voice.wav, apart from launch-film's `check/`; `check-mix-mp4/` for mix.mp4 when `check-mix/` holds mix.wav's check; `check-music-mix/` in the fit's folder for music/mix.wav). It exits with 1 when a check fails; that is a result, and CHECK.md says what to fix. A fit's voice.wav is on the video's timeline, so its gaps between lines are not held against it, and the fixes keep its timing; check knows it by the fit's cues.json next to it or by the mark the fit writes in the file, so a copy in a project folder is known too, and so is one cleaned with `--max-pause 0`. The commands in CHECK.md name the file as the check was given it, and the fit's other files through its folder: run them where the check was run. On Windows a name with ", $, a backtick, % or ! in it, or a curly double quote, stands in them as a tag like `<file>`, named in words above the table, and so does a name with a backtick anywhere: type the name in for it the way your shell keeps it as it is. For what a fit or clean made, the loudness fix changes only its level, since the voice is compressed already; a fix that cleans the take a voice.wav was made from again gives that clean with the settings its clean.json keeps, the words file and the folder it wrote included, named as clean.json has it, to be run where the take is, and it makes the checked folder again; CHECK.md says so. For a track a fit or clean cleaned, the room, hum and esses fixes say what that cleaning did; cleaning it again does no more, unless a step was left out with `--skip`. A track with no pause long enough to hear the room in gets no room fix, nor does one whose quiet moments are not at one level, as under music with rests, and one under 0.4 s is measured by its power, about as the meter would. A clean of a fit's voice.wav or mix.mp4 goes to a folder named after the fit's, so the fixes of two fits run from one folder go apart. A video's own sound keeps its pauses as well. A fit's mix.wav or mix.mp4 with music or the video's sound under the voice, and musicfit's music/mix.wav, is checked only for loudness, true peak and clipping; check voice.wav for the voice. music/fitted.wav is the music alone and is refused. A finished video's sound and picture are launch-film check's job.

## When it goes wrong

- "too few to split it" means the take runs its lines together. Give one file per line, a take with a clear pause between lines, or word times from a speech-to-text model with `--words`.
- A note that a line starts at a gap of only a few hundredths of a second means the split fell between two words. Listen at that line's start, and pass `--words` if it is off.
- "N lines in the script, and steps.json has ..." means the counts differ. Start lines with `[n]` to say which step each goes on.
- "which this run would write over", "music is not musicfit's", "is a link to", "is a file this run writes", "is not a voiceoverfit report" or "came there while the run worked" means the `--out` folder holds the user's files, or another tool's, where the run writes. Pick another folder; never move or delete the user's files to make room.
- Lines on steps that start together (a visit and the wait after it) share that moment and play one after the other.
- Classic filters take out steady noise only. Reverb, other voices and music under the voice stay; a clipped recording stays clipped. Say so rather than promise a clean result.
- The voice can come from any text-to-speech model or the user's own recording. Never say a voice is cleared for use; voiceoverfit does not check whose voice it is.
