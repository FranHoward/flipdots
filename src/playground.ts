import { Action, GroupAction, SplitflapHardware, SplitflapState, SplitflapUnit, scaleGroupActions, delayGroupActions } from './hardware';
import * as OrderModule from './order';
import { GridOrder, GrowFromCentre } from './order';
import { CustomTransition } from './transitioneditor';
import {
    CascadeImage, CascadeSpinEnd, diffIndices, EvenOddRhythmTransition, FlipConstantSpeed, FlipDirectional, FlipSyncEnd,
    generateMaskFromCoords, OneByOne, OneByOneFlipAll, OneByOneKeepFlipping, SnapTransition,
    StaggeredRateTransition, textToPixelCoords, Transition,
    VerticalDriftRateTransition, WaveTransition,
} from './transitions';
import { Colour, PixelArtTarget } from './language2';
import { ALPHABET_WITH_EXCLAMATION } from './constants';
import { bresenhamLine, frameDisplay, rgb2Hex } from './util';
import { Recorder } from './recorder';
import { decodePng, sampleRgbaGrid, type RGB } from './alpha-grid';

// ── Constants ────────────────────────────────────────────────────────────────
const DEFAULT_COLS = 32;
const DEFAULT_ROWS = 6;
const MAX_GRID_EDGE = 32;
const sharedGrid = readGridSize(playgroundParams());
let SW = sharedGrid?.cols ?? DEFAULT_COLS;
let SH = sharedGrid?.rows ?? DEFAULT_ROWS;
let gridSizeLocked = sharedGrid !== undefined;
let REEL = ALPHABET_WITH_EXCLAMATION.split('');
const CELL_W = 16;
const CELL_H = 24;
const PAINTER_CELL = 18;
const SHAPE_CELL = 10;
const SHAPE_ON_RGB: RGB = [200, 160, 64];
const SHAPE_ON_COLOR = rgb2Hex(...SHAPE_ON_RGB);
const CHAR_W = 16;
const CHAR_H = 22;

// ── PainterOrder ─────────────────────────────────────────────────────────────
class PainterOrder extends GridOrder {
    constructor(private grid: number[][]) { super(); }
    generateGrid(_w: number, _h: number): number[][] { return this.grid; }
}

// ── Order registry ────────────────────────────────────────────────────────────
interface OrderDef {
    name: string;
    description: string;
    needsText?: true;
    isPainter?: true;
    create: (text?: string) => GridOrder;
}

const ORDER_DESCRIPTIONS: Record<string, string> = {
    AllAtOnce:          'All units simultaneously',
    LeftToRight:        'Column by column, left to right',
    BottomUp:           'Row by row from bottom',
    MatrixDown:         'Raining columns, staggered',
    Diagonal:           'Diagonal sweep',
    LineDiagonal:       'Sharp diagonal line sweep',
    ShallowDiagonal:    'Shallow angle diagonal',
    MiddleOutDiagonal:  'Diagonals from centre outward',
    SpiralIn:           'Spiral inward from edges',
    SpiralOut:          'Spiral outward from centre',
    SpiralOrder:        'Clockwise spiral',
    GrowFromCentre:     'Radial expand from centre',
    GrowFromPoint:      'Radial expand from a point',
    OutFromCentre:      'Row-based expand from middle row',
    CentrePulse:        'Pulses from centre',
    BackAndForth:       'Snake: left-right alternating rows',
    StaggeredRow:       'Rows with staggered column offsets',
    RowByRowOverlap:    'Overlapping row waves',
    PingPong:           'Bounces between left and right',
    OrganicRipple:      'Irregular ripple effect',
    RandomOrder:        'Random per-unit timing',
    BottomLeftWildfire: 'Spreads from bottom-left corner',
    GrowAlongContour:   'Grows along the contour of the shape',
};

function buildOrderDefs(): OrderDef[] {
    const defs: OrderDef[] = [];
    const seen = new Set<string>();

    for (const [name, val] of Object.entries(OrderModule)) {
        if (typeof val !== 'function' || (val as unknown) === GridOrder) continue;
        try {
            const Cls = val as new () => GridOrder;
            const instance = new Cls();
            if (!(instance instanceof GridOrder)) continue;
            seen.add(name);
            defs.push({ name, description: ORDER_DESCRIPTIONS[name] ?? '', create: () => new Cls() });
        } catch {
            // constructor requires arguments — handled by manual entries below
        }
    }

    // Manual entries for orders needing constructor args or special UI
    const manuals: OrderDef[] = [
        { name: 'GrowFromCentre', description: ORDER_DESCRIPTIONS['GrowFromCentre'] ?? '',
            create: () => new GrowFromCentre((w, h) => [Math.floor(w / 2), Math.floor(h / 2)]) },
        { name: 'GrowFromPoint', description: ORDER_DESCRIPTIONS.GrowFromPoint,
            create: () => new OrderModule.GrowFromPoint(() => [0, 0], (x, y) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) },
        { name: 'GrowAlongContour', description: ORDER_DESCRIPTIONS.GrowAlongContour,
            create: () => new OrderModule.GrowAlongContour([0, 0]) },
        { name: 'GrowAlongContoursParallel', description: 'Follows each connected contour in parallel',
            create: () => new OrderModule.GrowAlongContoursParallel([0, 0]) },
        { name: 'InterpolationOrder', description: 'Sweeps between contours from left to right',
            create: () => new OrderModule.InterpolationOrder(new OrderModule.LeftToRight()) },
        { name: 'PropagateFromObject', description: 'Propagates inward from the left edge of a shape',
            create: () => new OrderModule.PropagateFromObject(new OrderModule.LeftToRight()) },
{ name: 'Custom (Painter)', description: 'Paint your own timing grid', isPainter: true,
            create: () => new PainterOrder(painterGrid) },
    ];

    for (const m of manuals) {
        const idx = defs.findIndex(d => d.name === m.name);
        if (idx !== -1) defs[idx] = m; else defs.push(m);
    }

    return defs;
}

const ORDER_DEFS = buildOrderDefs();
const TARGET_ORDERS = ORDER_DEFS.filter(def => !def.isPainter);

// ── Transition registry ───────────────────────────────────────────────────────
interface TransitionDef {
    name: string;
    description: string;
    needsOrder: boolean;
    needsFlipsPerSecond?: boolean;
    needsSyncStart?: boolean;
    needsDiffOrderOnly?: boolean;
    needsOnChar?: boolean;
    isCustom?: true;
    create: (order: GridOrder) => Transition;
}

const TRANSITION_DEFS: TransitionDef[] = [
    { name: 'OneByOneKeepFlipping', description: 'Units activate in order, all keep flipping', needsOrder: true,  create: o => new OneByOneKeepFlipping(o) },
    { name: 'OneByOneFlipAll',      description: 'Units activate in order, all previously active units flip each step', needsOrder: true, needsDiffOrderOnly: true, create: o => new OneByOneFlipAll(o) },
    { name: 'CascadeImage',         description: 'Active units flip 2× faster than background', needsOrder: true,  create: o => new CascadeImage(o) },
    { name: 'OneByOne',             description: 'Units flip once, one at a time',               needsOrder: true,  create: o => new OneByOne(o) },
    { name: 'WaveTransition',       description: 'Wave-like sweep of flips',                     needsOrder: true,  create: o => new WaveTransition(o) },
    { name: 'SnapTransition',       description: 'All differing units flip at time t',           needsOrder: false, create: _o => new SnapTransition() },
    { name: 'StaggeredRate',        description: 'Each order group fires at orderVal × delay',    needsOrder: true,  create: o => new StaggeredRateTransition(o) },
    { name: 'VerticalDriftRate',    description: 'Flip rate depends on vertical offset from prev group', needsOrder: true, create: o => new VerticalDriftRateTransition(o) },
    { name: 'EvenOddRhythm',        description: 'Even groups: 1,2,1,2… / Odd groups: 2,1,2,1…',       needsOrder: true,  create: o => new EvenOddRhythmTransition(o) },
    { name: 'FlipConstantSpeed',    description: 'Each unit flips at a fixed rate to reach its target',  needsOrder: false, needsFlipsPerSecond: true, needsOnChar: true, create: _o => new FlipConstantSpeed() },
    { name: 'FlipDirectional',      description: 'Units flip in order direction, sync or staggered',     needsOrder: true,  needsFlipsPerSecond: true, needsSyncStart: true, needsOnChar: true, create: o => new FlipDirectional(o) },
    { name: 'FlipSyncEnd',          description: 'Units speed-match so all finish at the same time',     needsOrder: false, needsFlipsPerSecond: true, needsSyncStart: true, needsOnChar: true, create: _o => new FlipSyncEnd() },
    { name: 'CascadeSpinEnd',       description: 'End-shape units spin at half rate against fast background, tiled to fill duration', needsOrder: true, create: o => new CascadeSpinEnd(o) },
    { name: 'CustomTransition',     description: 'Custom 4-group transition — configure in the editor below', needsOrder: false, isCustom: true, create: _o => null as unknown as Transition },
];

const TARGET_TRANSITIONS = TRANSITION_DEFS.filter(def => !def.isCustom && !def.needsOnChar);

// ── Sequence nodes ────────────────────────────────────────────────────────────
type DotColors = ReadonlyArray<RGB | null>;

interface ShapeTarget {
    name: string;
    order: string;
    transition: string;
    cells: Set<number>;
}

interface CTGroupState { linkTo: string; intervalType: string; count: number; points: number[] }
interface CTSerializedState {
    diff: CTGroupState; stable: CTGroupState; background: CTGroupState;
    startOrder: string; endOrder: string;
}

interface PlaygroundNode {
    startGrid:       boolean[][];
    endGrid:         boolean[][];
    startColors?:    DotColors;
    endColors?:      DotColors;
    shapeTargets?:   ShapeTarget[];
    startCharGrid?:  string[][];
    endCharGrid?:    string[][];
    transitionIdx:   number;
    orderIdx:        number;
    duration:        number;
    scale:           number;
    fps:             number;
    syncStart:       boolean;
    diffOrderOnly:   boolean;
    reel:            string;
    text:            string;
    ctState?:        CTSerializedState;
}

function makeNode(overrides: Partial<PlaygroundNode> = {}): PlaygroundNode {
    return {
        startGrid:     Array.from({ length: SH }, () => new Array(SW).fill(false)),
        endGrid:       Array.from({ length: SH }, () => new Array(SW).fill(true)),
        transitionIdx: 0,
        orderIdx:      0,
        duration:      200,
        scale:         1,
        fps:           3,
        syncStart:     true,
        diffOrderOnly: false,
        reel:          ' abcdefghijklmnopqrstuvwxyz!?*',
        text:          '',
        ...overrides,
    };
}

let nodes: PlaygroundNode[] = [makeNode()];
let selectedNodeIdx = 0;
let dragSrcIdx: number | null = null;

// ── Mutable state ─────────────────────────────────────────────────────────────
let painterGrid: number[][] = Array.from({ length: SH }, () => new Array(SW).fill(0));
let painterMaxValue = 5;
let dragPaintValue = 1;
let isPainting = false;

let startGrid: boolean[][] = Array.from({ length: SH }, () => new Array(SW).fill(false));
let endGrid:   boolean[][] = Array.from({ length: SH }, () => new Array(SW).fill(true));
let startColors: DotColors | undefined;
let endColors: DotColors | undefined;
let shapeTargets: ShapeTarget[] = [];
let activeShapeTarget = 0;
let shapeDragValue = false;
let shapeDragTarget: 'start' | 'end' | null = null;

let startCharGrid: string[][] = Array.from({ length: SH }, () => new Array(SW).fill(' '));
let endCharGrid:   string[][] = Array.from({ length: SH }, () => new Array(SW).fill(' '));
let charFocusedCell: [number, number] | null = null;
let charFocusedTarget: 'start' | 'end' | null = null;
let useCharSource = false;

let selectedOrderIdx = 0;
let selectedTransitionIdx = 0;

let is3dMode = false;
let hw3d: SplitflapHardware | null = null;
let simContainer: HTMLElement;

type ShapeCells = (string | null)[];
type PreviewFrame = string[] | { cells: ShapeCells };
let simulatedFrames: PreviewFrame[] = [];
let currentTick = 0;
let animTimer: ReturnType<typeof setInterval> | null = null;
let isLooping = true;
let speedMs = 100;

let lastNodeActions: GroupAction[] = [];
let lastSeqActions:  GroupAction[] = [];
let ctBuildActions:   ((t: number) => GroupAction[])           | null = null;
let ctGetState:       (() => CTSerializedState)               | null = null;
let ctRestoreState:   ((data: CTSerializedState) => void)     | null = null;
let seqNodeBoundaries: number[] = [];
let seqNodeEndStates: Array<{ charGrid: string[][], boolGrid: boolean[][] }> = [];
let timelineMode: 'node' | 'seq' = 'node';

let hw: SplitflapHardware;

// ── DOM refs (assigned in init) ───────────────────────────────────────────────
let previewCanvas: HTMLCanvasElement;
let previewCtx: CanvasRenderingContext2D;
let previewFrameControls: HTMLElement;
let painterCanvas: HTMLCanvasElement;
let painterCtx: CanvasRenderingContext2D;
let tickCounter: HTMLElement;
let transitionSelect: HTMLSelectElement;
let orderSelect: HTMLSelectElement;
let orderField: HTMLElement;
let textField: HTMLElement;
let textInput: HTMLInputElement;
let painterSection: HTMLElement;
let durationInput: HTMLInputElement;
let scaleInput: HTMLInputElement;
let playBtn: HTMLButtonElement;
let loopBtn: HTMLButtonElement;
let speedLabel: HTMLElement;
let reelInput: HTMLInputElement;
let fpsInput!: HTMLInputElement;
let fpsField!: HTMLElement;
let syncStartInput!: HTMLInputElement;
let diffOrderOnlyInput!: HTMLInputElement;
let diffOrderOnlyField!: HTMLElement;
let syncStartField!: HTMLElement;
let startShapeCanvas!: HTMLCanvasElement;
let startShapeCtx!: CanvasRenderingContext2D;
let endShapeCanvas!: HTMLCanvasElement;
let endShapeCtx!: CanvasRenderingContext2D;
let maskVizCanvas!: HTMLCanvasElement;
let startCharCanvas!: HTMLCanvasElement;
let startCharCtx!: CanvasRenderingContext2D;
let endCharCanvas!: HTMLCanvasElement;
let endCharCtx!: CanvasRenderingContext2D;
let sourceSelect!: HTMLSelectElement;
let ctEditorEl: HTMLElement | null = null;
let timelineCanvas!: HTMLCanvasElement;

function applyTransitionDef(def: TransitionDef) {
    orderField.style.display         = def.needsOrder && !def.isCustom ? '' : 'none';
    fpsField.style.display           = def.needsFlipsPerSecond         ? '' : 'none';
    syncStartField.style.display     = def.needsSyncStart              ? '' : 'none';
    diffOrderOnlyField.style.display = def.needsDiffOrderOnly          ? '' : 'none';
    if (ctEditorEl) ctEditorEl.style.display = def.isCustom ? 'block' : 'none';
    if (def.isCustom) {
        const allSpaces = (g: string[][]) => g.every(row => row.every(c => c === ' '));
        if (allSpaces(startCharGrid)) syncCharFromShape('start');
        if (allSpaces(endCharGrid))   syncCharFromShape('end');
        sourceSelect.value    = 'characters';
        sourceSelect.disabled = true;
        useCharSource = true;
    } else {
        sourceSelect.disabled = false;
        useCharSource = sourceSelect.value === 'characters';
    }
}

// ── Shape helpers ─────────────────────────────────────────────────────────────

function toShiftedPixelArt(grid: (string | boolean)[][], reel: string[], offset = 2): PixelArtTarget {
    const defaultOn = reel.find(c => c !== ' ') ?? reel[0];
    const shifted = grid.map(row =>
        row.map(cell => {
            const ch = cell === true ? defaultOn : cell === false ? ' ' : cell as string;
            const idx = reel.indexOf(ch);
            return idx === -1 ? ch : reel[(idx + offset) % reel.length];
        })
    );
    return new PixelArtTarget(shifted, ' ');
}

function gridToPixelArt(grid: boolean[][]): PixelArtTarget {
    return new PixelArtTarget(grid.map(row => row.map(v => v as unknown as Colour)), false as unknown as Colour);
}

function getShapeCells(grid: boolean[][], colors?: DotColors): ShapeCells {
    return grid.flat().map((on, id) => {
        if (!on) return null;
        const rgb = colors?.[id];
        return rgb ? rgb2Hex(...rgb) : SHAPE_ON_COLOR;
    });
}

function shapeCellsToPixelArt(cells: ShapeCells): PixelArtTarget {
    const grid = Array.from({ length: SH }, (_, row) =>
        cells.slice(row * SW, (row + 1) * SW).map(color => color ?? '')
    );
    return new PixelArtTarget(grid, '');
}

function renderShapeCanvas(ctx: CanvasRenderingContext2D, cells: ShapeCells, cellSize = SHAPE_CELL) {
    const cols = ctx.canvas.width / cellSize;
    const rows = ctx.canvas.height / cellSize;
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            const x = col * cellSize;
            const y = row * cellSize;
            ctx.fillStyle = cells[row * cols + col] ?? '#1a1a1a';
            ctx.fillRect(x, y, cellSize - 1, cellSize - 1);
        }
    }
}

function renderShapeEditor(which: 'start' | 'end') {
    if (which === 'start') renderShapeCanvas(startShapeCtx, getShapeCells(startGrid, startColors));
    else renderShapeCanvas(endShapeCtx, getShapeCells(endGrid, endColors));
    renderTargetCanvas();
}

const SHAPE_ON_CHAR = 'd';

function syncCharFromShape(which: 'start' | 'end') {
    const shapeGrid = which === 'start' ? startGrid : endGrid;
    const charGrid  = which === 'start' ? startCharGrid : endCharGrid;
    const charCtx   = which === 'start' ? startCharCtx : endCharCtx;
    for (let r = 0; r < SH; r++)
        for (let c = 0; c < SW; c++)
            charGrid[r][c] = shapeGrid[r][c] ? SHAPE_ON_CHAR : ' ';
    renderCharCanvas(charCtx, charGrid, null);
}

function replaceShapeGrid(which: 'start' | 'end', grid: boolean[][], colors?: DotColors) {
    if (which === 'start') {
        startGrid = grid;
        startColors = colors;
    } else {
        endGrid = grid;
        endColors = colors;
    }
    renderShapeEditor(which);
    syncCharFromShape(which);
}

function shapeCanvasCellAt(e: MouseEvent, canvas: HTMLCanvasElement): [number, number] | null {
    const rect = canvas.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / SHAPE_CELL);
    const row = Math.floor((e.clientY - rect.top) / SHAPE_CELL);
    if (col < 0 || col >= SW || row < 0 || row >= SH) return null;
    return [col, row];
}

function textToGrid(text: string): boolean[][] {
    const grid = Array.from({ length: SH }, () => new Array(SW).fill(false));
    const vOffset = Math.floor((SH - 5) / 2);
    for (const [col, row] of textToPixelCoords(text, { verticalOffset: vOffset })) {
        if (col >= 0 && col < SW && row >= 0 && row < SH) grid[row][col] = true;
    }
    return grid;
}

function buildShapeCanvases() {
    renderShapeEditor('start');
    renderShapeEditor('end');
    syncCharFromShape('start');
    syncCharFromShape('end');

    function attachListeners(canvas: HTMLCanvasElement, which: 'start' | 'end') {
        const grid = () => which === 'start' ? startGrid : endGrid;

        canvas.addEventListener('mousedown', e => {
            e.preventDefault();
            const cell = shapeCanvasCellAt(e, canvas);
            if (!cell) return;
            const [col, row] = cell;
            shapeDragValue = !grid()[row][col];
            shapeDragTarget = which;
            grid()[row][col] = shapeDragValue;
            renderShapeEditor(which);
            syncCharFromShape(which);
        });
        canvas.addEventListener('mousemove', e => {
            if (shapeDragTarget !== which) return;
            const cell = shapeCanvasCellAt(e, canvas);
            if (!cell) return;
            const [col, row] = cell;
            grid()[row][col] = shapeDragValue;
            renderShapeEditor(which);
            syncCharFromShape(which);
        });
        canvas.addEventListener('mouseup', () => { shapeDragTarget = null; });
        canvas.addEventListener('mouseleave', () => { shapeDragTarget = null; });
        canvas.addEventListener('contextmenu', e => e.preventDefault());
    }

    attachListeners(startShapeCanvas, 'start');
    attachListeners(endShapeCanvas, 'end');

    document.getElementById('start-clear-btn')!.addEventListener('click', () => {
        replaceShapeGrid('start', Array.from({ length: SH }, () => new Array(SW).fill(false)));
    });
    document.getElementById('start-fill-btn')!.addEventListener('click', () => {
        replaceShapeGrid('start', Array.from({ length: SH }, () => new Array(SW).fill(true)));
    });
    document.getElementById('end-clear-btn')!.addEventListener('click', () => {
        replaceShapeGrid('end', Array.from({ length: SH }, () => new Array(SW).fill(false)));
    });
    document.getElementById('end-fill-btn')!.addEventListener('click', () => {
        replaceShapeGrid('end', Array.from({ length: SH }, () => new Array(SW).fill(true)));
    });

    document.getElementById('start-text-input')!.addEventListener('input', e => {
        replaceShapeGrid('start', textToGrid((e.target as HTMLInputElement).value));
    });
    document.getElementById('end-text-input')!.addEventListener('input', e => {
        replaceShapeGrid('end', textToGrid((e.target as HTMLInputElement).value));
    });
}

function renderTargetCanvas() {
    const count = shapeTargets[activeShapeTarget]?.cells.size ?? 0;
    document.getElementById('target-count')!.textContent = `${count} ${count === 1 ? 'cell' : 'cells'}`;
    if (!(document.getElementById('target-section') as HTMLDetailsElement).open) return;
    const canvas = document.getElementById('target-canvas') as HTMLCanvasElement;
    const frame = document.getElementById('target-frame') as HTMLSelectElement;
    const isStart = frame.value === 'start';
    if (canvas.width !== SW * SHAPE_CELL) canvas.width = SW * SHAPE_CELL;
    if (canvas.height !== SH * SHAPE_CELL) canvas.height = SH * SHAPE_CELL;
    const ctx = canvas.getContext('2d')!;
    renderShapeCanvas(ctx, getShapeCells(isStart ? startGrid : endGrid, isStart ? startColors : endColors));
    shapeTargets.forEach((target, index) => {
        ctx.strokeStyle = index === activeShapeTarget ? '#60ddff' : 'rgba(255,255,255,0.5)';
        for (const id of target.cells) {
            const x = (id % SW) * SHAPE_CELL;
            const y = Math.floor(id / SW) * SHAPE_CELL;
            ctx.strokeRect(x + 0.5, y + 0.5, SHAPE_CELL - 2, SHAPE_CELL - 2);
        }
    });
}

function renderTargetEditor() {
    const select = document.getElementById('target-select') as HTMLSelectElement;
    const target = shapeTargets[activeShapeTarget];
    select.replaceChildren(...shapeTargets.map(({ name }, i) => new Option(name, String(i))));
    select.value = String(activeShapeTarget);
    select.hidden = !target;
    document.getElementById('target-controls')!.hidden = !target;
    if (target) {
        (document.getElementById('target-name') as HTMLInputElement).value = target.name;
        const order = document.getElementById('target-order') as HTMLSelectElement;
        order.value = target.order;
        order.disabled = !TARGET_TRANSITIONS.find(def => def.name === target.transition)?.needsOrder;
        (document.getElementById('target-transition') as HTMLSelectElement).value = target.transition;
    }
    renderTargetCanvas();
}

function buildTargetEditor() {
    const section = document.getElementById('target-section') as HTMLDetailsElement;
    const select = document.getElementById('target-select') as HTMLSelectElement;
    const name = document.getElementById('target-name') as HTMLInputElement;
    const order = document.getElementById('target-order') as HTMLSelectElement;
    const transition = document.getElementById('target-transition') as HTMLSelectElement;
    const frame = document.getElementById('target-frame') as HTMLSelectElement;
    const tool = document.getElementById('target-tool') as HTMLSelectElement;
    const tolerance = document.getElementById('target-tolerance') as HTMLInputElement;
    const canvas = document.getElementById('target-canvas') as HTMLCanvasElement;
    order.replaceChildren(...TARGET_ORDERS.map(def => new Option(def.name)));
    transition.replaceChildren(...TARGET_TRANSITIONS.map(def => new Option(def.name)));

    document.getElementById('target-add')!.addEventListener('click', () => {
        let number = 1;
        while (shapeTargets.some(target => target.name === `Target ${number}`)) number++;
        const current = TRANSITION_DEFS[selectedTransitionIdx];
        const currentOrder = ORDER_DEFS[selectedOrderIdx];
        shapeTargets.push({
            name: `Target ${number}`,
            order: TARGET_ORDERS.includes(currentOrder) ? currentOrder.name : 'AllAtOnce',
            transition: TARGET_TRANSITIONS.includes(current) ? current.name : 'WaveTransition',
            cells: new Set(),
        });
        activeShapeTarget = shapeTargets.length - 1;
        renderTargetEditor();
    });
    document.getElementById('target-remove')!.addEventListener('click', () => {
        shapeTargets.splice(activeShapeTarget, 1);
        activeShapeTarget = Math.max(0, Math.min(activeShapeTarget, shapeTargets.length - 1));
        renderTargetEditor();
    });
    document.getElementById('target-clear')!.addEventListener('click', () => {
        shapeTargets[activeShapeTarget]?.cells.clear();
        renderTargetCanvas();
    });
    select.addEventListener('change', () => {
        activeShapeTarget = Number(select.value);
        renderTargetEditor();
    });
    name.addEventListener('change', () => {
        const target = shapeTargets[activeShapeTarget];
        if (!target) return;
        target.name = name.value.trim() || target.name;
        renderTargetEditor();
    });
    order.addEventListener('change', () => { shapeTargets[activeShapeTarget].order = order.value; });
    transition.addEventListener('change', () => {
        shapeTargets[activeShapeTarget].transition = transition.value;
        renderTargetEditor();
    });
    frame.addEventListener('change', renderTargetCanvas);
    section.addEventListener('toggle', renderTargetCanvas);
    tool.addEventListener('change', () => {
        document.getElementById('target-color-controls')!.hidden = tool.value !== 'color';
    });
    tolerance.addEventListener('input', () => {
        document.getElementById('target-tolerance-value')!.textContent = tolerance.value;
    });

    function paint(ids: number[], assign: boolean) {
        const target = shapeTargets[activeShapeTarget];
        if (!target) return;
        for (const id of ids) {
            if (assign) {
                for (const other of shapeTargets) other.cells.delete(id);
                target.cells.add(id);
            } else {
                target.cells.delete(id);
            }
        }
        renderTargetCanvas();
    }

    let drag: { pointer: number; assign: boolean; cell: [number, number] } | undefined;
    canvas.addEventListener('pointerdown', event => {
        const cell = shapeCanvasCellAt(event, canvas);
        const target = shapeTargets[activeShapeTarget];
        if (event.button !== 0 || !cell || !target) return;
        const id = cell[1] * SW + cell[0];
        if (tool.value === 'color') {
            const isStart = frame.value === 'start';
            const visible = (isStart ? startGrid : endGrid).flat();
            if (!visible[id]) return;
            const colors = isStart ? startColors : endColors;
            const [r, g, b] = colors?.[id] ?? SHAPE_ON_RGB;
            const distance = tolerance.valueAsNumber;
            const matches = visible.flatMap((on, index) => {
                if (!on) return [];
                const [red, green, blue] = colors?.[index] ?? SHAPE_ON_RGB;
                return Math.hypot(red - r, green - g, blue - b) <= distance ? [index] : [];
            });
            paint(matches, true);
            return;
        }
        drag = { pointer: event.pointerId, assign: !target.cells.has(id), cell };
        canvas.setPointerCapture(event.pointerId);
        paint([id], drag.assign);
    });
    canvas.addEventListener('pointermove', event => {
        if (!drag || drag.pointer !== event.pointerId) return;
        const cell = shapeCanvasCellAt(event, canvas);
        if (!cell) return;
        const ids = bresenhamLine(...drag.cell, ...cell).map(({ x, y }) => y * SW + x);
        paint(ids, drag.assign);
        drag.cell = cell;
    });
    canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
    renderTargetEditor();
}

function buildPngImport() {
    const importButton = document.getElementById('png-import-btn') as HTMLButtonElement;
    const fileInput = document.getElementById('png-import-file') as HTMLInputElement;
    const panel = document.getElementById('png-import-panel')!;
    const status = document.getElementById('png-import-status')!;
    const thresholdInput = document.getElementById('png-import-threshold') as HTMLInputElement;
    const thresholdValue = document.getElementById('png-import-threshold-value')!;
    const canvas = document.getElementById('png-import-preview') as HTMLCanvasElement;
    const ctx = canvas.getContext('2d')!;

    let draft: { cols: number; rows: number; coverage: number[][]; colors: DotColors } | null = null;
    let loadVersion = 0;

    function resetImport() {
        loadVersion++;
        draft = null;
        panel.hidden = true;
        status.textContent = '';
    }

    function thresholdGrid(alphaCoverage: number[][]): boolean[][] {
        const threshold = thresholdInput.valueAsNumber / 100;
        return alphaCoverage.map(row => row.map(alpha => alpha >= threshold));
    }

    function updatePreview() {
        if (!draft) return;
        const percent = `${thresholdInput.value}%`;
        thresholdValue.textContent = percent;
        thresholdInput.setAttribute('aria-valuetext', percent);
        renderShapeCanvas(ctx, getShapeCells(thresholdGrid(draft.coverage), draft.colors));
    }

    function applyTo(which: 'start' | 'end') {
        if (!draft) return;
        resizeWorkspace(draft.cols, draft.rows);
        gridSizeLocked = true;
        replaceShapeGrid(which, thresholdGrid(draft.coverage), draft.colors);
        nodes[selectedNodeIdx] = captureNode();
        renderSequencePanel();
        updateURL();
        resetImport();
        status.textContent = which === 'start' ? 'Applied to Start.' : 'Applied to End.';
        importButton.focus();
    }

    importButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        fileInput.value = '';
        resetImport();
        const version = loadVersion;
        status.textContent = 'Reading PNG…';
        try {
            const image = await decodePng(file);
            if (version !== loadVersion) return;
            const scale = Math.min(1, MAX_GRID_EDGE / Math.max(image.width, image.height));
            const cols = gridSizeLocked ? SW : Math.max(1, Math.round(image.width * scale));
            const rows = gridSizeLocked ? SH : Math.max(1, Math.round(image.height * scale));
            const cells = sampleRgbaGrid(image, cols, rows);
            draft = {
                cols,
                rows,
                coverage: cells.map(row => row.map(cell => cell.coverage)),
                colors: cells.flat().map(cell => cell.rgb),
            };
            canvas.width = cols * SHAPE_CELL;
            canvas.height = rows * SHAPE_CELL;
            thresholdInput.value = thresholdInput.defaultValue;
            updatePreview();
            panel.hidden = false;
            status.textContent = `Previewing ${file.name} · ${cols} × ${rows}`;
        } catch {
            if (version === loadVersion) status.textContent = 'Could not read this PNG.';
        }
    });
    thresholdInput.addEventListener('input', updatePreview);
    document.getElementById('png-import-start')!.addEventListener('click', () => applyTo('start'));
    document.getElementById('png-import-end')!.addEventListener('click', () => applyTo('end'));
    document.getElementById('png-import-cancel')!.addEventListener('click', () => {
        resetImport();
        importButton.focus();
    });

    return resetImport;
}

// ── Character grid ────────────────────────────────────────────────────────────
function renderCharCanvas(ctx: CanvasRenderingContext2D, grid: string[][], focused: [number, number] | null) {
    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(0, 0, SW * CHAR_W, SH * CHAR_H);
    for (let row = 0; row < SH; row++) {
        for (let col = 0; col < SW; col++) {
            const x = col * CHAR_W;
            const y = row * CHAR_H;
            const ch = grid[row][col];
            const isFocused = focused !== null && focused[0] === col && focused[1] === row;
            ctx.fillStyle = isFocused ? '#1a2a4a' : (ch !== ' ' ? '#1a2a1a' : '#181818');
            ctx.fillRect(x + 1, y + 1, CHAR_W - 2, CHAR_H - 2);
            if (ch !== ' ') {
                ctx.fillStyle = '#88cc44';
                ctx.font = `bold ${Math.round(CHAR_H * 0.6)}px monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(ch, x + CHAR_W / 2, y + CHAR_H / 2);
            }
            if (isFocused) {
                ctx.strokeStyle = '#4488ff';
                ctx.lineWidth = 1;
                ctx.strokeRect(x + 0.5, y + 0.5, CHAR_W - 2, CHAR_H - 2);
            }
        }
    }
}

function computeFlipCounts(startCG: string[][], endCG: string[][]): number[] {
    const counts: number[] = [];
    for (let row = 0; row < SH; row++) {
        for (let col = 0; col < SW; col++) {
            const si = REEL.indexOf(startCG[row][col]);
            const ei = REEL.indexOf(endCG[row][col]);
            const s = si >= 0 ? si : 0;
            const e = ei >= 0 ? ei : 0;
            counts.push((e - s + REEL.length) % REEL.length);
        }
    }
    return counts;
}

function expandForFlipCounts(groupActions: GroupAction[], flipCounts: number[]): GroupAction[] {
    const firstTick = new Map<number, number>();
    for (const ga of groupActions) {
        for (const [action, ids] of ga.actions) {
            if (action === Action.FLIP || action === Action.INCREMENT) {
                for (const id of ids) {
                    if (!firstTick.has(id)) firstTick.set(id, Math.round(ga.tPlus));
                }
            }
        }
    }
    const extra: GroupAction[] = [];
    for (let id = 0; id < flipCounts.length; id++) {
        const n = flipCounts[id];
        if (n <= 1) continue;
        const t = firstTick.get(id) ?? 0;
        for (let i = 1; i < n; i++) {
            extra.push(new GroupAction(t + i, [[Action.FLIP, [id]]]));
        }
    }
    return [...groupActions, ...extra];
}

function buildCharCanvases() {
    startCharCanvas.tabIndex = 0;
    endCharCanvas.tabIndex = 0;

    renderCharCanvas(startCharCtx, startCharGrid, null);
    renderCharCanvas(endCharCtx, endCharGrid, null);

    function attachListeners(canvas: HTMLCanvasElement, which: 'start' | 'end') {
        const grid = () => which === 'start' ? startCharGrid : endCharGrid;
        const otherGrid = () => which === 'start' ? endCharGrid : startCharGrid;
        const ctx = () => which === 'start' ? startCharCtx : endCharCtx;
        const otherCtx = () => which === 'start' ? endCharCtx : startCharCtx;

        canvas.addEventListener('mousedown', e => {
            e.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const col = Math.floor((e.clientX - rect.left) / CHAR_W);
            const row = Math.floor((e.clientY - rect.top) / CHAR_H);
            if (col < 0 || col >= SW || row < 0 || row >= SH) return;
            if (charFocusedTarget !== which) {
                renderCharCanvas(otherCtx(), otherGrid(), null);
            }
            charFocusedCell = [col, row];
            charFocusedTarget = which;
            renderCharCanvas(ctx(), grid(), charFocusedCell);
            canvas.focus();
        });

        canvas.addEventListener('keydown', e => {
            if (charFocusedCell === null || charFocusedTarget !== which) return;
            const [col, row] = charFocusedCell;
            const g = grid();

            if (e.key === 'Tab') return;
            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'].includes(e.key) || e.key.length === 1) {
                e.preventDefault();
            }

            if (e.key === 'Escape') {
                charFocusedCell = null;
                charFocusedTarget = null;
                renderCharCanvas(ctx(), g, null);
                canvas.blur();
                return;
            }
            if (e.key === 'Backspace' || e.key === 'Delete') {
                g[row][col] = ' ';
                const prevCol = col > 0 ? col - 1 : SW - 1;
                const prevRow = col > 0 ? row : Math.max(0, row - 1);
                charFocusedCell = [prevCol, prevRow];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
            if (e.key === 'ArrowRight') {
                charFocusedCell = [(col + 1) % SW, col + 1 < SW ? row : (row + 1) % SH];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
            if (e.key === 'ArrowLeft') {
                charFocusedCell = [col > 0 ? col - 1 : SW - 1, col > 0 ? row : Math.max(0, row - 1)];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
            if (e.key === 'ArrowDown') {
                charFocusedCell = [col, (row + 1) % SH];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
            if (e.key === 'ArrowUp') {
                charFocusedCell = [col, (row + SH - 1) % SH];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
            if (e.key.length === 1) {
                g[row][col] = e.key;
                const nextCol = (col + 1) % SW;
                const nextRow = col + 1 < SW ? row : (row + 1) % SH;
                charFocusedCell = [nextCol, nextRow];
                renderCharCanvas(ctx(), g, charFocusedCell);
                return;
            }
        });

        canvas.addEventListener('blur', () => {
            if (charFocusedTarget === which) {
                charFocusedCell = null;
                charFocusedTarget = null;
                renderCharCanvas(ctx(), grid(), null);
            }
        });
    }

    attachListeners(startCharCanvas, 'start');
    attachListeners(endCharCanvas, 'end');

    document.getElementById('char-start-clear-btn')!.addEventListener('click', () => {
        startCharGrid = Array.from({ length: SH }, () => new Array(SW).fill(' '));
        renderCharCanvas(startCharCtx, startCharGrid, null);
    });
    document.getElementById('char-end-clear-btn')!.addEventListener('click', () => {
        endCharGrid = Array.from({ length: SH }, () => new Array(SW).fill(' '));
        renderCharCanvas(endCharCtx, endCharGrid, null);
    });
}

// ── Colour helpers ────────────────────────────────────────────────────────────
function timeToColor(value: number, maxValue: number): string {
    if (value === 0) return '#222';
    const ratio = Math.min(value / Math.max(maxValue, 1), 1);
    // blue → cyan → green → yellow → red
    const hue = Math.round(240 - ratio * 240);
    return `hsl(${hue}, 85%, 45%)`;
}

// ── Simulation ────────────────────────────────────────────────────────────────
function buildShapePreviewActions(groupActions: GroupAction[], start: ShapeCells, end: ShapeCells): GroupAction[] {
    const flipped = start.map(() => false);
    const schedule: GroupAction[] = [];
    let firstTick = 1;
    let lastTick = 0;

    for (const group of groupActions) {
        const flips: GroupAction['actions'] = [];
        for (const [action, ids] of group.actions) {
            if (action !== Action.FLIP || ids.length === 0) continue;
            // A flip command targets each cell once.
            const targets = [...new Set(ids)];
            for (const id of targets) flipped[id] = !flipped[id];
            flips.push([Action.FLIP, targets]);
        }
        if (flips.length === 0) continue;
        const tick = Math.round(group.tPlus);
        firstTick = Math.min(firstTick, tick);
        lastTick = Math.max(lastTick, tick);
        schedule.push(new GroupAction(tick, flips));
    }

    // Effects can stop mid-cycle. Flip any remaining differences after the effect.
    const remaining = end.flatMap((color, id) => {
        const needsFlip = color !== start[id];
        return flipped[id] === needsFlip ? [] : [id];
    });
    if (remaining.length > 0) schedule.push(new GroupAction(lastTick + 1, [[Action.FLIP, remaining]]));

    // Keep frame zero for Start, including when the first action is at tick zero.
    return firstTick < 1 ? delayGroupActions(schedule, 1 - firstTick) : schedule;
}

function actionsInTarget(actions: GroupAction[], cells: ReadonlySet<number>): GroupAction[] {
    return actions.flatMap(group => {
        const within: GroupAction['actions'] = [];
        for (const [action, ids] of group.actions) {
            const selected = ids.filter(id => cells.has(id));
            if (selected.length > 0) within.push([action, selected]);
        }
        return within.length > 0 ? [new GroupAction(group.tPlus, within)] : [];
    });
}

function buildTargetPreviewActions(
    base: GroupAction[], start: ShapeCells, end: ShapeCells, duration: number, scale: number, text: string,
): GroupAction[] {
    const schedule: GroupAction[] = [];
    const unassigned = new Set(start.keys());
    const masked = (shape: ShapeCells, cells: ReadonlySet<number>) => shape.map((color, id) => cells.has(id) ? color : null);

    for (const target of shapeTargets) {
        if (target.cells.size === 0) continue;
        const order = TARGET_ORDERS.find(def => def.name === target.order)!.create(text);
        const transition = TARGET_TRANSITIONS.find(def => def.name === target.transition)!;
        const effect = transition.create(order);
        if (effect instanceof OneByOneFlipAll) effect.diffOrderOnly = diffOrderOnlyInput.checked;
        const from = masked(start, target.cells);
        const to = masked(end, target.cells);
        const actions = effect.generateGroupActions(shapeCellsToPixelArt(from), shapeCellsToPixelArt(to), duration, hw);
        // Effects with background motion can emit flips for the entire board.
        const within = actionsInTarget(actions, target.cells);
        schedule.push(...buildShapePreviewActions(scaleGroupActions(within, scale), from, to));
        for (const id of target.cells) unassigned.delete(id);
    }

    schedule.push(...buildShapePreviewActions(actionsInTarget(base, unassigned), masked(start, unassigned), masked(end, unassigned)));
    return schedule.sort((a, b) => a.tPlus - b.tPlus);
}

function simulate<Cell>(groupActions: GroupAction[], states: readonly Cell[], initialState?: number[]): Cell[][] {
    const numUnits = SW * SH;
    const state = initialState ? [...initialState] : new Array(numUnits).fill(0);
    const maxTick = groupActions.length > 0
        ? Math.ceil(Math.max(...groupActions.map(ga => ga.tPlus)))
        : 0;

    const byTick = new Map<number, GroupAction[]>();
    for (const ga of groupActions) {
        const t = Math.round(ga.tPlus);
        if (!byTick.has(t)) byTick.set(t, []);
        byTick.get(t)!.push(ga);
    }

    const frames = [state.map(i => states[i])];

    for (let t = 1; t <= maxTick; t++) {
        const gas = byTick.get(t) ?? [];
        for (const ga of gas) {
            for (const [action, ids] of ga.actions) {
                if (action === Action.FLIP || action === Action.INCREMENT) {
                    for (const id of ids) {
                        state[id] = (state[id] + 1) % states.length;
                    }
                }
            }
        }
        frames.push(state.map(i => states[i]));
    }

    return frames;
}

// ── Preview rendering ─────────────────────────────────────────────────────────
function renderPreviewFrame(frame: PreviewFrame, prevFrame: PreviewFrame | null) {
    const ctx = previewCtx;
    const shape = !Array.isArray(frame);
    const height = SH * (shape ? CELL_W : CELL_H);
    if (previewCanvas.height !== height) previewCanvas.height = height;
    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(0, 0, previewCanvas.width, height);

    if (shape) {
        renderShapeCanvas(ctx, frame.cells, CELL_W);
        return;
    }

    const previous = Array.isArray(prevFrame) ? prevFrame : null;
    for (let row = 0; row < SH; row++) {
        for (let col = 0; col < SW; col++) {
            const idx = row * SW + col;
            const ch = frame[idx] ?? ' ';
            const changed = previous !== null && previous[idx] !== ch;

            const x = col * CELL_W;
            const y = row * CELL_H;

            ctx.fillStyle = changed ? '#2a1e00' : '#181818';
            ctx.fillRect(x + 1, y + 1, CELL_W - 2, CELL_H - 2);

            ctx.fillStyle = changed ? '#ffcc44' : '#bbbbbb';
            ctx.font = `bold ${Math.round(CELL_H * 0.55)}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(ch, x + CELL_W / 2, y + CELL_H / 2);
        }
    }
}

// ── Timeline viewer ───────────────────────────────────────────────────────────
const TL_CELL = 3;
const TL_LABEL = 46;
const TL_NODE_COLORS = ['#c8a040', '#40a8c8', '#a040c8', '#40c880', '#c84040', '#c8c840'];

function renderTimeline(actions: GroupAction[], nodeBoundaries: number[] = []) {
    const entryHeight = TL_CELL * SH + 3;
    const flipsAtTime = new Map<number, Set<number>>();
    for (const ga of actions) {
        const t = Math.round(ga.tPlus);
        for (const [action, ids] of ga.actions) {
            if (action !== Action.FLIP) continue;
            if (!flipsAtTime.has(t)) flipsAtTime.set(t, new Set());
            for (const id of ids) flipsAtTime.get(t)!.add(id);
        }
    }
    const times = [...flipsAtTime.keys()].sort((a, b) => a - b);

    timelineCanvas.width  = TL_LABEL + SW * TL_CELL;
    timelineCanvas.height = Math.max(1, times.length * entryHeight);

    const ctx = timelineCanvas.getContext('2d')!;
    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(0, 0, timelineCanvas.width, timelineCanvas.height);

    const nodeAt = (t: number) => {
        let n = 0;
        for (let i = 0; i < nodeBoundaries.length; i++) if (t >= nodeBoundaries[i]) n = i;
        return n;
    };

    times.forEach((t, i) => {
        const flipping = flipsAtTime.get(t)!;
        const y = i * entryHeight;
        const color = nodeBoundaries.length > 1
            ? TL_NODE_COLORS[nodeAt(t) % TL_NODE_COLORS.length]
            : '#c8a040';

        ctx.fillStyle = '#444';
        ctx.font = '8px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(String(t), TL_LABEL - 3, y + TL_CELL * SH / 2 + 3);

        for (let row = 0; row < SH; row++) {
            for (let col = 0; col < SW; col++) {
                const id = row * SW + col;
                ctx.fillStyle = flipping.has(id) ? color : '#181818';
                ctx.fillRect(TL_LABEL + col * TL_CELL, y + row * TL_CELL, TL_CELL - 1, TL_CELL - 1);
            }
        }
    });
}

function updateTimeline() {
    if (timelineMode === 'node') renderTimeline(lastNodeActions);
    else                         renderTimeline(lastSeqActions, seqNodeBoundaries);
}

// ── Animation loop ────────────────────────────────────────────────────────────
function stopAnimation() {
    if (animTimer !== null) { clearInterval(animTimer); animTimer = null; }
    playBtn.textContent = '▶ Play';
}

function showPreviewTick(tick: number) {
    currentTick = tick;
    const previous = tick > 0 ? simulatedFrames[tick - 1] : null;
    renderPreviewFrame(simulatedFrames[tick], previous);
    tickCounter.textContent = `tick ${tick} / ${simulatedFrames.length - 1}`;
}

function startAnimation() {
    const lastTick = simulatedFrames.length - 1;
    if (lastTick < 1) return;
    if (currentTick === lastTick) showPreviewTick(0);

    playBtn.textContent = '⏸ Pause';
    animTimer = setInterval(() => {
        showPreviewTick(currentTick === lastTick ? 0 : currentTick + 1);
        if (!isLooping && currentTick === lastTick) stopAnimation();
    }, speedMs);
}

function updatePreviewFrameControls() {
    previewFrameControls.hidden = is3dMode || simulatedFrames.length === 0;
}

function playFrames(frames: PreviewFrame[]) {
    stopAnimation();
    simulatedFrames = frames;
    updatePreviewFrameControls();
    showPreviewTick(0);
    startAnimation();
}

// ── URL state ─────────────────────────────────────────────────────────────────
function playgroundParams(): URLSearchParams {
    return new URLSearchParams(location.hash.startsWith('#n=') ? location.hash.slice(1) : location.search);
}

function readGridSize(params: URLSearchParams): { cols: number; rows: number } | undefined {
    const cols = Number(params.get('cols'));
    const rows = Number(params.get('rows'));
    if ([cols, rows].every(n => Number.isInteger(n) && n >= 1 && n <= MAX_GRID_EDGE)) return { cols, rows };
    return undefined;
}

function packBoolGrid(grid: boolean[][]): string {
    const flat = grid.flat();
    const bytes = new Uint8Array(Math.ceil(flat.length / 8));
    for (let i = 0; i < flat.length; i++)
        if (flat[i]) bytes[i >> 3] |= (1 << (7 - (i & 7)));
    return btoa(String.fromCharCode(...bytes));
}

function packCharGrid(grid: string[][]): string {
    return grid.flat().join('');
}

function unpackCharGrid(s: string, rows: number, cols: number): string[][] {
    const chars = [...s];
    return Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => chars[r * cols + c] ?? ' ')
    );
}

function unpackBoolGrid(s: string, rows: number, cols: number): boolean[][] {
    try {
        const bytes = Uint8Array.from(atob(s), c => c.charCodeAt(0));
        const grid: boolean[][] = [];
        let i = 0;
        for (let r = 0; r < rows; r++) {
            const row: boolean[] = [];
            for (let c = 0; c < cols; c++, i++)
                row.push(!!(bytes[i >> 3] & (1 << (7 - (i & 7)))));
            grid.push(row);
        }
        return grid;
    } catch { return Array.from({ length: rows }, () => new Array(cols).fill(false)); }
}

function packDotColors(colors: DotColors): string {
    const wide = SW * SH > 256;
    const bytes: number[] = [];
    colors.forEach((rgb, id) => {
        if (!rgb) return;
        if (wide) bytes.push(id >> 8);
        bytes.push(id & 255, ...rgb);
    });
    return btoa(String.fromCharCode(...bytes));
}

function unpackDotColors(value: string | null): DotColors | undefined {
    if (!value) return undefined;
    try {
        const bytes = atob(value);
        const indexBytes = SW * SH > 256 ? 2 : 1;
        const recordSize = indexBytes + 3;
        if (bytes.length % recordSize !== 0) return undefined;
        const colors = new Array<RGB | null>(SW * SH).fill(null);
        for (let i = 0; i < bytes.length; i += recordSize) {
            const id = indexBytes === 2 ? (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1) : bytes.charCodeAt(i);
            if (id >= colors.length) return undefined;
            const rgb = i + indexBytes;
            colors[id] = [bytes.charCodeAt(rgb), bytes.charCodeAt(rgb + 1), bytes.charCodeAt(rgb + 2)];
        }
        return colors;
    } catch { return undefined; }
}

function unpackShapeTargets(value: string | null): ShapeTarget[] | undefined {
    if (!value) return undefined;
    try {
        const raw = JSON.parse(value) as Array<Omit<ShapeTarget, 'cells'> & { cells: number[] }>;
        if (!Array.isArray(raw)) return undefined;
        const claimed = new Set<number>();
        const targets: ShapeTarget[] = [];
        for (const target of raw) {
            if (!target || typeof target.name !== 'string' || !Array.isArray(target.cells)) continue;
            if (!TARGET_ORDERS.some(def => def.name === target.order)) continue;
            if (!TARGET_TRANSITIONS.some(def => def.name === target.transition)) continue;
            const cells = new Set(target.cells.filter(id => Number.isInteger(id) && id >= 0 && id < SW * SH && !claimed.has(id)));
            for (const id of cells) claimed.add(id);
            targets.push({ name: target.name.slice(0, 64), order: target.order, transition: target.transition, cells });
        }
        return targets;
    } catch { return undefined; }
}

function updateURL() {
    const params = new URLSearchParams();
    params.set('n',   String(nodes.length));
    params.set('sel', String(selectedNodeIdx));
    if (gridSizeLocked) {
        params.set('cols', String(SW));
        params.set('rows', String(SH));
    }
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        params.set(`${i}.tr`,    TRANSITION_DEFS[node.transitionIdx]?.name ?? '');
        params.set(`${i}.or`,    ORDER_DEFS[node.orderIdx]?.name ?? '');
        params.set(`${i}.s`,     packBoolGrid(node.startGrid));
        params.set(`${i}.e`,     packBoolGrid(node.endGrid));
        if (node.startColors) params.set(`${i}.srgb`, packDotColors(node.startColors));
        if (node.endColors)   params.set(`${i}.ergb`, packDotColors(node.endColors));
        if (node.shapeTargets?.length) {
            const targets = node.shapeTargets.map(target => ({ ...target, cells: [...target.cells] }));
            params.set(`${i}.targets`, JSON.stringify(targets));
        }
        if (node.startCharGrid) params.set(`${i}.sc`, packCharGrid(node.startCharGrid));
        if (node.endCharGrid)   params.set(`${i}.ec`, packCharGrid(node.endCharGrid));
        params.set(`${i}.dur`,   String(node.duration));
        params.set(`${i}.scale`, String(node.scale));
        params.set(`${i}.reel`,  node.reel);
        params.set(`${i}.text`,  node.text);
        params.set(`${i}.fps`,   String(node.fps));
        params.set(`${i}.sync`,  node.syncStart    ? '1' : '0');
        params.set(`${i}.doo`,   node.diffOrderOnly ? '1' : '0');
        if (node.ctState) params.set(`${i}.ct`, JSON.stringify(node.ctState));
    }
    // Larger color grids can exceed the server's request line limit.
    const useFragment = gridSizeLocked || nodes.some(node => node.shapeTargets?.length);
    const state = useFragment ? `#${params}` : `?${params}`;
    history.replaceState(null, '', location.pathname + state);
}

function loadNodeFromParams(params: URLSearchParams, prefix: string): PlaygroundNode {
    const node = makeNode();
    const trName = params.get(`${prefix}tr`);
    if (trName) { const idx = TRANSITION_DEFS.findIndex(d => d.name === trName); if (idx !== -1) node.transitionIdx = idx; }
    const orName = params.get(`${prefix}or`);
    if (orName) { const idx = ORDER_DEFS.findIndex(d => d.name === orName);      if (idx !== -1) node.orderIdx = idx; }
    const s = params.get(`${prefix}s`); if (s) node.startGrid = unpackBoolGrid(s, SH, SW);
    const e = params.get(`${prefix}e`); if (e) node.endGrid   = unpackBoolGrid(e, SH, SW);
    node.startColors = unpackDotColors(params.get(`${prefix}srgb`));
    node.endColors   = unpackDotColors(params.get(`${prefix}ergb`));
    node.shapeTargets = unpackShapeTargets(params.get(`${prefix}targets`));
    const sc = params.get(`${prefix}sc`); if (sc) node.startCharGrid = unpackCharGrid(sc, SH, SW);
    const ec = params.get(`${prefix}ec`); if (ec) node.endCharGrid   = unpackCharGrid(ec, SH, SW);
    if (params.has(`${prefix}dur`))   node.duration  = parseInt(params.get(`${prefix}dur`)!)   || 200;
    if (params.has(`${prefix}scale`)) node.scale     = parseFloat(params.get(`${prefix}scale`)!) || 1;
    if (params.has(`${prefix}reel`))  node.reel      = params.get(`${prefix}reel`)!;
    if (params.has(`${prefix}text`))  node.text      = params.get(`${prefix}text`)!;
    if (params.has(`${prefix}fps`))   node.fps       = parseFloat(params.get(`${prefix}fps`)!)  || 3;
    if (params.has(`${prefix}sync`))  node.syncStart      = params.get(`${prefix}sync`) === '1';
    if (params.has(`${prefix}doo`))   node.diffOrderOnly  = params.get(`${prefix}doo`)  === '1';
    const ct = params.get(`${prefix}ct`);
    if (ct) { try { node.ctState = JSON.parse(ct) as CTSerializedState; } catch {} }
    return node;
}

function loadFromURL() {
    const params = playgroundParams();

    // ── New multi-node format ──
    if (params.has('n')) {
        const count = Math.max(1, parseInt(params.get('n')!) || 1);
        const sel   = Math.min(Math.max(0, parseInt(params.get('sel') ?? '0') || 0), count - 1);
        nodes = Array.from({ length: count }, (_, i) => loadNodeFromParams(params, `${i}.`));
        selectedNodeIdx = sel;
        applyNode(nodes[selectedNodeIdx]);
        renderSequencePanel();
        return;
    }

    // ── Legacy single-node format ──
    if (!params.has('tr') && !params.has('e')) return;
    const node = loadNodeFromParams(params, '');
    nodes = [node];
    selectedNodeIdx = 0;
    applyNode(node);
    renderSequencePanel();
}

// ── Generate & play ────────────────────────────────────────────────────────────
function generateAndPlay() {
    nodes[selectedNodeIdx] = captureNode();
    renderSequencePanel();

    const newReel = reelInput.value.length >= 1 ? reelInput.value.split('') : REEL;
    if (newReel.join('') !== REEL.join('')) {
        REEL = newReel;
        rebuildHardware();
    }

    const orderDef = ORDER_DEFS[selectedOrderIdx];
    const transDef = TRANSITION_DEFS[selectedTransitionIdx];

    const text = textInput.value || 'hello';
    const order = orderDef.create(text);
    const transition = transDef.create(order);
    if (transDef.needsFlipsPerSecond) (transition as any).flipsPerSecond    = fpsInput ? parseFloat(fpsInput.value) || 3 : 3;
    if (transDef.needsSyncStart)      (transition as any).synchronizedStart = syncStartInput ? syncStartInput.checked : true;
    if (transDef.needsDiffOrderOnly)  (transition as any).diffOrderOnly     = diffOrderOnlyInput ? diffOrderOnlyInput.checked : false;

    const t = Math.max(1, parseInt(durationInput.value) || 200);
    const scale = parseFloat(scaleInput.value) || 1;

    let o1: PixelArtTarget;
    let o2: PixelArtTarget;
    let groupActions: GroupAction[];
    let initialState: number[] | undefined;
    let colorTargets: [PixelArtTarget, PixelArtTarget] | undefined;
    const start = getShapeCells(startGrid, startColors);
    const end = getShapeCells(endGrid, endColors);

    if (transDef.isCustom) {
        if (!ctBuildActions) return;
        o1 = new PixelArtTarget(startCharGrid, ' ');
        o2 = new PixelArtTarget(endCharGrid, ' ');
        try {
            groupActions = ctBuildActions(t);
        } catch (err) {
            console.error('CustomTransition error:', err);
            return;
        }
    } else if (useCharSource) {
        const flipCounts = computeFlipCounts(startCharGrid, endCharGrid);
        const o2Grid: boolean[][] = Array.from({ length: SH }, (_, row) =>
            Array.from({ length: SW }, (_, col) => flipCounts[row * SW + col] > 0)
        );
        o1 = gridToPixelArt(Array.from({ length: SH }, () => new Array(SW).fill(false)));
        o2 = gridToPixelArt(o2Grid);
        initialState = startCharGrid.flat().map(ch => {
            const i = REEL.indexOf(ch);
            return i >= 0 ? i : 0;
        });
        groupActions = transition.generateGroupActions(o1, o2, t, hw);
        groupActions = expandForFlipCounts(groupActions, flipCounts);
    } else if (transDef.needsOnChar) {
        const emptyGrid = Array.from({ length: SH }, () => new Array(SW).fill(' '));
        o1 = new PixelArtTarget(emptyGrid, ' ');
        o2 = toShiftedPixelArt(endCharGrid, REEL);
        groupActions = transition.generateGroupActions(o1, o2, t, hw);
    } else {
        o1 = gridToPixelArt(startGrid);
        o2 = gridToPixelArt(endGrid);
        const changesColorWhileOn = start.some((color, id) => color !== null && end[id] !== null && color !== end[id]);
        if (changesColorWhileOn) colorTargets = [shapeCellsToPixelArt(start), shapeCellsToPixelArt(end)];
        groupActions = transition.generateGroupActions(...(colorTargets ?? [o1, o2]), t, hw);
    }

    if (scale !== 1) groupActions = scaleGroupActions(groupActions, scale);

    let frames: PreviewFrame[];
    const hasTargets = !useCharSource && !transDef.isCustom && shapeTargets.some(target => target.cells.size > 0);
    if (useCharSource || transDef.isCustom) {
        lastNodeActions = groupActions;
        frames = simulate(groupActions, REEL, initialState);
    } else {
        lastNodeActions = hasTargets
            ? buildTargetPreviewActions(groupActions, start, end, t, scale, text)
            : buildShapePreviewActions(groupActions, start, end);
        // Cells unchanged between the endpoints can still toggle during an effect.
        const reverse = end.map((color, id) => {
            if (color !== start[id]) return color;
            return color === null ? SHAPE_ON_COLOR : null;
        });
        frames = simulate(lastNodeActions, [false, true]).map(frame => ({
            cells: frame.map((flipped, id) => flipped ? reverse[id] : start[id]),
        }));
    }
    updateTimeline();

    if (is3dMode && hw3d) {
        const flipId = (id: number) => (SH - 1 - Math.floor(id / SW)) * SW + (id % SW);
        const hardwareActions = colorTargets
            ? scaleGroupActions(transition.generateGroupActions(o1, o2, t, hw), scale)
            : groupActions;
        const flipped = hardwareActions.map(ga => new GroupAction(
            ga.tPlus,
            ga.actions.map(([action, ids]) => [action, ids.map(flipId)] as [Action, number[]])
        ));
        hw3d.compile(flipped);
    }

    renderMaskViz(...(colorTargets ?? [o1, o2]), order, hasTargets ? lastNodeActions : undefined);
    updateURL();
    playFrames(frames);
}

// ── Painter ────────────────────────────────────────────────────────────────────
function renderPainter() {
    const ctx = painterCtx;
    const maxVal = painterMaxValue;

    for (let row = 0; row < SH; row++) {
        for (let col = 0; col < SW; col++) {
            const val = painterGrid[row][col];
            const x = col * PAINTER_CELL;
            const y = row * PAINTER_CELL;
            ctx.fillStyle = timeToColor(val, maxVal);
            ctx.fillRect(x, y, PAINTER_CELL - 1, PAINTER_CELL - 1);

            if (val > 0) {
                ctx.fillStyle = 'rgba(255,255,255,0.7)';
                ctx.font = `bold ${Math.round(PAINTER_CELL * 0.5)}px monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(val), x + PAINTER_CELL / 2, y + PAINTER_CELL / 2);
            }
        }
    }
}

function painterCellAt(e: MouseEvent): [number, number] | null {
    const rect = painterCanvas.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / PAINTER_CELL);
    const row = Math.floor((e.clientY - rect.top) / PAINTER_CELL);
    if (col < 0 || col >= SW || row < 0 || row >= SH) return null;
    return [col, row];
}

function applyPaint(cell: [number, number], value: number) {
    const [col, row] = cell;
    painterGrid[row][col] = value;
    renderPainter();
}

function syncLegendSelection() {
    document.querySelectorAll('#painter-legend .legend-item').forEach((el, i) => {
        el.classList.toggle('selected', i === dragPaintValue);
    });
}

function buildPainterLegend() {
    const legend = document.getElementById('painter-legend')!;
    legend.innerHTML = '';
    for (let v = 0; v <= painterMaxValue; v++) {
        const item = document.createElement('div');
        item.className = 'legend-item' + (v === dragPaintValue ? ' selected' : '');
        item.style.cursor = 'pointer';
        const swatch = document.createElement('div');
        swatch.className = 'legend-swatch';
        swatch.style.background = timeToColor(v, painterMaxValue);
        item.appendChild(swatch);
        item.appendChild(document.createTextNode(String(v)));
        item.addEventListener('click', () => {
            dragPaintValue = v;
            syncLegendSelection();
        });
        legend.appendChild(item);
    }
}

// ── Mask result visualizer ────────────────────────────────────────────────────
function renderMaskViz(o1: PixelArtTarget, o2: PixelArtTarget, order: GridOrder, targetActions?: GroupAction[]) {
    const cw = SHAPE_CELL, ch = SHAPE_CELL;
    maskVizCanvas.width = SW * cw;
    maskVizCanvas.height = SH * ch;
    const ctx = maskVizCanvas.getContext('2d')!;

    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(0, 0, maskVizCanvas.width, maskVizCanvas.height);

    if (targetActions) {
        const firstFlip = new Map<number, number>();
        for (const group of targetActions) {
            for (const [, ids] of group.actions) {
                for (const id of ids) if (!firstFlip.has(id)) firstFlip.set(id, group.tPlus);
            }
        }
        const lastStart = Math.max(0, ...firstFlip.values());
        for (const [id, tick] of firstFlip) {
            ctx.fillStyle = timeToColor(tick, lastStart);
            ctx.fillRect((id % SW) * cw, Math.floor(id / SW) * ch, cw - 1, ch - 1);
        }
        return;
    }

    const flip = diffIndices(o1, o2, hw);
    if (flip.length === 0) return;

    const [mask, x, y] = generateMaskFromCoords(flip, hw);
    console.log("mask is")
    console.log(frameDisplay(o1.draw()))
    console.log(frameDisplay(o2.draw()))
    console.log(mask);
    const [maskTime] = order.applyMask(mask as boolean[][]);
    console.log(maskTime)

    const rows = maskTime.length;
    const cols = maskTime[0]?.length ?? 0;
    const shapeVals = maskTime.flat().filter(v => v >= 0);
    const maxVal = Math.max(...shapeVals, 0);

    const maskColor = (val: number) => {
        const ratio = maxVal === 0 ? 0 : val / maxVal;
        const hue = Math.round(240 - ratio * 240);
        return `hsl(${hue}, 85%, 50%)`;
    };

    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const gCol = c + (x as number);
            const gRow = r + (y as number);
            const val = maskTime[r]?.[c];
            ctx.fillStyle = val === undefined ? '#0d0d0d' : val === -1 ? '#4a1a4a' : maskColor(val);
            ctx.fillRect(gCol * cw, gRow * ch, cw - 1, ch - 1);
        }
    }
}

// ── Order mini-preview canvas ─────────────────────────────────────────────────
function renderOrderMini(canvas: HTMLCanvasElement, order: GridOrder) {
    const cw = 3;
    const ch = 4;
    canvas.width = SW * cw;
    canvas.height = SH * ch;
    const ctx = canvas.getContext('2d')!;
    const grid = order.generateGrid(SW, SH);
    const allVals = grid.flat().filter(v => v >= 0);
    const maxVal = allVals.length > 0 ? Math.max(...allVals) : 1;

    for (let row = 0; row < SH; row++) {
        for (let col = 0; col < SW; col++) {
            const val = grid[row][col];
            ctx.fillStyle = val < 0 ? '#0d0d0d' : timeToColor(val, maxVal);
            ctx.fillRect(col * cw, row * ch, cw, ch);
        }
    }
}

function refreshOrderPreviews() {
    document.querySelectorAll('#orders-pane .ref-item').forEach((item, i) => {
        const def = ORDER_DEFS[i];
        if (def.needsText || def.isPainter) return;
        const mini = item.querySelector('canvas') ?? document.createElement('canvas');
        try {
            renderOrderMini(mini, def.create());
            mini.className = 'ref-item-canvas';
            if (!mini.parentElement) item.appendChild(mini);
        } catch { mini.remove(); }
    });
}

// ── UI builders ────────────────────────────────────────────────────────────────
function buildComposerUI() {
    // Transitions
    TRANSITION_DEFS.forEach((def, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = def.name;
        transitionSelect.appendChild(opt);
    });

    ctEditorEl = document.getElementById('custom-transition-editor');

    transitionSelect.addEventListener('change', () => {
        selectedTransitionIdx = parseInt(transitionSelect.value);
        applyTransitionDef(TRANSITION_DEFS[selectedTransitionIdx]);
    });

    // Orders
    ORDER_DEFS.forEach((def, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = def.name;
        orderSelect.appendChild(opt);
    });

    orderSelect.addEventListener('change', () => {
        selectedOrderIdx = parseInt(orderSelect.value);
        const def = ORDER_DEFS[selectedOrderIdx];
        textField.style.display = def.needsText ? '' : 'none';
        painterSection.style.display = def.isPainter ? '' : 'none';
        // Sync selection in reference panel
        document.querySelectorAll('#orders-pane .ref-item').forEach((el, i) => {
            el.classList.toggle('selected', i === selectedOrderIdx);
        });
    });

    document.getElementById('generate-btn')!.addEventListener('click', generateAndPlay);
}

function buildReferencePanel() {
    const ordersPane = document.getElementById('orders-pane')!;
    ORDER_DEFS.forEach((def, i) => {
        const item = document.createElement('div');
        item.className = 'ref-item' + (i === 0 ? ' selected' : '');
        item.innerHTML = `<div class="ref-item-name">${def.name}${def.needsText ? '<span class="ref-item-badge">text</span>' : ''}${def.isPainter ? '<span class="ref-item-badge">painter</span>' : ''}</div><div class="ref-item-desc">${def.description}</div>`;

        item.addEventListener('click', () => {
            selectedOrderIdx = i;
            orderSelect.value = String(i);
            const d = ORDER_DEFS[i];
            textField.style.display = d.needsText ? '' : 'none';
            painterSection.style.display = d.isPainter ? '' : 'none';
            document.querySelectorAll('#orders-pane .ref-item').forEach((el, j) => {
                el.classList.toggle('selected', j === i);
            });
        });

        ordersPane.appendChild(item);
    });
    refreshOrderPreviews();

    const transitionsPane = document.getElementById('transitions-pane')!;
    TRANSITION_DEFS.forEach((def, i) => {
        const item = document.createElement('div');
        item.className = 'ref-item' + (i === 0 ? ' selected' : '');
        item.innerHTML = `<div class="ref-item-name">${def.name}${def.needsOrder ? '<span class="ref-item-badge">order</span>' : ''}</div><div class="ref-item-desc">${def.description}</div>`;

        item.addEventListener('click', () => {
            selectedTransitionIdx = i;
            transitionSelect.value = String(i);
            applyTransitionDef(def);
            document.querySelectorAll('#transitions-pane .ref-item').forEach((el, j) => {
                el.classList.toggle('selected', j === i);
            });
        });

        transitionsPane.appendChild(item);
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = (btn as HTMLElement).dataset['tab']!;
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
            btn.classList.add('active');
            document.getElementById(`${tab}-pane`)!.classList.add('active');
        });
    });
}

function buildPainter() {
    renderPainter();
    buildPainterLegend();

    painterCanvas.addEventListener('mousedown', e => {
        e.preventDefault();
        isPainting = true;
        const cell = painterCellAt(e);
        if (!cell) return;
        if (e.button === 2) {
            dragPaintValue = 0;
            syncLegendSelection();
        }
        applyPaint(cell, e.button === 2 ? 0 : dragPaintValue);
    });
    painterCanvas.addEventListener('mousemove', e => {
        if (!isPainting) return;
        const cell = painterCellAt(e);
        if (cell) applyPaint(cell, e.buttons === 2 ? 0 : dragPaintValue);
    });
    painterCanvas.addEventListener('mouseup', () => { isPainting = false; });
    painterCanvas.addEventListener('mouseleave', () => { isPainting = false; });
    painterCanvas.addEventListener('contextmenu', e => e.preventDefault());

    document.getElementById('max-value')!.addEventListener('input', e => {
        painterMaxValue = Math.max(1, parseInt((e.target as HTMLInputElement).value) || 1);
        renderPainter();
        buildPainterLegend();
    });

    document.getElementById('clear-painter')!.addEventListener('click', () => {
        painterGrid = Array.from({ length: SH }, () => new Array(SW).fill(0));
        renderPainter();
    });

    document.getElementById('fill-painter')!.addEventListener('click', () => {
        for (let row = 0; row < SH; row++) {
            for (let col = 0; col < SW; col++) {
                painterGrid[row][col] = row + 1;
            }
        }
        renderPainter();
    });

    document.getElementById('export-ts-btn')!.addEventListener('click', () => {
        const modal = document.getElementById('export-modal')!;
        modal.style.display = 'flex';
        refreshExportCode();
    });
}

function generateExportCode(className: string): string {
    const rows = painterGrid
        .map(row => `            [${row.join(', ')}]`)
        .join(',\n');
    return (
        `import { GridOrder } from './order';\n\n` +
        `export class ${className} extends GridOrder {\n` +
        `    generateGrid(_width: number, _height: number): number[][] {\n` +
        `        return [\n${rows}\n        ];\n` +
        `    }\n` +
        `}`
    );
}

function refreshExportCode() {
    const name = (document.getElementById('export-classname') as HTMLInputElement).value || 'CustomOrder';
    (document.getElementById('export-code') as HTMLTextAreaElement).value = generateExportCode(name);
}

// ── Sequence panel ────────────────────────────────────────────────────────────
function copyShapeTargets(targets: ShapeTarget[]): ShapeTarget[] {
    return targets.map(target => ({ ...target, cells: new Set(target.cells) }));
}

function captureNode(): PlaygroundNode {
    const tDef = TRANSITION_DEFS[selectedTransitionIdx];
    return {
        startGrid:     startGrid.map(r => [...r]),
        endGrid:       endGrid.map(r => [...r]),
        startColors,
        endColors,
        shapeTargets: copyShapeTargets(shapeTargets),
        startCharGrid: startCharGrid.map(r => [...r]),
        endCharGrid:   endCharGrid.map(r => [...r]),
        transitionIdx: selectedTransitionIdx,
        orderIdx:      selectedOrderIdx,
        duration:      parseInt(durationInput.value) || 200,
        scale:         parseFloat(scaleInput.value) || 1,
        fps:           parseFloat(fpsInput?.value ?? '3') || 3,
        syncStart:     syncStartInput?.checked ?? true,
        diffOrderOnly: diffOrderOnlyInput?.checked ?? false,
        reel:          reelInput.value,
        text:          textInput.value,
        ctState:       tDef?.isCustom ? ctGetState?.() : undefined,
    };
}

function applyNode(node: PlaygroundNode) {
    startGrid = node.startGrid.map(r => [...r]);
    endGrid   = node.endGrid.map(r => [...r]);
    startColors = node.startColors;
    endColors   = node.endColors;
    shapeTargets = copyShapeTargets(node.shapeTargets ?? []);
    activeShapeTarget = 0;
    selectedTransitionIdx = node.transitionIdx;
    selectedOrderIdx      = node.orderIdx;

    transitionSelect.value = String(node.transitionIdx);
    orderSelect.value      = String(node.orderIdx);
    durationInput.value    = String(node.duration);
    scaleInput.value       = String(node.scale);
    reelInput.value        = node.reel;
    textInput.value        = node.text;
    if (fpsInput)            fpsInput.value             = String(node.fps);
    if (syncStartInput)      syncStartInput.checked     = node.syncStart;
    if (diffOrderOnlyInput)  diffOrderOnlyInput.checked = node.diffOrderOnly;

    const tDef = TRANSITION_DEFS[node.transitionIdx];
    const oDef = ORDER_DEFS[node.orderIdx];
    applyTransitionDef(tDef);
    if (tDef?.isCustom && node.ctState && ctRestoreState) ctRestoreState(node.ctState);
    textField.style.display      = oDef.needsText  ? '' : 'none';
    painterSection.style.display = oDef.isPainter  ? '' : 'none';

    renderShapeEditor('start');
    renderShapeEditor('end');
    renderTargetEditor();
    if (node.startCharGrid) {
        startCharGrid = node.startCharGrid.map(r => [...r]);
        renderCharCanvas(startCharCtx, startCharGrid, null);
    } else {
        syncCharFromShape('start');
    }
    if (node.endCharGrid) {
        endCharGrid = node.endCharGrid.map(r => [...r]);
        renderCharCanvas(endCharCtx, endCharGrid, null);
    } else {
        syncCharFromShape('end');
    }
}

function createMiniGridCanvas(charGrid: string[][], color: string): HTMLCanvasElement {
    const cell = 3;
    const cols = charGrid[0]?.length ?? 0;
    const rows = charGrid.length;
    const canvas = document.createElement('canvas');
    canvas.width  = cols * cell;
    canvas.height = rows * cell;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let row = 0; row < rows; row++)
        for (let col = 0; col < cols; col++) {
            const ch = charGrid[row]?.[col];
            ctx.fillStyle = (ch && ch !== ' ') ? color : '#1c1c1c';
            ctx.fillRect(col * cell, row * cell, cell - 1, cell - 1);
        }
    return canvas;
}

function makeStateSeparator(charGrid: string[][], color: string): HTMLDivElement {
    const sep = document.createElement('div');
    sep.className = 'seq-separator';
    sep.appendChild(createMiniGridCanvas(charGrid, color));
    return sep;
}

function renderSequencePanel() {
    const list = document.getElementById('sequence-list')!;
    list.innerHTML = '';
    nodes.forEach((node, i) => {
        const tName = TRANSITION_DEFS[node.transitionIdx]?.name ?? '?';
        const oName = ORDER_DEFS[node.orderIdx]?.name ?? '?';
        const color = TL_NODE_COLORS[i % TL_NODE_COLORS.length];

        const startCG = node.startCharGrid ?? node.startGrid.map(r => r.map(v => v ? SHAPE_ON_CHAR : ' '));
        const endCG   = seqNodeEndStates[i]?.charGrid
                      ?? node.endCharGrid
                      ?? node.endGrid.map(r => r.map(v => v ? SHAPE_ON_CHAR : ' '));

        if (i === 0) list.appendChild(makeStateSeparator(startCG, color));

        const item = document.createElement('div');
        item.className = 'seq-item' + (i === selectedNodeIdx ? ' selected' : '');
        item.draggable = true;
        item.innerHTML = `
            <span class="seq-drag" title="Drag to reorder">⠿</span>
            <span class="seq-num">${i + 1}</span>
            <span class="seq-label">${tName}<span class="seq-sub"> · ${oName}</span></span>
            <button class="seq-del" title="Delete">✕</button>`;

        item.querySelector('.seq-del')!.addEventListener('click', e => {
            e.stopPropagation();
            if (nodes.length === 1) return;
            nodes[selectedNodeIdx] = captureNode();
            nodes.splice(i, 1);
            if (selectedNodeIdx >= nodes.length) selectedNodeIdx = nodes.length - 1;
            applyNode(nodes[selectedNodeIdx]);
            renderSequencePanel();
        });

        item.addEventListener('click', () => {
            nodes[selectedNodeIdx] = captureNode();
            selectedNodeIdx = i;
            applyNode(nodes[i]);
            renderSequencePanel();
        });

        item.addEventListener('dragstart', e => {
            dragSrcIdx = i;
            item.classList.add('dragging');
            e.dataTransfer!.effectAllowed = 'move';
            e.dataTransfer!.setData('text/plain', String(i));
        });

        item.addEventListener('dragend', () => {
            dragSrcIdx = null;
            document.querySelectorAll('.seq-item.dragging, .seq-item.drag-over')
                    .forEach(el => el.classList.remove('dragging', 'drag-over'));
        });

        item.addEventListener('dragover', e => {
            if (dragSrcIdx === null || dragSrcIdx === i) return;
            e.preventDefault();
            e.dataTransfer!.dropEffect = 'move';
            document.querySelectorAll('.seq-item.drag-over').forEach(el => el.classList.remove('drag-over'));
            item.classList.add('drag-over');
        });

        item.addEventListener('dragleave', () => {
            item.classList.remove('drag-over');
        });

        item.addEventListener('drop', e => {
            e.preventDefault();
            item.classList.remove('drag-over');
            if (dragSrcIdx === null || dragSrcIdx === i) return;
            nodes[selectedNodeIdx] = captureNode();
            const [moved] = nodes.splice(dragSrcIdx, 1);
            const dest = dragSrcIdx < i ? i - 1 : i;
            nodes.splice(dest, 0, moved);
            if (selectedNodeIdx === dragSrcIdx) {
                selectedNodeIdx = dest;
            } else if (dragSrcIdx < selectedNodeIdx && dest >= selectedNodeIdx) {
                selectedNodeIdx--;
            } else if (dragSrcIdx > selectedNodeIdx && dest <= selectedNodeIdx) {
                selectedNodeIdx++;
            }
            dragSrcIdx = null;
            renderSequencePanel();
        });

        list.appendChild(item);
        list.appendChild(makeStateSeparator(endCG, color));
    });
}

function buildSequencePanel() {
    document.getElementById('seq-add-btn')!.addEventListener('click', () => {
        nodes[selectedNodeIdx] = captureNode();
        const prev = nodes[selectedNodeIdx];
        const prevActions = buildActionsForNode(prev);
        const { charGrid, boolGrid } = computeEndStateFromActions(prevActions);
        const next = makeNode({
            startGrid:     boolGrid,
            startCharGrid: charGrid,
            transitionIdx: prev.transitionIdx,
            orderIdx:      prev.orderIdx,
            duration:      prev.duration,
            scale:         prev.scale,
            fps:           prev.fps,
            syncStart:     prev.syncStart,
            diffOrderOnly: prev.diffOrderOnly,
            reel:          prev.reel,
        });
        nodes.push(next);
        selectedNodeIdx = nodes.length - 1;
        applyNode(next);
        renderSequencePanel();
    });

    document.getElementById('seq-play-btn')!.addEventListener('click', playSequence);

    renderSequencePanel();
}

// ── Sequence playback ─────────────────────────────────────────────────────────
function computeEndStateFromActions(actions: GroupAction[]): { charGrid: string[][], boolGrid: boolean[][] } {
    const simUnits = new Map<number, SplitflapUnit>(
        hw.units.map(u => [u.id, (u as SplitflapUnit).clone()])
    );
    for (const ga of actions) {
        for (const [action, unitIds] of ga.actions) {
            for (const unitId of unitIds) {
                const unit = simUnits.get(unitId)!;
                const numStates = unit.states.find(s => s[0] === action)![1].length;
                unit.currentIndex = (unit.currentIndex + 1) % numStates;
            }
        }
    }
    const charGrid: string[][] = Array.from({ length: SH }, (_, row) =>
        Array.from({ length: SW }, (_, col) => {
            const unit = simUnits.get(hw.coordToIndex([col, row]))!;
            return (unit.states[0][1][unit.currentIndex] as SplitflapState).id;
        })
    );
    const boolGrid = charGrid.map(row => row.map(ch => ch !== ' '));
    return { charGrid, boolGrid };
}

function buildActionsForNode(node: PlaygroundNode): GroupAction[] {
    const orderDef  = ORDER_DEFS[node.orderIdx];
    const transDef  = TRANSITION_DEFS[node.transitionIdx];
    const nodeReel  = node.reel.length >= 1 ? node.reel.split('') : REEL;
    const text      = node.text || 'hello';
    const order     = orderDef.create(text);
    const transition = transDef.create(order);
    if (transDef.needsFlipsPerSecond) (transition as any).flipsPerSecond    = node.fps;
    if (transDef.needsSyncStart)      (transition as any).synchronizedStart = node.syncStart;
    if (transDef.needsDiffOrderOnly)  (transition as any).diffOrderOnly     = node.diffOrderOnly;

    const t = Math.max(1, node.duration);

    let o1: PixelArtTarget;
    let o2: PixelArtTarget;
    let actions: GroupAction[];

    const nodeStartCharGrid = node.startCharGrid ?? node.startGrid.map(row => row.map(v => v ? SHAPE_ON_CHAR : ' '));
    const nodeEndCharGrid   = node.endCharGrid   ?? node.endGrid.map(row => row.map(v => v ? SHAPE_ON_CHAR : ' '));

    if (transDef.needsOnChar) {
        // Set hw unit indices to the actual starting character state so
        // computeFlipDistance calculates distances from the real start, not blank.
        for (let row = 0; row < SH; row++)
            for (let col = 0; col < SW; col++) {
                const unit = hw.units.find(u => u.id === hw.coordToIndex([col, row])) as SplitflapUnit;
                unit.currentIndex = Math.max(0, nodeReel.indexOf(nodeStartCharGrid[row][col]));
            }

        const emptyGrid = Array.from({ length: SH }, () => new Array(SW).fill(' '));
        o1 = new PixelArtTarget(emptyGrid, ' ');
        o2 = toShiftedPixelArt(nodeEndCharGrid, nodeReel);
        actions = transition.generateGroupActions(o1, o2, t, hw);

        // Reset hw units back to default so other callers start from blank.
        for (const unit of hw.units) (unit as SplitflapUnit).currentIndex = 0;
    } else {
        o1 = gridToPixelArt(node.startGrid);
        o2 = gridToPixelArt(node.endGrid);
        actions = transition.generateGroupActions(o1, o2, t, hw);
    }

    if (node.scale !== 1) actions = scaleGroupActions(actions, node.scale);
    return actions;
}

function playSequence() {
    nodes[selectedNodeIdx] = captureNode();
    renderSequencePanel();

    seqNodeBoundaries = [];
    seqNodeEndStates = [];
    let allActions: GroupAction[] = [];
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const timeOffset = allActions.length > 0
            ? Math.ceil(Math.max(...allActions.map(ga => ga.tPlus))) + 1
            : 0;
        seqNodeBoundaries.push(timeOffset);
        const nodeActions = buildActionsForNode(node);
        const delayed = timeOffset > 0 ? delayGroupActions(nodeActions, timeOffset) : nodeActions;
        allActions = [...allActions, ...delayed];
        const endState = computeEndStateFromActions(allActions);
        seqNodeEndStates.push(endState);
        if (i + 1 < nodes.length) {
            nodes[i + 1].startGrid     = endState.boolGrid;
            nodes[i + 1].startCharGrid = endState.charGrid;
        }
    }
    renderSequencePanel();

    lastSeqActions = allActions;
    updateTimeline();

    if (is3dMode && hw3d) {
        const flipId = (id: number) => (SH - 1 - Math.floor(id / SW)) * SW + (id % SW);
        hw3d.compile(allActions.map(ga => new GroupAction(
            ga.tPlus,
            ga.actions.map(([action, ids]) => [action, ids.map(flipId)] as [Action, number[]])
        )));
    }

    playFrames(simulate(allActions, REEL));
}

function buildTimelinePanel() {
    timelineCanvas = document.getElementById('timeline-canvas') as HTMLCanvasElement;
    document.querySelectorAll<HTMLButtonElement>('.tl-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            timelineMode = btn.dataset['tl'] as 'node' | 'seq';
            document.querySelectorAll('.tl-tab').forEach(b => b.classList.toggle('active', b === btn));
            updateTimeline();
        });
    });
}

function buildExportModal() {
    document.getElementById('export-classname')!.addEventListener('input', refreshExportCode);
    document.getElementById('export-copy-btn')!.addEventListener('click', () => {
        const code = (document.getElementById('export-code') as HTMLTextAreaElement).value;
        navigator.clipboard.writeText(code);
    });
    document.getElementById('export-close-btn')!.addEventListener('click', () => {
        document.getElementById('export-modal')!.style.display = 'none';
    });
    document.getElementById('export-modal')!.addEventListener('click', e => {
        if (e.target === e.currentTarget) {
            (e.currentTarget as HTMLElement).style.display = 'none';
        }
    });
}

function buildPreviewControls() {
    previewFrameControls = document.getElementById('preview-frame-controls')!;

    playBtn.addEventListener('click', () => {
        if (animTimer !== null) {
            stopAnimation();
        } else if (simulatedFrames.length === 0) {
            generateAndPlay();
        } else {
            startAnimation();
        }
    });

    function seekTo(tick: number) {
        if (simulatedFrames.length === 0) return;
        stopAnimation();
        showPreviewTick(tick);
    }
    document.getElementById('first-frame-btn')!.addEventListener('click', () => seekTo(0));
    document.getElementById('last-frame-btn')!.addEventListener('click', () => seekTo(simulatedFrames.length - 1));

    loopBtn.addEventListener('click', () => {
        isLooping = !isLooping;
        loopBtn.classList.toggle('active', isLooping);
    });

    const sim3dBtn = document.getElementById('sim3d-btn') as HTMLButtonElement;
    simContainer = document.getElementById('sim-container') as HTMLElement;
    sim3dBtn.addEventListener('click', () => {
        is3dMode = !is3dMode;
        sim3dBtn.classList.toggle('active', is3dMode);
        simContainer.style.display = is3dMode ? 'block' : 'none';
        previewCanvas.style.display = is3dMode ? 'none' : 'block';
        updatePreviewFrameControls();
        if (is3dMode && hw3d === null) {
            hw3d = SplitflapHardware.Rectangular(SW, SH, (_x, _y) => REEL.map(s => new SplitflapState(s)), simContainer);
        }
        if (is3dMode && simulatedFrames.length > 0) {
            generateAndPlay();
        }
    });

    const speedSlider = document.getElementById('speed-slider') as HTMLInputElement;
    speedSlider.addEventListener('input', () => {
        speedMs = parseInt(speedSlider.value);
        speedLabel.textContent = `${speedMs}ms`;
        if (animTimer !== null) {
            stopAnimation();
            startAnimation();
        }
    });

    const recordBtn = document.getElementById('record-btn') as HTMLButtonElement;
    recordBtn.addEventListener('click', () => {
        if (!is3dMode || !hw3d?.sim) {
            alert('Switch to 3D Sim mode to record.');
            return;
        }
        const sim = hw3d.sim;
        if (sim.recorder?.isRecording) {
            sim.recorder.abort();
            recordBtn.textContent = '⏺ Rec';
            recordBtn.classList.remove('recording');
            return;
        }
        const durationMs = hw3d.estimatedDurationMs > 0 ? hw3d.estimatedDurationMs : 5000;
        sim.recorder = new Recorder(sim.renderer);
        sim.recorder.start({
            durationMs,
            video: true,
            gif: { fps: 15 },
            name: 'playground',
            onDone: () => {
                recordBtn.textContent = '⏺ Rec';
                recordBtn.classList.remove('recording');
            },
        });
        recordBtn.textContent = '⏹ Stop';
        recordBtn.classList.add('recording');
    });
}

// ── Workspace grid ─────────────────────────────────────────────────────────────
function fittedCellIndices(sourceCols: number, sourceRows: number, cols = SW, rows = SH): number[][] {
    const scale = Math.min(cols / sourceCols, rows / sourceRows);
    const left = (cols - sourceCols * scale) / 2;
    const top = (rows - sourceRows * scale) / 2;
    return Array.from({ length: rows }, (_, row) =>
        Array.from({ length: cols }, (_, col) => {
            const x = Math.floor((col + 0.5 - left) / scale);
            const y = Math.floor((row + 0.5 - top) / scale);
            return x >= 0 && x < sourceCols && y >= 0 && y < sourceRows ? y * sourceCols + x : -1;
        })
    );
}

function remapGrid<T>(grid: T[][], indices: number[][], empty: T): T[][] {
    const cells = grid.flat();
    return indices.map(row => row.map(id => cells[id] ?? empty));
}

function remapColors(colors: DotColors | undefined, indices: number[][]): DotColors | undefined {
    return colors && indices.flat().map(id => colors[id] ?? null);
}

function remapShapeTargets(targets: ShapeTarget[], indices: number[]): ShapeTarget[] {
    return targets.map(target => ({
        ...target,
        cells: new Set(indices.flatMap((id, index) => target.cells.has(id) ? [index] : [])),
    }));
}

function sizeWorkspaceCanvases() {
    charFocusedCell = null;
    charFocusedTarget = null;
    shapeDragTarget = null;
    isPainting = false;
    for (const canvas of [startShapeCanvas, endShapeCanvas, maskVizCanvas]) {
        canvas.width = SW * SHAPE_CELL;
        canvas.height = SH * SHAPE_CELL;
    }
    for (const canvas of [startCharCanvas, endCharCanvas]) {
        canvas.width = SW * CHAR_W;
        canvas.height = SH * CHAR_H;
    }
    painterCanvas.width = SW * PAINTER_CELL;
    painterCanvas.height = SH * PAINTER_CELL;
    previewCanvas.width = SW * CELL_W;
    previewCanvas.height = SH * CELL_W;
    document.getElementById('shape-grid-size')!.textContent = `${SW} × ${SH}`;
}

function clearPlayback() {
    stopAnimation();
    simulatedFrames = [];
    currentTick = 0;
    lastNodeActions = [];
    lastSeqActions = [];
    seqNodeBoundaries = [];
    seqNodeEndStates = [];
    updatePreviewFrameControls();
    updateTimeline();
    previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    tickCounter.textContent = 'tick 0';
}

function resizeWorkspace(cols: number, rows: number) {
    if (cols === SW && rows === SH) return;
    const indices = fittedCellIndices(SW, SH, cols, rows);
    const cellIndices = indices.flat();
    SW = cols;
    SH = rows;

    nodes = nodes.map(node => ({
        ...node,
        startGrid: remapGrid(node.startGrid, indices, false),
        endGrid: remapGrid(node.endGrid, indices, false),
        startCharGrid: node.startCharGrid && remapGrid(node.startCharGrid, indices, ' '),
        endCharGrid: node.endCharGrid && remapGrid(node.endCharGrid, indices, ' '),
        startColors: remapColors(node.startColors, indices),
        endColors: remapColors(node.endColors, indices),
        shapeTargets: node.shapeTargets && remapShapeTargets(node.shapeTargets, cellIndices),
    }));
    startGrid = remapGrid(startGrid, indices, false);
    endGrid = remapGrid(endGrid, indices, false);
    startCharGrid = remapGrid(startCharGrid, indices, ' ');
    endCharGrid = remapGrid(endCharGrid, indices, ' ');
    startColors = remapColors(startColors, indices);
    endColors = remapColors(endColors, indices);
    shapeTargets = remapShapeTargets(shapeTargets, cellIndices);
    painterGrid = remapGrid(painterGrid, indices, 0);

    sizeWorkspaceCanvases();
    clearPlayback();
    renderShapeEditor('start');
    renderShapeEditor('end');
    renderCharCanvas(startCharCtx, startCharGrid, null);
    renderCharCanvas(endCharCtx, endCharGrid, null);
    renderPainter();
    refreshOrderPreviews();
    rebuildHardware();
}

// ── Reset all state ────────────────────────────────────────────────────────────
function resetAll() {
    history.replaceState(null, '', location.pathname);
    SW = DEFAULT_COLS;
    SH = DEFAULT_ROWS;
    gridSizeLocked = false;
    sizeWorkspaceCanvases();
    clearPlayback();
    refreshOrderPreviews();

    nodes = [makeNode()];
    selectedNodeIdx = 0;
    renderSequencePanel();

    startGrid = Array.from({ length: SH }, () => new Array(SW).fill(false));
    endGrid   = Array.from({ length: SH }, () => new Array(SW).fill(false));
    startColors = undefined;
    endColors   = undefined;
    shapeTargets = [];
    activeShapeTarget = 0;
    renderShapeEditor('start');
    renderShapeEditor('end');
    renderTargetEditor();
    (document.getElementById('start-text-input') as HTMLInputElement).value = '';
    (document.getElementById('end-text-input')   as HTMLInputElement).value = '';

    startCharGrid = Array.from({ length: SH }, () => new Array(SW).fill(' '));
    endCharGrid   = Array.from({ length: SH }, () => new Array(SW).fill(' '));
    renderCharCanvas(startCharCtx, startCharGrid, null);
    renderCharCanvas(endCharCtx, endCharGrid, null);
    sourceSelect.disabled = false;
    sourceSelect.value    = 'shapes';
    useCharSource = false;

    painterGrid = Array.from({ length: SH }, () => new Array(SW).fill(0));
    renderPainter();

    rebuildHardware();
}

// ── Custom Transition Editor ───────────────────────────────────────────────────
function buildCustomTransitionEditor() {
    const NL_W = 150, NL_H = 22;

    const GROUPS = [
        { key: 'diff'       as const, label: 'diff',   color: '#c8a040' },
        { key: 'stable'     as const, label: 'stable', color: '#40c880' },
        { key: 'background' as const, label: 'bg',     color: '#9a70cc' },
    ];
    type GroupKey = typeof GROUPS[number]['key'];

    interface GroupState {
        linkTo: GroupKey | '';
        intervalType: 'off' | 'exact' | 'count' | 'list';
        count: number;
        points: number[];
    }

    const state: Record<GroupKey, GroupState> = {
        diff:       { linkTo: '', intervalType: 'exact', count: 1, points: [] },
        stable:     { linkTo: '', intervalType: 'off',   count: 0, points: [] },
        background: { linkTo: '', intervalType: 'off',   count: 0, points: [] },
    };

    // Order list: AllAtOnce first, Painter excluded
    const ctOrderDefs = ORDER_DEFS.filter(d => !d.isPainter);
    const aaoIdx = ctOrderDefs.findIndex(d => d.name === 'AllAtOnce');
    if (aaoIdx > 0) ctOrderDefs.unshift(...ctOrderDefs.splice(aaoIdx, 1));

    interface GroupDom {
        linkSel: HTMLSelectElement;
        ownSettings: HTMLElement;
        linkedIndicator: HTMLElement;
        itypeSel: HTMLSelectElement;
        countInput: HTMLInputElement;
        numlineCanvas: HTMLCanvasElement;
    }
    const doms = {} as Record<GroupKey, GroupDom>;

    function resolve(key: GroupKey): GroupKey {
        const seen = new Set<GroupKey>();
        let cur = key;
        while (state[cur].linkTo !== '') {
            if (seen.has(cur)) return key;
            seen.add(cur);
            cur = state[cur].linkTo as GroupKey;
        }
        return cur;
    }

    function renderNumline(key: GroupKey) {
        const src = resolve(key);
        const canvas = doms[key].numlineCanvas;
        const ctx = canvas.getContext('2d')!;
        const pts = state[src].points;
        const color = GROUPS.find(g => g.key === src)!.color;

        ctx.fillStyle = '#141414';
        ctx.fillRect(0, 0, NL_W, NL_H);
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, 0.5, NL_W - 1, NL_H - 1);

        ctx.strokeStyle = '#2a2a2a';
        for (const frac of [0.25, 0.5, 0.75]) {
            const x = Math.round(frac * (NL_W - 1)) + 0.5;
            ctx.beginPath(); ctx.moveTo(x, 1); ctx.lineTo(x, NL_H - 1); ctx.stroke();
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        for (const p of pts) {
            const x = Math.round(p * (NL_W - 1)) + 0.5;
            ctx.beginPath(); ctx.moveTo(x, 2); ctx.lineTo(x, NL_H - 2); ctx.stroke();
        }
    }

    function updateGroupUI(key: GroupKey) {
        const s = state[key];
        const dom = doms[key];
        const linked = s.linkTo !== '';
        dom.ownSettings.style.display = linked ? 'none' : '';
        dom.linkedIndicator.style.display = linked ? '' : 'none';
        if (linked) {
            const srcLabel = GROUPS.find(g => g.key === resolve(key))!.label;
            dom.linkedIndicator.textContent = `→ ${srcLabel}`;
        }
        const src = resolve(key);
        const itype = state[src].intervalType;
        dom.countInput.style.display    = itype === 'count' ? '' : 'none';
        dom.numlineCanvas.style.display = itype === 'list'  ? '' : 'none';
        renderNumline(key);
    }

    const rowsEl = document.getElementById('ct-rows')!;

    for (const group of GROUPS) {
        const key = group.key;
        const row = document.createElement('div');
        row.className = 'ct-group-row';

        const label = document.createElement('span');
        label.className = 'ct-label';
        label.style.color = group.color;
        label.textContent = group.label;
        row.appendChild(label);

        const linkSel = document.createElement('select');
        linkSel.className = 'ct-select-sm';
        const ownOpt = document.createElement('option');
        ownOpt.value = ''; ownOpt.textContent = '— own —';
        linkSel.appendChild(ownOpt);
        for (const g of GROUPS) {
            if (g.key === key) continue;
            const opt = document.createElement('option');
            opt.value = g.key; opt.textContent = g.label;
            linkSel.appendChild(opt);
        }
        row.appendChild(linkSel);

        const ownSettings = document.createElement('div');
        ownSettings.className = 'ct-own-settings';

        const itypeSel = document.createElement('select');
        itypeSel.className = 'ct-select-itype';
        for (const [val, text] of [['off','off (0)'],['exact','exact flips'],['count','count'],['list','list']] as const) {
            const opt = document.createElement('option');
            opt.value = val; opt.textContent = text;
            itypeSel.appendChild(opt);
        }
        itypeSel.value = state[key].intervalType;
        ownSettings.appendChild(itypeSel);

        const countInput = document.createElement('input');
        countInput.type = 'number'; countInput.className = 'ct-num-input';
        countInput.value = String(state[key].count); countInput.min = '0';
        ownSettings.appendChild(countInput);

        const numlineCanvas = document.createElement('canvas');
        numlineCanvas.className = 'ct-numline';
        numlineCanvas.width = NL_W; numlineCanvas.height = NL_H;
        ownSettings.appendChild(numlineCanvas);

        row.appendChild(ownSettings);

        const linkedIndicator = document.createElement('span');
        linkedIndicator.className = 'ct-linked-indicator';
        linkedIndicator.style.display = 'none';
        row.appendChild(linkedIndicator);

        rowsEl.appendChild(row);
        doms[key] = { linkSel, ownSettings, linkedIndicator, itypeSel, countInput, numlineCanvas };
    }

    // Event listeners
    for (const group of GROUPS) {
        const key = group.key;
        const dom = doms[key];

        dom.linkSel.addEventListener('change', () => {
            state[key].linkTo = dom.linkSel.value as (GroupKey | '');
            for (const g of GROUPS) updateGroupUI(g.key);
            renderPseudocode();
        });
        dom.itypeSel.addEventListener('change', () => {
            state[key].intervalType = dom.itypeSel.value as GroupState['intervalType'];
            updateGroupUI(key);
            renderPseudocode();
        });
        dom.countInput.addEventListener('input', () => {
            state[key].count = parseInt(dom.countInput.value) || 0;
            renderPseudocode();
        });
        dom.numlineCanvas.addEventListener('click', e => {
            const src = resolve(key);
            const rect = dom.numlineCanvas.getBoundingClientRect();
            const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const EPS = 0.02;
            const idx = state[src].points.findIndex(p => Math.abs(p - x) < EPS);
            if (idx !== -1) state[src].points.splice(idx, 1);
            else { state[src].points.push(x); state[src].points.sort((a, b) => a - b); }
            renderNumline(key);
            renderPseudocode();
        });
    }

    for (const g of GROUPS) updateGroupUI(g.key);

    // Shared start/end order selects
    const ctStartSel = document.getElementById('ct-start-order') as HTMLSelectElement;
    const ctEndSel   = document.getElementById('ct-end-order')   as HTMLSelectElement;
    for (const def of ctOrderDefs) {
        for (const sel of [ctStartSel, ctEndSel]) {
            const opt = document.createElement('option');
            opt.value = def.name; opt.textContent = def.name;
            sel.appendChild(opt);
        }
    }

    function getSharedOrder(which: 'start' | 'end'): GridOrder | null {
        const name = (which === 'start' ? ctStartSel : ctEndSel).value;
        if (name === 'AllAtOnce') return null;
        return ctOrderDefs.find(d => d.name === name)?.create() ?? null;
    }

    const pseudocodeEl = document.getElementById('ct-pseudocode') as HTMLElement;

    function renderPseudocode() {
        const startOrd = ctStartSel.value;
        const endOrd   = ctEndSel.value;
        const hasOrder = startOrd !== 'AllAtOnce' || endOrd !== 'AllAtOnce';
        const lines: string[] = [];

        for (const group of GROUPS) {
            const key = group.key;
            const src = resolve(key);
            const s   = state[src];
            const linked = src !== key ? `  // → same as ${GROUPS.find(g => g.key === src)!.label}` : '';

            if (s.intervalType === 'off') {
                lines.push(`${group.label}: (off)${linked}`);
                continue;
            }

            lines.push(`for u in ${group.label}:${linked}`);

            if (s.intervalType === 'exact') {
                lines.push(`  flips[u] = computeFlipDistance(o1[u], o2[u])`);
            } else if (s.intervalType === 'count') {
                lines.push(`  flips[u] = ${s.count}`);
            }

            if (hasOrder) {
                const nStr = startOrd === 'AllAtOnce' ? '0'  : `open(u, ${startOrd})`;
                const mStr = endOrd   === 'AllAtOnce' ? 'T'  : `close(u, ${endOrd})`;
                lines.push(`  [N, M][u] = [${nStr}, ${mStr}]`);
            }

            const win = hasOrder ? '[N, M][u]' : '[0, T]';
            if (s.intervalType === 'exact' || s.intervalType === 'count') {
                lines.push(`  times[u] = evenlySpaced(flips[u], ${win})`);
            } else {
                const pts = s.points.length > 0
                    ? `[${s.points.map(p => p.toFixed(2)).join(', ')}]·T`
                    : `[]`;
                lines.push(`  times[u] = ${pts} ∩ ${win}`);
            }

            lines.push('');
        }

        while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
        lines.push('');
        lines.push('→ merge(all times) → GroupActions');

        pseudocodeEl.textContent = lines.join('\n');
    }

    function getIntervals(key: GroupKey): number[] | number | true {
        const s = state[resolve(key)];
        if (s.intervalType === 'off')   return 0;
        if (s.intervalType === 'exact') return true;
        if (s.intervalType === 'count') return s.count;
        return [...s.points];
    }

    // Expose action builder so generateAndPlay can use it when CT is selected
    ctBuildActions = (t: number): GroupAction[] => {
        const o1 = new PixelArtTarget(startCharGrid, ' ');
        const o2 = new PixelArtTarget(endCharGrid, ' ');
        const ct = new CustomTransition(o1, o2, t, hw);
        ct.stableIntervals     = getIntervals('stable');
        ct.diffIntervals       = getIntervals('diff');
        ct.backgroundIntervals = getIntervals('background');
        const so = getSharedOrder('start');
        const eo = getSharedOrder('end');
        if (so) ct.startOrder = so;
        if (eo) ct.endOrder   = eo;
        return ct.generateGroupActions(o1, o2, t, hw);
    };

    ctGetState = (): CTSerializedState => ({
        diff:       { ...state.diff,       points: [...state.diff.points]       },
        stable:     { ...state.stable,     points: [...state.stable.points]     },
        background: { ...state.background, points: [...state.background.points] },
        startOrder: ctStartSel.value,
        endOrder:   ctEndSel.value,
    });

    ctRestoreState = (data: CTSerializedState) => {
        for (const key of ['diff', 'stable', 'background'] as const) {
            const gs = data[key];
            if (!gs) continue;
            state[key].linkTo       = (gs.linkTo ?? '')   as (GroupKey | '');
            state[key].intervalType = (gs.intervalType ?? 'off') as GroupState['intervalType'];
            state[key].count        = gs.count  ?? 0;
            state[key].points       = [...(gs.points ?? [])];
            doms[key].linkSel.value    = state[key].linkTo;
            doms[key].itypeSel.value   = state[key].intervalType;
            doms[key].countInput.value = String(state[key].count);
        }
        if (data.startOrder) ctStartSel.value = data.startOrder;
        if (data.endOrder)   ctEndSel.value   = data.endOrder;
        for (const g of GROUPS) updateGroupUI(g.key);
        renderPseudocode();
    };

    ctStartSel.addEventListener('change', renderPseudocode);
    ctEndSel.addEventListener('change', renderPseudocode);

    renderPseudocode();

}

// ── Layout Palette ────────────────────────────────────────────────────────────
interface LayoutEntry {
    label: string;
    grid:     boolean[][];
    charGrid: string[][];
    colors?:  DotColors;
}

let layouts: LayoutEntry[] = [];

function loadLayoutsFromStorage() {
    try {
        const raw = localStorage.getItem('flipdot-layouts-v2');
        if (raw) layouts = (JSON.parse(raw) as LayoutEntry[]).filter(e => e.grid && e.charGrid);
    } catch { layouts = []; }
}

function saveLayoutsToStorage() {
    localStorage.setItem('flipdot-layouts-v2', JSON.stringify(layouts));
}

function applySavedLayout(entry: LayoutEntry, which: 'start' | 'end') {
    const indices = fittedCellIndices(entry.grid[0]?.length || SW, entry.grid.length || SH);
    const grid = remapGrid(entry.grid, indices, false);
    const chars = remapGrid(entry.charGrid, indices, ' ');
    const colors = remapColors(entry.colors, indices);
    if (which === 'start') {
        startGrid = grid;
        startCharGrid = chars;
        startColors = colors;
    } else {
        endGrid = grid;
        endCharGrid = chars;
        endColors = colors;
    }
    renderShapeEditor(which);
    renderCharCanvas(which === 'start' ? startCharCtx : endCharCtx, chars, null);
}

function renderLayoutPalette() {
    const container = document.getElementById('layout-palette')!;
    container.innerHTML = '';
    if (layouts.length === 0) {
        container.innerHTML = '<span style="font-size:11px; color:#555;">No saved layouts</span>';
        return;
    }
    layouts.forEach((entry, i) => {
        const item = document.createElement('div');
        item.className = 'palette-item';

        item.appendChild(createMiniGridCanvas(entry.charGrid, '#c8a040'));

        const label = document.createElement('span');
        label.className = 'palette-label';
        label.textContent = entry.label;
        item.appendChild(label);

        const loadStart = document.createElement('button');
        loadStart.className = 'palette-load-btn';
        loadStart.textContent = '→ Start';
        loadStart.addEventListener('click', e => {
            e.stopPropagation();
            applySavedLayout(entry, 'start');
        });
        item.appendChild(loadStart);

        const loadEnd = document.createElement('button');
        loadEnd.className = 'palette-load-btn';
        loadEnd.textContent = '→ End';
        loadEnd.addEventListener('click', e => {
            e.stopPropagation();
            applySavedLayout(entry, 'end');
        });
        item.appendChild(loadEnd);

        const del = document.createElement('button');
        del.className = 'palette-del';
        del.textContent = '✕';
        del.title = 'Delete';
        del.addEventListener('click', e => {
            e.stopPropagation();
            layouts.splice(i, 1);
            saveLayoutsToStorage();
            renderLayoutPalette();
        });
        item.appendChild(del);

        container.appendChild(item);
    });
}

function saveGridToLayout(which: 'start' | 'end') {
    const n = layouts.length + 1;
    const grid     = which === 'start' ? startGrid     : endGrid;
    const charGrid = which === 'start' ? startCharGrid : endCharGrid;
    layouts.push({
        label:    `${which[0].toUpperCase()}${n}`,
        grid:     grid.map(r => [...r]),
        charGrid: charGrid.map(r => [...r]),
        colors:   which === 'start' ? startColors : endColors,
    });
    saveLayoutsToStorage();
    renderLayoutPalette();
}

function buildLayoutPalette() {
    loadLayoutsFromStorage();
    renderLayoutPalette();
    document.getElementById('save-start-btn')!.addEventListener('click', () => saveGridToLayout('start'));
    document.getElementById('save-end-btn')!.addEventListener('click',   () => saveGridToLayout('end'));
}

// ── Rebuild hardware when reel changes ────────────────────────────────────────
function rebuildHardware() {
    hw = SplitflapHardware.Headless(SW, SH, (_x, _y) => REEL.map(s => new SplitflapState(s)));
    if (hw3d !== null) {
        hw3d.sim!.renderer.setAnimationLoop(null);
        simContainer.removeChild(hw3d.sim!.renderer.domElement);
        hw3d = SplitflapHardware.Rectangular(SW, SH, (_x, _y) => REEL.map(s => new SplitflapState(s)), simContainer);
    }
}

// ── Init ───────────────────────────────────────────────────────────────────────
function init() {
    hw = SplitflapHardware.Headless(SW, SH, (_x, _y) => REEL.map(s => new SplitflapState(s)));

    previewCanvas   = document.getElementById('preview-canvas') as HTMLCanvasElement;
    previewCtx      = previewCanvas.getContext('2d')!;
    painterCanvas   = document.getElementById('painter-canvas') as HTMLCanvasElement;
    painterCtx      = painterCanvas.getContext('2d')!;
    tickCounter     = document.getElementById('tick-counter')!;
    transitionSelect = document.getElementById('transition-select') as HTMLSelectElement;
    orderSelect     = document.getElementById('order-select') as HTMLSelectElement;
    orderField      = document.getElementById('order-field')!;
    textField       = document.getElementById('text-field')!;
    textInput       = document.getElementById('text-input') as HTMLInputElement;
    painterSection  = document.getElementById('painter-section')!;
    durationInput   = document.getElementById('duration-input') as HTMLInputElement;
    scaleInput      = document.getElementById('scale-input') as HTMLInputElement;
    playBtn         = document.getElementById('play-btn') as HTMLButtonElement;
    loopBtn         = document.getElementById('loop-btn') as HTMLButtonElement;
    speedLabel      = document.getElementById('speed-label')!;
    reelInput         = document.getElementById('reel-input') as HTMLInputElement;
    fpsInput          = document.getElementById('fps-input') as HTMLInputElement;
    fpsField          = document.getElementById('fps-field')!;
    syncStartInput      = document.getElementById('sync-start-input')       as HTMLInputElement;
    syncStartField      = document.getElementById('sync-start-field')!;
    diffOrderOnlyInput  = document.getElementById('diff-order-only-input') as HTMLInputElement;
    diffOrderOnlyField  = document.getElementById('diff-order-only-field')!;

    startShapeCanvas  = document.getElementById('start-shape-canvas') as HTMLCanvasElement;
    startShapeCtx     = startShapeCanvas.getContext('2d')!;
    endShapeCanvas    = document.getElementById('end-shape-canvas') as HTMLCanvasElement;
    endShapeCtx       = endShapeCanvas.getContext('2d')!;
    maskVizCanvas     = document.getElementById('mask-viz-canvas') as HTMLCanvasElement;
    startCharCanvas   = document.getElementById('start-char-canvas') as HTMLCanvasElement;
    startCharCtx      = startCharCanvas.getContext('2d')!;
    endCharCanvas     = document.getElementById('end-char-canvas') as HTMLCanvasElement;
    endCharCtx        = endCharCanvas.getContext('2d')!;
    sourceSelect      = document.getElementById('source-select') as HTMLSelectElement;

    sizeWorkspaceCanvases();
    buildPreviewControls();
    buildComposerUI();
    buildReferencePanel();
    buildPainter();
    buildTargetEditor();
    buildShapeCanvases();
    buildCharCanvases();
    const resetPngImport = buildPngImport();
    buildSequencePanel();
    buildTimelinePanel();
    buildExportModal();
    buildCustomTransitionEditor();
    buildLayoutPalette();

    sourceSelect.addEventListener('change', () => {
        useCharSource = sourceSelect.value === 'characters';
    });

    document.getElementById('reset-btn')!.addEventListener('click', () => {
        resetPngImport();
        resetAll();
    });

    document.getElementById('copy-link-btn')!.addEventListener('click', () => {
        nodes[selectedNodeIdx] = captureNode();
        updateURL();
        navigator.clipboard.writeText(location.href);
    });

    window.addEventListener('hashchange', event => {
        if (location.hash.startsWith('#n=') || new URL(event.oldURL).hash.startsWith('#n=')) location.reload();
    });

    loadFromURL();
    generateAndPlay();
}

document.addEventListener('DOMContentLoaded', init);
