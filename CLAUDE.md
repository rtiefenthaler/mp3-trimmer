# MP3 Trimmer

A browser app that opens one local MP3, WAV, or M4A file, lets the user select a section on its waveform precisely, and exports only that section as a new, renamed file in the same format. No backend: the audio never leaves the machine. Full spec: `docs/PRD.md`.

**User:** a DJ cutting tracks or sets out of long recordings (3–4-hour radio shows).
**Success:** cut a 1-hour set out of a 4-hour recording in under a minute, landing where the handles are.

## Scope (v1)

One file in, one segment out. In: open (picker or drag-and-drop), waveform with zoom and scroll, drag-select with handles, play selection, rename, export in the input's format.
Out: other formats, multiple regions, fades or effects, undo history, accounts, mobile layout, choosing the output format.

## Decisions

- **Stack:** Vite + React + TypeScript, Vitest for unit tests. Keep it boring. React was chosen for the UI that later phases add (region lists, batch export, beatgrid settings).
- **Rule 1: audio logic stays out of React.** Decoding, peaks, timing, and cutters live in `src/audio/` as plain TypeScript with no React imports, each unit tested. The waveform view lives in `src/view/`: plain TypeScript and canvas, no React; its math (`viewport.ts`, `ruler.ts`) is pure and unit tested.
- **Rule 2: per-frame updates stay out of React state.** The playhead and waveform drawing update themselves (wavesurfer, canvas, refs, requestAnimationFrame); React renders the controls and only holds state that changes on user actions.
- **Never hold a whole decoded file in memory.** A 4-hour file decodes to ~5 GB. Playback streams through an `<audio>` element on an object URL; the waveform is built by decoding in chunks.
- **No re-encoding in v1.** Output = byte ranges of the input file.
  - **WAV:** new header + sample-aligned byte range via `Blob.slice`. Sample-accurate.
  - **MP3:** copy whole frames, plus a new Info/Xing frame whose LAME tag delay/padding trims to the exact sample in gapless players (see "How export works"). Selection times are never snapped.
  - **M4A:** ffmpeg.wasm (or mp4box.js) stream copy, slice 5b only. Avoid multithreaded ffmpeg.wasm (needs COOP/COEP headers that GitHub Pages can't send).
  - "Precision follows zoom" / exact edge re-encoding is deferred to later ideas.
- **Waveform: our own canvas view, not wavesurfer.js** (decided in slice 2). wavesurfer takes one fixed-resolution peaks array for the whole file, so at ~1 s across the screen 100 peaks/s is blocky, and full resolution for 4 h can't be held in memory. Our view draws the overview peaks when zoomed out and decodes just the visible window at full resolution when zoomed in. Selection (slice 3) will be ours too, not the Regions plugin.
- **Playback:** `src/audio/player.ts`, a plain `<audio>` element on an object URL.
- **Performance target:** a 4-hour, 320 kbps MP3 (~575 MB) shows its waveform in under 30 s.
- **Times on screen:** `mm:ss.mmm`, or `h:mm:ss.mmm` for files an hour or longer (`src/audio/time.ts`).
- **MP3 timeline:** sample 0 is the first real sample after the LAME encoder delay + 529-sample decoder delay; duration excludes encoder padding. This matches the true source length (ffprobe reports ~26–40 ms longer because it doesn't trim).

## How loading works (slice 1)

- `detectKind` identifies files by content, not extension (M4A gets a "coming later" message).
- **MP3:** `scanMp3` walks every frame header (8 MB reads) into a `Float64Array` of frame offsets, skipping ID3v2, the Xing/Info frame (reading LAME delay/padding), trailing tags, and resyncing past garbage. The same index will drive frame-accurate cutting in slice 4.
- **MP3 peaks:** `buildMp3Peaks` decodes ~40 s chunks (1536 frames + 2 preroll frames for the bit reservoir) with `OfflineAudioContext.decodeAudioData` at the file's own sample rate, 4 chunks in parallel. Chromium decodes each chunk to exactly the expected sample count.
- **WAV:** `parseWav` reads chunk headers (PCM 8/16/24/32-bit, float32, extensible, RF64, bad/streamed data sizes); peaks come straight from the raw samples in 8 MB chunks, no decoder.
- Peaks: 100 abs-max buckets per second per channel (L drawn on top, R below), ~11 MB for 4 h stereo. Filled in place; the waveform redraws every 500 ms while building, and playback works immediately.
- **Measured** (headless Chromium, 4-core cloud container): 4 h 320 kbps MP3 in 15.2 s; 4 h 16-bit WAV (2.5 GB) in 13.6 s; whole-browser memory peak 640–760 MB, JS heap < 10 MB.
- **Measured on the user's Mac** (M4, real 4-hour radio show recording): 3.4 s in Safari, 3.7 s in Chrome. Safari works.

## How zoom works (slice 2)

- `WaveformView` (`src/view/waveform-view.ts`) owns three canvases (ruler, waveform, overview strip) and a playhead div, redrawn in its own requestAnimationFrame loop.
- Zoom range: whole file down to 0.5 s across the screen (`MIN_VISIBLE_SECONDS`).
- Inputs: vertical wheel or two-finger swipe zooms around the pointer; pinch zooms (ctrl+wheel in Chrome/Firefox, `gesture*` events in Safari); horizontal swipe or shift+wheel scrolls; −/+ buttons zoom ×2 around the playhead if visible, else the middle; "Whole file" fits. The overview strip shows the visible range as a box: drag it, or click to jump. Click on the waveform seeks; drag is reserved for selection.
- Detail: when a device pixel is narrower than one 10 ms peak bucket, `DetailLoader` (`src/audio/detail.ts`) decodes the visible range ± half a screen (debounced 60 ms, max 60 s) via `readSamples`, which reads WAV bytes directly or decodes MP3 frames through `decodeMp3Frames` (`src/audio/mp3-decode.ts`, shared with the peaks builder).
- While playing, the view turns the page when the playhead runs off the right edge.
- **Measured:** MP3 timeline matches the source WAV to the exact sample at 0.2 s, 1 h, 2 h and the last second of a 4 h file. Redraws hold 60 fps while zooming at full detail.
- Wheel zoom speed (`zoom(0.003)` in `onWheel`) is tuned for Chrome; check mouse wheel and trackpad feel in Safari.

## How selection works (slice 3)

- One selection (`src/view/selection.ts`, pure and unit tested), owned by `WaveformView`. Times are unsnapped; slice 4 decides how export snaps MP3 cuts to frames.
- Drag on the waveform to select; drag either edge (6 px grab zone, `ew-resize` cursor) to adjust; dragging an edge past the other swaps them. Shift-click moves the nearer edge (or selects from the playhead if nothing is selected). A click without dragging (< 4 px) seeks. Dragging within 32 px of either side of the view auto-scrolls.
- Zooming (wheel or pinch) with the pointer on a selection edge zooms around the edge itself, so it stays under the pointer even though one pixel is ~12 s when a 4-hour file is zoomed out.
- Selection bar: start, end, length (written straight to the DOM during drags; React only holds "has a selection"); **Play selection**, **Play last 3 s** (to check the out point of a long selection), **Clear**. Esc clears. `Player.playRange` pauses at the end, checked every animation frame: measured 9–15 ms late.
- Space is the play/pause key everywhere: its keyup is cancelled on buttons so a focused button isn't clicked as well.
- Typed-in times are slice 6.

## How export works (slice 4)

- `exportSelection` (`src/audio/export.ts`) returns a Blob made of a new header plus `file.slice(...)` of the original: nothing is decoded, re-encoded, or copied into memory, and the original is only ever read. `downloadBlob` (`src/download.ts`) saves it via a normal download. A 1-hour cut downloads in 0.3 s (MP3) / 1.2 s (WAV, 635 MB).
- **WAV** (`wav-export.ts`): original `fmt ` chunk + new `data` chunk with the sample-aligned byte range; RF64 if over 4 GB. Other chunks (LIST, bext) are not copied.
- **MP3** (`mp3-export.ts`): frames covering the selection, plus preroll frames before it, plus a new first frame with an Info (CBR) or Xing (VBR) header (frame count, byte count, seek table) and a LAME tag (copied from the original's when present) with encoder delay/padding set so a gapless decoder plays exactly the selection. Tag CRC is computed; music CRC is left 0.
  - Preroll = enough frames for the start frame's bit reservoir (its `main_data_begin`) and 1 frame for decoder warm-up plus that frame's reservoir. Usually 1–2 frames. When that's more than 2 (low bitrates borrow from 4+ frames back, beyond the 4095-sample delay field), a silent **carrier frame** (zero side info) holding the 511 reservoir bytes before the preroll is inserted instead, and 1 preroll frame suffices.
  - Players that ignore the LAME tag play the preroll too: the cut starts 26–78 ms early (ffprobe's container duration shows this, e.g. 3600.065 s for a 1-hour cut).
  - **ID3 tags are not copied** (open question in the PRD). A copied `iTunSMPB` comment would override our gapless info in Apple Music, and TLEN would be wrong.
- **Measured** with `src/audio/__tests__/real-export.test.ts` (ffmpeg decodes, gapless): every cut of the 4-hour MP3 and WAV, a 24-bit 48 kHz WAV, and 320 kbps CBR and ~78 kbps VBR MP3s decodes to exactly the selected number of samples (including a full hour), with zero sample difference from the same stretch of the original.
- Export name for now: `<original>_trim_<start>-<end>.<ext>` with whole seconds (`12m30s`, `1h02m05s`), rounded like the on-screen times. Editable in slice 5.
- Open risk (VBR MP3 only; CBR is unaffected): browsers seek VBR MP3s approximately (Xing seek tables have 1% resolution), so what you hear after a seek may be slightly off the frame-index timeline the waveform and cuts use. The cut itself is exact; only by-ear placement could drift. Not yet measured.
- **Original file is never modified.**
- **Hosting:** run locally; GitHub Pages later if ever.
- Test audio is gitignored; never commit audio files.

## Workflow

One slice at a time: build, test, commit, push. Real-file tests (4-hour recording, Apple Music, DJ software) are run by the user on their Mac; automated tests use synthetic files.

## Slices

- [x] 0. Setup: repo, CLAUDE.md, Vite + React scaffold, hello world
- [x] 1. Load and see: open MP3 and WAV, waveform, play/pause (button + Space), drag-and-drop, clear errors. 4-hour load timed.
- [x] 2. Zoom: buttons, scroll-wheel/trackpad/pinch zoom, time ruler, overview strip, detail decoding when zoomed in
- [x] 3. Select: drag region, handles, shift-click, start/end/length, play selection and its last 3 s
- [x] 4. Export: WAV and MP3 cutters without re-encoding (sample-exact in gapless players), download
- [ ] 5. Rename: pre-filled, editable name with cleanup and extension
- [ ] 5b. M4A loading and export
- [ ] 6. Polish: shortcuts, typed-in times, error states, 4-hour speed and memory test

## Commands

`npm run dev` · `npm test` · `npm run typecheck` · `npm run build`

Check real files (needs ffmpeg/ffprobe): `TRIMMER_AUDIO_DIR=/path/to/audio npm test` compares durations with ffprobe and exports cuts that ffmpeg must decode to the exact length and the original's samples.
