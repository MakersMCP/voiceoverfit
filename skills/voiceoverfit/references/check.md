# Check a voice track

How check reads a track that a fit or a clean made, what its fixes do there, and the rows that need more than CHECK.md says of them. In this order:

- A track a fit or a clean made: how check knows it, one changed since, a copy away from its report
- Digital silence between the words, and whose it is
- The fixes for what a fit or a clean made
- A room that changes level part way
- A video's own sound, a fit's mix and the music alone
- The folders a check writes

## A track a fit or a clean made

- A fit's voice.wav is on the video's timeline, so no pause in it is held to `--max-pause`, between its lines or inside one, and the fixes keep its timing; check knows it by the fit's cues.json next to it or by the mark the fit writes in the file, so a copy in a project folder is known too, and so is one cleaned with `--max-pause 0`; a track changed since the fit or the clean wrote it, its voice.wav, a fit's mix.wav or mix.mp4 or a clean's clean.mp4, as the size and hash that cues.json or clean.json keeps tell, or one it keeps none of, is read as a take, whatever mark it carries, or with a moving picture as any video's own sound, and CHECK.md says so, and a copy away from that report is known by its mark alone, which cannot tell an edit.
- A fit's mix.wav or mix.mp4 with music or the video's sound under the voice is still a fit's mix, changed since or not, and so is musicfit's music/mix.wav, whose size and hash the fit's cues.json in the folder above keeps.
- The room of a fit's voice.wav is read in the lines' own steady pauses alone; when the lines hold none, the room, a hum the fit left in and music the fit found are given as the fit read them, as VOICE.md gives them, and for a copy away from cues.json the room is then not measured.
- The mark says when the take had music under it and when the fit cleaned nothing, so a copy's fixes give the fit again without the steps it left out, or the clean the fit did not do for a room the copy's lines' own pauses hold; a copy whose lines hold none has its room not measured and gets no room fix.

## Digital silence between the words

- Digital silence between the words is never passed as a room: check's room row gives it as info, as no room can be heard in it, and VOICE.md does not call it the room tone.
- Where a fit's track is read as a take and that reading finds such silence, CHECK.md says that the track holds that fit's lines, or that it can hold them where only the fit's cues.json names the file, and that the silence between its lines is digital silence a fit laid there, not the room of the take or line files that fit was made of, and that the reading can take it for the room, only where a report the kit wrote still vouches for the track and gives that fit more than one line: not where that fit laid one line, nor for a track trimmed or edited since, which can hold fewer lines than its mark lists, nor for a copy known by the mark alone; so for a fit whose take or line files were fits' tracks, where that silence fills its lines' own pauses, beside that fit's cues.json, and for what a clean made of a fit's track, beside its clean.json, where it cut the track in time or cleaned a fit's mix.mp4 of the voice alone; a clean of such a track can say so in VOICE.md, and a fit given a fit's track as its take does too: tell the user the take's own room went unread.
- A copy of such a fit's voice.wav away from its cues.json is known by the mark alone, which does not say so, nor which line files a hum was notched out of, so check of a copy of a fit's track whose hum was notched out of only some line files can give the hum as none, where beside that cues.json it gives not measured, or the level it hears, naming the others; and a copy of what a clean cut in time made of a recording, away from its clean.json, carries no mark and is read as any take: check gives that silence as info all the same, but cannot say whose it is.
- A take whose pauses hold a DC offset and nothing else, as some text to speech leaves them, reads as silent between its words; once cleaned, those pauses sit near -93 dBFS, where check of what it made reads no room, and so do that clean's VOICE.md after, a clean of that and a fit of it, which say no more than that its room tone is not measured where a pause of 0.25 s or more lies between the words, while check of a fit of it whose line holds such a pause gives that pause as digital silence between the words, and a clean of that fit's track can leave those pauses reading as a very quiet room, which check of what it made passes and that clean's VOICE.md gives after.
- On ffmpeg 4.4, check of what clean made of a recording with an edit's mutes between its words, whose room clean read before the first word, can read those mutes as digital silence between the words, given as info; the row gives the room clean read beside it.

## The fixes for what a fit or a clean made

- For what a fit or clean made, the loudness fix changes only its level, since the voice is compressed already; a fix that cleans the take a voice.wav was made from again gives that clean with the settings its clean.json keeps, the words file and the folder it wrote included, and it makes the checked folder again, and so does one that cleans a video again, for its cleaned sound or clean.mp4; it does so only where that clean.json still holds the size and hash of its own text as the clean wrote it and names its words file and its folder as plain names beside the take, as clean does by default, and the take is there.
- For a track a fit or clean cleaned, the room, hum and esses fixes say what that cleaning did, and give a run only for a step left out with `--skip`, or for a hum heard after it: a clean of the track with every step but the notches left out, and only what that leaves is sent to be recorded again. A hum fix calls the hum what the notches left only where they ran on its mains in the take or in every line file; beside line files the fit's cues.json says it notched none out of, it names them.
- A track whose room check cannot hear, with no pause long enough and nothing read before the first word or after the last, gets no room fix, nor does one whose quiet moments are not at one level, as under music with rests, whose hum is not measured unless one is found there, and one under 0.4 s is measured by its power, about as the meter would.
- Where the fit cleaned nothing (`--no-clean`) and its reading of the take's room stands in, a loud room's fix is the fit run again without that flag: a clean of the track has no pause in its lines to learn the room in.
- A clean of a fit's voice.wav or mix.mp4 goes to a folder named after the fit's, so the fixes of two fits run from one folder go apart.

## A room that changes level part way

- Over a room that changes level part way, check names a louder part within about 12 dB of the voice, whose pauses can read as speech, and warns of it; where held syllables gave that part its level, as where its pauses are each under half a second, the row gives its pauses' level beside it and warns by that level, and where those read as speech too it cannot tell the two apart.
- Where a fit's cues.json says the take's room changes level part way, the room tone row says so and when, and where the room it gives is the quieter part's, names the lines over the louder part, which came down less and are not read, and warns, or says no line lies over it, where the fit's tightening left no line a twentieth of a second of it, and does not warn; a copy cannot tell.

## A video's own sound, a fit's mix and the music alone

- A long pause in a video's own sound is not held against it, since it goes with the picture; where the user wants it shorter, clean the video with `--max-pause`.
- A fit's mix.wav or mix.mp4 with music or the video's sound under the voice, changed since or not, and musicfit's music/mix.wav, is checked only for loudness, true peak and clipping; CHECK.md says where one changed since, and where its fix runs the fit again, that a run into the fit's folder is refused while it is there. music/fitted.wav is the music alone and is refused.

## The folders a check writes

`check-<name>/` is `check-voice/` for voice.wav, apart from launch-film's `check/`; `check-mix-mp4/` for mix.mp4 when `check-mix/` holds mix.wav's check; `check-music-mix/` in the fit's folder for music/mix.wav.
