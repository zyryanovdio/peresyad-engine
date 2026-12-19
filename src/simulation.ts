import { ROUTES, samplePath } from './routes.ts';
import type { Body, Branch, Candidate, Carrier, Path, Point, Route, Segment, Slot, Zone } from './routes.ts';

export const TIME_LIMIT = 75_000;
export const INPUT_BUFFER = 110;
export const PERFECT_WINDOW = 220;
export const TRANSFER_DURATION = 185;

export type GameEvent =
  | { type: 'transfer'; at: number; segmentId: number; body: Carrier; slot: Slot; perfect: boolean }
  | { type: 'score'; at: number; segmentId: number; points: number; streak: number; multiplier: number; perfect: boolean; stayed: boolean }
  | { type: 'miss'; at: number; segmentId: number }
  | { type: 'gag'; at: number; level: 2 | 4 | 6 }
  | { type: 'zone'; at: number; zone: Zone }
  | { type: 'finish'; at: number; timedOut: boolean };

export interface Snapshot {
  route: Route;
  segment: Segment;
  elapsed: number;
  remaining: number;
  local: number;
  body: Body;
  position: Point;
  velocity: Point;
  active?: Candidate;
  next?: Candidate;
  chosen?: Candidate;
  ideal: boolean;
  branch?: Branch;
  branchProgress: number;
  transfer: number;
  availableStay: boolean;
  score: number;
  streak: number;
  maxStreak: number;
  swaps: number;
  finishing: boolean;
  finishProgress: number;
  finishKind: 'bag' | 'pigeon' | 'bypass';
  finished: boolean;
  timedOut: boolean;
}

interface Selection {
  candidate: Candidate;
  at: number;
  perfect: boolean;
  zLead: number;
}

const clampProgress = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (value: number) => {
  const t = clampProgress(value);
  return t * t * (3 - 2 * t);
};

export const multiplierFor = (streak: number) => Math.min(5, 1 + Math.floor(streak / 2));

export class Game {
  readonly route: Route;
  readonly timeLimit: number;
  private readonly slice: boolean;
  private events: GameEvent[] = [];
  private awarded = new Set<number>();
  private gags = new Set<number>();
  private elapsed = 0;
  private segmentIndex = 0;
  private segmentStart = 0;
  private body: Body = 'blob';
  private score = 0;
  private streak = 0;
  private maxStreak = 0;
  private swaps = 0;
  private buffered?: Candidate;
  private selection?: Selection;
  private branch?: Branch;
  private finishStart?: number;
  private finishKind: Snapshot['finishKind'] = 'bypass';
  private finished = false;
  private timedOut = false;

  constructor(routeId = 0, options: { slice?: boolean; timeLimit?: number } = {}) {
    this.route = ROUTES[routeId] ?? ROUTES[0];
    this.slice = options.slice ?? false;
    this.timeLimit = options.timeLimit ?? TIME_LIMIT;
  }

  private get segment(): Segment {
    return this.route.segments[this.segmentIndex];
  }

  private get choiceTime(): number {
    return this.segmentStart + this.segment.choiceAt;
  }

  private activeCandidate(): Candidate | undefined {
    if (this.selection || this.branch || this.finished) return undefined;
    return this.segment.candidates.find(({ open, close }) =>
      this.elapsed >= this.segmentStart + open && this.elapsed < this.segmentStart + close);
  }

  private inPerfectCenter(candidate: Candidate): boolean {
    const center = this.segmentStart + (candidate.open + candidate.close) / 2;
    return this.elapsed >= center - PERFECT_WINDOW / 2 && this.elapsed < center + PERFECT_WINDOW / 2;
  }

  press(at: number): 'accepted' | 'buffered' | 'ignored' {
    if (!Number.isFinite(at) || at < this.elapsed) return 'ignored';
    this.advance(at);
    if (this.finished || this.selection || this.branch) return 'ignored';
    const active = this.activeCandidate();
    if (active) {
      this.accept(active, this.inPerfectCenter(active));
      return 'accepted';
    }
    const next = this.segment.candidates.find(({ open, show }) =>
      this.elapsed >= this.segmentStart + show && this.elapsed < this.segmentStart + open
      && this.elapsed >= this.segmentStart + open - INPUT_BUFFER);
    if (!next || this.buffered) return 'ignored';
    this.buffered = next;
    return 'buffered';
  }

  private accept(candidate: Candidate, perfect: boolean) {
    const arrival = (this.elapsed - this.segmentStart + TRANSFER_DURATION) / this.segment.choiceAt;
    const playerZ = samplePath(this.segment.approach, arrival)[2];
    this.selection = { candidate, at: this.elapsed, perfect, zLead: Math.min(0, candidate.position[2] - playerZ) };
    this.buffered = undefined;
    this.body = candidate.body;
    this.swaps++;
    this.events.push({ type: 'transfer', at: this.elapsed, segmentId: this.segment.id,
      body: candidate.body, slot: candidate.slot, perfect });
  }

  // Wall clock time never enters the core. The caller supplies active time with
  // inputs interleaved by timestamp. Large calls and small frames walk the same boundaries.
  advance(target: number): void {
    if (!Number.isFinite(target) || target < this.elapsed || this.finished) return;
    const stop = Math.min(target, this.timeLimit);
    while (!this.finished) {
      if (this.buffered && this.segmentStart + this.buffered.open <= stop && this.segmentStart + this.buffered.open < this.timeLimit) {
        this.elapsed = this.segmentStart + this.buffered.open;
        this.accept(this.buffered, false);
        continue;
      }
      if (this.finishStart !== undefined) {
        const finishTime = this.finishStart + this.route.finishDuration;
        if (finishTime > stop) break;
        this.elapsed = finishTime;
        this.finish(false);
        break;
      }
      if (!this.branch) {
        if (this.choiceTime > stop) break;
        this.elapsed = this.choiceTime;
        this.resolve();
        continue;
      }
      const exit = this.choiceTime + this.branch.duration;
      if (exit > stop) break;
      this.elapsed = exit;
      this.reachExit();
    }
    if (!this.finished) {
      this.elapsed = stop;
      if (this.elapsed === this.timeLimit) this.finish(true);
    }
  }

  pause(): void {
    this.buffered = undefined;
  }

  private resolve() {
    this.buffered = undefined;
    if (this.selection) {
      this.branch = this.selection.candidate.branch;
      this.streak++;
      this.maxStreak = Math.max(this.maxStreak, this.streak);
      if ((this.streak === 2 || this.streak === 4 || this.streak === 6) && !this.gags.has(this.streak)) {
        this.gags.add(this.streak);
        this.events.push({ type: 'gag', at: this.elapsed, level: this.streak });
      }
    } else if (this.segment.stay?.body === this.body) {
      this.branch = this.segment.stay;
    } else {
      this.branch = this.segment.bypass;
      this.streak = 0;
      this.events.push({ type: 'miss', at: this.elapsed, segmentId: this.segment.id });
    }
  }

  private reachExit() {
    if (this.branch?.kind !== 'bypass' && !this.awarded.has(this.segment.id)) {
      this.awarded.add(this.segment.id);
      const perfect = this.selection?.perfect ?? false;
      const multiplier = multiplierFor(this.streak);
      const points = (perfect ? 150 : 100) * multiplier;
      this.score += points;
      this.events.push({ type: 'score', at: this.elapsed, segmentId: this.segment.id, points, streak: this.streak,
        multiplier, perfect, stayed: this.branch?.kind === 'stay' });
    }
    if (this.slice) {
      this.finish(false);
      return;
    }
    if (this.segmentIndex === this.route.segments.length - 1) {
      const ending = this.branch?.body;
      this.finishKind = ending === 'bag' || ending === 'pigeon' ? ending : 'bypass';
      this.finishStart = this.elapsed;
      return;
    }
    const previousZone = this.segment.zone;
    this.segmentIndex++;
    this.segmentStart = this.elapsed;
    this.branch = undefined;
    this.selection = undefined;
    this.buffered = undefined;
    if (previousZone !== this.segment.zone) this.events.push({ type: 'zone', at: this.elapsed, zone: this.segment.zone });
  }

  private finish(timedOut: boolean) {
    this.finished = true;
    this.timedOut = timedOut;
    this.buffered = undefined;
    this.events.push({ type: 'finish', at: this.elapsed, timedOut });
  }

  private pathAt(at: number): { path: Path; progress: number } {
    if (this.finishStart !== undefined && at >= this.finishStart) {
      return { path: this.route.finishPaths[this.finishKind], progress: (at - this.finishStart) / this.route.finishDuration };
    }
    if (this.branch && at >= this.choiceTime) {
      return { path: this.branch.path, progress: (at - this.choiceTime) / this.branch.duration };
    }
    return { path: this.segment.approach, progress: (at - this.segmentStart) / this.segment.choiceAt };
  }

  private positionAt(at: number): Point {
    const { path, progress } = this.pathAt(at);
    const position = samplePath(path, progress);
    if (this.selection && at >= this.selection.at) {
      const age = at - this.selection.at;
      const approachLeft = this.choiceTime - this.selection.at;
      const inBody = smooth(age / TRANSFER_DURATION);
      const lateral = 1 - smooth((age - TRANSFER_DURATION) / Math.max(285, approachLeft + 220 - TRANSFER_DURATION));
      const release = Math.max(0, age - TRANSFER_DURATION);
      const approachSpeed = this.segment.approach.length / this.segment.choiceAt;
      const releaseDistance = approachSpeed * 0.78 * (release - 85 * (1 - Math.exp(-release / 85)));
      position[0] += (this.selection.candidate.position[0] - position[0]) * inBody * lateral;
      position[2] += Math.min(0, this.selection.zLead + releaseDistance) * inBody;
    }
    return position;
  }

  snapshot(): Snapshot {
    const position = this.positionAt(this.elapsed);
    const before = this.positionAt(Math.max(this.segmentStart, this.elapsed - 9));
    const after = this.positionAt(this.elapsed + 9);
    const dx = after[0] - before[0];
    const dy = after[1] - before[1];
    const dz = after[2] - before[2];
    const norm = Math.hypot(dx, dy, dz);
    const velocity: Point = norm === 0 ? [0, 0, -1] : [dx / norm, dy / norm, dz / norm];
    const active = this.activeCandidate();
    const next = this.selection || this.branch || this.finished ? undefined : this.segment.candidates.find(({ open, show }) =>
      this.elapsed >= this.segmentStart + show && this.elapsed < this.segmentStart + open);
    return {
      route: this.route, segment: this.segment, elapsed: this.elapsed, remaining: this.timeLimit - this.elapsed,
      local: this.elapsed - this.segmentStart, body: this.body, position, velocity, active, next,
      chosen: this.selection?.candidate, ideal: active ? this.inPerfectCenter(active) : false,
      branch: this.branch,
      branchProgress: this.branch ? clampProgress((this.elapsed - this.choiceTime) / this.branch.duration) : 0,
      transfer: this.selection ? clampProgress((this.elapsed - this.selection.at) / TRANSFER_DURATION) : 1,
      availableStay: !this.selection && !this.branch && !this.finished && this.segment.stay?.body === this.body,
      score: this.score, streak: this.streak, maxStreak: this.maxStreak, swaps: this.swaps,
      finishing: this.finishStart !== undefined,
      finishProgress: this.finishStart === undefined ? 0 : clampProgress((this.elapsed - this.finishStart) / this.route.finishDuration),
      finishKind: this.finishKind, finished: this.finished, timedOut: this.timedOut,
    };
  }

  drain(): GameEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }
}
