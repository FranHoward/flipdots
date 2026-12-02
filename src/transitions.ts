import { HardwareInterface, GroupAction, Action, Duration, Time, UnitId, SplitflapState, SplitflapHardware, isSplitflapHardware, SplitflapUnit, FlipdotSimHardware, Unit, delayGroupActions } from "./hardware";
// import { Colour,  } from "./language";
import { LineTarget, Target, PixelArtTarget, Colour } from "./language2";
import { AllAtOnce, GridOrder, StutterOrder } from "./order";
import { frameDisplay } from "./util";

export interface Transition {
    // just curry these later 
    generateGroupActions: (o1: Target, o2: Target, t: Duration, h: HardwareInterface) => GroupAction[];
}



export function diffIndices(at: Target, bt: Target, h: HardwareInterface): number[] {
    const result: [number, number][] = [];

    // const [aCol0, aRow0] = at.position;
    // const [bCol0, bRow0] = bt.position;

    const [aCol0, aRow0] = [0, 0];
    const [bCol0, bRow0] = [0, 0];

    console.log(aCol0, aRow0, bCol0, bRow0);


    let a = at.draw();
    let b = bt.draw();

    console.log(a.length, b.length)

    const aRows = a.length;
    const aCols = a[0]?.length ?? 0;
    const bRows = b.length;
    const bCols = b[0]?.length ?? 0;

    // Global bounds
    const aRow1 = aRow0 + aRows;
    const aCol1 = aCol0 + aCols;
    const bRow1 = bRow0 + bRows;
    const bCol1 = bCol0 + bCols;

    // Union bounds (everything either array touches)
    const rowStart = Math.min(aRow0, bRow0);
    const rowEnd = Math.max(aRow1, bRow1);
    const colStart = Math.min(aCol0, bCol0);
    const colEnd = Math.max(aCol1, bCol1);

    console.log(rowStart, rowEnd, colStart, colEnd);
    for (let r = rowStart; r < rowEnd; r++) {
        for (let c = colStart; c < colEnd; c++) {
            // console.log(rowStart, rowEnd)
            // console.log(colStart, colEnd)
            // console.log(at.position)
            // console.log(bt.position)
            // console.log(r,c)
            // console.log(i++)
            // if (i > 50) return []

            const inA =
                r >= aRow0 && r < aRow1 &&
                c >= aCol0 && c < aCol1;

            const inB =
                r >= bRow0 && r < bRow1 &&
                c >= bCol0 && c < bCol1;

            // I want to flip it 
            const aVal = inA ? a[r - aRow0][c - aCol0] : false;
            const bVal = inB ? b[r - bRow0][c - bCol0] : false;

            // Rules:
            // - both present → include if different
            // - only one present → include if true
            if (
                (inA && inB && aVal !== bVal) ||
                (inA && !inB && aVal) ||
                (!inA && inB && bVal)
            ) {
                // why is this [c, r]???
                // lol this breaks flipddots and other one breaks split flaps
                result.push([c, r]);
            }
        }
    }

    console.log(result)
    return result.map(c => h.coordToIndex(c));
}



/**
 * Compute the maximum L1 (graph) distance between any start cell
 * and any end cell using BFS over adjacency edges.
 *
 * @param startCells - indices of starting cells
 * @param endCells   - indices of ending cells
 * @param getAdj     - function returning adjacent cell indices
 * @returns number   - furthest shortest-path distance
 */
export function maxL1Distance(startCells: number[], endCells: number[], h: HardwareInterface): number {
    if (startCells.length === 0 || endCells.length === 0) {
        return -1; // or throw new Error(...)
    }

    const endSet = new Set(endCells);

    // BFS queue initialized with all start cells
    const queue: number[] = [];
    const dist = new Map<number, number>();

    for (const s of startCells) {
        queue.push(s);
        dist.set(s, 0);
    }

    let maxDistance = -1;

    while (queue.length > 0) {
        const cell = queue.shift()!;
        const d = dist.get(cell)!;

        // If this cell is an end cell, update the max
        if (endSet.has(cell)) {
            if (d > maxDistance) maxDistance = d;
        }

        // Explore neighbors
        for (const nxt of h.unitAdjacency(cell)) {
            if (!dist.has(nxt)) {
                dist.set(nxt, d + 1);
                queue.push(nxt);
            }
        }
    }

    return maxDistance;
}



type Vec2 = { x: number; y: number }

function toVec2(n: [number, number]): Vec2 { return { x: n[0], y: n[1] } };


function normalize(v: Vec2): Vec2 {
    const len = Math.hypot(v.x, v.y)
    return len === 0 ? { x: 0, y: 0 } : { x: v.x / len, y: v.y / len }
}

function dot(a: Vec2, b: Vec2): number {
    return a.x * b.x + a.y * b.y
}

function sub(a: Vec2, b: Vec2): Vec2 {
    return { x: a.x - b.x, y: a.y - b.y }
}

export let generateDirection = (startId: UnitId, vec: [number, number], h: HardwareInterface): {
    atTime: (t: number) => number[],
    timeOf: (unitId: number) => number | undefined
} => {
    let direction: Vec2 = toVec2(vec);

    function computeFrontierMax(
        startId: number,
        direction: Vec2,
        getAdjacent: (id: number) => number[],
        getPosition: (id: number) => Vec2,
        maxSteps: number,
        minDot = 0.5
    ): number {
        const dir = normalize(direction)
        const visited = new Set<number>()

        let current = startId
        let maxS = dot(getPosition(current), dir)

        for (let step = 0; step < maxSteps; step++) {
            if (visited.has(current)) break
            visited.add(current)
            const currPos = getPosition(current)
            let bestNext: number | null = null
            let bestScore = -Infinity

            for (const n of getAdjacent(current)) {
                const v = sub(getPosition(n), currPos)
                const vNorm = normalize(v)
                const score = dot(dir, vNorm)

                if (score > bestScore && score >= minDot) {
                    bestScore = score
                    bestNext = n
                }
            }

            if (bestNext === null) break

            current = bestNext
            maxS = Math.max(maxS, dot(getPosition(current), dir))
        }

        return maxS
    }

    function cellsBehindFrontier(
        startId: number,
        direction: Vec2,
        getAdjacent: (id: number) => number[],
        getPosition: (id: number) => Vec2,
        epsilon = 1e-6
    ): Set<number> {
        const dir = normalize(direction)



        const frontierMax = computeFrontierMax(
            startId,
            direction,
            getAdjacent,
            getPosition,
            h.units.length,
        )

        const result = new Set<number>()
        const queue: number[] = [startId]
        result.add(startId)

        while (queue.length > 0) {
            const current = queue.shift()!
            const currS = dot(getPosition(current), dir)

            for (const n of getAdjacent(current)) {
                if (result.has(n)) continue

                const s = dot(getPosition(n), dir)

                // Behind or on the frontier
                if (s <= frontierMax + epsilon) {
                    result.add(n)
                    queue.push(n)
                }
            }
        }

        return result
    }


    console.log(h.indexToCoord)
    let getPosition = (i: UnitId) => {
        // console.log(i);
        // console.log(h.indexToCoord.get(i)!)
        return toVec2(h.indexToCoord.get(i)!)
    };
    const dir = normalize(direction)

    const maxSteps = h.units.length

    const allCells = cellsBehindFrontier(
        startId,
        dir,
        h.unitAdjacency,
        getPosition
    )

    const s0 = dot(getPosition(startId), dir)

    const sMax = computeFrontierMax(
        startId,
        dir,
        h.unitAdjacency,
        getPosition,
        maxSteps
    )

    const denom = Math.max(1e-9, sMax - s0)

    const normalized = new Map<number, number>()
    for (const id of allCells) {
        const s = dot(getPosition(id), dir)
        normalized.set(id, (s - s0) / denom)
    }

    const timeMap = new Map<number, number>()
    for (const id of allCells) {
        const s = dot(getPosition(id), dir)
        timeMap.set(id, (s - s0) / denom)
    }

    return {
        atTime: (t: number) => {
            const clamped = Math.max(0, Math.min(1, t))
            const result = new Set<number>()

            for (const [id, u] of timeMap) {
                if (u <= clamped) result.add(id)
            }

            return [...result]
        },

        timeOf: (unitId: number) => {
            return timeMap.get(unitId)
        }
    }

}

export function maxDirectionalGraphDistance(
    units: number[],
    getPos: (id: number) => [number, number],
    getNeighbors: (id: number) => number[],
    _dir: [number, number],
    eps = 1e-6
): { distance: number; start: number; end: number } | null {
    let dir = toVec2(_dir);

    if (units.length < 2) return { distance: 0, start: units[0], end: units[0] };

    // Normalize direction
    const len = Math.hypot(dir.x, dir.y);
    const ndir = { x: dir.x / len, y: dir.y / len };

    // Step A: find projection extremes
    let minProj = Infinity;
    let maxProj = -Infinity;
    const proj = new Map<number, number>();

    for (const u of units) {
        const p = dot(toVec2(getPos(u)), ndir);
        proj.set(u, p);
        if (p < minProj) minProj = p;
        if (p > maxProj) maxProj = p;
    }

    const startSet: number[] = [];
    const endSet = new Set<number>();

    for (const u of units) {
        const p = proj.get(u)!;
        if (p <= minProj + eps) startSet.push(u);
        if (p >= maxProj - eps) endSet.add(u);
    }

    // Step B: multi-source BFS with tracking
    const queue: number[] = [];
    const dist = new Map<number, number>();
    const sourceMap = new Map<number, number>(); // maps node -> originating start ID

    for (const s of startSet) {
        queue.push(s);
        dist.set(s, 0);
        sourceMap.set(s, s);
    }

    let maxDist = -1;
    let maxStart = -1;
    let maxEnd = -1;
    let remainingTargets = endSet.size;

    while (queue.length && remainingTargets > 0) {
        const u = queue.shift()!;
        const d = dist.get(u)!;

        if (endSet.has(u)) {
            if (d > maxDist) {
                maxDist = d;
                maxStart = sourceMap.get(u)!;
                maxEnd = u;
            }
            remainingTargets--;
        }

        for (const v of getNeighbors(u)) {
            if (!dist.has(v)) {
                dist.set(v, d + 1);
                sourceMap.set(v, sourceMap.get(u)!);
                queue.push(v);
            }
        }
    }

    if (maxDist === -1) throw new Error("distance not right?");

    return { distance: maxDist, start: maxStart, end: maxEnd };
}



type NoiseFn = (tBase: number) => number

function generateActivationSequence(units: UnitId[], startId: UnitId, h: HardwareInterface,
    options: {
        centralBias?: number        // default 0.8
        radiusFn?: (t: number) => number
        radiusInvFn?: (r: number) => number
        localNoise?: NoiseFn
        globalNoise?: NoiseFn
    } = {}): [Time, UnitId][] {

    const {
        centralBias = 0.8,
        radiusFn = t => t,
        radiusInvFn = r => r,
        localNoise = () => (Math.random() - 0.5) * 0.1,
        globalNoise = tBase => Math.random() - tBase
    } = options


    let cells = units.map(u => {
        let coord = h.indexToCoord.get(u)!;
        return { id: u, x: coord[0], y: coord[1] };
    })

    console.log(startId)
    let startCoord = h.indexToCoord.get(startId)!;
    const start = { id: startId, x: startCoord[0], y: startCoord[1] }
    // how can the start id not be part of the cells?
    console.log(start)

    // distances
    const distances = cells.map(c =>
        Math.hypot(c.x - start.x, c.y - start.y)
    )
    const maxD = Math.max(...distances)

    // assign times
    let activations: [Time, UnitId][] = cells.map((cell, i) => {
        const r = maxD === 0 ? 0 : distances[i] / maxD
        const tBase = radiusInvFn(r)

        const noise =
            Math.random() < centralBias
                ? localNoise(tBase)
                : globalNoise(tBase)

        const t = Math.min(1, Math.max(0, tBase + noise))
        return [t, cell.id]
    })

    // normalize so last activation is exactly at t = 1
    const maxT = Math.max(...activations.map(a => a[0]))
    activations = activations.map(([t, id]) => [t / maxT, id])

    // sort by activation time
    activations.sort((a, b) => a[0] - b[0])

    return activations
}


// let's implement a transition...


// oh I know the problem. the background isn't drawn.
// didn't I do something about this before...?

export class SnapTransition implements Transition {
    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {

        let flip = diffIndices(o1, o2, h);
        console.log(flip)
        return [new GroupAction(t, [[Action.FLIP, flip]])];


    }

}

// DITHERING IN MOTION - what does it mean?
// different effects are like... 
// how do I squeeze MORE MOTION out ofthings

export class FlipTransition implements Transition {
    // this probably needs an order as well
    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        console.log("generating flips... ", t);
        // o1 and o2 - for things not 
        // the difference is things that must get flipped.
        // everything else must stay the same
        let oddFlips = new Set(diffIndices(o1, o2, h));
        // the first flips are this, but the subsequent flips should just be the same as o1.
        let subsequent = [];
        let o2Flips = o2.draw();
        for (let i = 0; i < o2Flips.length; i++) {
            for (let j = 0; j < o2Flips[0].length; j++) {
                if (o2Flips[i][j]) {
                    subsequent.push(h.coordToIndex([j, i]));
                }
            }
        }

        // how many flips should I do?
        let flipTiming = h.actionDurations.get(Action.FLIP)!;
        let maxFlips = Math.floor(t / flipTiming);
        let oddCount = maxFlips % 2 == 0 ? maxFlips - 1 : maxFlips;
        let evenCount = maxFlips % 2 == 1 ? maxFlips : maxFlips - 1;

        let groupActions: GroupAction[] = [];

        for (let i = 0; i < oddCount; i++) {
            let time = i * flipTiming;
            console.log("time is ", time)
            let idxes = [...oddFlips];
            if (i != 0) {
                idxes = subsequent;
            }
            let action = new GroupAction(time, [[Action.FLIP, idxes]])
            groupActions.push(action);
        }

        return groupActions;
        // one extra at the end 
    }
    // just keep flipping
}



export class KeepFlippingTransition implements Transition {
    // this probably needs an order as well
    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        console.log("generating flips... ", t);
        // o1 and o2 - for things not 
        // the difference is things that must get flipped.
        // everything else must stay the same
        let oddFlips = new Set(diffIndices(o1, o2, h));
        // the first flips are this, but the subsequent flips should just be the same as o1.
        let subsequent = [];
        let o2Flips = o2.draw();
        for (let i = 0; i < o2Flips.length; i++) {
            for (let j = 0; j < o2Flips[0].length; j++) {
                if (o2Flips[i][j]) {
                    subsequent.push(h.coordToIndex([j, i]));
                }
            }
        }

        // how many flips should I do?
        let flipTiming = h.actionDurations.get(Action.FLIP)!;
        let maxFlips = Math.floor(t / flipTiming);
        let oddCount = maxFlips % 2 == 0 ? maxFlips - 1 : maxFlips;

        let groupActions: GroupAction[] = [];

        for (let i = 0; i < oddCount; i++) {
            let time = i * flipTiming;
            console.log("time is ", time)
            
            let idxes = subsequent;

            if (i == 1) {
                // oh wait... this actually depends on what colour it is.
                // one of these depends on having odd flips the other even maybe
                idxes = idxes.concat([...oddFlips]);
            }
            let action = new GroupAction(time, [[Action.FLIP, idxes]])
            groupActions.push(action);
        }

        return groupActions;
        // one extra at the end 
    }
    // just keep flipping
}


export class OffsetFlipImage implements Transition {
    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        // okay:
        // I'm going to flip everything, but I'm going to flip the off ones at a slight offset 
        let oddFlips = new Set(diffIndices(o1, o2, h));
        // the first flips are this, but the subsequent flips should just be the same as o1.
        let subsequent = [];
        let others = [];
        let o2Flips = o2.draw();
        for (let i = 0; i < o2Flips.length; i++) {
            for (let j = 0; j < o2Flips[0].length; j++) {
                if (o2Flips[i][j]) {
                    subsequent.push(h.coordToIndex([i, j]));
                } else {
                    others.push(h.coordToIndex([i, j]));
                }
            }
        }

        console.log(others)

        // how many flips should I do?
        let flipTiming = h.actionDurations.get(Action.FLIP)!;
        let maxFlips = Math.floor(t / flipTiming);
        let oddCount = maxFlips % 2 == 0 ? maxFlips - 1 : maxFlips;
        let evenCount = maxFlips % 2 == 1 ? maxFlips : maxFlips - 1;
        let delta = flipTiming / 2;
        let groupActions: GroupAction[] = [];

        for (let i = 0; i < oddCount; i++) {
            let time = i * flipTiming;
            console.log("time is ", time)
            let idxes = [...oddFlips];
            if (i != 0) {
                idxes = subsequent;
            }
            let action = new GroupAction(time, [[Action.FLIP, idxes]])
            groupActions.push(action);
            // let's push another one that's slightly offset!
            if (i != 0) {
                groupActions.push(new GroupAction(time + delta, [[Action.FLIP, [...others]]]));
            }
        }

        return groupActions;
        // one extra at the end 
    }
    // just keep flipping
}

export class AndThenFlipTo implements Transition {
    first: GroupAction[];

    constructor(first: GroupAction[]) {
        this.first = first;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // first take this and use the transition to compute the states of things involved.
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with hardware");
        }        

        let simUnits: Map<number, SplitflapUnit> = new Map(h.units.map(u => [u.id, (u as SplitflapUnit).clone()]));
        // 
        // just count the number of flips... 
        for (let ga of this.first) {
            for (let subaction of ga.actions) {
                let action = subaction[0];
                let units = subaction[1];
                for (let unitId of units) {
                    let simUnit = simUnits.get(unitId)!;
                    let cur = simUnit.currentIndex;
                     
                    let numStates = simUnit.states.find(s => s[0] == action)![1].length;
                    simUnits.get(unitId)!.currentIndex = (cur + 1) % numStates;
                }
            }

        }

        console.log([...simUnits.values().map(s => s.currentIndex)])
        // console.log([...simUnits.values().map(s => s.states[0][1][s.currentIndex])])

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = [...simUnits.values()];

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        let unitOrder: number[] = units.map(u => u.id);
        d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));
        let targets = d2AsUnits.map(c => new SplitflapState(`${c[1]}`));
        console.log(d2AsUnits);

        const schedule = new Map<UnitId, Time[]>();
        const finishBuckets = new Map<Time, UnitId[]>();
        const dt = 1 / h.actionDurations.get(Action.FLIP)!;

        for (let i = 0; i < units.length; i++) {
            let unitId = units[i].id;
            let currentStateUnit = simUnits.get(unitId);
            // console.log(currentStateUnit, targets[i])
            const flips = h.computeFlipDistance(currentStateUnit as SplitflapUnit, targets[i]);
            const times: Time[] = [];

            for (let i = 0; i < flips; i++) {
                times.push(i * dt);
            }

            schedule.set(unitId, times);

            if (times.length === 0) continue;

            const finishTime = times[times.length - 1];

            if (!finishBuckets.has(finishTime)) {
                finishBuckets.set(finishTime, []);
            }
            finishBuckets.get(finishTime)!.push(unitId);
        }

        console.log(schedule)
        return buildTimeline(schedule);

        // below if you want to sync ending 
         // this is going to be the target set, but I need to order it in terms of my units. 
        // let d2: Colour[][] = o2.draw();

        // let units = [...simUnits.values()];

        // let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        // let unitOrder: number[] = units.map(u => u.id);
        // d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));
        // let targets = d2AsUnits.map(c => new SplitflapState(`${c[1]}`));
        // console.log(d2AsUnits)

        // const schedule = new Map<UnitId, Time[]>();
        // const dt = 1 / h.actionDurations.get(Action.FLIP)!;
        // console.log(dt)

        // const maxFlips = Math.max(
        //     ...units.map((u, i) => h.computeFlipDistance(u as SplitflapUnit, targets[i]))
        // );

        // const endTime = maxFlips * dt;

        // for (let i = 0; i < units.length; i++) {
        //     let unit = units[i]
        //     const flips = h.computeFlipDistance(unit as SplitflapUnit, targets[i]);
        //     const startTime = endTime - flips * dt;
        //     const times: Time[] = [];

        //     for (let i = 0; i < flips; i++) {
        //         times.push(startTime + i * dt);
        //     }

        //     schedule.set(unit.id, times);
        // }

        // return buildTimeline(schedule);
    }

}

export class StochasticTransition implements Transition {
    order: GridOrder;
    // startingId: UnitId;

    constructor(order: GridOrder) {
        this.order = order;
    }

    // I want to give an ordering to the 
    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        let unitsToFlap = diffIndices(o1, o2, h);

        let [grid, x, y] = generateMaskFromCoords(unitsToFlap, h);
        console.log("generated circle grid is", grid);
        // does it have something to do with offsetting here? 
        let [timeGrid, times] = StutterOrder(this.order)(grid as boolean[][], (i: [number, number]) => h.coordToIndex(i)!);

        console.log(timeGrid, times)
        let actions: GroupAction[] = []

        for (let t of times) {
            let units = timeGrid.map((r, ri) => r.reduce((acc: number[], c: number, ci: number) => {
                if (c == t) {
                    // acc.push(h.coordToIndex([ci, ri]));
                    acc.push(h.coordToIndex([ci + (x as number), ri + (y as number)]));
                }

                return acc;
            }, [] as number[])).flat();

            console.log(units)
            actions.push(new GroupAction(t, [[Action.FLIP, units]]));
        }

        return actions;
    }


}

export let generateMaskFromCoords = (units: UnitId[], h: HardwareInterface) => {
    if (units.length === 0) return [[], 0, 0] as [boolean[][], number, number];
    let coords = [...units].map(u => h.indexToCoord.get(u)!);
    console.log(coords)
    console.log(units);
    console.log(h.indexToCoord);

    let minX = Math.min(...coords.map(u => u[0]))
    let maxX = Math.max(...coords.map(u => u[0]))
    let minY = Math.min(...coords.map(u => u[1]))
    let maxY = Math.max(...coords.map(u => u[1]))

    let spanX = maxX - minX;
    let spanY = maxY - minY;

    let grid = [...new Array(spanY + 1)].map(_ => new Array(spanX + 1).map(_ => false));
    console.log(spanX, spanY, minX, minY)
    console.log(coords)
    coords.forEach(c => {
        let x = c[0] - minX;
        let y = c[1] - minY;
        // console.log(x, y)
        grid[y][x] = true;
    })

    return [grid, minX, minY];
}

export class OneByOne implements Transition {
    order: GridOrder;

    // use the order and highlight only the elements at this time

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // What I should do is: 
        // establish frames that units are going to start flipping FASTER/SLOWER (let's say slower.)
        let flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        let [mask, x, y] = generateMaskFromCoords(flip, h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);

        console.log(maskTime)
        let result = [];
        const rows = maskTime.length;
        const cols = maskTime[0].length;

        const frameMap = new Map<number, UnitId[]>();

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                if (frame === -1 || frame === undefined) continue;

                let id = h.coordToIndex([c + (x as number), r + (y as number)]);


                if (!frameMap.has(frame)) {
                    frameMap.set(frame, []);
                }

                frameMap.get(frame)!.push(id);
            }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);

        let flipTime = h.actionDurations.get(Action.FLIP)!;
        let currentTime: Time = 0;
        let prevFlips = [];

        for (const frame of allFrames) {
            const activeUnits = new Set(frameMap.get(frame)!);
            prevFlips = [...activeUnits];

            currentTime += flipTime;

            result.push(new GroupAction(currentTime, [[Action.FLIP, [...activeUnits, ...prevFlips]]]))

        }

        return result;


    }
}


export class LayerForeBackTransition implements Transition {
    order1: GridOrder;
    order2: GridOrder;
    background: Target;
    transition1: Transition;
    transition2: Transition;
    
    constructor(order1: GridOrder, order2: GridOrder, background: Target, transition1: Transition, transition2: Transition) {
        this.order1 = order1;
        this.order2 = order2;
        this.background = background;
        this.transition1 = transition1;
        this.transition2 = transition2;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // here's the thing... 
        // we need to make it so that the orders don't conflict.
        // effect one should be implicitly in front 
        // so... how do we handle this?
        // also how does each object work?
        
        // okay, idea is: the actual image is taking predence, so generated with transition1
        // background image is whole thing
        // so, evict the order with 1

        let flip = diffIndices(o1, o2, h);
        // let [mask, x, y] = generateMaskFromCoords(flip, h);
        // let [maskTime, times] = this.order1.applyMask(mask as boolean[][]);

        
        let t1 = this.transition1.generateGroupActions(o1, o2, t, h);
        // this shouldn't be o1, o2...
        let t2 = this.transition2.generateGroupActions(new PixelArtTarget([], ""), this.background, t, h);

        // remove t2 according to t1
        // where does it actually come from?
        t2 = t2.map(ga => new GroupAction(ga.tPlus + 1, ga.actions.map(a => [a[0], a[1].filter(e => !flip.includes(e))])));
        t2 = t2.filter(ga => ga.actions.every(a => a[1].length != 0));

        let all = t1.concat(t2);
        all.sort((ga, gb) => ga.tPlus - gb.tPlus);

        console.log(all);
        console.log(flip);
        return all;
    }
}




export class OneByOneKeepFlipping implements Transition {
    order: GridOrder;

    // use the order and highlight only the elements at this time

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        const diffSet = new Set(flip);
        let [mask, x, y] = generateMaskFromCoords(flip, h);
        let [maskTime] = this.order.applyMask(mask as boolean[][]);

        const result: GroupAction[] = [];
        const rows = maskTime.length;
        const cols = maskTime[0].length;

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(frame)) frameMap.set(frame, []);
                frameMap.get(frame)!.push(id);
            }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const flipTime = h.actionDurations.get(Action.FLIP)!;
        let currentTime: Time = 0;
        let prevFlips: UnitId[] = [];

        for (const frame of allFrames) {
            if (frame === -1 || frame === undefined) continue;
            const activeUnits = new Set(frameMap.get(frame)!);
            currentTime += flipTime;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...activeUnits, ...prevFlips]]]));
            prevFlips = prevFlips.concat([...activeUnits]);
        }

        while (currentTime < t) {
            currentTime += flipTime;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...prevFlips]]]));
        }

        // Post-process: for each unit, count total flips and remove the last one if parity is wrong.
        // Diff units must end with an odd count; non-diff units must end with an even count.
        const unitLastGA = new Map<UnitId, number>(); // unit -> index of its last GroupAction
        for (let gi = 0; gi < result.length; gi++) {
            const flipAction = result[gi].actions.find(a => a[0] === Action.FLIP);
            if (!flipAction) continue;
            for (const uid of flipAction[1]) unitLastGA.set(uid, gi);
        }

        const flipCountMap = new Map<UnitId, number>();
        for (let gi = 0; gi < result.length; gi++) {
            const flipAction = result[gi].actions.find(a => a[0] === Action.FLIP);
            if (!flipAction) continue;
            for (const uid of flipAction[1])
                flipCountMap.set(uid, (flipCountMap.get(uid) ?? 0) + 1);
        }

        for (const [uid, count] of flipCountMap) {
            const wantOdd = diffSet.has(uid);
            const isOdd = count % 2 === 1;
            if (wantOdd !== isOdd) {
                const lastGAIdx = unitLastGA.get(uid)!;
                const flipAction = result[lastGAIdx].actions.find(a => a[0] === Action.FLIP)!;
                const idx = flipAction[1].indexOf(uid);
                if (idx !== -1) flipAction[1].splice(idx, 1);
            }
        }

        // Drop any GroupActions whose FLIP list is now empty.
        return result.filter(ga => ga.actions.some(a => a[0] !== Action.FLIP || a[1].length > 0));
    }
}

// Like OneByOneKeepFlipping but the gaps between successive units joining decrease over time
// (early units have large gaps before the next unit joins; later units join in rapid succession).
// The easeExponent controls how strongly the acceleration is applied (higher = faster buildup).
export class AcceleratingCascadeTransition implements Transition {
    constructor(
        private readonly order: GridOrder,
        private readonly easeExponent: number = 1.3,
    ) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        const diffSet = new Set(flip);
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0].length;
        const frameMap = new Map<number, UnitId[]>();

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                if (frame === -1 || frame === undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(frame)) frameMap.set(frame, []);
                frameMap.get(frame)!.push(id);
            }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const n = allFrames.length;
        const flipTime = h.actionDurations.get(Action.FLIP)!;

        // Ease-out curve: start times are spread wide early, compressed late.
        // Frame i's join tick = floor(easeOut(i/(n-1)) * t), rounded to a flip-tick boundary.
        const joinTicks = allFrames.map((_, i) => {
            const xNorm = n <= 1 ? 0 : i / (n - 1);
            const eased = 1 - Math.pow(1 - xNorm, this.easeExponent);
            const rawTime = eased * t;
            return Math.max(flipTime, Math.floor(rawTime / flipTime) * flipTime);
        });

        // For every global flip tick, accumulate all units that have already joined.
        const timeToUnits = new Map<number, UnitId[]>();
        for (let i = 0; i < allFrames.length; i++) {
            const units = frameMap.get(allFrames[i])!;
            for (let tick = joinTicks[i]; tick <= t; tick += flipTime) {
                if (!timeToUnits.has(tick)) timeToUnits.set(tick, []);
                timeToUnits.get(tick)!.push(...units);
            }
        }

        const sortedTicks = Array.from(timeToUnits.keys()).sort((a, b) => a - b);
        const result: GroupAction[] = sortedTicks.map(tick =>
            new GroupAction(tick, [[Action.FLIP, timeToUnits.get(tick)!]])
        );

        // Parity fix: diff units must end with an odd total flip count.
        const unitLastGA = new Map<UnitId, number>();
        const flipCountMap = new Map<UnitId, number>();
        for (let gi = 0; gi < result.length; gi++) {
            const fa = result[gi].actions.find(a => a[0] === Action.FLIP);
            if (!fa) continue;
            for (const uid of fa[1]) {
                unitLastGA.set(uid, gi);
                flipCountMap.set(uid, (flipCountMap.get(uid) ?? 0) + 1);
            }
        }
        for (const [uid, count] of flipCountMap) {
            const wantOdd = diffSet.has(uid);
            if ((count % 2 === 1) !== wantOdd) {
                const fa = result[unitLastGA.get(uid)!].actions.find(a => a[0] === Action.FLIP)!;
                const idx = fa[1].indexOf(uid);
                if (idx !== -1) fa[1].splice(idx, 1);
            }
        }

        return result.filter(ga => ga.actions.some(a => a[0] !== Action.FLIP || a[1].length > 0));
    }
}

// Flips each order-ranked group according to a repeating beat pattern.
// beat = interval(s) in ticks between successive groups; a single number is treated as [n].
// The pattern cycles: group i fires after beat[i % beat.length] ticks from the previous group.
// The t parameter passed to generateGroupActions is ignored — the beat controls timing.
export class BeatTransition implements Transition {
    private readonly pattern: number[];

    constructor(
        private readonly order: GridOrder,
        beat: number | number[],
    ) {
        this.pattern = Array.isArray(beat) ? beat : [beat];
    }

    generateGroupActions = (o1: Target, o2: Target, _t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0].length;
        const frameMap = new Map<number, UnitId[]>();

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                if (frame === -1 || frame === undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(frame)) frameMap.set(frame, []);
                frameMap.get(frame)!.push(id);
            }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);

        let time = 0;
        return allFrames.map((frame, i) => {
            const ga = new GroupAction(time, [[Action.FLIP, frameMap.get(frame)!]]);
            time += this.pattern[i % this.pattern.length];
            return ga;
        });
    }
}

export class OneByOneFlipAll implements Transition {
    order: GridOrder;
    // When true: only diffIndices(o1,o2) units follow the order;
    // remaining o2-on units (already on) start immediately (AllAtOnce).
    diffOrderOnly: boolean = false;

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const b = o2.draw();
        const allOnIds: UnitId[] = [];
        for (let r = 0; r < b.length; r++)
            for (let c = 0; c < b[r].length; c++)
                if (b[r][c]) allOnIds.push(h.coordToIndex([c, r]));

        let orderedIds: UnitId[];
        let immediateIds: UnitId[];

        if (this.diffOrderOnly) {
            const diffSet = new Set(diffIndices(o1, o2, h));
            orderedIds   = allOnIds.filter(id =>  diffSet.has(id));
            immediateIds = allOnIds.filter(id => !diffSet.has(id));
        } else {
            orderedIds   = allOnIds;
            immediateIds = [];
        }

        const frameMap = new Map<number, UnitId[]>();
        if (orderedIds.length > 0) {
            const [mask, x, y] = generateMaskFromCoords(orderedIds, h) as [boolean[][], number, number];
            const [maskTime] = this.order.applyMask(mask);
            const rows = maskTime.length;
            const cols = maskTime[0]?.length ?? 0;
            for (let r = 0; r < rows; r++)
                for (let c = 0; c < cols; c++) {
                    const frame = maskTime[r][c];
                    const id = h.coordToIndex([c + x, r + y]);
                    if (!frameMap.has(frame)) frameMap.set(frame, []);
                    frameMap.get(frame)!.push(id);
                }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const flipTime = h.actionDurations.get(Action.FLIP)!;
        let currentTime: Time = 0;
        let prevFlips: UnitId[] = [];
        const result: GroupAction[] = [];

        if (immediateIds.length > 0) {
            currentTime += flipTime;
            result.push(new GroupAction(currentTime, [[Action.FLIP, immediateIds]]));
            prevFlips = [...immediateIds];
        }

        for (const frame of allFrames) {
            if (frame === -1 || frame === undefined) continue;
            const activeUnits = new Set(frameMap.get(frame)!);
            currentTime += flipTime;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...activeUnits, ...prevFlips]]]));
            prevFlips = prevFlips.concat([...activeUnits]);
        }

        while (currentTime < t) {
            currentTime += flipTime;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...prevFlips]]]));
        }

        return result;
    }
}


export class WaveTransition3D implements Transition {
    order: GridOrder;

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        // how many steps do I get though?
        // let flipTiming = h.actionDurations.get(Action.FLIP)!;
        let projection = (h as FlipdotSimHardware).simulation.getProjectionFor3DHardware([0, 0, -1])!;
        console.log(projection)
        let unitsToFlap = new Set(diffIndices(o1, o2, h));

        let [grid, x, y] = generateMaskFromCoords([...unitsToFlap], h);

        let [timeGrid, times] = this.order.applyMask(grid as boolean[][]);
        // I need to remember that the SHAPE INDEX != global index! 
        console.log(timeGrid, times);


        let projFunction = (i: [number, number]) => projection[i[1]][i[0]]!;
        let timeFunction = this.order.getTimeFunction(timeGrid, projFunction);


        let actions: GroupAction[] = [];

        let unitsSoFar: Set<UnitId> = new Set();

        // maybe ti should give you a time list ike Adriana suggested 
        for (let ti = 0; ti < times.length; ti += 1) {
            let time = times[ti];

            let draw = new Set(timeFunction(time));

            let update = draw.difference(unitsSoFar);
            unitsSoFar = unitsSoFar.union(update);
            console.log(update)
            let updateList = [...update].map(c => h.coordToIndex([h.indexToCoord.get(c)![0] + (x as number), h.indexToCoord.get(c)![1] + (y as number)]));
            let action = new GroupAction(time, [[Action.FLIP, updateList]]);

            actions.push(action);
        }


        console.log(actions)
        return actions;

    }
}

// Far edge (max order value): flips at T/3, 2T/3, T.
// Rest of diff units: flip once at T - flipTime.
export class FarEdgeTripleTransition implements Transition {
    constructor(private readonly order: GridOrder) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];

        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < maskTime.length; r++) {
            for (let c = 0; c < maskTime[r].length; c++) {
                const val = maskTime[r][c];
                if (val < 0) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(val)) frameMap.set(val, []);
                frameMap.get(val)!.push(id);
            }
        }

        const sortedVals = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const maxVal = sortedVals[sortedVals.length - 1];

        const farEdge = frameMap.get(maxVal)!;
        const farEdgeSet = new Set(farEdge);
        const rest = flip.filter(id => !farEdgeSet.has(id));

        const result: GroupAction[] = [
            new GroupAction(t / 3,     [[Action.FLIP, farEdge]]),
            new GroupAction(2 * t / 3, [[Action.FLIP, farEdge]]),
            new GroupAction(t,         [[Action.FLIP, farEdge]]),
        ];
        const flipTime = h.actionDurations.get(Action.FLIP) ?? 1;
        if (rest.length > 0) {
            result.push(new GroupAction(t - flipTime, [[Action.FLIP, rest]]));
        }
        return result.sort((a, b) => (a.tPlus as number) - (b.tPlus as number));
    };
}

export class WaveTransition implements Transition {
    order: GridOrder;

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        // how many steps do I get though?
        // let flipTiming = h.actionDurations.get(Action.FLIP)!;

        let unitsToFlap = new Set(diffIndices(o1, o2, h));
        if (unitsToFlap.size === 0) return [];
        console.log(frameDisplay(o1.draw()))
        console.log(frameDisplay(o2.draw()))

        let [grid, x, y] = generateMaskFromCoords([...unitsToFlap], h);

        let [timeGrid, times] = this.order.applyMask(grid as boolean[][]);
        // I need to remember that the SHAPE INDEX != global index! 
        console.log(timeGrid, times);
        let timeFunction = this.order.getTimeFunction(timeGrid, i => h.coordToIndex(i));


        let actions: GroupAction[] = [];

        let unitsSoFar: Set<UnitId> = new Set();

        // maybe ti should give you a time list ike Adriana suggested 
        for (let ti = 0; ti < times.length; ti += 1) {
            let time = times[ti];

            let draw = new Set(timeFunction(time));

            let update = draw.difference(unitsSoFar);
            unitsSoFar = unitsSoFar.union(update);
            console.log(update)
            let updateList = [...update].map(c => h.coordToIndex([h.indexToCoord.get(c)![0] + (x as number), h.indexToCoord.get(c)![1] + (y as number)]));
            let action = new GroupAction(time, [[Action.FLIP, updateList]]);

            actions.push(action);
        }


        console.log(actions)
        return actions;

    }
}

// Like WaveTransition but normalizes the order's time values into [0, t]:
// shifts so the first flip starts at tick 0 and scales so the last flip lands at tick t.
export class FittedWaveTransition implements Transition {
    constructor(private order: GridOrder) {}

    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        const unitsToFlap = new Set(diffIndices(o1, o2, h));
        if (unitsToFlap.size === 0) return [];
        const [grid, x, y] = generateMaskFromCoords([...unitsToFlap], h);
        const [timeGrid, times] = this.order.applyMask(grid as boolean[][]);
        const timeFunction = this.order.getTimeFunction(timeGrid, i => h.coordToIndex(i));

        if (times.length === 0) return [];

        const minTime = times[0];
        const maxTime = times[times.length - 1];
        const span = maxTime - minTime || 1;

        const actions: GroupAction[] = [];
        let unitsSoFar: Set<UnitId> = new Set();

        for (const time of times) {
            const scaled = Math.min(Math.floor(((time - minTime) / span) * t), t - 1);
            const draw = new Set(timeFunction(time));
            const update = draw.difference(unitsSoFar);
            unitsSoFar = unitsSoFar.union(update);
            const updateList = [...update].map(c =>
                h.coordToIndex([h.indexToCoord.get(c)![0] + (x as number), h.indexToCoord.get(c)![1] + (y as number)])
            );
            actions.push(new GroupAction(scaled, [[Action.FLIP, updateList]]));
        }

        return actions;
    }
}

// A propagating "pulse" wave: each cell in the diff between o1 and o2 turns
// on at the time the order assigns it, then turns back off `pulseDuration`
// ticks later. The pattern loops back-to-back for as long as the duration
// `t` allows, so the pulse keeps sweeping across the shape.
//
// Using the diff (instead of just o2's active cells) routes through
// `diffIndices`, which compares cells with `!==` — that correctly handles
// PixelArtTarget grids where every cell holds a truthy string ('X' for
// foreground, ' ' for default) and a naive `if (row[c])` would treat
// everything as active.
export class PulseTransition implements Transition {
    order: GridOrder;
    pulseDuration: number;

    constructor(order: GridOrder, pulseDuration: number = 1) {
        this.order = order;
        this.pulseDuration = pulseDuration;
    }

    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        const activeIds = diffIndices(o1, o2, h);
        if (activeIds.length === 0) return [];

        // Order acts on the bounding-box mask of the active cells.
        const [mask, x, y] = generateMaskFromCoords(activeIds, h);
        const [timeGrid, times] = this.order.applyMask(mask as boolean[][]);
        if (times.length === 0) return [];

        const xOff = x as number;
        const yOff = y as number;
        const maxTime = times[times.length - 1];
        // One pulse cycle ends when the last cell's off-flip fires. Next
        // cycle's on-wave starts at exactly that tick, so cycles tile
        // seamlessly. Guard against degenerate 0-length cycles.
        const cycleLength = Math.max(1, maxTime + this.pulseDuration);

        // Bucket every (time → unit) event so flips happening at the same
        // tick across different cells / cycles collapse into one GroupAction.
        const eventMap = new Map<number, UnitId[]>();
        const push = (time: number, id: UnitId) => {
            let bucket = eventMap.get(time);
            if (!bucket) {
                bucket = [];
                eventMap.set(time, bucket);
            }
            bucket.push(id);
        };

        for (let cycleStart = 0; cycleStart < t; cycleStart += cycleLength) {
            for (let r = 0; r < timeGrid.length; r++) {
                const row = timeGrid[r];
                for (let c = 0; c < row.length; c++) {
                    const cellTime = row[c];
                    if (cellTime < 0) continue;
                    const id = h.coordToIndex([c + xOff, r + yOff]);
                    push(cycleStart + cellTime, id);
                    push(cycleStart + cellTime + this.pulseDuration, id);
                }
            }
        }

        const actions: GroupAction[] = [];
        const sortedTimes = [...eventMap.keys()].sort((a, b) => a - b);
        for (const time of sortedTimes) {
            actions.push(new GroupAction(time, [[Action.FLIP, eventMap.get(time)!]]));
        }
        return actions;
    }
}


// export class WaveTransitionOld implements Transition {
//     dir: [number, number];
//     direction: (t: Time) => number[];
//     // I guess a time vector field?
//     start: UnitId

//     // how do I specify this.........
//     constructor(direction: (t: Time) => number[], dir: [number, number], start: UnitId) {
//         this.direction = direction;
//         this.dir = dir;
//         this.start = start;
//     }


//     generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
//         // how many steps do I get though?
//         // let flipTiming = h.actionDurations.get(Action.FLIP)!;

//         console.log(o1.draw())
//         console.log(o2.draw())
//         let unitsToFlap = new Set(diffIndices(o1, o2, h));
//         console.log(unitsToFlap);
//         // let steps = t / flipTiming;
//         // what's the "width" of the units, so to speak?

//         let first = this.direction(0);
//         let last = this.direction(1);

//         // console.log(first);
//         // console.log(last);
//         let maxDistance2 = maxL1Distance(first, last, h);
//         // TODO: max distance actually depends on the drawing shape

//         let max = maxDirectionalGraphDistance([...unitsToFlap], (i: number) => h.indexToCoord.get(i)!, h.unitAdjacency, this.dir)!

//         // let maxDistance = 5
//         console.log("max dist is", max, maxDistance2)
//         // TODO: why isn't it the full 15 frames? 

//         // you know what forget it. I'm calling this function again.
//         // TODO: OPTIMIZE/DECIDE WHERE THIS SHOULD LIVE!
//         let fn = generateDirection(this.start, this.dir, h);
//         let smallest = fn.timeOf(max.start)!;
//         let largest = fn.timeOf(max.end)!;
//         // console.log(`min is ${max.start} at time ${smallest}, max is ${max.end} at time ${largest}, giving ${smallest-largest} maxDistance2);

//         // let maxDistance = largest - smallest;
//         let maxDistance = max.distance

//         // in the time that I have, how much distance must I cover? 
//         let timePerRow = maxDistance / t; // number of rows divided by time
//         // TODO: time should actually only start AT the first unit... 
//         console.log(timePerRow)

//         let actions: GroupAction[] = [];

//         let unitsSoFar: Set<UnitId> = new Set();

//         for (let time = 0; time < t; time += timePerRow) {

//             // now we are going to make each step with time
//             // drawFrame(rectSize, [, ], hardware);

//             // time is from 0 to 1
//             // console.log("bbbbb")
//             let unitsPassedOver = new Set(this.direction(time / t));
//             console.log(unitsPassedOver)
//             let draw = unitsPassedOver.intersection(unitsToFlap);
//             console.log(unitsToFlap)
//             console.log(draw);

//             let update = draw.difference(unitsSoFar);
//             unitsSoFar = unitsSoFar.union(update);
//             let action = new GroupAction(time, [[Action.FLIP, [...update]]]);

//             actions.push(action);
//         }


//         console.log(actions)
//         return actions;

//     }

//     // what's the difference between effect and transition?
//     // transiton can perform 
// }


export class CascadeImage implements Transition {

    order: GridOrder;

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // What I should do is: 
        // establish frames that units are going to start flipping FASTER/SLOWER (let's say slower.)

        let flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        let [mask, x, y] = generateMaskFromCoords(flip, h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);

        console.log(maskTime)
        let result = [];
        const rows = maskTime.length;
        const cols = maskTime[0].length;

        // Flatten grid → unit IDs
        const unitIds: UnitId[] = h.units.map(i => i.id);
        const frameMap = new Map<number, UnitId[]>();

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                if (frame === -1 || frame === undefined) continue;

                let id = h.coordToIndex([c + (x as number), r + (y as number)]);

                if (!frameMap.has(frame)) {
                    frameMap.set(frame, []);
                }

                frameMap.get(frame)!.push(id);
            }
        }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);

        let flipTime = h.actionDurations.get(Action.FLIP)! * 3;
        console.log("flip time is", flipTime)
        let currentTime: Time = 0;

        for (const frame of allFrames) {
            const activeUnits = new Set(frameMap.get(frame)!);

            console.log("active units are", activeUnits)
            const backgroundUnits = unitIds.filter(u => !activeUnits.has(u));

            // 4 ticks per frame
            for (let tick = 0; tick < 4; tick++) {
                const actions: [Action, UnitId[]][] = [];

                // Background always flips
                if (backgroundUnits.length > 0) {
                    actions.push([Action.FLIP, backgroundUnits]);
                }

                // Active flips only on ticks 0 and 2 (half speed)
                if ((tick === 0 || tick === 2) && activeUnits.size > 0) {
                    actions.push([Action.FLIP, Array.from(activeUnits)]);
                }

                result.push(new GroupAction(currentTime, actions));
                currentTime += flipTime;
            }
        }

        // Tile the generated pattern until t is reached
        const period = currentTime;
        if (period > 0) {
            const firstPass = [...result];
            let offset = period;
            while (offset < t) {
                result.push(...delayGroupActions(firstPass, offset));
                offset += period;
            }
            result = result.filter(ga => ga.tPlus < t);
        }

        return result;


    }
}

export class MotionImage implements Transition {
    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // okay:
        // I'm going to flip everything, but I'm going to flip the off ones at a slight offset 
        let oddFlips = new Set(diffIndices(o1, o2, h));
        // the first flips are this, but the subsequent flips should just be the same as o1.
        let subsequent = [];
        let others = [];
        let o2Flips = o2.draw();
        for (let i = 0; i < o2Flips.length; i++) {
            for (let j = 0; j < o2Flips[0].length; j++) {
                if (o2Flips[i][j]) {
                    subsequent.push(h.coordToIndex([i, j]));
                } else {
                    // console.log(i, j)
                    others.push(h.coordToIndex([i, j]));
                }
            }
        }

        console.log(subsequent)
        console.log(others)

        // how many flips should I do?
        let flipTiming = h.actionDurations.get(Action.FLIP)! * 3;
        console.log(flipTiming)
        let maxFlips = Math.floor(t / flipTiming);
        let oddCount = maxFlips % 2 == 0 ? maxFlips - 1 : maxFlips;
        let evenCount = maxFlips % 2 == 1 ? maxFlips : maxFlips - 1;
        let delta = flipTiming / 2;
        let groupActions: GroupAction[] = [];

        console.log(oddCount)
        for (let i = 0; i < oddCount; i++) {
            let time = i * flipTiming;
            console.log("time is ", time)
            let idxes = [...oddFlips];
            if (i != 0) {
                idxes = subsequent;
            }
            let action = new GroupAction(time, [[Action.FLIP, idxes]])
            groupActions.push(action);
            // let's push another one that's slightly offset!
            if (i != 0) {
                // groupActions = groupActions.concat([...new Array(180).keys()].map(i => new GroupAction(t / 180 * i + time + delta, [[Action.INCREMENT, [...others]]])));

                groupActions.push(new GroupAction(time + delta, [[Action.FLIP, [...others]]]));
            }
        }

        console.log(groupActions)
        return groupActions;
        // one extra at the end 

    }
}


export class OverrotateRevealTransition implements Transition {
    order: GridOrder;
    overrotateAt: (unit: UnitId) => Time = _ => 0.8;
    overrotateDeg: (unit: UnitId) => number = _ => 15;

    constructor(order: GridOrder = new AllAtOnce()) {
        // todo: this order actually specifies the beginning time.
        this.order = order;
    }

    // wavefront target -> it's a pixel path
    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {

        let flip = diffIndices(o1, o2, h);

        // hmm... annoying
        let [mask, x, y] = generateMaskFromCoords(flip, h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);
        // I need to actually generate enough of these that this flips 180 in the specified target duration
        // or put another way.... it's 180 at the time.
        console.log(o1.draw(), o2.draw())
        console.log(flip)
        // but I can't generate the state.... 

        // this is the way to rotate, but what I need to do is like, reach


        let groupActions: Map<number, GroupAction> = new Map();
        for (let id of flip) {
            let ora = this.overrotateAt(id);
            let ord = this.overrotateDeg(id);

            // all of these should be offset by the starting time according to the order
            let coord = h.indexToCoord.get(id)!;
            console.log(coord, maskTime)
            let startAtTime = maskTime[coord[1] - (y as number)][coord[0] - (x as number)];
            let reachBy = t * ora;
            let overrotateDuration = t * (1 - ora) / 2;
            let startToReturn = reachBy + overrotateDuration;

            console.log(ora, ord)
            console.log(t, reachBy, startToReturn);

            // so first, generate the initial rotation
            [...new Array(180).keys()].forEach(i => {
                let time = reachBy / 180 * i + startAtTime;
                let ga = groupActions.has(time) ? groupActions.get(time)! : new GroupAction(time, [[Action.INCREMENT, []]]);
                // maybe I should use the multiplicity feature
                if (ga.actions.find(a => a[0] == Action.INCREMENT) == undefined) {
                    ga.actions.push([Action.INCREMENT, []]);
                }
                ga.actions.find(a => a[0] == Action.INCREMENT)![1].push(id);

                groupActions.set(time, ga);
            });

            // don't need zero
            // how long does it take to rotate one degree? well, I have overotateDuration time to do it. 
            [...new Array(ord - 1).keys()].map(i => i + 1).forEach(i => {
                let time = reachBy + (overrotateDuration / ord) * i + startAtTime;
                let ga = groupActions.has(time) ? groupActions.get(time)! : new GroupAction(time, [[Action.INCREMENT, []]]);
                // maybe I should use the multiplicity feature
                if (ga.actions.find(a => a[0] == Action.INCREMENT) == undefined) {
                    ga.actions.push([Action.INCREMENT, []]);
                }
                ga.actions.find(a => a[0] == Action.INCREMENT)![1].push(id);

                groupActions.set(time, ga);
            });
            // omg lol I can't rotate back? 
            // don't need zero either
            [...new Array(ord - 1).keys()].map(i => i + 1).forEach(i => {
                let time = startToReturn + (overrotateDuration / ord) * i + startAtTime;
                let ga = groupActions.has(time) ? groupActions.get(time)! : new GroupAction(time, [[Action.DECREMENT, []]]);
                // maybe I should use the multiplicity feature
                if (ga.actions.find(a => a[0] == Action.DECREMENT) == undefined) {
                    ga.actions.push([Action.DECREMENT, []]);
                }
                ga.actions.find(a => a[0] == Action.DECREMENT)![1].push(id);
                groupActions.set(time, ga);
            });

        }

        let actions = [...groupActions.values()];
        actions.sort((a, b) => a.tPlus - b.tPlus);
        return actions;

    }
}



// TODO: make thinking systematic
// improve way to specify brixel positions 

export class RotateRevealTransition implements Transition {
    order: GridOrder;

    constructor(order: GridOrder = new AllAtOnce()) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {

        let flip = diffIndices(o1, o2, h);
        // I need to actually generate enough of these that this flips 180 in the specified target duration
        // or put another way.... it's 180 at the time.
        console.log(o1.draw(), o2.draw())
        console.log(flip)

        let [mask, x, y] = generateMaskFromCoords(flip, h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);
        let getTime = (id: UnitId) => {
            let coord = h.indexToCoord.get(id);
            if (!coord) return 0;
            if (coord[0] >= maskTime[0].length || coord[1] >= maskTime.length) return 0
            console.log(coord)
            console.log(maskTime)
            return maskTime[coord[1]][coord[0]] ?? 0
        }

        const startTime = flip.length > 0 ? getTime(flip[0]) : 0;
        // but I can't generate the state....
        // I need to generate a movement for each of the ones that will flip.
        // total duration plus.... order...?
        return [...new Array(180).keys()].map(i => new GroupAction(t / 180 * i + startTime, [[Action.INCREMENT, flip]]));


    }
}



export function buildTimeline(
    flipSchedule: Map<UnitId, Time[]>,
    startAt: Time = 0
): GroupAction[] {
    const timeMap = new Map<Time, UnitId[]>();

    for (const [id, times] of flipSchedule) {
        for (const t of times) {
            if (!timeMap.has(t)) timeMap.set(t, []);
            timeMap.get(t)!.push(id);
        }
    }

    return [...timeMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(
            ([t, ids]) =>
                new GroupAction(t + startAt, [[Action.FLIP, ids]])
        );
}

export class CascadeSpinEnd implements Transition {
    order: GridOrder;

    constructor(order: GridOrder) {
        this.order = order;
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // Active = end-shape (o2 "on") units; they spin at half the background rate.
        const b = o2.draw();
        const activeIds: UnitId[] = [];
        for (let r = 0; r < b.length; r++)
            for (let c = 0; c < (b[r]?.length ?? 0); c++)
                if (b[r][c]) activeIds.push(h.coordToIndex([c, r]));

        if (activeIds.length === 0) return [];

        const activeSet = new Set(activeIds);
        const backgroundUnits = h.units.map(u => u.id).filter(id => !activeSet.has(id));

        const [mask, x, y] = generateMaskFromCoords(activeIds, h) as [boolean[][], number, number];
        const [maskTime] = this.order.applyMask(mask);
        const rows = maskTime.length;
        const cols = maskTime[0]?.length ?? 0;

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++)
            for (let c = 0; c < cols; c++) {
                const frame = maskTime[r][c];
                if (!frameMap.has(frame)) frameMap.set(frame, []);
                frameMap.get(frame)!.push(h.coordToIndex([c + x, r + y]));
            }

        const allFrames = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const flipTime = h.actionDurations.get(Action.FLIP)! * 3;
        let currentTime: Time = 0;
        let result: GroupAction[] = [];

        for (const frame of allFrames) {
            const frameActive = new Set(frameMap.get(frame)!);
            for (let tick = 0; tick < 4; tick++) {
                const actions: [Action, UnitId[]][] = [];
                if (backgroundUnits.length > 0)
                    actions.push([Action.FLIP, backgroundUnits]);
                if ((tick === 0 || tick === 2) && frameActive.size > 0)
                    actions.push([Action.FLIP, Array.from(frameActive)]);
                result.push(new GroupAction(currentTime, actions));
                currentTime += flipTime;
            }
        }

        const period = currentTime;
        if (period > 0) {
            const firstPass = [...result];
            let offset = period;
            while (offset < t) {
                result.push(...delayGroupActions(firstPass, offset));
                offset += period;
            }
            result = result.filter(ga => ga.tPlus < t);
        }

        return result;
    }
}

export class FlipConstantSpeed implements Transition {
    flipsPerSecond: number = 1;
    maxSimultaneousFinishes: number = Infinity;

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        // what is the target made of here?
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        let unitOrder: number[] = units.map(u => u.id);
        d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));
        let targets = d2AsUnits.map(c => new SplitflapState(`${c[1]}`));


        const schedule = new Map<UnitId, Time[]>();
        const finishBuckets = new Map<Time, UnitId[]>();
        const dt = 1 / this.flipsPerSecond;

        for (let i = 0; i < units.length; i++) {
            let unit = units[i];
            console.log(unit, targets[i])
            const flips = h.computeFlipDistance(unit as SplitflapUnit, targets[i]);
            const times: Time[] = [];

            for (let i = 0; i < flips; i++) {
                times.push(i * dt);
            }

            schedule.set(unit.id, times);

            if (times.length === 0) continue;

            const finishTime = times[times.length - 1];

            if (!finishBuckets.has(finishTime)) {
                finishBuckets.set(finishTime, []);
            }
            finishBuckets.get(finishTime)!.push(unit.id);
        }

        // Offset collisions
        for (const [time, ids] of finishBuckets) {
            if (ids.length <= this.maxSimultaneousFinishes) continue;

            ids.slice(this.maxSimultaneousFinishes).forEach((id, i) => {
                schedule.get(id)!.push(time + (i + 1) * dt);
            });
        }

        return buildTimeline(schedule);
    }

}

export class FlipDirectional implements Transition {
    flipsPerSecond: number = 1;
    order: GridOrder;
    synchronizedStart = true;

    constructor(order: GridOrder) {
        this.order = order;
    }


    startAnytime = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();

        let relevantUnits = d2AsUnits.filter(a => a[1] != " ");

        console.log("order", d2AsUnits.map(a => a[0]))
        // console.log("order", unitOrder)
        let targets = relevantUnits.map(c => new SplitflapState(`${c[1]}`));
        console.log("order", targets)

        // todo: this looks at all the units, but it's okay because it's relative spacing 
        let [mask, x, y] = generateMaskFromCoords(relevantUnits.map(a => a[0]), h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);

        const dt = 1 / this.flipsPerSecond;
        console.log(dt)

        relevantUnits.sort((a, b) => {
            let ca = h.indexToCoord.get(a[0])!;
            let cb = h.indexToCoord.get(b[0])!;

            console.log(maskTime)
            return maskTime[ca[1] - (y as number)][ca[0] - (x as number)] - maskTime[cb[1] - (y as number)][cb[0] - (x as number)];
        })

        const schedule = new Map<UnitId, Time[]>();
        let currentEnd = 0;

        // TODO this doesn't 100% follow the order specification :\ because it's not specifying pauses 
        for (let i = 0; i < relevantUnits.length; i++) {
            let unit = units[relevantUnits[i][0]];
            const flips = h.computeFlipDistance(unit as SplitflapUnit, targets[i]);
            const times: Time[] = [];

            for (let i = 0; i < flips; i++) {
                times.push(currentEnd + i * dt);
                console.log(currentEnd, i, dt, currentEnd + i * dt)
            }

            console.log(times)
            if (times.length > 0) {
                currentEnd = times[times.length - 1] + dt;
            }
            schedule.set(unit.id, times);
        }

        console.log("order", schedule)


        return buildTimeline(schedule);
    }

    startTogether = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();

        let relevantUnits = d2AsUnits.filter(a => a[1] != " ");

        console.log("order", d2AsUnits.map(a => a[0]))
        // console.log("order", unitOrder)
        let targets = relevantUnits.map(c => new SplitflapState(`${c[1]}`));
        console.log("order", targets)

        // todo: this looks at all the units, but it's okay because it's relative spacing 
        let [mask, x, y] = generateMaskFromCoords(relevantUnits.map(a => a[0]), h);
        let [maskTime, times] = this.order.applyMask(mask as boolean[][]);

        const dt = 1 / this.flipsPerSecond;

        // const required = ordered.map(u => h.computeFlipDistance(u as SplitflapUnit));


        const schedule = new Map<UnitId, Time[]>();
        let minFinishFlips = 0;

        // this needs to be given in order.
        relevantUnits.sort((a, b) => {
            let ca = h.indexToCoord.get(a[0])!;
            let cb = h.indexToCoord.get(b[0])!;

            console.log(maskTime)
            return maskTime[ca[1] - (y as number)][ca[0] - (x as number)] - maskTime[cb[1] - (y as number)][cb[0] - (x as number)];
        })


        for (const toSpin of relevantUnits) {
            let target = new SplitflapState(`${toSpin[1]}`);
            let unit = units.find(u => toSpin[0] == u.id)!;
            const need = h.computeFlipDistance(unit as SplitflapUnit, target);

            // must:
            // - reach target
            // - finish no earlier than previous
            // if we go with minFinishFlips though, that implies we need to go farther than needed
            // let's slow down then 
            // alternative: if it's really close, we should probably consider also adding a full set of flips
            let delay = 3; // could be elongated
            const flips = Math.max(need, minFinishFlips);

            // I do this the +1 is a bit slow...
            minFinishFlips = flips + delay; // enforce strict ordering
            schedule.set(
                unit.id,
                flipsFromCount(need, flips, dt)
            );
        }

        console.log(schedule)
        return buildTimeline(schedule);
    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {

        if (this.synchronizedStart) {
            return this.startTogether(o1, o2, t, h);
        } else {
            return this.startAnytime(o1, o2, t, h);
        }
    }

}


function flipsFromCount(flips: number, maxFlips: number, dt: number): Time[] {
    // <= 0 means the unit is already on its target (computeFlipDistance 0, which
    // callers may pass as -1) — it must stay put. The old `=== 0` guard let a
    // negative count fall through to the loop below and emit one phantom flip.
    if (flips <= 0) return [];
    const endTime = (maxFlips - 1) * dt;
    if (flips === 1) return [endTime];
    const spacing = endTime / (flips - 1);
    const times: Time[] = [];
    for (let i = 0; i < flips - 1; i++) {
        times.push(i * spacing);
    }
    times.push(endTime); // pin last element to exact endTime — avoids float drift
    return times;
}

export class FlipSyncLastFlipTogether implements Transition {
    flipsPerSecond: number = 1;

    generateGroupActions(o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        let unitOrder: number[] = units.map(u => u.id);
        d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));

        let relevantUnits = d2AsUnits.filter(a => a[1] != " ");
        let targets = relevantUnits.map(c => new SplitflapState(`${c[1]}`));

        // each target is going to start spinning right away.

        const required = new Map<UnitId, number>();
        let maxRequired = 0;

        for (const toSpin of relevantUnits) {
            let target = new SplitflapState(`${toSpin[1]}`);
            let unit = units.find(u => toSpin[0] == u.id)!;
            const flips = h.computeFlipDistance(unit as SplitflapUnit, target) - 1;
            required.set(unit.id, flips);
            maxRequired = Math.max(maxRequired, flips);
        }

        const dt = 1 / this.flipsPerSecond;
        const lastFlipTime = maxRequired * dt;

        const schedule = new Map<UnitId, Time[]>();
        for (const toSpin of relevantUnits) {
            let unit = units.find(u => toSpin[0] == u.id)!;

            const actualFlips = flipsFromCount(required.get(unit.id)!, maxRequired, dt)
            // make sure to flip them all into place

            schedule.set(
                unit.id, actualFlips
            );
        }

        for (const toSpin of relevantUnits) {
            let unit = units.find(u => toSpin[0] == u.id)!;
            const flips = required.get(unit.id)!;
            if (flips >= 0) {
                schedule.set(unit.id, schedule.get(unit.id)!.concat([lastFlipTime + 1]));
            }
        }


        return buildTimeline(schedule);

    }
}

// Two-phase row-by-row spin transition:
//   Phase 1 (per row): FlipSyncEndAfterNFlips — spin to the o1 (middle) state,
//     where N = sum of maxFlips from all previous rows. Rows land top-to-bottom.
//   Phase 2 (per row): starts `hold` flip-intervals after phase 1. Padded with
//     full reel rotations so that no row's phase 2 ends before the last row's
//     phase 1 ends (minFlips2 = lastMaxDist1 - maxDist1_r - hold).
export class RowSyncSpinTransition implements Transition {
    // hold: pause between phase 1 and phase 2, in flip-count units (multiples of 1/flipsPerSecond).
    constructor(readonly flipsPerSecond: number = 1, readonly hold: number = 0) {}

    generateGroupActions(o1: Target, o2: Target, _t: Duration, h: HardwareInterface): GroupAction[] {
        if (!isSplitflapHardware(h)) {
            throw new Error("RowSyncSpinTransition requires splitflap hardware");
        }

        const d1 = o1.draw();
        const d2 = o2.draw();
        const numRows = Math.max(d1.length, d2.length);
        const numCols = Math.max(d1[0]?.length ?? 0, d2[0]?.length ?? 0);
        const dt = 1 / this.flipsPerSecond;

        // The "blank" background isn't always ' ': callers may cipher it to another
        // reel glyph that just renders empty. Detect it as the most common char
        // across both frames so we can tell which rows carry no message.
        const freq = new Map<string, number>();
        for (const d of [d1, d2])
            for (const row of d)
                for (const ch of row) freq.set(String(ch), (freq.get(String(ch)) ?? 0) + 1);
        let blankChar = ' ';
        let blankFreq = -1;
        for (const [ch, n] of freq) if (n > blankFreq) { blankFreq = n; blankChar = ch; }
        const isBlank = (ch: string) => ch === ' ' || ch === blankChar;

        // Phase 1 only cascades rows that carry a message in o1. A row that is
        // blank in o1 has nothing to settle on mid-transition, so instead of
        // landing on blank it keeps flipping (scheduled separately below) and
        // simply lands on its o2 state at the end.
        const o1HasMessage: boolean[] = [];
        for (let row = 0; row < numRows; row++) {
            let hasMsg = false;
            for (let col = 0; col < numCols && !hasMsg; col++) {
                if (!isBlank(String(d1[row]?.[col] ?? ' '))) hasMsg = true;
            }
            o1HasMessage.push(hasMsg);
        }

        type RowEntry = { id: UnitId; dist1: number; o1Idx: number; o2Idx: number; reelLength: number };

        // Pass 1: compute phase 1 flip counts for every o1-message row.
        // Each row is floored to finish no earlier than the previous row (not the
        // cumulative total of all prior rows), so the cascade stays roughly linear
        // instead of doubling per row.
        let prevRowDist = 0;
        const allRows: RowEntry[][] = new Array(numRows);
        const allMaxDist1: number[] = new Array(numRows);

        // Cascade top-to-bottom on screen: accumulate the cascade floor from the
        // bottom row upward, so the bottom row has the largest distance and the
        // top row (smallest) settles first. (Reversed from the original order.)
        for (let row = numRows - 1; row >= 0; row--) {
            // Blank-o1 rows don't settle in phase 1 and don't advance the cascade
            // floor — they're scheduled as continuous spinners after Pass 2.
            if (!o1HasMessage[row]) {
                allRows[row] = [];
                allMaxDist1[row] = 0;
                continue;
            }
            const N = prevRowDist;
            const rowEntries: RowEntry[] = [];
            let maxDist1 = 0;

            for (let col = 0; col < numCols; col++) {
                const id = h.coordToIndex([col, row]);
                const unit = h.units.find(u => u.id === id) as SplitflapUnit | undefined;
                if (!unit) continue;

                const reel = unit.states[0][1] as SplitflapState[];
                const reelLength = reel.length;
                const ch1 = String(d1[row]?.[col] ?? ' ');
                const ch2 = String(d2[row]?.[col] ?? ' ');
                if (ch1 === ' ' && ch2 === ' ') continue;

                const o1Idx = reel.findIndex(s => s.id === new SplitflapState(ch1).id);
                const o2Idx = reel.findIndex(s => s.id === new SplitflapState(ch2).id);
                if (o1Idx === -1 || o2Idx === -1) continue;

                let dist1 = ch1 === ' ' ? 0 : h.computeFlipDistance(unit, new SplitflapState(ch1));
                while (dist1 < N) dist1 += reelLength;

                if (dist1 > maxDist1) maxDist1 = dist1;
                rowEntries.push({ id, dist1, o1Idx, o2Idx, reelLength });
            }

            allRows[row] = rowEntries;
            allMaxDist1[row] = maxDist1;
            prevRowDist = maxDist1;
        }

        // max across all rows (not just the last row, which may be blank)
        const lastMaxDist1 = allMaxDist1.reduce((a, b) => Math.max(a, b), 0);

        // Pass 2: schedule the cascading (o1-message) rows.
        const schedule = new Map<UnitId, Time[]>();

        for (let row = 0; row < numRows; row++) {
            const maxDist1 = allMaxDist1[row];
            // Phase 2 starts after this row's phase 1 plus the hold gap.
            const phase2Start = (maxDist1 + this.hold) * dt;
            // The hold eats into the minimum phase 2 window, so reduce minFlips2 accordingly.
            const minFlips2 = Math.max(0, lastMaxDist1 - maxDist1 - this.hold);

            for (const { id, dist1, o1Idx, o2Idx, reelLength } of allRows[row]) {
                const times = schedule.get(id) ?? [];

                // Phase 1: every flap in the row starts flipping together at t=0
                // and flips at a non-constant rate (fewer flips => slower) so the
                // whole row lands on o1 at the same instant.
                if (dist1 > 0) times.push(...flipsFromCount(dist1, maxDist1, dt));

                // Phase 2: constant-speed from o1 to o2, padded so it ends no
                // earlier than the last row's phase 1.
                let dist2 = (o2Idx - o1Idx + reelLength) % reelLength;
                while (dist2 < minFlips2) dist2 += reelLength;
                for (let k = 0; k < dist2; k++) times.push(phase2Start + k * dt);

                schedule.set(id, times);
            }
        }

        // The end of the cascade; blank-o1 rows flip continuously up to here.
        let globalEnd = 0;
        for (const ts of schedule.values())
            for (const t of ts) if (t > globalEnd) globalEnd = t;

        // Blank-o1 rows: keep flipping from t=0 at a constant rate, landing on
        // their o2 state (a message, or blank) exactly at globalEnd.
        for (let row = 0; row < numRows; row++) {
            if (o1HasMessage[row]) continue;
            for (let col = 0; col < numCols; col++) {
                const id = h.coordToIndex([col, row]);
                const unit = h.units.find(u => u.id === id) as SplitflapUnit | undefined;
                if (!unit) continue;

                const reel = unit.states[0][1] as SplitflapState[];
                const reelLength = reel.length;
                const o2State = new SplitflapState(String(d2[row]?.[col] ?? ' '));
                if (reel.findIndex(s => s.id === o2State.id) === -1) continue;

                // base = flips from the current face to o2; pad with whole reel
                // rotations to fill the window so the row visibly keeps flipping.
                const base = h.computeFlipDistance(unit, o2State);
                const maxK = Math.floor(globalEnd / dt) + 1;
                let K = base;
                if (maxK > base) K = base + Math.floor((maxK - base) / reelLength) * reelLength;
                if (K <= 0) continue;

                // Spread the K flips over [0, globalEnd] so every blank-o1 flap
                // starts spinning at t=0 and they all land on o2 together (a
                // non-constant rate, like phase 1).
                schedule.set(id, flipsFromCount(K, maxK, dt));
            }
        }

        // Spin any still-unscheduled units (e.g. off-grid) freely.
        if (schedule.size > 0) {
            let tEnd = 0;
            for (const ts of schedule.values()) {
                if (ts.length > 0) tEnd = Math.max(tEnd, ts[ts.length - 1]);
            }
            const freeTimes: Time[] = [];
            for (let t = 0; t * dt <= tEnd; t++) freeTimes.push(t * dt);
            if (freeTimes.length > 0) {
                for (const unit of h.units) {
                    if (!schedule.has(unit.id)) schedule.set(unit.id, [...freeTimes]);
                }
            }
        }

        return buildTimeline(schedule);
    }
}

export class FlipSyncEnd implements Transition {
    flipsPerSecond: number = 1;
    initializationDelay: number = 0;
    synchronizedStart = true;

    startAnytime = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        let unitOrder: number[] = units.map(u => u.id);
        d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));
        let targets = d2AsUnits.map(c => new SplitflapState(`${c[1]}`));


        const schedule = new Map<UnitId, Time[]>();
        const dt = 1 / this.flipsPerSecond;
        console.log(dt)

        const maxFlips = Math.max(
            ...units.map((u, i) => h.computeFlipDistance(u as SplitflapUnit, targets[i]))
        );

        const endTime = this.initializationDelay + maxFlips * dt;
        const lastFlipTime = endTime - dt;

        for (let i = 0; i < units.length; i++) {
            let unit = units[i]
            const flips = h.computeFlipDistance(unit as SplitflapUnit, targets[i]);
            const startTime = endTime - flips * dt;
            const times: Time[] = [];

            for (let i = 0; i < flips - 1; i++) {
                times.push(startTime + i * dt);
            }
            if (flips > 0) times.push(lastFlipTime);

            schedule.set(unit.id, times);
        }

        return buildTimeline(schedule);

    }

    startTogether = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        if (!isSplitflapHardware(h)) {
            throw new Error("Cannot flip with this hardware type")
        }

        // this is going to be the target set, but I need to order it in terms of my units. 
        let d2: Colour[][] = o2.draw();

        let units = h.units;

        let d2AsUnits: [number, Colour][] = d2.map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour])).flat();
        let unitOrder: number[] = units.map(u => u.id);
        d2AsUnits.sort((a: [number, Colour], b: [number, Colour]) => unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0]));

        let relevantUnits = d2AsUnits.filter(a => a[1] != " ");
        let targets = relevantUnits.map(c => new SplitflapState(`${c[1]}`));

        // each target is going to start spinning right away.

        const required = new Map<UnitId, number>();
        let maxRequired = 0;

        for (const toSpin of relevantUnits) {
            let target = new SplitflapState(`${toSpin[1]}`);
            let unit = units.find(u => toSpin[0] == u.id)!;
            const flips = h.computeFlipDistance(unit as SplitflapUnit, target);
            required.set(unit.id, flips);
            maxRequired = Math.max(maxRequired, flips);
        }

        const schedule = new Map<UnitId, Time[]>();
        // now I need to calculate
        // every unit needs to flip at least as many as MAX
        // I can employ one of two strategies: flip more, or slow down flipping 
        // let's slow down flipping
        for (const toSpin of relevantUnits) {
            let unit = units.find(u => toSpin[0] == u.id)!;

            const actualFlips = flipsFromCount(required.get(unit.id)!, maxRequired, 1 / this.flipsPerSecond)
            schedule.set(
                unit.id, actualFlips
            );
        }


        return buildTimeline(schedule);

    }

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {

        if (this.synchronizedStart) {
            return this.startTogether(o1, o2, t, h);
        } else {
            return this.startAnytime(o1, o2, t, h);
        }
    }

}

// Like FlipSyncEnd (startTogether), but each unit's flip count is padded with
// full reel rotations until it is at least minFlips, so every unit spins visibly
// before landing on the target character.
export class FlipSyncEndAfterNFlips implements Transition {
    constructor(
        readonly minFlips: number,
        readonly flipsPerSecond: number = 1,
    ) {}

    generateGroupActions(_o1: Target, o2: Target, _t: Duration, h: HardwareInterface): GroupAction[] {
        if (!isSplitflapHardware(h)) {
            throw new Error("FlipSyncEndAfterNFlips requires splitflap hardware");
        }

        const d2 = o2.draw();
        const units = h.units;

        const d2AsUnits: [number, Colour][] = d2
            .map((row, i) => row.map((col, j) => [h.coordToIndex([j, i]), col] as [number, Colour]))
            .flat();
        const unitOrder = units.map(u => u.id);
        d2AsUnits.sort((a, b) =>
            unitOrder.findIndex(c => c == a[0]) - unitOrder.findIndex(c => c == b[0])
        );

        const relevantUnits = d2AsUnits.filter(a => a[1] !== ' ');

        const required = new Map<UnitId, number>();
        let maxRequired = 0;

        for (const toSpin of relevantUnits) {
            const target = new SplitflapState(`${toSpin[1]}`);
            const unit = units.find(u => toSpin[0] == u.id)!;
            const reelLength = (unit as SplitflapUnit).states[0][1].length;

            let flips = h.computeFlipDistance(unit as SplitflapUnit, target);
            while (flips < this.minFlips) flips += reelLength;

            required.set(unit.id, flips);
            if (flips > maxRequired) maxRequired = flips;
        }

        const dt = 1 / this.flipsPerSecond;
        const schedule = new Map<UnitId, Time[]>();

        for (const toSpin of relevantUnits) {
            const unit = units.find(u => toSpin[0] == u.id)!;
            schedule.set(unit.id, flipsFromCount(required.get(unit.id)!, maxRequired, dt));
        }

        return buildTimeline(schedule);
    }
}

// Two-group synchronized spin-and-reveal (a whole-grid cousin of
// RowSyncSpinTransition, sharing FlipSyncLastFlipTogether's single-beat reveal):
//   Phase 1 — background flaps (blank in o2) all spin and land on the state ONE
//     flip before their o2 target at the same instant (tA), then hold there.
//   Phase 2 — message flaps (non-blank in o2) keep spinning, padded with whole
//     reel rotations, and all land on their own pre-goal state together at tB,
//     where tB >= tA + activeHoldSeconds. The extra rounds keep the message
//     units visibly animating together after the background has settled.
//   Phase 3 — every unit flips exactly once together at tB + dt, revealing o2 in
//     one synchronized beat.
export class SpinHoldFlipTogether implements Transition {
    // activeHoldSeconds (M): the message group lands on its pre-goal state at
    // least this many seconds after the background group does.
    constructor(
        readonly flipsPerSecond: number = 1,
        readonly activeHoldSeconds: number = 1,
    ) {}

    generateGroupActions(o1: Target, o2: Target, _t: Duration, h: HardwareInterface): GroupAction[] {
        if (!isSplitflapHardware(h)) {
            throw new Error("SpinHoldFlipTogether requires splitflap hardware");
        }

        const d1 = o1.draw();
        const d2 = o2.draw();
        const numRows = Math.max(d1.length, d2.length);
        const numCols = Math.max(d1[0]?.length ?? 0, d2[0]?.length ?? 0);
        const dt = 1 / this.flipsPerSecond;

        // Detect the "blank" glyph the way RowSyncSpinTransition does: the most
        // common char across both frames (callers may cipher blank to a reel
        // glyph that renders empty), so "not in o2" means "background".
        const freq = new Map<string, number>();
        for (const d of [d1, d2])
            for (const row of d)
                for (const ch of row) freq.set(String(ch), (freq.get(String(ch)) ?? 0) + 1);
        let blankChar = ' ';
        let blankFreq = -1;
        for (const [ch, n] of freq) if (n > blankFreq) { blankFreq = n; blankChar = ch; }
        const isBlank = (ch: string) => ch === ' ' || ch === blankChar;

        type Entry = { id: UnitId; preGoalDist: number; reelLength: number };
        const background: Entry[] = [];
        const message: Entry[] = [];

        for (let row = 0; row < numRows; row++) {
            for (let col = 0; col < numCols; col++) {
                const id = h.coordToIndex([col, row]);
                const unit = h.units.find(u => u.id === id) as SplitflapUnit | undefined;
                if (!unit) continue;

                const reel = unit.states[0][1] as SplitflapState[];
                const reelLength = reel.length;
                const ch2 = String(d2[row]?.[col] ?? ' ');
                const goal = new SplitflapState(ch2);
                if (reel.findIndex(s => s.id === goal.id) === -1) continue;

                // Flips to reach the state ONE before the goal; the shared final
                // flip lands on the goal. A unit already on its goal walks a full
                // reel round (reelLength-1) so it too flips at the reveal.
                const fullDist = h.computeFlipDistance(unit, goal);
                const preGoalDist = (fullDist - 1 + reelLength) % reelLength;

                (isBlank(ch2) ? background : message).push({ id, preGoalDist, reelLength });
            }
        }

        // Phase 1: background lands on pre-goal together at tA. flipsFromCount
        // slows the shorter-distance units so the whole group arrives at once.
        const maxBg = background.reduce((m, e) => Math.max(m, e.preGoalDist), 0);
        const tA = Math.max(0, (maxBg - 1) * dt);

        // Phase 2: the message group must land no earlier than tA +
        // activeHoldSeconds. Pad each message unit with whole reel rotations up to
        // that floor so they keep spinning at a roughly constant rate (all counts
        // land within one reel of each other) and arrive together at tB.
        const minMsgFlips = Math.ceil((tA + this.activeHoldSeconds) / dt) + 1;
        const msgFlips = new Map<UnitId, number>();
        let maxMsg = 0;
        for (const e of message) {
            let flips = e.preGoalDist;
            while (flips < minMsgFlips) flips += e.reelLength;
            msgFlips.set(e.id, flips);
            if (flips > maxMsg) maxMsg = flips;
        }
        const tB = Math.max(tA, (maxMsg - 1) * dt);

        // Phase 3: one synchronized reveal flip, a single interval after tB.
        const tReveal = tB + dt;

        const schedule = new Map<UnitId, Time[]>();
        for (const e of background) {
            const times = flipsFromCount(e.preGoalDist, maxBg, dt);
            times.push(tReveal);
            schedule.set(e.id, times);
        }
        for (const e of message) {
            const times = flipsFromCount(msgFlips.get(e.id)!, maxMsg, dt);
            times.push(tReveal);
            schedule.set(e.id, times);
        }

        return buildTimeline(schedule);
    }
}

// ---------------------------------------------------------------------------
// Marquee transition: scrolls a text string right-to-left via pixel motion.
// ---------------------------------------------------------------------------

// 4-wide × 5-tall pixel font.
// Each entry is [row0..row4]; each number encodes a row in 4-bit big-endian
// (bit 3 = leftmost column, bit 0 = rightmost column).
const MARQUEE_FONT: Record<string, number[]> = {
    ' ': [0,  0,  0,  0,  0 ],
    'a': [6,  9,  15, 9,  9 ],
    'b': [14, 9,  14, 9,  14],
    'c': [7,  8,  8,  8,  7 ],
    'd': [14, 9,  9,  9,  14],
    'e': [15, 8,  14, 8,  15],
    'f': [15, 8,  14, 8,  8 ],
    'g': [7,  8,  11, 9,  7 ],
    'h': [9,  9,  15, 9,  9 ],
    'i': [15, 6,  6,  6,  15],
    'j': [3,  1,  1,  9,  6 ],
    'k': [9,  10, 12, 10, 9 ],
    'l': [8,  8,  8,  8,  15],
    'm': [9,  15, 9,  9,  9 ],
    'n': [9,  13, 11, 9,  9 ],
    'o': [6,  9,  9,  9,  6 ],
    'p': [14, 9,  14, 8,  8 ],
    'q': [6,  9,  9,  11, 7 ],
    'r': [14, 9,  14, 10, 9 ],
    's': [7,  8,  6,  1,  14],
    't': [15, 6,  6,  6,  6 ],
    'u': [9,  9,  9,  9,  6 ],
    'v': [9,  9,  9,  6,  6 ],
    'w': [9,  9,  11, 13, 9 ],
    'x': [9,  5,  2,  5,  9 ],
    'y': [9,  6,  6,  4,  4 ],
    'z': [15, 1,  2,  4,  15],
    '0': [6,  9,  9,  9,  6 ],
    '1': [6,  14, 6,  6,  15],
    '2': [6,  9,  2,  4,  15],
    '3': [6,  1,  6,  1,  6 ],
    '4': [2,  6,  10, 15, 2 ],
    '5': [15, 8,  14, 1,  14],
    '6': [7,  8,  14, 9,  6 ],
    '7': [15, 1,  2,  4,  8 ],
    '8': [6,  9,  6,  9,  6 ],
    '9': [6,  9,  7,  1,  6 ],
    '!': [6,  6,  6,  0,  6 ],
    '?': [6,  9,  2,  0,  2 ],
    '-': [0,  0,  14, 0,  0 ],
    '.': [0,  0,  0,  0,  6 ],
};

const MARQUEE_CHAR_WIDTH = 4;

function decodeMarqueeChar(rows: number[]): boolean[][] {
    return rows.map(row =>
        Array.from({ length: MARQUEE_CHAR_WIDTH }, (_, i) =>
            !!(row & (1 << (MARQUEE_CHAR_WIDTH - 1 - i)))
        )
    );
}

// Returns a displayHeight x displayWidth boolean grid for a given scroll position.
// scrollOffset=1 means the first column of text just entered the right edge.
function renderMarqueeFrame(
    text: string,
    scrollOffset: number,
    displayWidth: number,
    displayHeight: number,
    charGap: number,
    verticalOffset: number,
): boolean[][] {
    const charStep = MARQUEE_CHAR_WIDTH + charGap;
    const frame: boolean[][] = Array.from({ length: displayHeight }, () =>
        new Array(displayWidth).fill(false)
    );
    for (let i = 0; i < text.length; i++) {
        const encoded = MARQUEE_FONT[text[i].toLowerCase()];
        if (!encoded) continue;
        const bitmap = decodeMarqueeChar(encoded);
        const charLeft = displayWidth - scrollOffset + i * charStep;
        for (let row = 0; row < bitmap.length; row++) {
            const displayRow = row + verticalOffset;
            if (displayRow < 0 || displayRow >= displayHeight) continue;
            for (let col = 0; col < bitmap[row].length; col++) {
                const displayCol = charLeft + col;
                if (displayCol >= 0 && displayCol < displayWidth && bitmap[row][col]) {
                    frame[displayRow][displayCol] = true;
                }
            }
        }
    }
    return frame;
}

// Scrolls text right-to-left across the display one column per step.
// t is the total animation duration (same units as all other transitions).
// charGap: blank columns between glyphs (default 1).
// verticalOffset: which display row the top of the 5-tall glyph sits on (default 0).
export class MarqueeTransition implements Transition {
    text: string;
    charGap: number;
    verticalOffset: number;

    constructor(text: string, options: { charGap?: number; verticalOffset?: number } = {}) {
        this.text = text;
        this.charGap = options.charGap ?? 1;
        this.verticalOffset = options.verticalOffset ?? 0;
    }

    generateGroupActions(_o1: Target, _o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        const coords = [...h.indexToCoord.values()];
        const displayWidth  = Math.max(...coords.map(c => c[0])) + 1;
        const displayHeight = Math.max(...coords.map(c => c[1])) + 1;

        const charStep    = MARQUEE_CHAR_WIDTH + this.charGap;
        const totalSteps  = displayWidth + this.text.length * charStep;

        const flipTime     = h.actionDurations.get(Action.FLIP)!;
        const stepDuration = Math.max(t / totalSteps, flipTime);

        const actions: GroupAction[] = [];
        let prevFrame: boolean[][] = Array.from({ length: displayHeight }, () =>
            new Array(displayWidth).fill(false)
        );
        let currentTime = 0;

        for (let step = 1; step <= totalSteps; step++) {
            const frame = renderMarqueeFrame(
                this.text, step, displayWidth, displayHeight,
                this.charGap, this.verticalOffset
            );
            const toFlip: number[] = [];
            for (let row = 0; row < displayHeight; row++) {
                for (let col = 0; col < displayWidth; col++) {
                    if (frame[row][col] !== prevFrame[row][col]) {
                        toFlip.push(h.coordToIndex([col, row]));
                    }
                }
            }
            if (toFlip.length > 0) {
                actions.push(new GroupAction(currentTime, [[Action.FLIP, toFlip]]));
            }
            prevFrame = frame;
            currentTime += stepDuration;
        }

        return actions;
    }
}


// ---------------------------------------------------------------------------
// Text layout helpers — build pixel coordinates for a word and an Order for it.
// ---------------------------------------------------------------------------

// Returns [col, row] pixel coordinates for every lit pixel in `text`,
// laid out left-to-right using MARQUEE_FONT (4-wide glyphs, charGap gap between them).
// verticalOffset shifts the whole block down by that many rows (default 0).
export function textToPixelCoords(
    text: string,
    options: { charGap?: number; verticalOffset?: number } = {}
): [number, number][] {
    const charGap = options.charGap ?? 1;
    const verticalOffset = options.verticalOffset ?? 0;
    const charStep = MARQUEE_CHAR_WIDTH + charGap;
    const coords: [number, number][] = [];

    for (let i = 0; i < text.length; i++) {
        const encoded = MARQUEE_FONT[text[i].toLowerCase()];
        if (!encoded) continue;
        const bitmap = decodeMarqueeChar(encoded);
        const charLeft = i * charStep;
        for (let row = 0; row < bitmap.length; row++) {
            for (let col = 0; col < bitmap[row].length; col++) {
                if (bitmap[row][col]) {
                    coords.push([charLeft + col, row + verticalOffset]);
                }
            }
        }
    }
    return coords;
}

// Each group fires repeatedly throughout duration t.
// Group with orderVal v gets interval = rateMap[v] ?? max(flipTime, v * stepDelay).
// A group with interval I fires at I, 2I, 3I, ... up to t.
// Lower orderVal → smaller interval → faster flipping.
// rateMap overrides the interval for specific order values.
export class StaggeredRateTransition implements Transition {
    constructor(
        private order: GridOrder,
        private defaultDelay?: Time,
        private rateMap: Map<number, Time> = new Map()
    ) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0]?.length ?? 0;

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const orderVal = maskTime[r][c];
                if (orderVal === -1 || orderVal === undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(orderVal)) frameMap.set(orderVal, []);
                frameMap.get(orderVal)!.push(id);
            }
        }

        const flipTime = h.actionDurations.get(Action.FLIP) ?? 1;
        const stepDelay = this.defaultDelay ?? flipTime;

        // Accumulate flip events across all groups: tPlus → units
        const events = new Map<number, UnitId[]>();
        const addEvent = (time: number, units: UnitId[]) => {
            if (!events.has(time)) events.set(time, []);
            events.get(time)!.push(...units);
        };

        for (const [orderVal, units] of frameMap) {
            const interval = this.rateMap.has(orderVal)
                ? this.rateMap.get(orderVal)!
                : Math.max(flipTime, orderVal * stepDelay);

            let time = interval;
            while (time <= t) {
                addEvent(time, units);
                time += interval;
            }
        }

        const result: GroupAction[] = [];
        for (const [tPlus, units] of events) {
            result.push(new GroupAction(tPlus, [[Action.FLIP, units]]));
        }
        result.sort((a, b) => a.tPlus - b.tPlus);
        return result;
    };
}


// Like StaggeredRateTransition but each unit's flip interval is modulated by
// the vertical offset from the nearest unit in the previous activation group.
// Faster if that neighbour was above (smaller row index), slower if below.
// interval = clamp(baseInterval + (prevRow - currRow) * slopePerRow, flipTime, ∞)
export class VerticalDriftRateTransition implements Transition {
    constructor(
        private order: GridOrder,
        private baseInterval?: Time, // interval at dy=0; defaults to flipTime
        private slopePerRow: number = 1
    ) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0]?.length ?? 0;

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const orderVal = maskTime[r][c];
                if (orderVal === -1 || orderVal == undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(orderVal)) frameMap.set(orderVal, []);
                frameMap.get(orderVal)!.push(id);
            }
        }

        const flipTime = h.actionDurations.get(Action.FLIP) ?? 1;
        const base = this.baseInterval ?? flipTime;

        const sortedGroups = [...frameMap.entries()].sort((a, b) => a[0] - b[0]);

        const events = new Map<number, UnitId[]>();
        const addEvent = (time: number, unit: UnitId) => {
            if (!events.has(time)) events.set(time, []);
            events.get(time)!.push(unit);
        };

        let prevUnits: UnitId[] = [];
        let groupStartOffset = 0;

        for (const [, units] of sortedGroups) {
            for (const unit of units) {
                const [uCol, uRow] = h.indexToCoord.get(unit)!;

                let interval = base;
                if (prevUnits.length > 0) {
                    let bestDist = Infinity;
                    let dy = 0;
                    for (const prev of prevUnits) {
                        const [pCol, pRow] = h.indexToCoord.get(prev)!;
                        const dist = Math.hypot(pCol - uCol, pRow - uRow);
                        if (dist < bestDist) {
                            bestDist = dist;
                            dy = pRow - uRow; // negative if prev is above → faster
                        }
                    }
                    interval = Math.max(flipTime, base + dy * this.slopePerRow);
                }

                let time = groupStartOffset + interval;
                while (time <= t) {
                    addEvent(time, unit);
                    time += interval;
                }
            }
            prevUnits = [...units];
            groupStartOffset += flipTime;
        }

        const result: GroupAction[] = [];
        for (const [tPlus, units] of events) {
            result.push(new GroupAction(tPlus, [[Action.FLIP, units]]));
        }
        result.sort((a, b) => a.tPlus - b.tPlus);
        return result;
    };
}


// Even order values lead with shortDelay then alternate: [short, long, short, long, ...]
// Odd order values lead with longDelay then alternate:  [long, short, long, short, ...]
// The two phases naturally interleave — both groups coincide at every short+long boundary.
export class EvenOddRhythmTransition implements Transition {
    constructor(
        private order: GridOrder,
        private shortDelay: Time = 1,
        private longDelay: Time = 2
    ) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        if (flip.length === 0) return [];
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0]?.length ?? 0;

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const orderVal = maskTime[r][c];
                if (orderVal === -1 || orderVal == undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(orderVal)) frameMap.set(orderVal, []);
                frameMap.get(orderVal)!.push(id);
            }
        }

        const events = new Map<number, UnitId[]>();
        const addEvent = (time: number, units: UnitId[]) => {
            if (!events.has(time)) events.set(time, []);
            events.get(time)!.push(...units);
        };

        for (const [orderVal, units] of frameMap) {
            const isEven = orderVal % 2 === 0;
            const delays = isEven
                ? [this.shortDelay, this.longDelay]
                : [this.longDelay, this.shortDelay];

            let time = 0;
            let step = 0;
            while (true) {
                time += delays[step % 2];
                if (time > t) break;
                addEvent(time, units);
                step++;
            }
        }

        const result: GroupAction[] = [];
        for (const [tPlus, units] of events) {
            result.push(new GroupAction(tPlus, [[Action.FLIP, units]]));
        }
        result.sort((a, b) => a.tPlus - b.tPlus);
        return result;
    };
}


// Async flipdot transition that alternates two groups of discs out of phase.
// Foreground (cells active in o2) and background (cells inactive in o2) each
// flip on a repeating period of 2×flipTime, offset by one flipTime from each
// other. At any render frame exactly one group is mid-flip and the other is at
// rest — background flips first, foreground immediately after.
// No order is involved; o2 determines the partition.
export class AlternatingFlapTransition implements Transition {
    generateGroupActions(_o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] {
        const flipTime = h.actionDurations.get(Action.FLIP)!;
        const period = flipTime * 2;

        // Partition cells by their state in o2.
        const bgColour: Colour = (o2 as any).defaultColour ?? false;
        const o2Draw = o2.draw();
        const fg: UnitId[] = [];
        const bg: UnitId[] = [];
        for (let row = 0; row < o2Draw.length; row++) {
            for (let col = 0; col < o2Draw[row].length; col++) {
                const id = h.coordToIndex([col, row]);
                (o2Draw[row][col] !== bgColour ? fg : bg).push(id);
            }
        }

        const actions: GroupAction[] = [];
        // Background flips starting at t=0; foreground is offset by one flipTime.
        for (let time = 0; time <= t; time += period)
            if (bg.length > 0) actions.push(new GroupAction(time, [[Action.FLIP, bg]]));
        for (let time = flipTime; time <= t; time += period)
            if (fg.length > 0) actions.push(new GroupAction(time, [[Action.FLIP, fg]]));

        return actions;
    }
}

// Like TrickleKeepFlipping but keeps cycling all accumulated units at the same
// pace after the initial pass. `pause` is the gap between each ordered step;
// `t` is the total duration (same contract as OneByOneKeepFlipping).
export class TrickleKeepFlipping implements Transition {
    constructor(private order: GridOrder, private pause: Time = 10) {}

    generateGroupActions = (o1: Target, o2: Target, t: Duration, h: HardwareInterface): GroupAction[] => {
        const flip = diffIndices(o1, o2, h);
        const diffSet = new Set(flip);
        const [mask, x, y] = generateMaskFromCoords(flip, h);
        const [maskTime] = this.order.applyMask(mask as boolean[][]);

        const rows = maskTime.length;
        const cols = maskTime[0]?.length ?? 0;
        const flipTime = h.actionDurations.get(Action.FLIP) ?? 1;
        const step = Math.max(flipTime, this.pause);

        const frameMap = new Map<number, UnitId[]>();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const orderVal = maskTime[r][c];
                if (orderVal === -1 || orderVal === undefined) continue;
                const id = h.coordToIndex([c + (x as number), r + (y as number)]);
                if (!frameMap.has(orderVal)) frameMap.set(orderVal, []);
                frameMap.get(orderVal)!.push(id);
            }
        }

        const sortedVals = Array.from(frameMap.keys()).sort((a, b) => a - b);
        const result: GroupAction[] = [];
        let currentTime: Time = 0;
        let accumulated: UnitId[] = [];

        for (const val of sortedVals) {
            const stepUnits = frameMap.get(val)!;
            currentTime += step;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...stepUnits, ...accumulated]]]));
            accumulated = accumulated.concat(stepUnits);
        }

        while (currentTime < t) {
            currentTime += step;
            result.push(new GroupAction(currentTime, [[Action.FLIP, [...accumulated]]]));
        }

        // Parity correction: diff units must have an odd flip count, others even.
        const unitLastGA = new Map<UnitId, number>();
        for (let gi = 0; gi < result.length; gi++) {
            const fa = result[gi].actions.find(a => a[0] === Action.FLIP);
            if (fa) for (const uid of fa[1]) unitLastGA.set(uid, gi);
        }
        const flipCount = new Map<UnitId, number>();
        for (const ga of result) {
            const fa = ga.actions.find(a => a[0] === Action.FLIP);
            if (fa) for (const uid of fa[1]) flipCount.set(uid, (flipCount.get(uid) ?? 0) + 1);
        }
        for (const [uid, count] of flipCount) {
            if (diffSet.has(uid) !== (count % 2 === 1)) {
                const fa = result[unitLastGA.get(uid)!].actions.find(a => a[0] === Action.FLIP)!;
                const idx = fa[1].indexOf(uid);
                if (idx !== -1) fa[1].splice(idx, 1);
            }
        }

        return result.filter(ga => ga.actions.some(a => a[0] !== Action.FLIP || a[1].length > 0));
    };
}

// An Order where every cell matching a supplied set of [col, row] coordinates
// gets time 1, and all other cells get time 0.
// Use with OneByOneKeepFlipping and o2 = full-display target (e.g. srectangle)
// so the mask has no -1 entries.  The text pixels will join the flip one step
// after the background pixels do.
export class TextOrder extends GridOrder {
    private litCoords: Set<string>;

    constructor(coords: [number, number][]) {
        super();
        this.litCoords = new Set(coords.map(([col, row]) => `${col},${row}`));
    }

    generateGrid(width: number, height: number): number[][] {
        return Array.from({ length: height }, (_, row) =>
            Array.from({ length: width }, (_, col) =>
                this.litCoords.has(`${col},${height - 1 - row}`) ? 1 : 0
            )
        );
    }
}
