# Fit a voice to a video

What a fit does with several files, an earlier fit's files, the video's own sound, music and a take that holds more than the voice, beyond what SKILL.md says of it. In this order:

- Several files, or a folder of them: which files are taken, how many, a hum in some of them, a fit's mix among them
- The cues and the script: an earlier fit's cues.json, what is taken out of a line, steps that start together
- The video and its own sound: an earlier fit's mix.mp4, a sound with more or other channels than left and right, a quiet one
- A voice that is the video's own sound
- Music under the voice: which musicfit runs, and the room it needs on the disk
- Music, a jingle, typing or a changing room in the take
- After the fit: a sound that starts before its picture, and launch-film's check of a mix with silence between the lines

## Several files, or a folder of them

- A folder of line files gives the fit its files whose names end in .wav, .wave, .w64, .mp3, .m4a, .qta, .aac, .flac, .ogg, .oga, .opus, .webm, .aif, .aiff, .caf, .amr, .wma, .3gp, .3ga, .mp4, .mov or .mkv (not .mka), so what a fit or a clean wrote into that folder is taken as lines the next time, a fit's voice.wav, mix.wav and mix.mp4 and a clean's voice.wav and clean.mp4: give a run on a folder of line files another `--out`, so it writes none there. A name of those that is no file, as a folder or a named pipe, or that is a link, is refused.
- A fit's mix over music or the video's sound in such a folder is refused, naming the folder: move that fit's files out of it, or give the line files a folder of their own.
- A refusal that counts more voice files than cues names them: ask the user which belong, and give one file per cue.
- A hum found over line files together, or in one of them, is notched out of those it was looked for in, which the summary and VOICE.md name where a line file had none notched out of it; a line file whose silence around its words the reading takes for a model's is left out of that search, and its note says the hum was not notched out of it: tell the user that line can keep the hum, which check of the fit's track gives as not measured, or at the level it hears, naming that file.
- Line files on two mains can hold a hum on 50 Hz and another on 60: each is notched out of the files whose own search found it, the summary names both and VOICE.md each one's files, and a file too short to look in alone is given the hum of the first line file whose own search found one, else one found over the short files together, which can be the other mains', so its own hum can stay in its line, where check of the fit's track can miss it. A note that such a file was given another file's hum while the line files hold hums on both mains names it: tell the user to listen to that line.
- A fit's mix.wav or mix.mp4 with music or the video's sound under the voice is refused as the voice, as a fit would keep that sound in the lines: ask for the take that fit was made from. So is musicfit's music/fitted.wav in a fit's folder, the music alone.

## The cues and the script

- With an earlier fit's cues.json as `--cues`, `--out` may be that fit's own folder, and the new fit replaces it there, unless that fit's video is found nowhere and its mix.mp4 would go: then pass `--video`; where that video was an earlier fit's mix.mp4, as for a fit laid on such a mix's picture, it is refused as below. An earlier fit's cues.json given as `--cues` is read whole first, and may be replaced.
- Markdown emphasis, images, SSML tags and directions in square brackets like `[pause]` or `[laughs]` are taken out of a line, and a link keeps its text; other bracketed words like `[Save]` stay.
- Lines on steps that start together (a visit and the wait after it) share that moment and play one after the other.

## The video and its own sound

- A video with more than one sound track, as a Mac's recorder writes the computer's sound on one and the microphone on another, is heard as a player plays it: the tracks an MP4 or a MOV has on, each at its own level, and of those that stand for one another the first alone. An MKV or an MPEG-TS is not asked, and its first is taken. A note names the tracks in the mix with the loudness of each: give the ones the user wants as `"sound-tracks": 2`, or `"1,2"` for two as one. They are tracks of the video, also where the voice is that video, and a voice given beside it is cleaned with `sound-tracks` first.
- An earlier fit's mix.mp4 is refused as the video, given with `--video` or named by the cues file, where the mix would keep its sound, which holds that fit's voice, as it does by default without `--music` and with `--video-sound duck`: give the video that fit laid its lines on, which the refusal names where it is known, or `--video-sound drop` to take its picture alone, as VOICE.md then says.
- That fit's own voice on its own mix.mp4, not changed since, its voice.wav or a copy of it, or, not moved either, the take that fit was made from or a clean of its voice.wav, is fitted with all of that sound left out (a copy of a mix away from its cues.json is known by its mark alone, which cannot tell a voice.wav edited since, and a take over 8 GiB keeps no hash and is refused as another take), as it holds that voice, and with `--video-sound duck` it is refused; a warning then names what that fit laid under its lines, the video's own sound or music, which goes with it: to keep it, fit again with the video that fit was on as `--video`, or `--music` with a track.
- A video exported from an editor with an earlier fit's mix in it keeps no such mark, and its narration is ducked under the new lines with no note: ask for the video without it, or pass `--video-sound drop`.
- A video whose own sound is two channels laid out other than as left and right, as LFE and FC in a MOV, has them mixed under the voice as left and right, its LFE on one side, and VOICE.md gives that sound's loudness as read so; one of more than two channels in a layout voiceoverfit has no mixdown for, as 22.2, has them all averaged under the voice, as check reads it, so its centre sits lower than a player's downmix puts it, and on ffmpeg 4.4 to 6.1 a MOV laid out in an order of its own is read as if its channels were in ffmpeg's own order, a 5.1 in film order with its centre on the right side alone and its back left left out, which VOICE.md does not say: ask for the video with stereo sound, or pass `--video-sound drop`.
- A video whose own sound holds samples that are not numbers up to the end of its picture, as far as the fit mixes that sound, is refused as check refuses it, exit code 2, the message counting those up to there; such samples past the picture's end are not counted, though the fit can read up to 10 s past it, and `--video-sound drop`, or `--music` without `--video-sound duck`, leaves that sound out.
- The voice keeps its loudness in the mix, and a quiet sound of the video's own keeps its level, so over a quiet sound with few lines, mix.wav is under the loudness asked for; VOICE.md says so, and voice.wav is the one to hold to it.

## A voice that is the video's own sound

When the voice is the video's own sound (a screen recording with its narration), given as the video itself, as the sound taken out of it or as that sound cleaned, its pauses cut or not, that sound is left out of the mix, so the voice is not heard twice: the voice's stretches of speech are found in it one after another, the same recording, and make up nearly all of what is heard there. A sound that holds a little more, like an intro before the narration, stays and is left out only where the voice is found in it; the summary says from when to when.

Of several sound tracks that play together the voice is held to each: where it comes from one of them, as one cleaned from the microphone's track does, that track alone is left out and the others stay under the lines, and a warning names them. `"video-sound": "duck"` keeps them all.

## Music under the voice

- musicfit runs with this node, and only the one installed with voiceoverfit where npm or npx installed voiceoverfit, or the musicfit package the user's VOICEOVERFIT_MUSICFIT names by its whole path, each only where its package.json names musicfit and its script lies inside it; a musicfit on PATH, in the project or in a node_modules beside this skill is not run and nothing is fetched.
- musicfit is given a copy of the track, never the track itself, in a folder of its own in the system's temp folder, which a fit with music fills with the track and three WAVs of the timeline's length, about 1.6 GB for 30 minutes.

## Music, a jingle, typing or a changing room in the take

- Trim an intro or outro jingle off the take before a fit: a split by pauses can give one that reads as words a line of its own, and by the script nothing says so: its row in VOICE.md reads as fitting under the script's first line, for an intro, or its last, for an outro, another line holds two sentences, and is told to be shortened where they do not fit its time, or said to fit where they do, and the captions between them show a neighbouring sentence's words.
- Music or another sound with no rest that starts part way, a room that comes on and goes off more than once, and typing against a sentence over a loud room are named in no report: a split by pauses can put several sentences in one line, whose warning says to shorten it, and a line can start or end with the typing, its captions too. Where the user hears music or typing, fit again with the script and `--words` before shortening anything.

## After the fit

- When VOICE.md says the video's own sound starts before its picture, as an MPEG-TS can have it, voice.wav starts that much before frame 0 and is that much longer, as that sound is: lay it where that sound starts, or use mix.mp4, which has it in place.
- When VOICE.md says mix.wav is under the loudness the fit was given on purpose, over a quiet sound of the video's own, leave `lufs` out of launch-film's check: launch-film fails a video more than 1 LU from the loudness it is given.
- Where mix.mp4 holds the voice alone, as over a video ffprobe finds no sound in or with `--video-sound drop` and no `--music`, or the voice over a sound of the video's own that is silent there or so quiet that launch-film calls it silence, as a screen recording's muted track can be, launch-film takes the stretches before, between and after its lines for silence: it warns of such a stretch at the start over a second, one between the lines of a second or more and one at the end over two, and fails the video where they fill half of it, so give them as `allow`, as VOICE.md's Using it line does: from the video's start to the first line's `start`, from each line's `end` to the next line's `start` in cues.json, and from the last line's end to the video's end, like `"allow": "0-3.2,4.8-9.2,12.2-15.2,17.3-30"`, and tell the user they are the silence before, between and after the lines. `allow` passes a black or still picture in them too: read those in a check without it. Where the last line ends before the video does, so that the last stretch runs to the video's end, it passes the end of a video cut short as well, whose picture stops before the end its header states: when the last line ends well before the video does, ask the user whether the video plays to its end.
