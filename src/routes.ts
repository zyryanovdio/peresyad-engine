export type Body = 'blob' | 'crab' | 'moth' | 'gecko' | 'slipper' | 'pigeon' | 'bag';
export type Carrier = Exclude<Body, 'blob'>;
export type Zone = 0 | 1 | 2;
export type Point = [number, number, number];
export type Slot = 'A' | 'B';
export type BranchKind = Slot | 'stay' | 'bypass';

export const CARRIERS: Record<Body, { name: string; icon: string; color: string; ability: string }> = {
  blob: { name: 'Сгусток', icon: '◉', color: '#C8FF26', ability: 'Обычный ход' },
  crab: { name: 'Шкафчик-краб', icon: '✂', color: '#FF8B5C', ability: 'Картон' },
  moth: { name: 'Калькулятор-моль', icon: '▰', color: '#F6AFFF', ability: 'Вентиляция' },
  gecko: { name: 'Пылесос-геккон', icon: '↑', color: '#B6F759', ability: 'Стена' },
  slipper: { name: 'Тапок-медуза', icon: '≈', color: '#FF39B9', ability: 'Газировка' },
  pigeon: { name: 'Голубь из стаканчика', icon: '⋁', color: '#38F5DF', ability: 'Планирование' },
  bag: { name: 'Рюкзак с золотой молнией', icon: '⚓', color: '#FFC944', ability: 'Трос' },
};

export const ZONES = [
  { name: 'Аудитория 404' },
  { name: 'Коридор с протечкой' },
  { name: 'Крыша после звонка' },
] as const;

export interface Path {
  points: Point[];
  length: number;
  samples: Point[];
  distances: number[];
}

export interface Branch {
  kind: BranchKind;
  body?: Carrier;
  path: Path;
  duration: number;
  obstacle: Point;
}

export interface Candidate {
  slot: Slot;
  body: Carrier;
  open: number;
  close: number;
  show: number;
  position: Point;
  branch: Branch;
}

export interface Segment {
  id: number;
  zone: Zone;
  startZ: number;
  endZ: number;
  approach: Path;
  choiceAt: number;
  candidates: Candidate[];
  bypass: Branch;
  stay?: Branch;
  hint?: Carrier;
}

export interface Route {
  id: number;
  segments: Segment[];
  camera: { distance: number; lookAhead: number };
  finish: Path;
  finishPaths: Record<'bag' | 'pigeon' | 'bypass', Path>;
  finishDuration: number;
}

export const SEGMENT_LENGTH = 32;
const APPROACH_LENGTH = 15;
const FINISH_LENGTH = 12;
const GAP = 200;

interface SegmentOption {
  zone: Zone;
  bodies: [Carrier] | [Carrier, Carrier];
  stay?: Carrier;
  hint?: Carrier;
}

const FIRST_ROUTE: SegmentOption[] = [
  { zone: 0, bodies: ['crab'] },
  { zone: 0, bodies: ['moth'] },
  { zone: 0, bodies: ['gecko', 'crab'] },
  { zone: 0, bodies: ['slipper', 'moth'], hint: 'slipper' },
  { zone: 1, bodies: ['crab', 'gecko'], stay: 'slipper' },
  { zone: 1, bodies: ['slipper', 'moth'], hint: 'moth' },
  { zone: 1, bodies: ['gecko', 'crab'], stay: 'moth' },
  { zone: 1, bodies: ['bag', 'slipper'] },
  { zone: 2, bodies: ['pigeon'], hint: 'pigeon' },
  { zone: 2, bodies: ['bag', 'gecko'], stay: 'pigeon' },
  { zone: 2, bodies: ['slipper', 'moth'] },
  { zone: 2, bodies: ['bag', 'pigeon'] },
];

// A module is installed only where its terrain and its required bodies are available.
// Zone, upcoming ability signs, and the shared gates belong to the segment.
const LAYOUTS = [
  { flipped: [], exchanged: [], distance: 0, lookAhead: 0, timing: 0, geometry: 0 },
  { flipped: [3, 5, 6, 8, 10, 11, 12], exchanged: [[[3, 0], [4, 1]]], distance: 0.65, lookAhead: 0.6, timing: 25, geometry: 0.45 },
  { flipped: [4, 5, 7, 8, 10, 12], exchanged: [[[8, 0], [11, 1]]], distance: 1.15, lookAhead: 0.9, timing: -25, geometry: -0.4 },
] satisfies Array<{
  flipped: number[];
  exchanged: [[number, 0 | 1], [number, 0 | 1]][];
  distance: number;
  lookAhead: number;
  timing: number;
  geometry: number;
}>;

// Each contour uses lane amplitude, height, and forward distance from the choice gate.
// A lane of zero still gets a real contour through the same module.
const CONTOURS: Record<Carrier, { shape: Point[]; obstacle: Point; speed: number }> = {
  crab: {
    shape: [[0.59, 0, 3], [1, 0.18, 5.3], [1, 0.7, 8.3], [0.85, 0.08, 12.2]],
    obstacle: [1, 0, 7.6], speed: 11.6,
  },
  moth: {
    shape: [[0.55, 0, 2.45], [1, -1.65, 5.15], [1, -2.04, 8.8], [0.83, -1.65, 11.9], [0.66, -0.77, 13.4], [0.48, 0.28, 14.8]],
    obstacle: [1, -2.03, 8.7], speed: 11.5,
  },
  gecko: {
    shape: [[0.48, 0, 2.1], [1, 0.35, 4.65], [1, 2.85, 6.7], [1, 4.15, 9.05], [0.93, 3.9, 11.5], [0.61, 1.75, 14.3]],
    obstacle: [1, 2.4, 8.6], speed: 12.25,
  },
  slipper: {
    shape: [[0.55, 0.15, 3], [1, 0.44, 5.65], [0.82, 0.42, 8.05], [1, 0.55, 10.1], [0.76, 0.27, 12.9]],
    obstacle: [0.93, 0, 9], speed: 12.1,
  },
  pigeon: {
    shape: [[0.54, 0.7, 2.75], [0.96, 2.8, 5.45], [1, 3.25, 7.8], [1.01, 2.75, 10], [0.72, 1.66, 12.25], [0.45, 0.63, 14.35]],
    obstacle: [1, 2.8, 9.2], speed: 12.2,
  },
  bag: {
    shape: [[0.46, 1.4, 2.05], [0.92, 4.3, 4.3], [1, 4.85, 5.85], [0.9, 3.54, 8.8], [0.74, 2.18, 11.85], [0.44, 0.98, 14.32]],
    obstacle: [0.9, 3.55, 8.8], speed: 13,
  },
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function interpolate(a: Point, b: Point, t: number): Point {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

function smoothPoint(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  // Interpolation passes through b and c. Each coordinate has a local tangent
  // limited to the neighboring slopes so surface paths cannot dip below their deck.
  const t2 = t * t;
  const t3 = t2 * t;
  const coordinate = (i: 0 | 1 | 2) => {
    const tangent = (left: number, right: number) => left * right > 0 ? 2 * left * right / (left + right) : 0;
    const delta = c[i] - b[i];
    return (2 * t3 - 3 * t2 + 1) * b[i] + (t3 - 2 * t2 + t) * tangent(b[i] - a[i], delta)
      + (-2 * t3 + 3 * t2) * c[i] + (t3 - t2) * tangent(delta, d[i] - c[i]);
  };
  return [coordinate(0), coordinate(1), coordinate(2)];
}

function makePath(points: Point[]): Path {
  const samples = [points[0]];
  const distances = [0];
  let length = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[i];
    const c = points[i + 1];
    const d = points[Math.min(i + 2, points.length - 1)];
    for (let j = 1; j <= 14; j++) {
      const p = j === 14 ? c : smoothPoint(a, b, c, d, j / 14);
      const previous = samples[samples.length - 1];
      length += Math.hypot(p[0] - previous[0], p[1] - previous[1], p[2] - previous[2]);
      samples.push(p);
      distances.push(length);
    }
  }
  return { points, samples, length, distances };
}

export function samplePath(path: Path, progress: number): Point {
  if (progress <= 0) return [...path.points[0]];
  if (progress >= 1) return [...path.points[path.points.length - 1]];
  const distance = path.length * progress;
  let left = 0;
  let right = path.distances.length - 1;
  while (left + 1 < right) {
    const center = (left + right) >> 1;
    if (path.distances[center] <= distance) left = center;
    else right = center;
  }
  return interpolate(path.samples[left], path.samples[right],
    (distance - path.distances[left]) / (path.distances[right] - path.distances[left]));
}

function specialBranch(kind: Exclude<BranchKind, 'bypass'>, body: Carrier, startZ: number, layout: typeof LAYOUTS[number]): Branch {
  const contour = CONTOURS[body];
  const lane = kind === 'stay' ? 0 : (kind === 'A' ? -1 : 1) * (4.65 + layout.geometry);
  const gate = startZ - APPROACH_LENGTH;
  const inWorld = ([x, y, z]: Point): Point => [lane * x, y, gate - z];
  const path = makePath([
    [0, 0, gate],
    ...contour.shape.map(inWorld),
    [0, 0, startZ - SEGMENT_LENGTH],
  ]);
  return {
    body, kind, path,
    obstacle: inWorld(contour.obstacle),
    duration: Math.round(1000 * path.length / contour.speed) + layout.timing,
  };
}

function makeBypass(startZ: number, endZ: number, layout: typeof LAYOUTS[number], id: number): Branch {
  // The straight extension on a bend forms the accessible floor around every module.
  const z = startZ - APPROACH_LENGTH;
  const outer = 8.8 + layout.geometry;
  const side = id % 2 === 0 ? -1 : 1;
  const path = makePath([
    [0, 0, z], [side * 3.3, 0, z - 1.2], [side * outer, 0, z - 5.7],
    [side * outer, 0, z - 11.8], [side * 3.4, 0, z - 15.7], [0, 0, endZ],
  ]);
  return { kind: 'bypass', path, duration: Math.round(path.length / 9.42 * 1000), obstacle: [side * outer, 0, z - 8.2] };
}

function makeSegment(option: SegmentOption, index: number, layout: typeof LAYOUTS[number]): Segment {
  const id = index + 1;
  const startZ = -index * SEGMENT_LENGTH;
  const endZ = startZ - SEGMENT_LENGTH;
  const approach = makePath([[0, 0, startZ], [0, 0, startZ - APPROACH_LENGTH]]);
  const first = id <= 2;
  const open = first ? 1200 : 1090 + layout.timing;
  const window = first ? 960 : 720 + layout.timing;
  const choiceAt = open + window * option.bodies.length + GAP * (option.bodies.length - 1) + 70;
  const ordered = layout.flipped.includes(id) ? [...option.bodies].reverse() : option.bodies;
  const candidates = ordered.map((body, i): Candidate => {
    const slot = i === 0 ? 'A' : 'B';
    const start = open + (window + GAP) * i;
    const close = start + window;
    const anchor = samplePath(approach, (close + 25) / choiceAt);
    anchor[0] = (i === 0 ? -1 : 1) * (2.53 + (first ? 0 : layout.geometry * 0.44));
    return {
      slot, body, open: start, close,
      show: Math.max(0, start - (first ? 1200 : 1090)),
      position: anchor,
      branch: specialBranch(slot, body, startZ, first ? LAYOUTS[0] : layout),
    };
  });
  return {
    id, zone: option.zone, startZ, endZ, approach, choiceAt, candidates,
    bypass: makeBypass(startZ, endZ, first ? LAYOUTS[0] : layout, id),
    stay: option.stay ? specialBranch('stay', option.stay, startZ, layout) : undefined,
    hint: option.hint,
  };
}

export const ROUTES: Route[] = LAYOUTS.map((layout, id) => {
  const modules = FIRST_ROUTE.map((entry): SegmentOption => ({ ...entry, bodies: [...entry.bodies] }));
  for (const [[first, a], [second, b]] of layout.exchanged) {
    const firstOption = modules[first - 1].bodies;
    const secondOption = modules[second - 1].bodies;
    const left = firstOption[a];
    const right = secondOption[b];
    if (left && right) {
      firstOption[a] = right;
      secondOption[b] = left;
    }
  }
  const segments = modules.map((option, i) => makeSegment(option, i, layout));
  const z = segments[segments.length - 1].endZ;
  const end: Point = [0, 0, z - FINISH_LENGTH];
  const finishPaths = {
    bag: makePath([[0, 0, z], [2.4, 1.1, z - 3.7], [1.2, 2.7, z - 7.55], [0.15, 1.4, z - 10.15], end]),
    pigeon: makePath([[0, 0, z], [-3.35, 1.1, z - 3.6], [-3.65, 2.6, z - 6.0], [-1.4, 1.7, z - 9.7], end]),
    bypass: makePath([[0, 0, z], [0, 0, z - 2.3], [0, 1.15, z - 7.2], [0, 0.86, z - 9.35], end]),
  };
  return { id, segments, finish: finishPaths.bypass, finishPaths, finishDuration: 1250,
    camera: { distance: layout.distance, lookAhead: layout.lookAhead } };
});
