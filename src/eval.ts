import { BrixelSimHardware, FlipdotSimAsyncHardware, FlipdotSimHardware, GroupAction, RynxHardware, SplitflapHardware, SplitflapState } from './hardware';
import { parseToGroupAction } from './language2';
import { Recorder, type RecorderOptions } from './recorder';
import { ALPHABET_WITH_EXCLAMATION } from './constants';
import { getImages } from './util';
import { RowOfDiscs } from './flipdisc';
import { RowOfDiscsAsync } from './flipdisc-3';
import { SplitFlapDisplay } from './splitflap';
import { RynxDisplay } from './rynx';

// ── Hardware specs ─────────────────────────────────────────────────────────────

export type FlipdotSpec = {
    type: 'flipdot';
    width: number;
    height: number;
    // When true, build a FlipdotSimAsyncHardware (RowOfDiscsAsync) instead of
    // the synchronous variant — each disc animates independently and the
    // compile() pipeline schedules per-frame rather than per-cycle.
    async?: boolean;
    // Note: RowOfDiscs always appends to #render in the current implementation.
    /** CSS color string for the lit (front) face of each disc. */
    frontColour?: string;
    /** CSS color string for the unlit (back) face of each disc. */
    backColour?: string;
};

export type SplitflapSpec = {
    type: 'splitflap';
    width: number;
    height: number;
    container?: HTMLElement;
    reel?: string[];
};

export type BrixelSpec = {
    type: 'brixel';
    width: number;
    height: number;
};

export type RynxSpec = {
    type: 'rynx';
    // a Rynx is one row of wheels; each wheel is a 1x5 pixel column
    numWheels: number;
    container?: HTMLElement;
    // 32-entry black/white paint job around every wheel; defaults to de Bruijn
    wheelPattern?: number[];
};

export type HardwareSpec = FlipdotSpec | SplitflapSpec | BrixelSpec | RynxSpec;

// ── Capture spec ───────────────────────────────────────────────────────────────

export interface CaptureSpec {
    /** Recording duration in ms. Omit to auto-derive from the compiled animation. */
    durationMs?: number;
    pngIntervalMs?: number;
    video?: boolean;
    /** Render an async flipdot GIF at this fixed frame interval, independent of render speed. */
    fixedGifFrameMs?: number;
    onFile?: RecorderOptions['onFile'];
}

// ── Build context passed to each case ─────────────────────────────────────────

export interface EvalContext {
    /** Load PNG files from the server. Returns [width, height, rgbFrames]. */
    loadImages: typeof getImages;
    /**
     * Parse and compile a DSL program string against `hw`.
     * Use this instead of returning GroupActions when working from the string DSL.
     * Internally calls parseToGroupAction + hw.compile().
     */
    fromDSL(program: string): Promise<void>;
}

// ── Eval case ─────────────────────────────────────────────────────────────────

export interface EvalCase {
    name: string;
    hardware: HardwareSpec;
    capture?: CaptureSpec;
    /**
     * Build the animation for this case.
     *
     * Two patterns:
     *   1. Return GroupAction[] — the runner calls hw.compile() for you.
     *   2. Call ctx.fromDSL(program) — compile is called inside; return nothing.
     */
    build(
        hw: FlipdotSimHardware | FlipdotSimAsyncHardware | SplitflapHardware | BrixelSimHardware | RynxHardware,
        ctx: EvalContext,
    ): Promise<GroupAction[] | void> | GroupAction[] | void;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function makeHardware(spec: HardwareSpec): FlipdotSimHardware | FlipdotSimAsyncHardware | SplitflapHardware | BrixelSimHardware | RynxHardware {
    if (spec.type === 'flipdot') {
        if (spec.async) {
            return new FlipdotSimAsyncHardware([], () => [], [spec.height, spec.width]);
        }
        return new FlipdotSimHardware([], () => [], [spec.height, spec.width], undefined, spec.frontColour, spec.backColour);
    }
    if (spec.type === 'brixel') {
        return BrixelSimHardware.Rectangular(spec.width, spec.height);
    }
    if (spec.type === 'rynx') {
        return RynxHardware.Row(spec.numWheels, spec.container, spec.wheelPattern);
    }
    const reel = spec.reel ?? ALPHABET_WITH_EXCLAMATION.split('');
    return SplitflapHardware.Rectangular(
        spec.width,
        spec.height,
        (_x, _y) => reel.map(s => new SplitflapState(s)),
        spec.container,
    );
}

function getSimulation(
    hw: FlipdotSimHardware | FlipdotSimAsyncHardware | SplitflapHardware | BrixelSimHardware | RynxHardware,
): RowOfDiscs | RowOfDiscsAsync | SplitFlapDisplay | RynxDisplay | undefined {
    if (hw instanceof FlipdotSimAsyncHardware) return hw.simulation;
    if (hw instanceof FlipdotSimHardware) return hw.simulation;
    if (hw instanceof SplitflapHardware)  return hw.sim ?? undefined;
    if (hw instanceof RynxHardware)       return hw.sim ?? undefined;
    return undefined;
}

// ── Runner ────────────────────────────────────────────────────────────────────

export class EvalRunner {
    private cases: Map<string, EvalCase> = new Map();

    /** Register one or more eval cases. Returns `this` for chaining. */
    register(...cases: EvalCase[]): this {
        for (const c of cases) this.cases.set(c.name, c);
        return this;
    }

    /** Run a single named case, or all registered cases if no name is given. */
    async run(name?: string): Promise<void> {
        if (name) {
            const c = this.cases.get(name);
            if (!c) throw new Error(`[eval] no case named '${name}'`);
            await this.runCase(c);
        } else {
            for (const c of this.cases.values()) await this.runCase(c);
        }
    }

    private async runCase(c: EvalCase): Promise<void> {
        console.log(`[eval] starting: ${c.name}`);
        const hw = makeHardware(c.hardware);
        const capture = c.capture;
        let sim = capture?.fixedGifFrameMs !== undefined ? getSimulation(hw) : undefined;
        try {
            if (capture?.fixedGifFrameMs !== undefined) {
                if (!(sim instanceof RowOfDiscsAsync)) {
                    throw new Error('Fixed-frame GIF capture requires async flipdot hardware.');
                }
                sim.renderer.setAnimationLoop(null);
            }
            let compiledViaDSL = false;
            const ctx: EvalContext = {
                loadImages: getImages,
                fromDSL: async (program: string) => {
                    await parseToGroupAction(program, hw);
                    compiledViaDSL = true;
                },
            };

            const result = await c.build(hw, ctx);
            if (!compiledViaDSL) {
                if (!Array.isArray(result)) {
                    throw new Error(
                        `[eval] ${c.name}: build() must either return GroupAction[] or call ctx.fromDSL()`,
                    );
                }
                hw.compile(result);
            }

            console.log(`[eval] running: ${c.name}`);
            if (!capture) return;
            sim ??= getSimulation(hw);
            if (!sim) {
                console.warn(`[eval] ${c.name}: no simulation attached — skipping capture`);
                return;
            }
            if (capture.fixedGifFrameMs !== undefined && sim instanceof RowOfDiscsAsync) {
                await this.recordFixedGif(sim, c.name, capture, capture.fixedGifFrameMs);
                return;
            }
            const estimatedMs = (hw as { estimatedDurationMs?: number }).estimatedDurationMs ?? 0;
            const durationMs = (capture.durationMs ?? estimatedMs * 1.15) * 1.4;
            if (durationMs <= 0) {
                console.warn(`[eval] ${c.name}: estimated duration is 0 — skipping capture`);
                return;
            }
            console.log(`[eval] ${c.name}: recording for ${Math.round(durationMs)}ms`);
            const recorder = new Recorder(sim.renderer);
            sim.recorder = recorder;
            const audioStream = (sim as { audioStream?: MediaStream }).audioStream;
            const audioCtx = (sim as { listener?: { context: AudioContext } }).listener?.context;
            console.log(`[eval] audioStream:`, audioStream, 'audioCtx state:', audioCtx?.state);
            if (audioCtx && audioCtx.state !== 'running') {
                try {
                    await Promise.race([
                        audioCtx.resume(),
                        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('timeout')), 500)),
                    ]);
                } catch {
                    console.warn(`[eval] ${c.name}: audio context could not be resumed (no user interaction?) — recording without audio`);
                }
            }
            console.log(`[eval] audioCtx state after resume:`, audioCtx?.state);
            await new Promise<void>(resolve => {
                recorder.start({
                    ...capture,
                    durationMs,
                    name: c.name,
                    audioStream,
                    onDone: () => {
                        console.log(`[eval] ${c.name}: capture done`);
                        resolve();
                    },
                });
            });

        } finally {
            if (sim) {
                sim.recorder = undefined;
                sim.renderer.setAnimationLoop(null);
                sim.renderer.domElement.remove();
                sim.renderer.dispose();
            }
        }
    }

    private async recordFixedGif(sim: RowOfDiscsAsync, name: string, capture: CaptureSpec, intervalMs: number) {
        const durationMs = capture.durationMs ?? 0;
        const frameCount = durationMs / intervalMs;
        if (intervalMs < 10 || !Number.isInteger(intervalMs / 10) ||
                frameCount < 1 || !Number.isInteger(frameCount)) {
            throw new RangeError('GIF interval must be a multiple of 10 ms and divide the recording duration.');
        }

        const recorder = new Recorder(sim.renderer);
        recorder.start({
            name,
            durationMs,
            video: false,
            gif: { fps: 1000 / intervalMs, maxFrames: frameCount },
            onFile: capture.onFile,
        });
        let nextSimulationFrame = 0;
        for (let index = 0; index < frameCount; index++) {
            const elapsedMs = index * intervalMs;
            const simulationFrame = Math.floor(elapsedMs * 60 / 1000);
            while (nextSimulationFrame <= simulationFrame) {
                sim.advanceFrame();
                nextSimulationFrame++;
            }
            sim.renderer.render(sim.scene, sim.camera);
            recorder.tick(elapsedMs);
            if (index % 8 === 7) await new Promise(requestAnimationFrame);
        }
        recorder.tick(durationMs);
    }
}
