import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTES, samplePath } from '../src/routes.ts';
import type { Branch, Candidate, Carrier, Route, Segment } from '../src/routes.ts';
import { Game, INPUT_BUFFER, TIME_LIMIT, TRANSFER_DURATION, multiplierFor } from '../src/simulation.ts';
import type { GameEvent } from '../src/simulation.ts';

const center = (candidate: Candidate) => (candidate.open + candidate.close) / 2;

function run(game: Game, fps: number, inputs: number[]) {
  const events: GameEvent[] = [];
  const outcomes: string[] = [];
  let input = 0;
  let frame = 0;
  while (!game.snapshot().finished) {
    const target = ++frame * 1000 / fps;
    while (input < inputs.length && inputs[input] <= target) {
      outcomes.push(game.press(inputs[input++]));
    }
    game.advance(target);
    events.push(...game.drain());
  }
  return { events, result: game.snapshot(), outcomes };
}

function plannedInputs(route: Route, choose: (segment: Segment) => Candidate | undefined) {
  const times = [];
  let start = 0;
  let body: Carrier | undefined;
  for (const segment of route.segments) {
    const selected = choose(segment);
    let branch = segment.bypass;
    if (selected) {
      times.push(start + center(selected));
      body = selected.body;
      branch = selected.branch;
    } else if (segment.stay && segment.stay.body === body) {
      branch = segment.stay;
    }
    start += segment.choiceAt + branch.duration;
  }
  return times;
}

const first = ROUTES[0].segments[0].candidates[0];

for (const item of [
  { name: 'before buffer', time: first.open - INPUT_BUFFER - 0.001, outcome: 'ignored', points: 0 },
  { name: 'opening of buffer', time: first.open - INPUT_BUFFER, outcome: 'buffered', points: 100 },
  { name: 'before opening', time: first.open - 0.001, outcome: 'buffered', points: 100 },
  { name: 'exact opening', time: first.open, outcome: 'accepted', points: 100 },
  { name: 'ordinary within window', time: first.open + 19, outcome: 'accepted', points: 100 },
  { name: 'before perfect', time: center(first) - 110.001, outcome: 'accepted', points: 100 },
  { name: 'start of perfect', time: center(first) - 110, outcome: 'accepted', points: 150 },
  { name: 'center', time: center(first), outcome: 'accepted', points: 150 },
  { name: 'before end of perfect', time: center(first) + 109.999, outcome: 'accepted', points: 150 },
  { name: 'end of perfect', time: center(first) + 110, outcome: 'accepted', points: 100 },
  { name: 'last valid moment', time: first.close - 0.001, outcome: 'accepted', points: 100 },
  { name: 'exact close', time: first.close, outcome: 'ignored', points: 0 },
]) {
  test(`${item.name} gives the same outcome at 30 and 60 fps`, () => {
    const baseline = run(new Game(0, { slice: true }), 30, [item.time]);
    const faster = run(new Game(0, { slice: true }), 60, [item.time]);
    assert.deepEqual(baseline, faster);
    assert.deepEqual(baseline.outcomes, [item.outcome]);
    assert.equal(baseline.result.score, item.points);
    const transfer = baseline.events.find(event => event.type === 'transfer');
    if (item.outcome === 'buffered') {
      assert.equal(transfer?.at, first.open);
      assert.equal(transfer.perfect, false);
    }
  });
}

function startSegment(index: number) {
  const game = new Game();
  const start = game.route.segments.slice(0, index).reduce((time, segment) => time + segment.choiceAt + segment.bypass.duration, 0);
  game.advance(start);
  game.drain();
  assert.equal(game.snapshot().segment.id, index + 1);
  return { game, start, segment: game.snapshot().segment };
}

const branchExit = (start: number, segment: Segment, branch: Branch) => start + segment.choiceAt + branch.duration;

test('double choice uses separate A and B windows, with early buffer only for displayed B', () => {
  for (const slot of [0, 1]) {
    const { game, start, segment } = startSegment(2);
    const [early, late] = segment.candidates;
    assert.equal(late.open - early.close, 200);
    assert.equal(game.snapshot().next, early);
    game.advance(start + late.show);
    assert.equal(game.snapshot().next, early);
    game.advance(start + early.open);
    assert.equal(game.snapshot().active, early);
    assert.equal(game.snapshot().next, late);
    if (slot === 0) {
      assert.equal(game.press(start + early.close - 0.001), 'accepted');
      assert.equal(game.press(start + late.open), 'ignored');
    } else {
      assert.equal(game.press(start + early.close), 'ignored');
      assert.equal(game.press(start + late.open - INPUT_BUFFER - 0.001), 'ignored');
      assert.equal(game.press(start + late.open - INPUT_BUFFER), 'buffered');
      assert.equal(game.press(start + late.open - INPUT_BUFFER + 1), 'ignored');
      game.advance(start + late.open);
      assert.equal(game.snapshot().active, undefined);
    }
    const chosen = segment.candidates[slot];
    assert.equal(game.snapshot().body, chosen.body);
    game.advance(start + segment.choiceAt);
    assert.equal(game.snapshot().branch, chosen.branch);
    assert.equal(game.press(start + segment.choiceAt + 1), 'ignored');
    game.advance(branchExit(start, segment, chosen.branch) - 0.001);
    assert.equal(game.snapshot().score, 0);
    game.advance(branchExit(start, segment, chosen.branch));
    assert.equal(game.snapshot().score, 100);
    const scoring = game.drain().filter(event => event.type === 'score');
    assert.deepEqual(scoring.map(event => event.segmentId), [3]);
  }
});

test('late tap after both windows leaves the body and bypass unchanged', () => {
  const { game, start, segment } = startSegment(2);
  const previous = game.snapshot().body;
  assert.equal(game.press(start + segment.candidates[1].close), 'ignored');
  game.advance(start + segment.choiceAt);
  assert.equal(game.snapshot().body, previous);
  assert.equal(game.snapshot().branch, segment.bypass);
  assert.equal(game.press(start + segment.choiceAt + 100), 'ignored');
  assert.equal(game.snapshot().branch, segment.bypass);
});

test('pausing discards a buffered input but preserves the rest of the snapshot', () => {
  const game = new Game(0, { slice: true });
  game.press(first.open - INPUT_BUFFER);
  const before = game.snapshot();
  game.pause();
  assert.deepEqual(game.snapshot(), before);
  game.advance(first.open);
  assert.equal(game.snapshot().active, first);
  assert.equal(game.press(first.open), 'accepted');
  assert.equal(game.snapshot().transfer, 0);
  game.advance(first.open + TRANSFER_DURATION);
  assert.equal(game.snapshot().transfer, 1);
});

test('rapid accepted taps give one transfer, one series step and one award', () => {
  const tap = center(first);
  const { events, result } = run(new Game(0, { slice: true }), 60, [tap, tap, tap + 1, tap + 10, tap + 30]);
  assert.equal(result.swaps, 1);
  assert.equal(result.maxStreak, 1);
  assert.equal(result.score, 150);
  assert.equal(events.filter(event => event.type === 'transfer').length, 1);
  assert.equal(events.filter(event => event.type === 'score').length, 1);
});

test('body transfer uses the anchor during its 185 ms handoff and never reverses forward motion', () => {
  for (const candidateTime of [first.open, center(first), first.close - 0.001]) {
    const game = new Game(0, { slice: true });
    const distance = (point: number[]) => Math.hypot(...point.map((coordinate, i) => coordinate - first.position[i]));
    game.advance(candidateTime);
    const initial = game.snapshot().position;
    game.press(candidateTime);
    assert.deepEqual(game.snapshot().position, initial);
    game.advance(candidateTime + TRANSFER_DURATION);
    const end = game.snapshot().position;
    assert.ok(distance(end) < distance(initial));
    if (candidateTime + TRANSFER_DURATION < ROUTES[0].segments[0].choiceAt) assert.deepEqual(end, first.position);
    let z = end[2];
    for (let ms = candidateTime + TRANSFER_DURATION + 3; !game.snapshot().finished; ms += 3) {
      game.advance(ms);
      const current = game.snapshot().position[2];
      assert.ok(current <= z, `position reversed at ${ms} ms: ${current} is behind ${z}`);
      z = current;
    }
  }
});

test('successful stays on #5, #7 and #10 are scored with unchanged multiplier', () => {
  for (const route of ROUTES) {
    const plan = plannedInputs(route, segment => {
      if (segment.stay) return undefined;
      return segment.candidates.find(candidate => candidate.body === segment.hint) ?? segment.candidates[0];
    });
    const { events, result } = run(new Game(route.id), 60, plan);
    const stays = events.filter(event => event.type === 'score' && event.stayed);
    assert.deepEqual(stays.map(event => event.segmentId), [5, 7, 10]);
    for (const [index, points, streak] of [[0, 300, 4], [1, 300, 5], [2, 400, 7]] as const) {
      const event = stays[index];
      assert.ok(event.type === 'score');
      assert.equal(event.streak, streak);
      assert.equal(event.multiplier, multiplierFor(streak));
      assert.equal(event.points, points);
    }
    assert.equal(result.swaps, 9);
    assert.equal(result.maxStreak, 9);
  }
});

test('staying with a compatible body is optional and incompatible bodies bypass', () => {
  const route = ROUTES[0];
  const plan = plannedInputs(route, segment => segment.id === 4 || segment.id === 5
    ? segment.candidates[0] : undefined);
  const { events } = run(new Game(), 30, plan);
  assert.ok(events.some(event => event.type === 'score' && event.segmentId === 5 && !event.stayed));
  assert.ok(events.some(event => event.type === 'miss' && event.segmentId === 7));
  assert.ok(events.some(event => event.type === 'miss' && event.segmentId === 10));
});

for (const route of ROUTES) {
  test(`configuration ${route.id + 1}: every module joins, both lineups and bypass end at the same finish`, () => {
    for (const [index, segment] of route.segments.entries()) {
      const entry = samplePath(segment.approach, 0);
      assert.deepEqual(entry, [0, 0, segment.startZ]);
      const gate = samplePath(segment.approach, 1);
      const join = [0, 0, segment.endZ];
      for (const candidate of segment.candidates) {
        assert.equal(candidate.body, candidate.branch.body);
        assert.ok(candidate.show < candidate.open && candidate.open < candidate.close);
        assert.ok(candidate.open - candidate.show >= 900 && candidate.open - candidate.show <= 1300);
        assert.ok(candidate.close < segment.choiceAt);
      }
      for (const branch of [...segment.candidates.map(c => c.branch), segment.bypass, segment.stay]) {
        if (!branch) continue;
        assert.deepEqual(samplePath(branch.path, 0), gate);
        assert.deepEqual(samplePath(branch.path, 1), join);
        assert.ok(branch.path.length > 16);
        assert.ok(branch.path.samples.every(point => point.every(Number.isFinite)));
        const spreads = [];
        for (let i = 0; i < 10; i++) {
          const a = samplePath(branch.path, i / 10);
          const b = samplePath(branch.path, (i + 1) / 10);
          spreads.push(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
        }
        assert.ok(spreads.every(distance => distance > branch.path.length / 16));
      }
      if (index + 1 < route.segments.length) assert.deepEqual(samplePath(route.segments[index + 1].approach, 0), join);
    }
    let finale: number[] | undefined;
    const seen = new Set<Carrier>();
    for (const [slot, choose] of [[0, (s: Segment) => s.candidates[0]], [1, (s: Segment) => s.candidates.at(-1)], [2, () => undefined]] as const) {
      const plan = plannedInputs(route, choose);
      const fast = run(new Game(route.id), 60, plan);
      const slow = run(new Game(route.id), 30, plan);
      assert.deepEqual(fast, slow);
      assert.equal(fast.result.timedOut, false);
      assert.equal(fast.result.swaps, slot === 2 ? 0 : 12);
      assert.equal(fast.result.score, slot === 2 ? 0 : 6600);
      if (slot === 2) assert.ok(fast.result.elapsed >= 60_000 && fast.result.elapsed <= 70_000, `${fast.result.elapsed} ms for bypass`);
      else assert.ok(fast.result.elapsed >= 45_000 && fast.result.elapsed <= 60_000, `${fast.result.elapsed} ms for lineup`);
      assert.equal(fast.events.filter(e => e.type === 'finish').length, 1);
      assert.equal(fast.events.filter(e => e.type === 'score').length, slot === 2 ? 0 : 12);
      if (finale) assert.deepEqual(fast.result.position, finale);
      finale = fast.result.position;
      for (const event of fast.events) if (event.type === 'transfer') seen.add(event.body);
    }
    assert.equal(seen.size, 6);
  });
}

test('specialty routes travel below, above, and across the regular floor', () => {
  const [route] = ROUTES;
  const routeA = route.segments.map(segment => segment.candidates[0]);
  const moth = routeA[1].branch.path;
  const wall = routeA[2].branch.path;
  const soda = routeA[3].branch.path;
  const cable = routeA[7].branch.path;
  const wings = routeA[8].branch.path;
  assert.ok(moth.samples.some(([, y]) => y <= -2));
  assert.ok(moth.samples.slice(-25, -1).some(([, y]) => y > 0));
  assert.ok(wall.samples.some(([, y]) => y >= 4));
  assert.ok(wall.samples.filter(([x, y]) => Math.abs(x) > 4.4 && y > 1).length >= 20);
  assert.ok(soda.samples.every(([, y]) => y >= 0 && y <= 0.6));
  assert.ok(cable.samples.some(([, y]) => y >= 4.8));
  assert.ok(wings.samples.some(([, y]) => y >= 3.2));
  assert.ok(cable.samples.slice(-28).every((point, i, group) => i === 0 || point[1] < group[i - 1][1]));
});

test('time expires while an unfinished trick is still in motion', () => {
  const segment = ROUTES[0].segments[0];
  const exit = branchExit(0, segment, first.branch);
  const limit = exit - 0.001;
  const { events, result } = run(new Game(0, { timeLimit: limit }), 30, [center(first)]);
  assert.equal(result.elapsed, limit);
  assert.equal(result.remaining, 0);
  assert.equal(result.score, 0);
  assert.equal(result.timedOut, true);
  assert.equal(result.finished, true);
  assert.ok(result.branchProgress > 0 && result.branchProgress < 1);
  assert.equal(events.filter(event => event.type === 'score').length, 0);
  assert.equal(new Game().timeLimit, TIME_LIMIT);
  const atExit = run(new Game(0, { timeLimit: exit }), 60, [center(first)]);
  assert.equal(atExit.result.score, 150);
  assert.deepEqual(atExit.events.slice(-2).map(event => event.type), ['score', 'finish']);
});

test('threat thresholds break streak only on resolved bypass and gags fire once per attempt', () => {
  const route = ROUTES[0];
  const plan = plannedInputs(route, segment => segment.id === 7 ? undefined : segment.candidates[0]);
  const { events, result } = run(new Game(), 30, plan);
  assert.deepEqual(events.filter(event => event.type === 'gag').map(event => event.level), [2, 4, 6]);
  assert.equal(result.maxStreak, 6);
  assert.equal(result.streak, 5);
  assert.ok(events.some(event => event.type === 'miss' && event.segmentId === 7));
});
