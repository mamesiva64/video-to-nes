# Turn a video into an NES ROM

[日本語](README.jp.md)

**Use it in your browser → https://mamesiva64.github.io/video-to-nes/**

Makes a two-colour animation from any video (colour is fine) and packs it into an NES / Famicom ROM (`.nes`). MMC5 is the main cartridge type; MMC3, Retro Freak and 13-colour output are available as experimental options. Everything runs inside the browser; the video is never uploaded. No AI is involved: the same video and settings always give the same ROM.

## How to use

1. Choose a video, or press "Try the sample" for "Yarn Night", an original 3-minute black-and-white film drawn on the fly in your browser. Some mp4 files contain formats the browser cannot read (H.264 works); the page tells you why when it cannot
2. Choose how to split it into black and white (threshold, auto, dither, outlines)
3. Pick two colours. They can change partway through
4. Choose the sound: the video's own sound (as a 1-bit recording), a MIDI file, or none. The silence threshold mutes noise in quiet parts
5. Choose the cartridge type and how much to make. "Try 10 s from the preview" is quick and matches the quality of the full-length ROM (roughly); when it looks good, "make all of it" carries on with the same settings
6. Play the ROM on the page, and save it as `.nes`

### Experimental options

| | |
|---|---|
| Experimental: MMC5 (Retro Freak) | Avoids the MMC5's upper pattern banks (`$5130`), which reportedly do not work there |
| Experimental: MMC3 (NES) | For consoles and cartridges without MMC5 support. Holds about half as much. NTSC only |
| Experimental: colour (13 colours) | Black plus four palettes of three colours, picked per scene. Half the horizontal detail. MMC5 only |

None of them has been tested on real hardware.

It also works in phone browsers. Please use videos you made yourself or are allowed to use.

## Limits, and what has not been checked

- The video's own sound comes out a little muffled and grainy. It also takes space, so long videos lose picture quality (in the busy 3-minute sample film, 1.4% of pixels change without sound and 3.3% with it; at 10 fps with sound it is 1.3%, and at 90 seconds 0.2%). Simple footage fits easily: a 3-minute clip repeated three times (9 minutes, with sound) went in at under 0.1%
- The video's sound and MIDI cannot be combined
- Two colours at a time (13 in the experimental colour mode), up to 15 frames per second. PAL consoles are not supported
- **Tested only on the emulator included here (`tools/nes.js`)**, not on a real console or in other emulators. The page was tried in desktop Chrome, and in WebKit (the engine behind iPhone Safari) and Chrome at phone screen sizes. It has not been tried on a real phone or in Firefox
- An unmodified NES outside Japan does not output the MMC5's two extra sound channels (used by MIDI mode)

## How it works

1. **Black and white**: a pixel whose brightness has barely changed keeps its previous colour for a short while, which stops flicker
2. **Dictionary**: counts every 8x8 pattern in the film and stores the common ones. Rare ones are replaced by the stored pattern with the fewest differing pixels. 32,768 patterns per region (one in each bitplane of a tile), up to 4 regions
3. **Layout**: unchanged cells are not rewritten. Small differences are allowed to build up to a limit, which rises automatically until the film fits in 1 MB
4. **Playback**: one film frame every 4 vertical blanks. Tile numbers go to the hidden page 224 at a time; the MMC5's extended RAM (bank and palette per 8x8 cell) is rewritten just behind the beam before the flip
5. **The video's sound**: turned into DPCM, a wave that moves up or down by 2 with each bit. Loudness is evened out, the output curve is compensated, and bits are chosen by looking ahead so the noise moves to less audible high frequencies. The stream is cut every 4,081 bytes and joined by the end-of-sample interrupt without gaps. Parts quieter than the threshold are parked at the bottom of the range, where the wave stops and the output is truly silent
6. **MMC3 (experimental)**: the screen is split into four bands, and the pattern banks are swapped during horizontal blank at each border, so every band has its own 256 patterns
7. **Colour (experimental)**: each 8x8 cell picks one of four palettes; palettes are searched per scene, counting the colours a 2x2 dither can mix
8. **MIDI**: bass to the triangle, melody to pulse 1, the second part (or an echo) to pulse 2, chords to the two MMC5 pulses, and channel 10 to noise and sampled drums

## Run it locally

Open `index.html`. There is also a command (needs node and ffmpeg):

```sh
node tools/bwmovie/cli.js video.mp4 -o out.nes --sound --mode auto --pal 02,31
node tools/bwmovie/cli.js video.mp4 -o out.nes --sound --mapper 3
node tools/bwmovie/cli.js video.mp4 -o out.nes --sound --color
```

After changing something, rebuild and test (python3 and node):

```sh
python3 tools/bwmovie/build.py index.html
node tools/bwmovie/test.js
```

Source comments are in Japanese. MIT licence: free to use, change and share as long as the copyright notice stays. No warranty of any kind. A personal project, not affiliated with Nintendo; NES and Famicom are trademarks of Nintendo.

mamesiva64
