# voiceoverfit

Fit a voice to a video. voiceoverfit cleans a recording or a text-to-speech take, lays each line of the script on its step or scene so it ends before the next one, and writes the voice on the video's timeline with captions from the script.

```bash
npx voiceoverfit@latest take.wav --cues easyscreenshotkit-demo-acme.com/steps.json
```

![A take of four lines laid on the steps of a demo: two fit as they are, two were sped up a little to end before the next step](.github/assets/wave.png)

A voiceover rarely fits the cut it was written for. Text-to-speech reads a line faster or slower than you guessed, a recorded take carries hum and room noise, and every line has to be slid by hand to the moment its step appears, then nudged when it runs into the next one. The captions get typed out again from the script and timed by ear. voiceoverfit does that edit: it splits a take at the pauses that match the script, cleans it, starts each line just after its cue, and when a line is too long for its room it starts it on the cue, tightens the pauses inside it and plays it up to 10 % faster. Lines that still do not fit are flagged with how much time they need.

The voice can be your own recording or come from any text-to-speech model, and [Wiro](https://wiro.ai/explore/text-to-speech) has several.

## What you get

```
voiceoverfit-demo-acme.com/
  voice.wav      the voice on the video's timeline, 48 kHz, at -16 LUFS
  mix.wav        with a video or music: the voice over the video's own sound or the music, ducked under it
  mix.mp4        with a video: the video with that mix, its picture copied as it was when an MP4 can hold it
  captions.srt   with a script or step notes: captions from them, timed to where each line landed
  captions.vtt   the same as WebVTT
  phrases.json   each phrase's start and end, with estimated word times (with a script or step notes)
  cues.json      every line's start and end in seconds and frames, its cue and how it was fitted
  wave.png       the take and the voice on the timeline, like the picture above
  VOICE.md       what was done and where each line landed, for people and agents
  music/         with --music: musicfit's fit of the track, ducked under the voice
```

- The cues come from easyscreenshotkit's `steps.json` (each step's start, and the note written on a step for whoever narrates it), launch-film's `film.timeline.json` (each clip's start), an earlier fit's `cues.json` (each line's cue and words, and the video that fit was on, found next to it or where that fit had it, to place a new take on the same cues, also into that fit's own folder, whose fit it then replaces; with that video found nowhere, a run into that folder is refused rather than replace its `mix.mp4` with none), a JSON list of seconds, a JSON file of cuts in frames at its own rate (`{"fps": 30, "cuts": [96, 225]}`), or seconds typed in. Where that fit had its video is taken only for the file it was on: `cues.json` keeps its size and a hash of its first and last 64 KB, so a `cues.json` from anyone leads a fit to no other file. The step notes are the script unless you give one.
- One take is split at its pauses. Between the lines of a script a reader pauses, and each line takes about its share of the time by its share of the letters; the split picks the pauses that suit both. Word times from a speech-to-text model (`--words`) split it by the words instead. One file per line works too, each brought to the same loudness first; it has no take to split, and `--words` is refused with it.
- Each line starts 0.2 s after its cue (`--lead`) and ends at least 0.3 s before the next one (`--gap`). A line too long for that starts on its cue and may end 0.1 s before the next; then its pauses are tightened down to 0.15 s, a pause being a stretch at least 12 dB under the voice, so words over a loud steady sound are not cut for its pauses, then it plays faster with the pitch kept, by up to 10 % (`--max-speed`). If it still does not fit, it runs on and the lines after it move along, and VOICE.md says by how much.
- The cleaning is classic filtering, set from a reading of the take: a high-pass at 80 Hz, a notch on each line of 50 or 60 Hz hum, noise reduction learned from a quiet stretch of the take, de-essing when the esses are sharp, and gentle compression. The room is read above 80 Hz, through a steep filter so that a rumble under 50 Hz does not fill the pauses, in the quiet stretches between the words, as the middle of their own levels, and the noise reduction learns it from one of them; a stretch before the first word or after the last counts only when there is none between them, like a second of the room recorded before the first word, and never while it fades, as the last moments of music do. Clean shortens such a stretch, and `check` of what it made reads the room in what is left of it too, from the clean.json beside the file, because a pause between the words can hold a soft sound like a breath. A room read 20 dB or more under the take's quietest 5 % leaves a sound under the words that its pauses do not hold, like music with one rest in it, and `check` and clean's note say so. Digital silence is no room before the first word or after the last, like a second of it at the start of a screen recording, nor where an edit left 0.15 s or more of it in a take that holds a room in its pauses or at its edges. A take that a text-to-speech model or a noise gate left silent in more of its pauses than hold a sound keeps that silence as its room, as long as a sound holds in no more than two of those pauses, or a third of them, so dropouts cut out of a take's words do not outvote its pauses. With no quiet stretch of sound at all to weigh them against, it takes three pauses silent, as a gate leaves them, or a voice that fades into them or dips toward silence between its sounds, as a model's does; with neither, digital silence is all the take has for pauses, an edit or text to speech alike, and its room is not measured. A line silent at both ends with no pause of its own keeps that silence as its room when its voice fades into it and dips toward it between its sounds, as a model's line does; a recorded line padded with zeros sits on its room up to them, and its room is not measured. A room's quiet stretches between the words sit at one level; when one sits at the room tone and two others more than 6 dB under it, they are taken for music or another sound under the voice, which noise reduction learned from one of them would take down wherever it is soft, so none runs and `check` measures no room. A hum is still looked for there, since a hum's lines sit on one frequency to a tenth of a percent, as no note does: one found is notched out, and none found is not measured. A fit of such a take cuts that sound at each line's edges and leaves silence between the lines, and warns of it.
- Loudness is measured with ffmpeg's EBU R128 meter and set with one gain; a true-peak limiter holds the peaks under -1 dBTP only when that gain would push them over.
- The captions come from the script and where each line landed, so no speech recognition is needed. A line is broken into phrases where a sentence ends (after a period, colon and the like with a space after it, so 2.5, 10:30 and acme.example stay whole), each phrase gets the stretch of speech between the pauses that suit it (by length instead when those pauses would give a phrase under a third of its share of the time by its letters, or over three times it, and from the word times when the take was split by `--words`), and each caption holds at most two lines of 42 characters, split as evenly as the words allow. A line breaks only at a space (and between words in Chinese, Japanese or Thai), so a URL, a path or a name@1.0 stays whole, and an opening mark like ¿ or « stays with the word after it; a word longer than 42 characters gets a line of its own. `phrases.json` gives the same words, marks included. Markdown, SSML tags and directions in square brackets like `[pause]` or `[laughs]` are taken out of the words; other bracketed words like `[Save]` stay. In `captions.srt`, braces become ❴ ❵ and a backslash gets an invisible word joiner after it, so players that draw SRT with libass do not take them for markup.
- With a video, the voice is mixed over the video's own sound, which dips 10 dB (`--duck`) under each line, and the mix goes under the picture, which is copied as it is: its frames, frame rate and rotation stay. The voice keeps its loudness in the mix: a sound of the video's own that is louder than the loudness asked for is turned down to it, and a quieter one keeps its level. The mix is not lifted to make up for a quiet one, since that would lift the voice too, so over a quiet sound with few lines `mix.wav` comes out under the loudness asked for, and the summary and VOICE.md say so. The video's own sound keeps its place against the picture, also when it starts before or after the picture or stops before it ends. A picture an MP4 cannot hold, like ProRes, is encoded to H.264 instead, and the summary and VOICE.md say so. AAC can lift a peak a little: mix.mp4's sound is measured, and when a true peak passes -1 dBTP it is encoded again that much lower. When the voice is the video's own sound (a screen recording with its narration), given as the video itself, as the sound taken out of it, or as that sound cleaned by `voiceoverfit clean`, its pauses cut or not, that sound is left out of the mix, so the voice is not heard twice. voiceoverfit tells the two are one sound when the voice's stretches of speech are found in the video's sound one after another, first by their loudness over time and then sample by sample, and they make up nearly all of what is heard there, a word too short to be a stretch of its own between two found ones included. Both are held against each other above 200 Hz, so the rumble under 80 Hz that `voiceoverfit clean` cuts and the lowest lines of a hum it notches out count in neither. When they make up most of it and the sound holds a little more, like an intro before the narration, the sound stays and is left out only from where the voice is first found in it to where it is last found, and the summary and VOICE.md say so. When it holds much more (lines the voice does not have, or music between them) or only part of the voice comes from it, the sound stays whole, and the summary and VOICE.md warn that what the two share is heard twice; `--video-sound drop` leaves it out. Music or another sound under all of the narration lies under every stretch the voice is found in, so it does not count against the voice; it is told instead by what the video's sound holds where the voice pauses: much more than the voice holds in its own pauses, and either rising and falling as music does or, when it is steady, by more than `voiceoverfit clean` takes a room down. It goes with the narration, so the voice is not heard twice, and the summary and VOICE.md warn of it and give its level; `--video-sound duck` keeps it, the voice in it too. A steady sound is not counted for a take `voiceoverfit clean` made (its `clean.json` next to it, or the mark it writes in the file, says so) when that clean took a room down or notched a hum out: that sound is what it took out, and its notches take a hum down by more than it takes a room down. Nor is it for a take a noise gate left silent between its words, with that sound still under them: it is the room the gate took out. A text-to-speech take, silent between its words with nothing under them, never had it, so a steady sound under it is warned of.
- With `--music`, the original track goes to [musicfit](https://github.com/EminBudak/musicfit) with `--voice voice.wav`, so the track is fitted to the video once and the ducking stays in musicfit. The video's own sound is then left out of the mix, unless `--video-sound duck`.

`cues.json` has each line where it landed, in seconds and as frames at the video's frame rate (for a slide show slower than a frame a second, at the cues file's rate or 30, as the summary and VOICE.md say):

```json
{
  "fps": 30,
  "length": 16,
  "frames": 480,
  "lines": [
    { "n": 1, "cue": 1, "label": "Open acme.example", "text": "This is the board, every card in one place.", "cueTime": 0, "start": 0.2, "end": 2.48, "startFrame": 6, "endFrame": 74, "fit": "fits", "tightened": 0, "speed": 1, "over": 0 },
    { "n": 2, "cue": 3, "label": "Click New card", "text": "Add a card, then give it a name and an owner.", "cueTime": 3.4, "start": 3.4, "end": 7.6, "startFrame": 102, "endFrame": 228, "fit": "faster", "tightened": 0.22, "speed": 1.002, "over": 0 }
  ]
}
```

The list and each line are cut short here. The file has every line, each with its cue's frame, its length, the room it had (`slot`), how far it runs over (`over`), how late the line before pushed it (`pushed`) and where it came from in the take (`source`), and the loudness and the captions. Lines that share a cue (steps that start together) and do not fit in its time together each have a part of it by their length, from where it starts to where the line has to end (`share`): such a line's `over` counts from the end of its share, and for a line after the first, `pushed` counts from its start. Once the line before them runs past all of that time, they have no share, and each counts its `over` from the end of that time and its `pushed` from its cue. A line pushed to start at the end of the video or after it is not heard: its `fit` is `lost`, and it has no `start`, `end` or frames. The last line heard, when the end cuts it, has `cut`, the seconds of it past the end.

## Clean a take

```bash
npx voiceoverfit@latest clean take.wav
```

`clean` takes one recording or text-to-speech take, cleans it as above, cuts pauses longer than a second down to a second (`--max-pause`), cuts the silence before the first word and after the last to a moment, and sets the loudness. It writes `voice.wav`, `clean.json`, `wave.png` (the take before and after) and `VOICE.md`, which shows the loudness, true peak, room tone, hum, longest pause and length before and after, into `voiceoverfit-clean-<name>/`. A file of a name the kits give every file of its kind (`voice.wav`, `mix.wav`, `mix.mp4`, `clean.mp4`, `demo.mp4`, `film.mp4`) is named with its folder too, so `voiceoverfit-demo-acme.com/voice.wav` cleans into `voiceoverfit-clean-demo-acme.com-voice/`, and the cleans of two fits' voice.wav go apart. `clean.json` keeps the settings the clean was given, which the fixes `check` gives use.

- `--length 30` fits the take to 30 seconds: shorter pauses first, then a faster tempo, then silence added to the end. A take that still does not fit is cut at 30 seconds, and the summary and VOICE.md warn how much of it is lost.
- `--words words.json` takes word times from a speech-to-text model that keeps fillers, and cuts each um, uh and erm out at its edges, in an English take. It needs a JSON file with a start and an end for each word: an SRT or VTT gives a time for each caption only, so no filler is cut from one. A words file whose words run past the end of the take is another recording's, and is refused.
- Given a video, its sound is cleaned without cutting anything and read on the video's timeline, so it stays in step with the picture also where it starts late or has a gap (as a screen recording that dropped a stretch can have), and `voice.wav` has silence there. A sound that starts before the picture, as an MPEG-TS can have it, starts `voice.wav` too, and in `clean.mp4` the picture keeps its place after it. `clean.mp4` is the video with the clean sound, as long as its picture; where the picture ends before the sound, the summary and VOICE.md say so, and `voice.wav` has all of the sound. A picture of one frame over a recording, like an MP4 made of a podcast's cover given once (`ffmpeg -i cover.png -i episode.wav -c:v libx264 -pix_fmt yuv420p -c:a aac episode.mp4`, without `-loop 1`), is no timeline to keep: it is cleaned as a recording, and `clean.mp4` has that picture over the clean sound. A cover looped into a frame for every moment of the sound is a video like any other, its sound cleaned without a cut; give the sound alone to have its pauses cut.
- It reads a long recording in chunks: 58 minutes of speech took 70 to 90 seconds here, in about 200 MB of memory.

## Check a voice track

```bash
npx voiceoverfit@latest check voice.wav --lufs -16
```

`check` measures a voice track and changes nothing: loudness, true peak, clipping, the room tone, mains hum, the longest pause, how much of it is speech, and whether one channel holds the voice alone. It writes `CHECK.md`, `check.json` and `wave.png` to `check-<name>/` next to the file (`check-voice/` for voice.wav, `check-mix-mp4/` for mix.mp4 when `check-mix/` holds the check of mix.wav, and `check-music-mix/` in a fit's folder for its `music/mix.wav`, so `music/` keeps to musicfit's files) and exits with 1 when a check fails. The commands CHECK.md gives name the file as check was given it, and a fit's other files through its folder, quoted when a shell needs that (in double quotes on Windows, where a name with ", $, a backtick, % or ! in it, or one of PowerShell's curly double quotes, which cmd.exe, PowerShell or bash reads even in double quotes, stands in the commands as a tag like `<file>` and is named in words, as a name with a backtick does anywhere, since it would end the code it is written in, and so does a name with a line break or another control character anywhere, which would start a line of the report's own). For what a fit or clean made, the loudness fix changes only its level, which keeps its timing and what clean cut; a fix that has to clean the take a voice.wav was made from again (to cut its pauses shorter, or with a step `--skip` left out) gives that clean with the settings its `clean.json` keeps, `--length`, `--max-pause`, `--words` and the rest, to be run where the take is, and with that clean's `--out`, so it makes the checked folder again (`clean.json` keeps the words file and the folder as paths from the take's folder); for a video's sound that clean made, it cleans that video again, to be run where the video is. For any track a fit or clean cleaned already, the room, hum and esses fixes say what that cleaning did and give a command only for a step `--skip` left out; a room check cannot hear, in a track with no pause long enough or with quiet stretches at levels apart, as under music with rests, gets no fix; a hum found under such a sound gets the clean that notches it; a hum 50 dB or more under the voice passes, and what notches leave of one is called a trace, with no fix; and a track with no voice gets none. A track under 0.4 s, too short for an integrated loudness, is measured by the power of its loud part, as clean levels it, and CHECK.md says so. A fit's `voice.wav` sits on the video's timeline, so its gaps between lines are not held against it, and the fixes CHECK.md gives keep its timing; check knows it by the fit's `cues.json` next to it, or by the mark the fit writes in the file's comment tag, which a copy keeps, and so does `clean --max-pause 0` when it cuts nothing in time. The mark also says where each line has its words, names the cleaning steps `--skip` left out, and says when the take had music or another sound under the voice and when the fit cleaned nothing (`--no-clean`), so a copy is read as the fit's own `voice.wav` is, and its fixes give the fit again without those steps, or the clean the fit did not do; a `clean --max-pause 0` of it writes that mark again with what it did. The silence between a fit's lines is the fit's, so its room is read in the lines alone, in their own steady pauses of 0.25 s or more among their quietest moments, never in the margins around a line's words, where a breath or a word's decay sits; lines tightened or sped up may hold no such pause, and then the room, a hum the fit left in on request, music the fit found under the take, and for line files of text to speech their digital silence, are given as the fit read them, from its `cues.json`, and for a copy away from it the room is not measured. CHECK.md writes its commands for an installed voiceoverfit (`npm install -g voiceoverfit`); with npx they start with `npx voiceoverfit@latest`, and with the skill with `node <skill>/scripts/voiceoverfit.js`. A video's own sound keeps its pauses too, since they are the video's timing. A fit's `mix.wav` or `mix.mp4` with music or the video's own sound under the voice, and musicfit's `music/mix.wav` in a fit's folder, is checked only for loudness, true peak and clipping, and its fixes run the fit again rather than clean the music, or say why a mix over a quiet sound of the video's own is under its loudness; `music/fitted.wav`, the music alone, has no voice to check and is refused. When check is given `--lufs`, every command in its fixes keeps it. A finished video's sound and picture are measured by [launch-film](https://github.com/EminBudak/launch-film)'s `check`, which writes to `check/`.

## Use it with your agent

voiceoverfit ships as an [Agent Skill](https://agentskills.io). Install it once and your agent runs it by itself when a video needs a voiceover that fits:

```bash
npx skills add EminBudak/voiceoverfit
```

That covers Claude Code, Codex, Cursor and the other agents the [`skills`](https://github.com/vercel-labs/skills) CLI supports. In Claude Code you can add it as a plugin instead:

```
/plugin marketplace add EminBudak/voiceoverfit
/plugin install voiceoverfit@voiceoverfit
```

In GitHub Copilot CLI it takes the same two steps:

```bash
copilot plugin marketplace add EminBudak/voiceoverfit
copilot plugin install voiceoverfit@voiceoverfit
```

Then ask as usual:

> Put my voiceover on the demo video, one line per step

> Clean up this recording for the podcast

The skill carries its own script and needs no API key. It installs nothing else, unless `--music` has to fetch musicfit through npx.

## Use it from the command line

```
npx voiceoverfit@latest <voice> --cues <cues> [options]
npx voiceoverfit@latest clean <voice> [options]
npx voiceoverfit@latest check <voice> [options]

  --cues <cues>       steps.json, film.timeline.json, an earlier fit's cues.json, a JSON list of seconds,
                      {"fps": 30, "cuts": [96, 225]} (frames), or 0,4.5,9
  --script <file>     one line per cue; [n] at a line's start puts it on cue n
  --video <file>      the video the voice goes on (default: the one the cues file goes with); writes mix.wav and mix.mp4
  --music <file>      a track for musicfit to fit to the video and duck under the voice (musicfit 0.1.2 and
                      older need ffmpeg 6 or newer)
  --musicfit <cmd>    the musicfit to run (default: VOICEOVERFIT_MUSICFIT, musicfit on PATH, else npx musicfit@latest)
  --hit <time>        with --music: where the music's drop lands
  --length <time>     fit: how long voice.wav is when there is no video, 1 s to 30 minutes (default: the length
                      the cues file states, else half a second after the last line); clean: the length to fit
                      the take to, 1 s to 4 hours
  --lead <s>          how long after its cue a line starts (default: 0.2)
  --gap <s>           the least time between a line's end and the next cue (default: 0.3)
  --max-speed <n>     how much faster a line (or with clean --length, the take) may play, 1 to 1.25 (default: 1.1)
  --duck <dB>         how far the video's own sound dips under the voice (default: 10)
  --video-sound <how> duck or drop the video's own sound; keep, as musicfit says it, is duck (default: duck;
                      drop with --music, or when the voice is that sound)
  --words <file>      fit: word times from speech-to-text to split the take by (JSON, SRT or VTT);
                      clean: a JSON file with a time for each word that keeps the fillers
  --fps <n>           frame rate for frame numbers and times in frames, 1 to 240 (default: the video's when it
                      is 1 to 240 fps, else the cues file's: steps.json, an earlier fit's cues.json or a file
                      of cuts; 25 on a launch-film timeline, else 30)
  --lufs <n>          fit and clean: loudness target, -40 to -5 (default: -16; -14 for social video);
                      check: the loudness the track should have (default: none, only reported)
  --max-pause <s>     clean: pauses longer than this are cut to it (default: 1; 0 keeps them all);
                      check: the longest pause before a warning (default: 2)
  --skip <steps>      leave out highpass, hum, denoise, deess, compress or pauses
  --no-clean          place the lines as they are
  --out <dir>         where to save (default: ./voiceoverfit-<name> for a fit, after the folder easyscreenshotkit
                      or launch-film wrote the cues file in, else after the voice; ./voiceoverfit-clean-<name>
                      for clean, with the file's folder for voice.wav, mix.mp4 and the other names the kits
                      give every file of its kind; either with -2 after it when that folder holds the other's
                      run; check-<name>/ next to the file for check)
  --json              print the report as JSON instead of a summary
  --dry-run           check the arguments and say what would be done, reading no sound
```

Times are seconds unless they end in `f`, which counts frames at `--fps` in a fit (by default the video's rate; `clean --length` takes no frames), or are written as minutes like `1:05`. The voice can be any file ffmpeg reads, a video's sound included. voiceoverfit reads files, not addresses: a voice, cues file, video, music, words file or script given as `https://...` is refused, so download it first. The exit code is 0 when the run worked, 1 when it failed (or a check failed) and 2 when an argument is wrong: a file that is not there, an `--out` it cannot write to, or one that does not suit the run, like `--length` next to a video, a script with more lines than cues, a cues file that is not JSON, or a file ffmpeg cannot read, or one with no sound or with samples that are not numbers, also when that shows only once the files are read. `--dry-run` finds those the files' headers show, and reads no sound, so samples that are not numbers show only in the run.

An output folder that is there already keeps what is not voiceoverfit's. A run replaces only the files an earlier voiceoverfit run wrote there (that run's `cues.json`, `clean.json` or `check.json` lists them), and removes the ones of those it does not write again; the summary names what it removed, whose fit or clean it replaced when that was of another take, other cues or another recording (one of the same name from another folder too), and whose check of another file. `music/` only ever loses musicfit's own files, and one that is a link is left alone. A run is refused before any work when a file it would write is there already and no such report lists it, such as your own `captions.srt` or launch-film's `wave.png`; when it would write over one of its inputs (an earlier fit's `cues.json` given as `--cues` is read whole first, and may be replaced), replace another tool's report, write through a `music/` link, or put musicfit's files into a `music/` folder that holds other files; and when it would mix a check with a fit in one folder. The new files go in only once the ones they replace are moved aside, so a file another program holds open stops the run and leaves the folder as it was, and so does a file that turns up under one of the run's names while it works and no voiceoverfit report there lists, which stays as it is; the files of a voiceoverfit run that ended there meanwhile are an earlier run's.

Some runs:

```bash
npx voiceoverfit@latest take.wav --cues steps.json
npx voiceoverfit@latest lines/ --cues launch-film-acme.com/film.timeline.json --lufs -14
npx voiceoverfit@latest take.m4a --cues 0,6.5,14,21 --script script.md --video cut.mp4
npx voiceoverfit@latest take.wav --cues steps.json --music track.mp3 --hit 24
npx voiceoverfit@latest clean episode.wav --max-pause 0.8
npx voiceoverfit@latest clean interview.mp4
```

Installed globally (`npm install -g voiceoverfit`), the command is `voiceoverfit`. npx keeps the copy an earlier run fetched, so `npx voiceoverfit@latest` is how you get a newer version.

It needs Node 22 or newer and ffmpeg 4.4 or newer with ffprobe (`brew install ffmpeg`, `sudo apt install ffmpeg` or `winget install ffmpeg`); the tests run on Ubuntu 22.04's ffmpeg 4.4 and on the latest Ubuntu's, and a release is published only once they pass on both. Set `FFMPEG_PATH` to pick the ffmpeg. In one run, the noise reduction of ffmpeg 4.4 takes out a third as much as that of ffmpeg 8, or less, so with 4.4 it runs up to three times over its own output, as many times as bring the room nearest the reduction ffmpeg 8 makes, while the speech keeps its level; VOICE.md says how far the room came down, and in how many runs, and for line files how far over all of them. On ffmpeg 4.4 a loud room, within about 30 dB of the voice, comes down by a few dB or not at all. There are no npm dependencies, no speech model and nothing leaves your machine. With `--music` it runs musicfit, from your PATH or through npx, or the one `--musicfit` or `VOICEOVERFIT_MUSICFIT` names. musicfit 0.1.2 and older ask the loudness meter for framelog=quiet, which FFmpeg added in 6.0, so with them `--music` needs ffmpeg 6 or newer; with an older ffmpeg, such as Ubuntu 22.04's 4.4 or Debian 12's 5.1, voiceoverfit asks the musicfit that would run which it is, by its files or its version (npx fetches it for that), and refuses a run with such a musicfit before any work. A newer musicfit runs on ffmpeg 4.4.

## How it works

1. Reads the take in chunks with ffmpeg and keeps, for every 10 ms, the level of each channel above 80 Hz and of the band above 4.5 kHz, the peaks, and where the sound sits flat on its peak. From those come which channel holds the voice, where it speaks and pauses, the room tone, and the quiet stretches.
2. Looks for mains hum: an averaged spectrum, searched for lines near whole multiples of 50 or 60 Hz that stand out from the bins around them. A hum's lines hold from one stretch to the next and sit on whole multiples of one frequency, the mains', to a tenth of a percent, so only lines that hold and sit on one fundamental within 1 % of 50 or 60 Hz count, each within a tenth of a percent of its multiple; two of them at least, one that stands out clearly being the first, second or third, or four of them, or, in the pauses, the line on 50 or 60 Hz alone when it stands 15 dB over the sound around it. It looks first in the quiet stretches. With 0.2 to 0.6 s of pause, that line standing out both in the pauses and under the speech is a hum; with less, it is looked for under the speech, where the speech is, 4 s of it or more, and under less it is not measured. In a track silent in its pauses, a gate's or a suppressor's, it is looked for under the speech as well. Found in the pauses, the room under it is read through a notch on each of its lines. Music under the voice does not stop the search, since no note sits on those lines. Where those find none, a hum that comes on part way, like a fridge's, is looked for in the take's own quiet, read stretch by stretch by its own level, in those 6 dB or more over the room and 12 dB or more under the voice, wherever they lie and in a take of any length; and then under the speech in blocks of 6 s of it all through the take, which finds one under a gate or one in a part with few pauses. Once found it is notched out of all of the take, which takes nothing where it is not. Line files too short to look in alone are looked at together, a hum being one recording's mains, and the room of each is read again under it.
3. Runs the cleaning in one ffmpeg pass. A quiet stretch goes through it first and is cut off after: the noise reduction learns the room from it, and it ends a whole number of hum cycles in, so the narrow notches have settled and meet the take in phase.
4. Splits the take into lines by dynamic programming over its pauses, scoring each choice by how long the pauses are and how well each line's time matches its share of the script's letters.
5. Places the lines and fits the long ones, cutting pause middles with 15 ms crossfades and raising the tempo with ffmpeg's atempo.
6. Sets the loudness, mixes, and writes the files into a hidden folder, moving them into the output folder only once all of them are made, so a failed or stopped run leaves nothing half written. A run killed outright (SIGKILL, or a machine out of memory) cannot remove its hidden folder; a later run in the same place removes it once that run is gone and nothing in the folder has changed for 15 minutes. A run that could not put back what it had moved aside (a file held open, say) keeps its folder as `voiceoverfit-kept-<number>-<code>` (like `voiceoverfit-kept-48213-3fa9c1`) with what it holds, and says so; no later run removes that one, and a run in that place names it.

## Limits

- The filters are classic ones. They take out steady noise, hum, rumble and harsh esses; reverb, other voices and music under the voice stay, and a clipped recording stays clipped. VOICE.md and CHECK.md say so when it matters. Music under the voice with no rest in it, its soft passages all at one level, reads as a room, and so does music under a take too short or with too few pauses to show the music's rests, a line of 15 or 25 s, say: noise reduction learned from it takes it down wherever it is soft, so clean such a take with `--skip denoise`. A room within 30 dB of the voice has that said in check's fix and in the notes of clean and a fit. A take whose words sit over a steady sound within about 12 dB of the voice shows no pause to tighten, so a long line of it plays faster and runs over rather than lose words. On ffmpeg 4.4 such a take keeps that sound, and splitting it at its pauses can go by the wrong ones: give `--script` or `--words`, or use a newer ffmpeg. The room tone is read near the quietest moments of a take, so a room that changes level during it, as when an air conditioner cycles, is given at its quieter level, the pauses of the louder part count as speech, and noise learned in the quieter part leaves the louder part as it is; CHECK.md says so under how it was measured.
- Splitting a take needs a pause between its lines, or word times. Where a line ends is chosen from pauses and text lengths, not from the words, so listen at each line's start; VOICE.md flags a line that starts at a gap between words.
- The captions' timing comes from the script and the pauses, or the word times `--words` gives, not from recognizing the words, and word times in `phrases.json` are estimates. Read them once against the sound.
- A line never starts before its cue and plays at most 25 % faster. A line too long for its room runs over and moves the lines after it; shortening it or giving its step more time is up to you. A last line that runs past the end of the video is cut there, its captions and `phrases.json` end there too, and the summary and VOICE.md say by how much. A line pushed to start after the end is not heard at all, and the summary, VOICE.md and `cues.json` name it.
- `clean --length` cuts off what still does not fit once the pauses are a quarter of a second and the tempo is up to `--max-speed`, and warns how much is lost.
- Fillers are cut only from a words file that keeps them, and only from an English take: um, umm, uhm, uh, uhh, erm, er, hmm, hm, mm and mmm. When the words file names its language it has to be English, and when it names none (or gives as its language what reads as no language's name or code) its words have to read as English, since um and er are words in German and Portuguese, and er in Danish and Norwegian.
- `fit` places up to 30 minutes of voice on up to 30 minutes of video. It holds the voice in memory, once, and reads the video's own sound and the mix in chunks: a 10 minute take of 40 lines took about two minutes and 0.7 GB here on a 30 minute video with its own sound under the voice, and 29 minutes of voice on that video, every line too long for its room, two to two and a half minutes and 1.4 GB. Splitting the take by `--words` adds about 35 MB for a 30 minute script of 4,500 words, and about 95 MB for 9,000 (a fast reader, or a words file that times each character of Chinese or Japanese). Only the words that start inside the take are read, so the words file of a session the take was cut from, from its start, works; before any work, a words file with none of the script's words inside the take is refused, and so is a script, or a words file inside the take, with more words than the take can hold at 8 a second, or with more than 100 million pairs of words between the two. `clean` and `check` read in chunks and take recordings of any length; past two minutes, clean writes each step of a take to its work folder and removes it once the next one is written, so a long clean needs about 1.8 GB of free disk for each hour of the take while it works.
- Only a file's first sound stream is read, and `clean.mp4` and `mix.mp4` hold the picture and one track of sound: other sound streams (the mic and system tracks of a screen recorder, say) and subtitles are not carried over. The summary and VOICE.md say so when a file has more than one sound stream, or subtitles. Chapters are carried over, since both keep the video's timeline, except from a still picture whose clean cut its pauses or raised its tempo: their times would no longer hold, so they are left out of `clean.mp4`, and the summary and VOICE.md say so.
- It does not check whose voice a take is or whether you may use it.

## See also

- [easyscreenshotkit](https://github.com/EminBudak/easyscreenshotkit) records a demo video of a site and writes the steps.json voiceoverfit places lines on.
- [launch-film](https://github.com/EminBudak/launch-film) turns a site into a short launch film, and checks a finished video.
- [musicfit](https://github.com/EminBudak/musicfit) fits a music track to a video cut and ducks it under the voice.

## License

MIT
