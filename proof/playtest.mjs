#!/usr/bin/env node
// Full-race playtest: drives the real logic module with an autopilot and a
// reckless no-brake driver, then asserts the race completes and braking wins.
import {
  LAP_LENGTH,
  S_CURVE,
  TOTAL_LAPS,
  createRace,
  nextTurn,
  playerLap,
  playerPosition,
  sCurveLine,
  sCurvePhase,
  sectorAt,
  stepRace,
} from '../game/logic.mjs';

function chooseLane(state) {
  const p = state.player;
  let bestLane = 0;
  let bestScore = -Infinity;
  for (const lane of [-0.76, 0, 0.76]) {
    let minClear = Infinity;
    for (const a of state.ai) {
      const gap = a.progress - p.progress;
      if (gap > -12 && gap < 95) minClear = Math.min(minClear, Math.abs(a.lat - lane));
    }
    const score = minClear * 100 - Math.abs(lane - p.lat) * 8 + (lane === 0 ? 4 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestLane = lane;
    }
  }
  return bestLane;
}

function autopilot(state, reckless = false) {
  const p = state.player;
  const sector = sectorAt(p.progress);
  const turn = nextTurn(p.progress);
  let nearest = null;
  for (const a of state.ai) {
    const gap = a.progress - p.progress;
    if (gap > 0 && gap < 95 && (!nearest || gap < nearest.gap)) nearest = { gap, lat: a.lat, speed: a.speed };
  }
  // First tuck in behind the nearest rival to collect slipstream, then move
  // into the clearest of the three lanes while there is still time to pull out.
  let targetLat = chooseLane(state);
  if (nearest && nearest.gap > 12 && nearest.gap < 42) {
    const closing = Math.max(1, (p.speed - nearest.speed) / 3.6);
    const timeToContact = (nearest.gap - 5.5) / closing;
    if (timeToContact > 1.1) targetLat = nearest.lat;
  }
  // Follow the S racing line without leaving the road: the offset is the
  // same small line the AI uses, clamped inside the unchanged width.
  if (sCurvePhase(p.progress) != null) {
    targetLat = Math.max(-0.82, Math.min(0.82, targetLat + sCurveLine(p.progress)));
  }
  const steer = Math.max(-1, Math.min(1, (targetLat - p.lat) * 3.2));
  // Brake later than the rivals: carry speed deep into their braking zone,
  // then settle just above their cautious hairpin pace. The S-curve gets a
  // smooth approach: brake down to its limit before the 100 board sector.
  let desiredSpeed = 330;
  if (sector.name === 'HAIRPIN TURN') desiredSpeed = 122;
  else if (turn.dist > 0) desiredSpeed = 122 + turn.dist * 1.15;
  const lapDist = ((p.progress % LAP_LENGTH) + LAP_LENGTH) % LAP_LENGTH;
  if (sector.name === 'VALLEY S-CURVE') desiredSpeed = Math.min(desiredSpeed, S_CURVE.limit + 6);
  else if (lapDist > S_CURVE.from - 80 && lapDist < S_CURVE.from) {
    desiredSpeed = Math.min(desiredSpeed, S_CURVE.limit + 6 + (S_CURVE.from - lapDist) * 1.1);
  }
  const brake = !reckless && p.speed > desiredSpeed + 4;
  const boost =
    !reckless &&
    sector.name === 'MAIN STRAIGHT' &&
    p.boost > 12 &&
    (p.slipstream || !nearest || nearest.gap > 25);
  return { throttle: !brake, brake, steer, boost };
}

function runRace(reckless = false) {
  const state = createRace(23);
  const dt = 1 / 30;
  let steps = 0;
  let sawLightsBlock = false;
  let maxSpeed = 0;
  let startPosition = null;
  let pos3Lap = null;
  let pos3Time = null;
  let collisionsAtPos3 = null;
  let sCurveMaxAbsLatAI = 0;
  let sCurveMaxAbsLatPlayer = 0;
  let sCurveMaxAISpeed = 0;
  let sCurveOffroadSteps = 0;
  let sCurveCollisions = 0;
  const sCurveLaps = new Set();
  while (state.phase !== 'finished' && steps < 30 * 60 * 12) {
    const before = state.player.progress;
    const collisionsBefore = state.player.collisions;
    const playerInSBefore = sCurvePhase(before) != null;
    stepRace(state, autopilot(state, reckless), dt);
    const playerInS = sCurvePhase(state.player.progress) != null;
    if (playerInS) {
      sCurveLaps.add(Math.floor(Math.max(0, state.player.progress) / LAP_LENGTH));
      sCurveMaxAbsLatPlayer = Math.max(sCurveMaxAbsLatPlayer, Math.abs(state.player.lat));
      if (state.player.offroad) sCurveOffroadSteps += 1;
    }
    if ((playerInSBefore || playerInS) && state.player.collisions > collisionsBefore) {
      sCurveCollisions += state.player.collisions - collisionsBefore;
    }
    for (const a of state.ai) {
      if (sCurvePhase(a.progress) != null) {
        sCurveMaxAbsLatAI = Math.max(sCurveMaxAbsLatAI, Math.abs(a.lat));
        sCurveMaxAISpeed = Math.max(sCurveMaxAISpeed, a.speed);
        if (Math.abs(a.lat) > 1) sCurveOffroadSteps += 1;
      }
    }
    if (state.phase === 'lights' && state.player.progress !== before) sawLightsBlock = false;
    if (state.phase === 'lights' && state.player.speed === 0) sawLightsBlock = true;
    if (state.phase === 'racing' && startPosition == null) startPosition = playerPosition(state);
    if (state.phase === 'racing' && pos3Lap == null && playerPosition(state) <= 3) {
      pos3Lap = playerLap(state);
      pos3Time = state.raceTime;
      collisionsAtPos3 = state.player.collisions;
    }
    maxSpeed = Math.max(maxSpeed, state.player.speed);
    steps += 1;
    if (!Number.isFinite(state.player.progress) || !Number.isFinite(state.player.speed)) {
      throw new Error('non-finite player state');
    }
  }
  return {
    state,
    steps,
    sawLightsBlock,
    maxSpeed,
    startPosition,
    pos3Lap,
    pos3Time,
    collisionsAtPos3,
    sCurveMaxAbsLatAI,
    sCurveMaxAbsLatPlayer,
    sCurveMaxAISpeed,
    sCurveOffroadSteps,
    sCurveCollisions,
    sCurveLaps,
  };
}

const good = runRace(false);
const reckless = runRace(true);
const g = good.state;
const r = reckless.state;

const checks = [
  ['autopilot finishes', g.phase === 'finished'],
  ['all laps counted', playerLap(g) === TOTAL_LAPS && g.player.bestLap != null],
  ['start lights hold the car', good.sawLightsBlock],
  ['starts POS 5', good.startPosition === 5],
  ['reaches POS 3 within one lap', good.pos3Lap === 1],
  ['no collision before POS 3', good.collisionsAtPos3 === 0],
  ['slipstream used', g.player.slipstreamTime > 0.3],
  ['position inside field', playerPosition(g) >= 1 && playerPosition(g) <= 12],
  ['braking beats reckless', g.player.finishTime < r.player.finishTime],
  ['speed reached racing pace', good.maxSpeed > 220],
  ['S-curve seen on every lap', good.sCurveLaps.size === TOTAL_LAPS],
  ['S-curve AI stays on road', good.sCurveMaxAbsLatAI <= 0.86],
  ['S-curve player stays on road', good.sCurveMaxAbsLatPlayer <= 1],
  ['S-curve no offroad or edge hits', good.sCurveOffroadSteps === 0 && good.sCurveCollisions === 0],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed += 1;
}
console.log(
  `overtake proof: POS ${good.startPosition} -> POS 3 on lap ${good.pos3Lap} at ${good.pos3Time?.toFixed(2)}s, collisions ${good.collisionsAtPos3}, slipstream ${g.player.slipstreamTime.toFixed(2)}s`,
);
console.log(
  `s-curve proof: laps ${good.sCurveLaps.size}/${TOTAL_LAPS}, max |lat| AI ${good.sCurveMaxAbsLatAI.toFixed(2)} player ${good.sCurveMaxAbsLatPlayer.toFixed(2)}, max AI speed ${good.sCurveMaxAISpeed.toFixed(1)} km/h, offroad steps ${good.sCurveOffroadSteps}, collisions ${good.sCurveCollisions}`,
);
console.log(
  `autopilot: finish ${g.player.finishTime?.toFixed(2)}s pos ${playerPosition(g)}/12 bestLap ${g.player.bestLap?.toFixed(2)}s lastLap ${g.player.lastLap?.toFixed(2)}s collisions ${g.player.collisions}`,
);
console.log(
  `reckless:  finish ${r.player.finishTime?.toFixed(2)}s pos ${playerPosition(r)}/12 bestLap ${r.player.bestLap?.toFixed(2)}s collisions ${r.player.collisions}`,
);
if (failed) process.exit(1);
console.log('PLAYTEST PASS');
