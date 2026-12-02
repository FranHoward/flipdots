import * as THREE from 'three';
import { decodePng, sampleRgbaGrid, type RGB } from './alpha-grid';
import { EvalRunner } from './eval';
import { Action, FlipdotSimAsyncHardware, GroupAction } from './hardware';
import { PixelArtTarget } from './language2';
import { GrowAlongContoursParallel } from './order';
import { FittedWaveTransition } from './transitions';

const SOURCE = 'PNG_Tests/Test_Image_1.png';
const SOURCE_URL = `${import.meta.env.BASE_URL}${SOURCE}`;
const DISPLAY_WIDTH = 960;
const DISPLAY_HEIGHT = 630;
const SIMULATION_FPS = 60;
const GIF_FRAME_MS = 40;
const CLIP_MS = 3200;
const LEAD_IN_FRAMES = 24;
const SWEEP_FRAMES = 120;
const THRESHOLD = 0.5;
// The distant left reference picks each component's leftmost cell, breaking ties at the top.
const SEED: [number, number] = [-1000, 0];
const OFF = '#204573';
const ON = '#ffcd45';
const PANEL = '#121b25';

const cases = [
    { name: 'simple-32x21', title: 'Simplified silhouette · 32 × 21', cols: 32, rows: 21, simplify: true },
    { name: 'detailed-32x21', title: 'Detailed silhouette · 32 × 21', cols: 32, rows: 21, simplify: false },
    { name: 'detailed-64x42', title: 'Detailed silhouette · 64 × 42', cols: 64, rows: 42, simplify: false },
];

function simplifySilhouette(grid: boolean[][]) {
    // A 3×3 opening keeps the blocks fully covered by the sampled silhouette.
    const offsets = [-1, 0, 1];
    const interior = grid.map((row, y) => row.map((_cell, x) =>
        offsets.every(dy => offsets.every(dx => grid[y + dy]?.[x + dx]))));
    return grid.map((row, y) => row.map((_cell, x) =>
        offsets.some(dy => offsets.some(dx => interior[y + dy]?.[x + dx]))));
}

function configureDisplay(hw: FlipdotSimAsyncHardware, cols: number, rows: number, onColours?: (RGB | null)[][]) {
    const sim = hw.simulation;
    const halfWidth = cols * sim.SPACING / 2;
    const halfHeight = rows * sim.SPACING / 2;
    const camera = new THREE.OrthographicCamera(-halfWidth, halfWidth, halfHeight, -halfHeight, 0.1, 300);
    camera.position.set(-sim.SPACING / 2, -sim.SPACING / 2, 200);
    sim.camera = camera;
    sim.scene.background = new THREE.Color(PANEL);
    sim.renderer.setSize(DISPLAY_WIDTH, DISPLAY_HEIGHT);
    sim.audios.length = 0;

    // The front face becomes visible after the disc's first half-turn.
    const mesh = sim.instanced!;
    for (const material of mesh.material as THREE.Material[]) material.dispose();
    const materials = [ON, OFF, PANEL].map(color => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    if (onColours) {
        const fronts = mesh.geometry.getAttribute('instanceFrontColour');
        const linear = new THREE.Color();
        onColours.forEach((cells, row) => cells.forEach((rgb, col) => {
            if (!rgb) return;
            linear.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
            const index = hw.coordToIndex([col, rows - 1 - row]);
            fronts.setXYZ(index, linear.r, linear.g, linear.b);
        }));
        fronts.needsUpdate = true;
        materials[0].onBeforeCompile = shader => {
            shader.vertexShader = 'attribute vec3 instanceFrontColour;\nvarying vec3 vFrontColour;\n' +
                shader.vertexShader.replace('#include <color_vertex>',
                    '#include <color_vertex>\nvFrontColour = instanceFrontColour;');
            shader.fragmentShader = 'varying vec3 vFrontColour;\n' +
                shader.fragmentShader.replace('#include <color_fragment>',
                    '#include <color_fragment>\ndiffuseColor.rgb = vFrontColour;');
        };
    }
    mesh.material = materials;
}

const timeColors = [[55, 105, 196], [62, 185, 175], [255, 214, 105]];

function timeColor(frame: number) {
    const time = frame * (timeColors.length - 1) / SWEEP_FRAMES;
    const interval = Math.min(timeColors.length - 2, Math.floor(time));
    const color = timeColors[interval].map((value, i) =>
        Math.round(value + (timeColors[interval + 1][i] - value) * (time - interval)));
    return `rgb(${color.join(',')})`;
}

function gridImage(frames: (number | null)[][], timing: boolean, onColours?: (RGB | null)[][]): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = DISPLAY_WIDTH;
    canvas.height = DISPLAY_HEIGHT + (timing ? 112 : 0);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = PANEL;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const stepX = DISPLAY_WIDTH / frames[0].length;
    const stepY = DISPLAY_HEIGHT / frames.length;
    for (const [row, cells] of frames.entries()) {
        for (const [col, time] of cells.entries()) {
            const rgb = onColours?.[row][col];
            ctx.fillStyle = time === null ? (timing ? '#233144' : OFF)
                : timing ? timeColor(time) : rgb ? `rgb(${rgb.join(',')})` : ON;
            ctx.fillRect(col * stepX + 1, row * stepY + 1, stepX - 2, stepY - 2);
        }
    }
    if (timing) {
        const x = 26;
        const y = DISPLAY_HEIGHT + 50;
        const width = canvas.width - 2 * x;
        ctx.fillStyle = '#e2edf7';
        ctx.font = '18px system-ui, sans-serif';
        ctx.fillText('Flip onset · seconds from first flip', x, y - 14);
        const legend = ctx.createLinearGradient(x, 0, x + width, 0);
        timeColors.forEach(([r, g, b], i) => legend.addColorStop(i / (timeColors.length - 1), `rgb(${r},${g},${b})`));
        ctx.fillStyle = legend;
        ctx.fillRect(x, y, width, 14);
        ctx.fillStyle = '#e2edf7';
        ctx.font = '16px system-ui, sans-serif';
        ['0.0', '0.5', '1.0', '1.5', '2.0'].forEach((label, i) => {
            ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
            ctx.fillText(label, x + i * width / 4, y + 39);
        });
    }
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render the grid image.')));
    });
}

function setupWaveComparison() {
    const container = document.querySelector<HTMLElement>('#wave-comparison')!;
    container.hidden = false;
    document.title = 'Flipdot wave comparison';
    container.innerHTML = `
      <h1>Flipdot wave comparison</h1>
      <p>Blank to wave · 50% alpha threshold · 2 s between first and last flip onsets · 3.2 s clips</p>
      <p>Source PNG <a href="${SOURCE_URL}" download>Test_Image_1.png</a></p>
      <p><label>Recording colors <select id="wave-palette">
        <option value="png">PNG colors</option>
        <option value="two-color">Two-color comparison</option>
      </select></label>
      <button type="button" id="record-all-waves">Record all</button><output role="status" aria-live="polite"></output></p>
      <div id="wave-cases"></div>`;
    const status = container.querySelector('output')!;
    const caseList = container.querySelector('#wave-cases')!;
    const palette = container.querySelector<HTMLSelectElement>('#wave-palette')!;
    const runner = new EvalRunner();

    for (const config of cases) {
        const { name, title, cols, rows, simplify } = config;
        const card = document.createElement('article');
        card.id = name;
        card.innerHTML = `<h2>${title}</h2>
          <button type="button">Record</button>
          <img alt="Blank to wave animation, ${title}" width="${DISPLAY_WIDTH}" height="${DISPLAY_HEIGHT}" hidden>
          <div class="wave-files"></div>`;
        caseList.append(card);
        const preview = card.querySelector('img')!;
        const files = card.querySelector('.wave-files')!;
        const filenamePrefix = () => palette.value === 'png' ? `${name}-rgb` : name;

        function addFile(label: string, filename: string, blob: Blob) {
            const link = document.createElement('a');
            link.textContent = label;
            link.download = filename;
            link.href = URL.createObjectURL(blob);
            files.append(link);
            return link.href;
        }

        runner.register({
            name,
            hardware: { type: 'flipdot', width: cols, height: rows, async: true },
            capture: {
                durationMs: CLIP_MS,
                fixedGifFrameMs: GIF_FRAME_MS,
                onFile: (_filename, blob) => {
                    const paletteLabel = palette.value === 'png' ? 'PNG-color' : 'Two-color';
                    preview.alt = `${paletteLabel} blank to wave animation, ${title}`;
                    preview.src = addFile(`${paletteLabel} clip (GIF)`, `${filenamePrefix()}.gif`, blob);
                    preview.hidden = false;
                },
            },
            async build(hw) {
                if (!(hw instanceof FlipdotSimAsyncHardware)) throw new Error('Expected async flipdot hardware.');
                status.textContent = `Recording ${title}…`;
                const response = await fetch(SOURCE_URL);
                if (!response.ok) throw new Error(`Could not load ${SOURCE} (${response.status}).`);
                const png = await decodePng(await response.blob());
                const cells = sampleRgbaGrid(png, cols, rows);
                const sampled = cells.map(row => row.map(cell => cell.coverage >= THRESHOLD));
                const grid = simplify ? simplifySilhouette(sampled) : sampled;
                const onColours = palette.value === 'png' ? grid.map((row, y) =>
                    row.map((on, x) => on ? cells[y][x].rgb : null)) : undefined;
                const blank = grid.map(row => row.map(() => false));
                const transition = new FittedWaveTransition(new GrowAlongContoursParallel(SEED));
                const groups = transition.generateGroupActions(
                    new PixelArtTarget(blank, false), new PixelArtTarget(grid, false), SWEEP_FRAMES + 1, hw,
                );
                const onsetFrames: (number | null)[][] = grid.map(row => row.map(() => null));
                for (const group of groups) {
                    for (const [action, ids] of group.actions) {
                        for (const id of ids) {
                            const [col, row] = hw.indexToCoord.get(id)!;
                            if (action !== Action.FLIP || onsetFrames[row][col] !== null) {
                                throw new Error(`Expected a single flip per active cell in ${name}.`);
                            }
                            onsetFrames[row][col] = group.tPlus;
                        }
                    }
                }
                if (grid.some((row, y) => row.some((on, x) => on !== (onsetFrames[y][x] !== null))) ||
                        groups[0]?.tPlus !== 0 || groups.at(-1)?.tPlus !== SWEEP_FRAMES) {
                    throw new Error(`Flip schedule does not match the ${name} mask and duration.`);
                }
                files.querySelectorAll('a').forEach(link => URL.revokeObjectURL(link.href));
                files.replaceChildren();
                preview.hidden = true;
                preview.removeAttribute('src');
                const prefix = filenamePrefix();
                addFile(onColours ? 'PNG color grid' : 'Binary grid', `${prefix}-grid.png`, await gridImage(onsetFrames, false, onColours));
                addFile('Onset map', `${prefix}-timing.png`, await gridImage(onsetFrames, true));
                const metadata = {
                    condition: name, source: SOURCE, sourceWidth: png.width, sourceHeight: png.height,
                    cols, rows, alphaThreshold: THRESHOLD, opening: simplify ? 3 : null,
                    order: 'GrowAlongContoursParallel', transition: 'FittedWaveTransition', seed: SEED,
                    simulationFps: SIMULATION_FPS, clipMs: CLIP_MS, gifFrameMs: GIF_FRAME_MS,
                    leadInFrames: LEAD_IN_FRAMES, sweepFrames: SWEEP_FRAMES, rotationFrames: hw.simulation.numFramesRotating,
                    displayWidth: DISPLAY_WIDTH, displayHeight: DISPLAY_HEIGHT, offColour: OFF,
                    ...(onColours ? { onColours } : { onColour: ON }),
                    start: blank, end: grid, onsetFrames,
                };
                addFile('Grid and timing data', `${prefix}.json`, new Blob([JSON.stringify(metadata)], { type: 'application/json' }));

                configureDisplay(hw, cols, rows, onColours);
                hw.framesPerMs = 1;
                // The simulation's row zero sits at the bottom; PNG row zero is at the top.
                return groups.map(group => new GroupAction(group.tPlus + LEAD_IN_FRAMES,
                    group.actions.map(([action, ids]) => [action, ids.map(id => {
                        const [col, row] = hw.indexToCoord.get(id)!;
                        return hw.coordToIndex([col, rows - 1 - row]);
                    })]),
                ));
            },
        });
        card.querySelector('button')!.addEventListener('click', () => void record(name));
    }

    const controls = [...Array.from(container.querySelectorAll('button')), palette];
    async function record(name?: string) {
        for (const control of controls) control.disabled = true;
        try {
            await runner.run(name);
            status.textContent = name ? 'Recording ready.' : 'All recordings ready.';
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
            console.error(error);
        } finally {
            for (const control of controls) control.disabled = false;
        }
    }
    container.querySelector('#record-all-waves')!.addEventListener('click', () => void record());
}

setupWaveComparison();
