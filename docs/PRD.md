# MP3 Trimmer — v1 PRD

Dec 2, 2026 · @Ross Tiefenthaler

## Problem and goal

v1 lets one user open an MP3, WAV, or M4A file, select a section on its waveform precisely, and export only that section as a new, renamed file in the same format. It runs in the browser, needs no install, and never uploads the audio.

- **User:** me, a DJ, cutting tracks or sections out of recorded sets.
- **Why:** current tools are either too heavy (a full audio editor) or too imprecise (online cutters with no zoom).
- **Success:** I can cut my 1-hour set out of a 3–4-hour radio show recording in under a minute, and the cut lands where I put it.

## Scope

v1 is one file in, one segment out. Everything else waits.

| In v1 | Out of v1 |
| --- | --- |
| Open a local MP3, WAV, or M4A file (file picker or drag-and-drop) | AIFF, FLAC, and video files |
| Waveform view with zoom and scroll | Multiple regions or batch export |
| Drag to select a region, with adjustable handles | Fades, effects, volume changes |
| Play the selection to check it | Undo history beyond resetting the selection |
| Rename the output file before export | Accounts, cloud storage, sharing |
| Export the selection in the same format as the input | Mobile layout |

## Core user flow

The whole job takes seven steps on one screen.

1. Open an MP3 by dropping it on the page or using the file picker.
2. See the full waveform, with the total length and the current playhead time.
3. Zoom in on the part you want and scroll along it.
4. Drag across the waveform to select a region, then fine-tune the start and end handles.
5. Play the selection to check the in and out points.
6. Edit the suggested file name (for example, `original-name_trim_12m30s-18m05s.mp3`).
7. Export and download the new MP3.

## Requirements and acceptance criteria

Each requirement is done when every check under it passes on a real 4-hour radio show recording.

| Feature | Acceptance criteria |
| --- | --- |
| Load | A 4-hour, 320 kbps MP3 (about 575 MB) loads and shows its waveform in under 30 seconds without the browser running out of memory. An unsupported file shows a clear error, not a blank screen. |
| Waveform and zoom | Zoom runs from the whole 4-hour file down to about 1 second across the screen, so both a 1-hour set and a sub-second moment can be selected. Zoom works by buttons and by trackpad or scroll wheel. The time ruler updates with zoom. |
| Select | Dragging creates a region. Both edges can be dragged. Start, end, and length show as mm:ss.ms, and you can type exact times. |
| Preview | Space bar plays and pauses. A button plays just the selection. The playhead is visible while playing. |
| Rename | The name field is pre-filled and editable. The right extension is added if missing. Characters that aren't allowed in file names are removed. |
| Export | The exported file plays in Apple Music and in DJ software. Its length matches the selection to within 50 ms. The original file is never changed. |

## Technical approach

The app is a single web page with no backend. The audio never leaves the machine. These are starting suggestions; ask Claude Code to confirm or challenge them in plan mode.

**Biggest risk: file length.** A 4-hour MP3 is small on disk, but fully decoded for a waveform it becomes roughly 5 GB of raw audio, which browsers won't hold. Most waveform tutorials decode the whole file, so tell Claude Code about this up front. Ask it to stream the audio for playback, build the waveform by decoding in chunks, and cut the MP3 without decoding it. Prove this in slice 1 with the real 4-hour file before building anything else.

**Formats:** the output matches the input, so nothing is re-encoded. WAV is uncompressed, which makes cutting it simple and accurate to the sample, but a 4-hour WAV is about 2.5 GB, so the streaming approach above matters even more. M4A (AAC audio, the Apple Music format) is cut with ffmpeg.wasm without re-encoding, like MP3; it comes last because it's the trickiest of the three.

**Precision follows zoom:** there is no precision mode or setting, and nothing on screen shows how the cut is made. Zoomed out, the app copies audio with no quality loss. Zoomed in close, it cuts exactly at the handles, re-encoding at top quality only when needed. One interface serves a 4-hour set and a sub-second sample alike.

- **Stack:** a simple, popular setup, such as Vite with plain TypeScript or React. Pick the most boring option Claude Code recommends.
- **Waveform, zoom, and regions:** wavesurfer.js and its Regions plugin, a mature library built for exactly this.
- **Export:** ffmpeg.wasm (ffmpeg running in the browser) to cut the MP3. The trade-off: copying the audio without re-encoding is fast and keeps full quality, but cuts can only land on MP3 frame boundaries (about 26 ms apart). Re-encoding is exact but slightly lossy. Default to copy and check whether the precision is good enough by ear.
- **Run and host:** run locally first. Deploy later, if ever, to a free static host such as GitHub Pages or Netlify.
- **Version control:** a git repo pushed to your GitHub account from day one, with a commit after every working slice.
- **Project memory:** a CLAUDE.md in the repo holding this PRD's goal, scope, and stack choices.

## Build slices

Give Claude Code one slice at a time: test it, commit it, then move on.

- [ ] **0. Setup:** create the repo and CLAUDE.md, scaffold the app, get a "hello world" page running locally, push to GitHub.
- [ ] **1. Load and see:** open an MP3 and a WAV and show the waveform with play and pause.
- [ ] **2. Zoom:** zoom buttons, scroll-wheel zoom, and a time ruler.
- [ ] **3. Select:** drag a region, adjust its handles, show start, end, and length, play just the selection.
- [ ] **4. Export:** cut the selection with ffmpeg.wasm and download it. Test the result in Apple Music and your DJ software.
- [ ] **5. Rename:** pre-filled, editable file name with cleanup.
- [ ] **5b. M4A:** add M4A loading and export once MP3 and WAV work end to end.
- [ ] **6. Polish:** keyboard shortcuts, typed-in times, error states, load a 4-hour show to test speed and memory.

A prompt to start slice 0 in plan mode: *"Read the PRD in CLAUDE.md. Propose a stack and project structure for slice 0 only. Challenge anything in the PRD that seems overbuilt or risky. Don't write code until I approve the plan."*

## Open questions and later ideas

- [ ] Is frame-level precision (about 26 ms) good enough for your cuts, or do you need exact cuts with re-encoding?
- [ ] Which DJ software should the export be tested in?
- [ ] Should the export keep the original's tags (artist, title, artwork)?

Later ideas, not in v1: exact cuts that re-encode only the few milliseconds at each edge and copy the rest, choosing the export format (for example, WAV in, MP3 out; this means re-encoding, always at the best available quality, such as 320 kbps for MP3), a sample-chopping mode for cuts under 1 second (needs exact cuts and probably WAV export), pulling audio from local video files (project 2), multiple regions exported in one go, short fades at the in and out points, and snapping to a beatgrid, taken from Traktor or the file's tags (detecting the beat from the audio comes later still).

**Auto-grid with confidence (possibly its own product):** find the first beat automatically by lining the grid up with the track's biggest energy changes (kick entering, breakdown ending, the drop), since those land on the "1" of a phrase. Each track gets a confidence score, and only low-confidence tracks are flagged for a manual check. Hard cases: tracks with no clear drops, live recordings with drifting tempo, and non-4/4 or heavily swung music.

**Auto-quantize (on/off):** for tracks recorded without a click, whose tempo drifts, detect every beat and gently stretch the audio so it plays at a steady tempo, making it easy to beatmatch. The user turns it on or off per track, and the original file is never changed. Small stretches usually sound clean; large ones can leave audible artifacts, so the app should warn when a track needs heavy correction. To keep stretching to a minimum, the app first analyzes the track: it sets the target tempo where the track spends most of its time, leaves beats that are already close enough untouched, and spreads any correction smoothly across bars rather than jerking individual beats.
