# PNG Squeeze — smallest lossless PNG for 8 screenshots

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Kabantuhi/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Kabantuhi/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG squeezer for make.fun's ["Squeeze screenshots into the smallest PNG"](https://make.fun/bounty/png-squeeze-01-run-20261127) bounty ($100 in USDC, 50 winners).

`main.ts` (Node 22, no installs, no network) reads each screenshot from
`/input/<id>/image.png` (1280×720 RGBA, stored PNG) and writes the same pixels
back as a PNG in as few bytes as it can to `/output/<id>/image.png`.

## How it squeezes

- **Forms.** For each image it tries every lossless form: a palette (count order
  and luminance order) when the image holds at most 256 colours, otherwise
  grey / grey+alpha / RGB / RGBA, with a `tRNS` key when a single fully
  transparent value can stand in for the alpha channel.
- **Filters.** Every form is tried with every filter choice: fixed 0–4,
  minimum-sum, fewest-pairs, and per-row brute force scored by real deflate
  size (level 4, 32 KiB dictionary context).
- **Encoding.** The smallest candidates by zlib level 6 are re-encoded at zlib
  level 9, trying both the `DEFAULT` and `FILTERED` strategies (`FILTERED`
  wins on some rich images). On less-compressible images (zlib-9 stream above
  2.5% of the raw data) a DP optimal-parsing deflate (shortest-path parse,
  two iterations, dynamic Huffman codes) is also tried and kept only when it
  beats zlib-9.
- **Deterministic.** Every decision is a function of the image bytes alone
  (fixed iteration counts, no clock, no randomness), so two runs write
  byte-identical outputs.

## Run it

```bash
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

## Score

Practice set (official scorer, 8/8 exact): **710,103** — above the house
baseline (~420,400) and above the live #1 entry (705,550). Runs in ~34 s
(limit 60 s) and is deterministic (two runs write byte-identical outputs).

## Bounty

[make.fun · png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127) — deadline 29 November 2026, 13:00 WITA.
