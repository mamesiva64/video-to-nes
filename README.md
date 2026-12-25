# Turn a video into an NES ROM

[日本語](README.jp.md)

**Use it in your browser → https://mamesiva64.github.io/nes-pages/**

Makes a two-colour animation from any video (colour is fine) and packs it into an NES / Famicom ROM (`.nes`, MMC5 mapper). Everything runs inside the browser; the video is never uploaded. No AI is involved: the same video and settings always give the same ROM.

## How to use

1. Choose a video, or press "Try the sample" for "Yarn Night", an original 3-minute black-and-white film drawn on the fly in your browser. Some mp4 files contain formats the browser cannot read (H.264 works); the page tells you why when it cannot
2. Choose how to split it into black and white (threshold, auto, dither, outlines)
3. Pick two colours. They can change partway through
4. Choose the sound: the video's own sound (as a 1-bit recording), a MIDI file, or none. The silence threshold mutes noise in quiet parts
5. Make the ROM, play it on the page, and save it as `.nes`. "For Retro Freak (experimental)" avoids the MMC5's upper pattern banks (`$5130`); it has not been tested on a real unit

It also works in phone browsers. Please use videos you made yourself or are allowed to use.

## Limits, and what has not been checked

- The video's own sound comes out a little muffled and grainy. It also takes space, so long videos lose picture quality (in a 3-minute test film, pixels that differ from the source went from 1.6% to 3.9%; at 90 seconds it was 0.2%)
- The video's sound and MIDI cannot be combined
- Two colours at a time, up to 15 frames per second
- **Tested only on the emulator included here (`tools/nes.js`)**, not on a real console or in other emulators. The page was tried in desktop Chrome, and in WebKit (the engine behind iPhone Safari) and Chrome at phone screen sizes. It has not been tried on a real phone or in Firefox
- An unmodified NES outside Japan does not output the MMC5's two extra sound channels (used by MIDI mode)

## How it works

1. **Black and white**: a pixel whose brightness has barely changed keeps its previous colour for a short while, which stops flicker
2. **Dictionary**: counts every 8x8 pattern in the film and stores the common ones. Rare ones are replaced by the stored pattern with the fewest differing pixels. 32,768 patterns per region (one in each bitplane of a tile), up to 4 regions
3. **Layout**: unchanged cells are not rewritten. Small differences are allowed to build up to a limit, which rises automatically until the film fits in 1 MB
4. **Playback**: one film frame every 4 vertical blanks. Tile numbers go to the hidden page 224 at a time; the MMC5's extended RAM (bank and palette per 8x8 cell) is rewritten just behind the beam before the flip
5. **The video's sound**: turned into DPCM, a wave that moves up or down by 2 with each bit. Loudness is evened out, the output curve is compensated, and bits are chosen by looking ahead so the noise moves to less audible high frequencies. The stream is cut every 4,081 bytes and joined by the end-of-sample interrupt without gaps. Parts quieter than the threshold are parked at the bottom of the range, where the wave stops and the output is truly silent
6. **MIDI**: bass to the triangle, melody to pulse 1, the second part (or an echo) to pulse 2, chords to the two MMC5 pulses, and channel 10 to noise and sampled drums

## Run it locally

Open `index.html`. There is also a command (needs node and ffmpeg):

```sh
node tools/bwmovie/cli.js video.mp4 -o out.nes --sound --mode auto --pal 02,31
```

After changing something, rebuild and test (python3 and node):

```sh
python3 tools/bwmovie/build.py index.html
node tools/bwmovie/test.js
```

Source comments are in Japanese. MIT licence: free to use, change and share as long as the copyright notice stays. No warranty of any kind. A personal project, not affiliated with Nintendo; NES and Famicom are trademarks of Nintendo.

mamesiva64
