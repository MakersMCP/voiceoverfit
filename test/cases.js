"use strict";

// The command line's cases for the options' bounds and refusals. cli.test.js
// runs them as flags, and params.test.js runs each through both readers, the
// flags and the parameters of --params, for the same exit code and words.

// --length past its bounds, in a dry run.
const LENGTHS = [[["clean", "take.wav", "--length", "14401"], /1 second to 4 hours/], [["take.wav", "--cues", "0,1", "--length", "1801"], /1 second to 30 minutes/]];

// Wrong arguments, each refused with exit code 2 and these words.
const REFUSALS = [
  [[], /Give the voice/],
  [["take.wav"], /Give --cues/],
  [["take.wav", "--cues", "0,5,3"], /go back in time/],
  [["take.wav", "--cues", "0,4", "--lufs", "-4"], /--lufs takes -40 to -5/],
  [["take.wav", "--cues", "0,4", "--max-speed", "1.3"], /--max-speed takes 1 to 1.25/],
  [["take.wav", "--cues", "0,4", "--hit", "3"], /give the music with --music/],
  [["take.wav", "--cues", "0,4", "--skip", "reverb"], /--skip takes any of/],
  [["take.wav", "--cues", "0,4", "--video-sound", "voice"], /--video-sound takes duck \(or keep, as musicfit says it\) or drop/],
  [["take.wav", "--cues", "0,4", "--wat"], /Unknown option: --wat/],
  [["take.wav", "--cues", "0,4", "--wat=//ada:word@files.example/x"], /Unknown option: --wat(?!=)/],
  [["clean"], /Give one recording/],
  [["clean", "a.wav", "--cues", "0"], /Cannot read clean: no such file; voiceoverfit clean takes no --cues, so with --cues clean is taken for the voice/],
  [["clean", "a.wav", "--max-pause", "11"], /--max-pause takes 0 to 10/],
  [["clean", "a.wav", "--cut", "1:05"], /--cut takes stretches like 1:05-1:12/],
  [["clean", "a.wav", "--cut", "3-9", "--keep", "8-12"], /--cut 0:03-0:09 and --keep 0:08-0:12 both hold 0:08 to 0:09/],
  [["check", "a.wav", "--script", "s.md"], /--script is not an option of voiceoverfit check/],
  [["check", "a.wav", "--cut", "1-2"], /--cut is not an option of voiceoverfit check/],
  [["take.wav", "--cues"], /--cues needs a value/],
];

// Numbers in exponent form past their bounds, or no number, in a dry run.
const EXPONENTS = [[["a.wav", "--cues", "0,4", "--lead", "1e3"], /--lead takes 0 to 2 seconds, not 1e3/], [["a.wav", "--cues", "0,4", "--gap", "Infinity"], /--gap takes 0 to 2 seconds, not Infinity/], [["a.wav", "--cues", "0,4", "--lead", "0x1"], /--lead takes 0 to 2 seconds, not 0x1/]];

// Every number at its bounds, taken in a dry run: a fit's, after
// `no-voice.wav --cues <a cues file not there>`, a clean's and a check's.
const BOUNDS = {
  fit: [["--lufs", "-40"], ["--lufs", "-5"], ["--lead", "0"], ["--lead", "2"], ["--gap", "0"], ["--gap", "2"], ["--max-speed", "1"], ["--max-speed", "1.25"], ["--duck", "0"], ["--duck", "40"], ["--fps", "1"], ["--fps", "240"]],
  clean: [["--max-pause", "0"], ["--max-pause", "10"], ["--lufs", "-40"], ["--max-speed", "1.25"], ["--cut", "0-1000000000"], ["--keep", "-0:00.001"]],
  check: [["--lufs", "-5"], ["--max-pause", "10"]],
};

// Cues with a time mistyped, [the cues, the time named], in a dry run.
const MISTYPED = [["0,0:04f", "0:04f"], ["0,1:123", "1:123"], ["1:99,200", "1:99"], ["0,0:75", "0:75"]];

module.exports = { LENGTHS, REFUSALS, EXPONENTS, BOUNDS, MISTYPED };
