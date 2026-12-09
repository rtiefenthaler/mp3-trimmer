# MP3 Trimmer

A browser app that opens one local MP3, WAV, or M4A file, lets the user select a section on its waveform precisely, and exports only that section as a new, renamed file in the same format. No backend: the audio never leaves the machine. Full spec: `docs/PRD.md`.

**User:** a DJ cutting tracks or sets out of long recordings (3–4-hour radio shows).
**Success:** cut a 1-hour set out of a 4-hour recording in under a minute, landing where the handles are.

## Scope (v1)

One file in, one segment out. In: open (picker or drag-and-drop), waveform with zoom and scroll, drag-select with handles, play selection, rename, export in the input's format.
Out: other formats, multiple regions, fades or effects, undo history, accounts, mobile layout, choosing the output format.

## Decisions

- **Stack:** Vite + React + TypeScript, Vitest for unit tests. Keep it boring. React was chosen for the UI that later phases add (region lists, batch export, beatgrid settings).
- **Rule 1: audio logic stays out of React.** Decoding, peaks, timing, and cutters live in `src/audio/` as plain TypeScript with no React imports, each unit tested.
- **Rule 2: per-frame updates stay out of React state.** The playhead and waveform drawing update themselves (wavesurfer, canvas, refs, requestAnimationFrame); React renders the controls and only holds state that changes on user actions.
- **Never hold a whole decoded file in memory.** A 4-hour file decodes to ~5 GB. Playback streams through an `<audio>` element on an object URL; the waveform is built by decoding in chunks.
- **No re-encoding in v1.** Output = byte ranges of the input file.
  - **WAV:** new header + sample-aligned byte range via `Blob.slice`. Sample-accurate.
  - **MP3:** parse frame headers, cut on frame boundaries (~26 ms), `Blob.slice`. Silent snapping; nothing on screen explains it. Meets the 50 ms criterion.
  - **M4A:** ffmpeg.wasm (or mp4box.js) stream copy, slice 5b only. Avoid multithreaded ffmpeg.wasm (needs COOP/COEP headers that GitHub Pages can't send).
  - "Precision follows zoom" / exact edge re-encoding is deferred to later ideas.
- **Waveform:** wavesurfer.js with precomputed peaks + a media element, never its default full decode. Deep zoom (~1 s on screen) needs decoding of the visible window on demand. If wavesurfer fights this, fall back to a custom canvas renderer (decide in slice 2).
- **Performance target:** a 4-hour, 320 kbps MP3 (~575 MB) shows its waveform in under 30 s. Measure in slice 1 before building on it.
- **Original file is never modified.**
- **Hosting:** run locally; GitHub Pages later if ever.
- Test audio is gitignored; never commit audio files.

## Workflow

One slice at a time: build, test, commit, push. Real-file tests (4-hour recording, Apple Music, DJ software) are run by the user on their Mac; automated tests use synthetic files.

## Slices

- [x] 0. Setup: repo, CLAUDE.md, Vite + React scaffold, hello world
- [ ] 1. Load and see: open MP3 and WAV, waveform, play/pause. Time the 4-hour load.
- [ ] 2. Zoom: buttons, scroll-wheel/trackpad zoom, time ruler
- [ ] 3. Select: drag region, handles, start/end/length as mm:ss.ms, play selection
- [ ] 4. Export: WAV and MP3 byte-range cutters, download
- [ ] 5. Rename: pre-filled, editable name with cleanup and extension
- [ ] 5b. M4A loading and export
- [ ] 6. Polish: shortcuts, typed-in times, error states, 4-hour speed and memory test

## Commands

`npm run dev` · `npm test` · `npm run build`
