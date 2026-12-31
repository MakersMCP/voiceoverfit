# Clean a recording or a video's sound

What a clean does with a loud or a changing room, music, hum and an odd video, and what the numbers in its reports mean, beyond what SKILL.md says of it. In this order:

- Cuts, a length and a words file: how near an edge comes, and what is refused
- A video: what clean.mp4 is when nothing is cut, a picture or a sound that starts late, one still picture over a recording
- Music under the voice
- A loud room: soft words, breaths, clicks and typing
- A room that changes level, and music before or after the words
- Hum
- The room tone and the hum in the reports: digital silence, a noise gate, a level before and after
- Files of more than two channels
- A fit's mix

## Cuts, a length and a words file

- The soft end of a word beside a pause stays unless `--length` needs it, so a pause can stay a little longer than asked.
- With `--words` an exact edge of a `--cut`, one given with a fraction, that lies in no pause takes the nearest gap between words within half a second.
- A `--cut` into a kept stretch is refused.
- A `--length` more than a minute longer than the take is refused before anything is written, by the length the file states for its sound and, once the take is read, by the length it decodes to; so is a take longer than `VOICEOVERFIT_MAX_SECONDS` where that is set.
- A words file whose words run past the end of the take is refused: give the words of that take.
- Another take's words get through where they cover half or more of the take's speech and half of their pauses' time or more falls where it pauses too, or they pause for under a second in all, and their fillers are cut where they say.

## A video

- One with more than one sound track, or a recording with several, is cleaned as a player plays it, the tracks that play together as one, which a note names with the loudness of each; one that is no MP4 or MOV by its first. A voice beside a loud second track cleans better alone: give its number as `"sound-tracks": 2`. A check takes the same member.
- Given a video and none of `--max-pause`, `--words` and `--cut`, nothing is cut: its sound is cleaned on the video's timeline, so it stays in step also where it starts late, starts before the picture or has a gap, and `clean.mp4` is the video with the clean sound, its picture copied as it is (one an MP4 cannot hold, like ProRes, or of an AVI with B-frames, is encoded to H.264, and of one some players do not take, like VP9 or an H.264 in 4:4:4, a note names them and, but for one in HDR, gives the command of a copy that plays there: tell the user both), as long as its picture, or with up to 5 s of sound that run on past it, as a browser records a page that stands still at its end, the last frame held under them, which a note says, or for a video ffmpeg decodes only in part as long as the video states, by its header, or by a stream's last packet where the header gives that stream no length, as an MPEG-TS, an MPEG-PS or an FLV can, or where it is a Matroska stream that starts after the file's start, its picture stopping where that part does and its sound silent after it.
- A video cleaned so, whose sound runs on more than 5 s past its picture's end, as an MPEG-TS or an FLV can have it, or whose picture starts more than 100 s after its sound or past the file's first 100 MB, as below, can be refused with exit code 1, the message saying ffmpeg "gave no sound" for a stretch of it; the message gives the way out: ask for its sound as a file of its own, which check reads whole and a fit takes as the voice, and clean it with `--max-pause 0`, which keeps its length and its pauses, so its voice.wav lines up with the video's sound, though no clean.mp4 comes of it.
- A picture that starts more than 100 s after its sound, or past the file's first 100 MB, can be missed, as README's Limits say: the video is then taken to start its picture with its sound, and VOICE.md says the voice starts at the video's first frame, and in a Matroska or WebM file check, clean and a fit given it as the voice can be refused so; ask for its sound as a file of its own there too, and for a fit with `--video`, for a video whose picture starts sooner after its sound.
- In an FLV such a picture can be missed altogether, as a Sorenson Spark (`flv1`) one is, and the file read as a sound alone: clean then cuts its pauses and writes no clean.mp4, so clean it with `--max-pause 0`, which keeps them, and a fit with it as `--video`, or whose cues file names it, refuses it, saying ffprobe finds no moving picture in it.
- A sound that starts more than 100 s after its picture, or past the file's first 100 MB, as one 30 s after a picture at 30 Mb/s does, can be missed too, and read as full of gaps or as no voice: check then leaves those gaps out of the speech it counts, as where the file has no sound, and a clean's note says the file holds no sound there and voice.wav has silence there, though both hold that sound; check's channels row gives no channels and no rate, as ffprobe gives the sound, or, for AAC in an FLV, stereo at 44100 Hz, as the FLV's header states, whatever its own, and where it reads no voice its fix gives the way out, its sound decoded with ffmpeg naming its stream (`-map 0:a:0`); ask the user for it so.
- In an MPEG-PS or an FLV such a sound can be missed altogether: check, clean and a fit given the video as the voice, or a fit given it with `--music`, can refuse it, saying ffprobe finds no sound in it, and a fit with it as `--video` can lay the voice alone, VOICE.md saying ffprobe finds no sound in that video; ffmpeg can take a sound so missed out with `-analyzeduration` and `-probesize` set past where it starts, before `-i`, so ask the user for its sound decoded so.
- A picture of one frame over a recording (a podcast's cover given to ffmpeg once, without `-loop 1`) is cleaned as a recording, its pauses cut, and `clean.mp4` has that picture over the clean sound. A cover looped into a frame for every moment is a video like any other: `--max-pause` cuts its pauses and encodes its picture again, and its sound given alone is cut as a recording.

## Music under the voice

- No room noise is taken out when the quiet stretches between the words are not at one level, as under music with rests, which that would take down where it is soft; a hum is notched out there too when one is found.
- Give a take with steady music under the voice, whose soft passages read as a room, `--skip denoise`, and so a short take over music, too short to show the music's rests: a note that the room is loud and may be music says so.
- Notes of a bed tuned to whole multiples of 50 or 60 Hz read as a hum and are notched out with it; a note says so where that may be, and `--skip hum` keeps them.

## A loud room

- Over a loud steady sound a pause is where that sound holds, also once the noise reduction took it down, so a soft word a few dB over it is not cut, and over a room that swings, as traffic does or as a noise reduction leaves one, where it holds at its own swing; words within about 4 dB of it, or within its swing, cannot be told from it and can go with a pause, so when the user hears a word cut, clean again with `--max-pause 0`, which keeps every pause.
- In a steady room a breath or a rustle apart from the words does not count as the room's swing; in a room that varies it is taken for that swing and sets the level soft words have to clear, up to 8 dB as recorded and 18 once cleaned, as the note on a room that swings then says.
- A click or a keystroke that holds over the room for under 40 ms as recorded is no word, however the noise reduction spread it, and so is a burst of typing apart from the words; only what it spread to within about 0.15 s of a word can stay with that word. Over a loud room, typing that starts within about 0.15 s after a word, or ends that near the next, reads as part of that word for its whole length and stays in the pause.
- A breath, or a click or a keystroke that holds 40 ms over the threshold, reads as a word before the first word, after the last or in a pause, and stays with up to a second of the pause around it.
- A noise reduction that left a loud room as it was is left out, and VOICE.md says so; one that took a loud room down took words said softer than it down too, and its note says to listen at the ends of the sentences.

## A room that changes level, and music before or after the words

- Over a room that changes level part way, as when an air conditioner comes on or goes off, the pauses of each part are read against the room there, so the louder part's pauses are cut as the others, though a soft first or last syllable within a few dB of the louder room reads as that room; where the noise reduction leaves that room within about 12 dB of the voice, as `--skip denoise` does, they read as speech and stay, as a note says.
- That is read between the first word and the last only: before the first word and after the last the take is read with one room, so music or another sound there, an intro or an outro, stays, and so does a louder room there, and the room between it and the words is a pause, cut as any other. Music there that stands only a few dB over the room, as a soft bed does, reads as the room and is cut with the room there (on ffmpeg 4.4 an intro 30 dB under the voice's peaks), and VOICE.md's Cuts table gives that cut as the stretch before the first word or after the last, with how far its loudest moment sat under the voice, and over or under the room tone: where that is a few dB over the room tone and the user hears music there, clean such a take with `--max-pause 0`, or trim that music off and put it back after.
- Where the noise reduction ran over a room that changes level between the first word and the last, VOICE.md's Room tone row and the summary give the take's room in the part it was learned in, say when the room gets louder or quieter, in seconds of the take, and, where that is the quieter part, that its louder part came down less, beside the room check of voice.wav reads after, which can be the louder part's. Check of voice.wav says so beside its room tone where the room it reads is the quieter part's, and warns, but it does not read what is left of that part: listen there before telling the user the room came down. The times of the changes are the take's, which the cuts move in voice.wav. Where all of that part lay inside a pause the clean cut, as an air conditioner that ran only while the reader waited, the row and the summary say so instead, and check does not warn; where the cuts cut into it or moved it, they say how long what stays of it is, at most how long where the room changed in a range the reading gives, and at what time of voice.wav, none of it in what `--length` cut from the end, and check of what clean made, where the room it reads is the quieter part's, warns and points there.
- A room that changes level more often, as an air conditioner that cycles or a fan that spins up again, is read as one room, as music with no rest in it is: the pauses where it is louder read as speech and stay, and nothing says so, so listen to such a take.
- Music or another sound with no rest that starts part way reads as speech from there, its pauses stay, and nothing names it.

## Hum

- A hum that comes on part way, or sits under a noise gate, is looked for and notched out of all of the take; over a room within about 30 dB of the voice one that comes on part way can go unfound and stay, and so can one under a gate's words in a take, or line files, with under 4 s of speech each, which check of a track with 4 s of that speech or more can find.
- A take that holds a hum on 50 Hz and another on 60 has one of them notched out at most, and where check hears the other after, the summary and VOICE.md give it with its base: tell the user that hum is still in what the run made.

## The room tone and the hum in the reports

- A line of text to speech silent at both ends, or a take silent between its words, has no room that can be heard: VOICE.md says so of its digital silence, and check gives it as info. Digital silence there is what the reading takes for no sound at all, so a DC offset alone reads as it too, while a model's faint floor, a gate's residue, what hum notches ring into a gate's silence or the pauses of a cleaned take can read as a very quiet room instead, which check gives at its level and can pass.
- What a clean's VOICE.md and summary give as the room tone and the hum after, and a fit's VOICE.md and summary as voice.wav's room tone and hum, is what check of that voice.wav reads: a level, digital silence, such a very quiet room, or none measured, and a Hum line says "notched out" with nothing after it only where check finds none after; else it gives the level or not measured after, also where it names the files a hum was notched out of. Before, the take's room is digital silence only where the take's own reading took its pauses for no sound: a quiet room a low `--lufs` levels far down is given at that level, and check of what the run wrote can read it as digital silence.
- Where digital silence is all a take has for pauses, VOICE.md says its room tone is not measured, and check of what clean made can pass such a very quiet room.
- A take a noise gate left silent between its words keeps its room under them, which no report hears and clean does not take out; a recorded line padded with zeros has its room not measured, and so can a take with no pause between its words that starts or ends with near silence a little more than 20 dB under its room. The way out for any recording, which a note gives where the take's quietest moments are loud enough to call for a noise reduction: trim near silence off its start and end and keep a second of the room's own sound before the first word.
- VOICE.md's longest pause after is the longest the cuts left of the pauses the clean read in the take, and its noise reduction step says it took the room down by the clean's own reading of the cleaned take before any cut: check of voice.wav reads both again in what the clean wrote, and can give another pause length, or the room after louder than before; go by check of the file itself.

## Files of more than two channels

- A file of more than two channels with no channel layout, or one voiceoverfit has no mixdown for, has all of them read as one, and a note says so; the clipping of any file of more than two channels is read on each channel as recorded, and the note names the channel clipped.
- On ffmpeg 4.4 to 6.1, a MOV laid out in an order of its own is read as if its channels were in ffmpeg's own order. Of a take of two channels laid out as LFE and FC, check hears only what its LFE holds, so one whose voice is in its FC alone is called silent by check and refused by clean and a fit as holding no voice; a 5.1 in film order has its centre taken for the right channel, so one whose voice is on its centre is said to carry it on the right channel alone: ask for such a file as mono or as stereo with its channels as left and right, or run it on ffmpeg 8 or 9.

## A fit's mix

A fit's mix.wav or mix.mp4 with music or the video's sound under the voice is refused, since a clean would take that sound down wherever it is soft: clean the fit's voice.wav, which holds the voice alone. So is musicfit's music/fitted.wav, the music alone.
