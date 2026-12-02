# Wave comparison

This comparison asks how silhouette detail and grid resolution affect the sweep of a single flipdot effect. All three cases use the 4,633 × 3,108 transparent PNG from `PNG_Tests`. On a fresh Playground grid, that file imports at 32 columns × 21 rows. The higher-resolution case doubles both dimensions to 64 × 42. [Source PNG](../../public/PNG_Tests/Test_Image_1.png)

## Method

- **Detail.** Compare two 32 × 21 masks from the same PNG. The detailed case uses the sampled silhouette. The simplified case applies a 3 × 3 opening to that mask, keeping cells covered by a fully occupied 3 × 3 block and trimming narrow projections.
- **Resolution.** Sample the original PNG at 32 × 21 and 64 × 42. Both cases center the image, preserve its aspect ratio, and switch a cell on at 50% mean alpha coverage.
- **Playback.** All cases use `GrowAlongContoursParallel` with `FittedWaveTransition`. Each eight-connected component starts at the topmost cell in its leftmost column. The display is 960 × 630 pixels. The two-color study uses dark blue off and yellow on. Each clip starts blank and runs for 3.2 seconds at 25 fps, with flip onsets spanning seconds 0.4 to 2.4. The onset maps use the first flip as time zero.

## Results

Each ON face takes the alpha-weighted mean RGB of the source pixels covered by its cell. The grid PNGs and JSON store the exact sampled values. The MP4 clips use standard video compression. Both recording palettes use the same flip masks and onset times.

| Condition | On cells | Wave-body components | Separate foam components | Distinct flip times | RGB grid | Onset map | RGB clip | Cell RGB and timing |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| Simplified, 32 × 21 | 402 | 1 | 0 | 32 | [PNG](results/simple-32x21-rgb-grid.png) | [PNG](results/simple-32x21-rgb-timing.png) | [MP4](results/simple-32x21-rgb.mp4) | [JSON](results/simple-32x21-rgb.json) |
| Detailed, 32 × 21 | 406 | 1 | 0 | 32 | [PNG](results/detailed-32x21-rgb-grid.png) | [PNG](results/detailed-32x21-rgb-timing.png) | [MP4](results/detailed-32x21-rgb.mp4) | [JSON](results/detailed-32x21-rgb.json) |
| Detailed, 64 × 42 | 1,622 | 1 | 2 | 62 | [PNG](results/detailed-64x42-rgb-grid.png) | [PNG](results/detailed-64x42-timing.png) | [MP4](results/detailed-64x42-rgb.mp4) | [JSON](results/detailed-64x42-rgb.json) |

The main wave sweeps left to right in all three cases. The 32 × 21 opening removed four contour cells. All 402 shared cells started at the same times in the simplified and detailed runs.

At 64 × 42, two foam spots that are already detached in the source PNG become visible as separate cells. Both flip at the start alongside the wave's leftmost seed. The wave body forms a single connected component at each resolution. The onset cadence is densest 0.75–1.00 seconds into the sweep, when roughly a quarter of the active cells begin flipping in each run. [Component and timing counts](results/test-image-1-metrics.json)

The 64 × 42 two-color recording uses the same onset map. [Two-color grid](results/detailed-64x42-grid.png) · [MP4](results/detailed-64x42.mp4) · [JSON](results/detailed-64x42.json)

## Reproduce

1. Run `npx vite` from the repository and open the [wave evaluation page](http://localhost:5173/flipdots/eval.html?suite=wave-comparison).
2. Choose **PNG colors** or **Two-color comparison**, then select **Record all**. Each condition provides a GIF preview and downloads for the grid, onset map, and JSON. JSON coordinates start at the top left.

The Playground import of the original PNG matched the detailed 32 × 21 evaluation mask cell for cell. All 80 frames of each MP4 were checked against the scheduled states of the settled dots. The first frame is blank and the last frame matches the corresponding end mask cell for cell.

## Earlier 64 × 24 run

This run used a 1,280 × 480 transparent wave illustration with thin contours and detached foam. It used the same 50% alpha threshold, Order, and Transition as the current comparison. The two-color clip is 960 × 360 pixels and runs for 3.2 seconds at 25 fps.

The grid contained 592 active cells, three wave-body components, six separate foam components, and 60 distinct flip onset times. The main wave swept left to right while the detached components started together. About a third of the cells began flipping 0.75–1.00 seconds into the sweep. The first frame is blank and the last frame matches the end grid cell for cell. [Grid](results/detailed-64x24-grid.png) · [Onset map](results/detailed-64x24-timing.png) · [MP4](results/detailed-64x24.mp4) · [Per-cell data](results/detailed-64x24.json) · [Component and timing counts](results/metrics.json)
