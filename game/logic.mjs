// Mountain GT race simulation.
//
// This module owns every number the HUD shows: positions, lap times,
// speeds, boost and the next-turn distance all come from the state it
// steps. It draws nothing, so the browser renderer and the Node
// playtest can drive the exact same race and agree on the result.
//
// Distances are metres along the lap, speeds are km/h, and lateral
// offsets run from -1 at the left kerb to +1 at the right kerb.
//
// The race in one paragraph: twelve cars start from the lights, the
// player in fifth. The straight rewards a slipstream tow, the S-curve
// rewards a smooth entry, and the hairpin rewards braking later than
// the rivals dare. Five laps of that is the whole game; the finish
// screen reports the position, the total time and the best lap.
//
// Invariants the playtest holds this module to:
//   - the start lights hold every car until green;
//   - the player starts fifth and can reach third inside one lap
//     without touching anyone;
//   - slipstream time accumulates behind a rival on the straight;
//   - no AI car ever leaves the road in the S-curve, on any lap;
//   - a driver who brakes beats a driver who does not.
//
// Sector notes, in lap order:
//   MAIN STRAIGHT (0-420 m): full throttle; the slipstream tow and
//     the boost meter decide who arrives at the S first.
//   VALLEY S-CURVE (420-520 m): right sweep then back left; the
//     limit is generous but an entry far over it scrubs speed and
//     drifts outward until the car settles.
//   HAIRPIN TURN (520-760 m): the slow corner. Rivals brake from
//     180-220 m out and settle near 94 km/h; the player may brake
//     later, which is the second overtaking point of the lap.
//   VALLEY CLIMB (760-1200 m): a fast climb back to the line where
//     the packs stretch out again before the next lap.
//
// Boost economy: the meter starts at 52, drains while boosting, and
// refills slowly inside a slipstream, so the tow is worth taking
// even when the pass itself waits for the braking zone.

export const LAP_LENGTH = 1200;
export const TOTAL_LAPS = 5;
export const FIELD_SIZE = 12;

// The lap is four sectors. The far S-curve starts right after the 100
// brake board, sweeps right then back left, and hands over to the
// hairpin; the climb after it brings the field back to the straight.
export const S_CURVE = { name: 'VALLEY S-CURVE', from: 420, to: 520, limit: 238 };
export const HAIRPIN = { name: 'HAIRPIN TURN', from: 520, to: 760, limit: 98 };

export const SECTORS = [
  { name: 'MAIN STRAIGHT', from: 0, to: S_CURVE.from, limit: 330 },
  S_CURVE,
  HAIRPIN,
  { name: 'VALLEY CLIMB', from: HAIRPIN.to, to: LAP_LENGTH, limit: 215 },
];

const TOTAL_DISTANCE = LAP_LENGTH * TOTAL_LAPS;
const SLIPSTREAM_MIN_GAP = 3;
const SLIPSTREAM_MAX_GAP = 26;
const SLIPSTREAM_LATERAL_WINDOW = 0.55;
const SLIPSTREAM_FACTOR = 1.08;
const ROAD_EDGE = 1;
const LAT_LIMIT = 1.3;
const AI_LAT_LIMIT = 0.82;
const CONTACT_GAP = 5.5;
const CONTACT_LATERAL = 0.7;

// Small deterministic generator: the same seed always fields the same
// rivals, so a playtest run is reproducible to the metre.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function nextRandom() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lapDistance(progress) {
  return ((progress % LAP_LENGTH) + LAP_LENGTH) % LAP_LENGTH;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function moveToward(current, target, maxStep) {
  const delta = target - current;
  if (Math.abs(delta) <= maxStep) return target;
  return current + Math.sign(delta) * maxStep;
}

export function sectorAt(progress) {
  const d = lapDistance(progress);
  for (const sector of SECTORS) {
    if (d >= sector.from && d < sector.to) return sector;
  }
  return SECTORS[0];
}

export function nextTurn(progress) {
  const d = lapDistance(progress);
  if (d >= HAIRPIN.from && d < HAIRPIN.to) {
    return { label: HAIRPIN.name, dist: 0 };
  }
  const ahead = d < HAIRPIN.from ? HAIRPIN.from - d : LAP_LENGTH - d + HAIRPIN.from;
  return { label: HAIRPIN.name, dist: Math.round(ahead) };
}

export function sCurvePhase(progress) {
  const d = lapDistance(progress);
  if (d < S_CURVE.from || d >= S_CURVE.to) return null;
  return (d - S_CURVE.from) / (S_CURVE.to - S_CURVE.from);
}

// The racing line through the S leans toward the right apex first and
// then the left one. The lean is deliberately small: both AI columns
// keep a full car width of road on either side of it.
export function sCurveLine(progress) {
  const phase = sCurvePhase(progress);
  if (phase == null) return 0;
  return Math.sin(phase * Math.PI * 2) * 0.16;
}

export function formatTime(seconds) {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = rest.toFixed(2).padStart(5, '0');
  return `${mm}:${ss}`;
}

export function gearFor(speed) {
  const thresholds = [55, 105, 150, 205, 260];
  let gear = 1;
  for (const limit of thresholds) {
    if (speed >= limit) gear += 1;
  }
  return gear;
}

// Eleven rivals in packs of two or three. Inside a pack the cars sit
// about two car lengths apart; packs are separated by a clear gap, so
// the field reads as flowing groups instead of one parked cluster.
// Each rival keeps its own pace and braking distance, which is what
// makes the gaps between packs open and close on their own.
const AI_DEFS = [
  { id: 'red', name: 'Rival Merah', number: 7, startGap: 22, pace: 0.972, column: -1, laneOffset: -0.02, brakeDistance: 205 },
  { id: 'green', name: 'Rival Hijau', number: 11, startGap: 31, pace: 0.986, column: 1, laneOffset: 0.02, brakeDistance: 190 },
  { id: 'yellow', name: 'Rival Kuning', number: 4, startGap: 49, pace: 0.958, column: -1, laneOffset: 0.03, brakeDistance: 220 },
  { id: 'black', name: 'Rival Hitam', number: 9, startGap: 58, pace: 0.994, column: 1, laneOffset: -0.03, brakeDistance: 180 },
  { id: 'ai5', name: 'Pembalap 5', number: 31, startGap: -14, pace: 0.945, column: 1, laneOffset: 0.01, brakeDistance: 200 },
  { id: 'ai6', name: 'Pembalap 6', number: 18, startGap: -23, pace: 0.938, column: -1, laneOffset: -0.01, brakeDistance: 210 },
  { id: 'ai7', name: 'Pembalap 7', number: 42, startGap: -41, pace: 0.93, column: 1, laneOffset: -0.02, brakeDistance: 195 },
  { id: 'ai8', name: 'Pembalap 8', number: 55, startGap: -50, pace: 0.922, column: -1, laneOffset: 0.02, brakeDistance: 215 },
  { id: 'ai9', name: 'Pembalap 9', number: 63, startGap: -68, pace: 0.915, column: 1, laneOffset: 0.03, brakeDistance: 205 },
  { id: 'ai10', name: 'Pembalap 10', number: 77, startGap: -77, pace: 0.908, column: -1, laneOffset: -0.03, brakeDistance: 190 },
  { id: 'ai11', name: 'Pembalap 11', number: 88, startGap: -95, pace: 0.9, column: 1, laneOffset: 0.0, brakeDistance: 220 },
];

function freshPlayer() {
  return {
    progress: 0,
    speed: 0,
    lat: 0,
    boost: 52,
    boosting: false,
    slipstream: false,
    slipstreamTime: 0,
    offroad: false,
    lapStartTime: 0,
    lastLap: null,
    bestLap: null,
    collisions: 0,
    barrierCooldown: 0,
    spinTimer: 0,
    finished: false,
    finishTime: null,
  };
}

export function createRace(seed = 23) {
  const rand = mulberry32(seed);
  const ai = AI_DEFS.map((def, index) => ({
    ...def,
    progress: def.startGap,
    speed: 0,
    lat: def.column * 0.76 + def.laneOffset,
    topSpeed: 286 * def.pace + rand() * 3,
    hitCooldown: 0,
    phase: rand() * Math.PI * 2,
    finished: false,
    finishTime: null,
    index,
  }));
  return {
    phase: 'lights',
    lightTimer: 0,
    lightsOn: 0,
    holdTime: 0.5 + rand() * 0.7,
    raceTime: 0,
    player: freshPlayer(),
    ai,
    message: '',
    messageTimer: 0,
  };
}

function standings(state) {
  const rows = [];
  rows.push({
    id: 'player',
    progress: state.player.progress,
    finished: state.player.finished,
    finishTime: state.player.finishTime,
  });
  for (const a of state.ai) {
    rows.push({ id: a.id, progress: a.progress, finished: a.finished, finishTime: a.finishTime });
  }
  rows.sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.progress - a.progress;
  });
  return rows;
}

export function playerPosition(state) {
  const rows = standings(state);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].id === 'player') return i + 1;
  }
  return rows.length;
}

export function playerLap(state) {
  const done = Math.floor(Math.max(0, state.player.progress) / LAP_LENGTH);
  return Math.min(TOTAL_LAPS, done + 1);
}

// One rival's target speed: the sector limit scaled by its pace, eased
// down early for the hairpin and settled before the S so the whole
// field is already smooth when the road starts to bend. A light
// rubber band keeps the packs in touch without deciding the race.
function aiTargetSpeed(state, a) {
  const sector = sectorAt(a.progress);
  const d = lapDistance(a.progress);
  const paceFactor = 0.84 + a.pace * 0.11;
  let target = Math.min(a.topSpeed, sector.limit * paceFactor);

  const toHairpin = d < HAIRPIN.from ? HAIRPIN.from - d : Infinity;
  if (toHairpin < a.brakeDistance) {
    const corner = HAIRPIN.limit * paceFactor;
    target = Math.min(target, corner + Math.max(0, toHairpin - 35) * 0.55);
  }

  const toSCurve = d < S_CURVE.from ? S_CURVE.from - d : Infinity;
  if (toSCurve < 130) {
    const settle = S_CURVE.limit * paceFactor + Math.max(0, toSCurve - 30) * 0.65;
    target = Math.min(target, settle);
  }

  const gapToPlayer = a.progress - state.player.progress;
  if (gapToPlayer > 220) target *= 0.985;
  if (gapToPlayer < -220) target *= 1.012;
  return target;
}

// The two loose columns drift a little and tuck in through the S,
// following its racing line. The centre gap between them stays a car
// wide and keeps moving, which is the player's way through.
function aiLateralTarget(state, a) {
  const phase = sCurvePhase(a.progress);
  const drift = Math.sin(state.raceTime * 0.12) * 0.015;
  const wobble = Math.sin(state.raceTime * 0.28 + a.phase) * 0.01;
  const column = phase == null ? 0.76 : 0.76 - 0.08 * Math.sin(Math.PI * phase);
  const wanted = a.column * column + sCurveLine(a.progress) + drift + a.laneOffset + wobble;
  return clamp(wanted, -AI_LAT_LIMIT, AI_LAT_LIMIT);
}

function stepAI(state, dt) {
  for (const a of state.ai) {
    if (a.finished) continue;
    const target = aiTargetSpeed(state, a);
    const accel = a.speed < target ? 18 : 82;
    a.speed = moveToward(a.speed, target, accel * dt);
    a.progress += (a.speed / 3.6) * dt;
    a.lat = clamp(moveToward(a.lat, aiLateralTarget(state, a), 0.45 * dt), -AI_LAT_LIMIT, AI_LAT_LIMIT);
    if (a.progress >= TOTAL_DISTANCE) {
      a.finished = true;
      a.finishTime = state.raceTime;
    }
  }
}

function stepLights(state, dt) {
  state.lightTimer += dt;
  state.lightsOn = Math.min(5, Math.floor(state.lightTimer / 0.6) + 1);
  if (state.lightTimer >= 5 * 0.6 + state.holdTime) {
    state.phase = 'racing';
    state.lightsOn = 0;
    state.message = 'GO!';
    state.messageTimer = 1.2;
  }
}

function detectSlipstream(state) {
  const p = state.player;
  for (const a of state.ai) {
    const gap = a.progress - p.progress;
    const aligned = Math.abs(a.lat - p.lat) < SLIPSTREAM_LATERAL_WINDOW;
    if (gap > SLIPSTREAM_MIN_GAP && gap < SLIPSTREAM_MAX_GAP && aligned) return true;
  }
  return false;
}

// Longitudinal physics for the player: engine pull that fades with
// speed, boost and slipstream multipliers, drag, offroad scrub, and
// the two corners punishing an entry that is simply too fast.
function stepPlayerSpeed(state, input, dt) {
  const p = state.player;
  const sector = sectorAt(p.progress);
  const phase = sCurvePhase(p.progress);

  p.slipstream = detectSlipstream(state);
  const slipFactor = p.slipstream ? SLIPSTREAM_FACTOR : 1;
  if (p.slipstream) {
    p.boost = Math.min(100, p.boost + 8 * dt);
    p.slipstreamTime += dt;
  }
  p.boosting = Boolean(input.boost && p.boost > 0 && p.speed > 35);
  if (p.boosting) p.boost = Math.max(0, p.boost - 17 * dt);

  if (p.spinTimer > 0) {
    p.spinTimer -= dt;
    p.speed -= 45 * dt;
  } else if (input.throttle) {
    const pull = 56 * (1 - p.speed / 322) + 8;
    p.speed += pull * (p.boosting ? 1.45 : 1) * slipFactor * dt;
  }
  if (input.brake) p.speed -= 98 * dt;
  p.speed -= (3.5 + p.speed * 0.008) * dt;

  p.offroad = Math.abs(p.lat) > ROAD_EDGE;
  if (p.offroad) p.speed -= 60 * dt;
  if (p.barrierCooldown > 0) p.barrierCooldown -= dt;

  const hairpinHot = sector.name === HAIRPIN.name && p.speed > sector.limit + 28;
  if (hairpinHot) {
    p.speed -= 300 * dt;
    p.lat -= 2.6 * dt;
  }

  const sHot = phase != null && p.speed > S_CURVE.limit + 24;
  if (sHot) {
    const overspeed = Math.min(1, (p.speed - (S_CURVE.limit + 24)) / 70);
    const outward = -Math.sin(phase * Math.PI * 2);
    p.speed -= (90 + 130 * overspeed) * dt;
    p.lat += outward * (0.35 + 0.75 * overspeed) * dt;
  }

  if (sector.name === HAIRPIN.name && p.lat < -1.08 && p.barrierCooldown <= 0) {
    p.speed = Math.min(p.speed, 18);
    p.lat = -0.4;
    p.collisions += 1;
    p.barrierCooldown = 1;
    p.spinTimer = 2.2;
    state.message = 'Pagar!';
    state.messageTimer = 0.8;
  }

  const cap = (p.boosting ? 332 : 314) * slipFactor;
  p.speed = Math.max(0, p.speed);
  if (p.speed > cap) p.speed = Math.max(cap, p.speed - 22 * dt);
  return { sector, phase, hairpinHot, sHot };
}

// Steering fades when the front tyres wash out: almost gone in a hot
// hairpin entry, about half left through a hot S.
function stepPlayerSteering(state, input, dt, corner) {
  const p = state.player;
  let grip = 1;
  if (corner.hairpinHot) grip = 0.22;
  else if (corner.sHot) grip = 0.55;
  const rate = (0.55 + p.speed / 240) * grip;
  p.lat += (input.steer ?? 0) * rate * dt * 1.5;
  p.lat = clamp(p.lat, -LAT_LIMIT, LAT_LIMIT);
}

function stepContacts(state, dt) {
  const p = state.player;
  for (const a of state.ai) {
    if (a.hitCooldown > 0) a.hitCooldown -= dt;
    const gap = a.progress - p.progress;
    const touching = Math.abs(gap) < CONTACT_GAP && Math.abs(a.lat - p.lat) < CONTACT_LATERAL;
    if (a.hitCooldown <= 0 && touching && p.speed > a.speed * 0.9) {
      p.speed = Math.min(p.speed, a.speed * 0.94);
      p.lat += (p.lat < a.lat ? -1 : 1) * 0.3;
      p.collisions += 1;
      a.hitCooldown = 0.7;
      state.message = 'Kontak!';
      state.messageTimer = 0.8;
    }
  }
}

function recordLap(state) {
  const p = state.player;
  const lapTime = state.raceTime - p.lapStartTime;
  p.lastLap = lapTime;
  p.bestLap = p.bestLap == null ? lapTime : Math.min(p.bestLap, lapTime);
  p.lapStartTime = state.raceTime;
}

export function stepRace(state, input, dt) {
  const p = state.player;
  if (state.messageTimer > 0) state.messageTimer -= dt;
  if (state.phase === 'lights') {
    stepLights(state, dt);
    return state;
  }
  if (state.phase === 'finished') return state;

  state.raceTime += dt;
  const lapBefore = Math.floor(Math.max(0, p.progress) / LAP_LENGTH);

  const corner = stepPlayerSpeed(state, input, dt);
  stepPlayerSteering(state, input, dt, corner);
  p.progress += (p.speed / 3.6) * dt;
  stepContacts(state, dt);
  stepAI(state, dt);

  const lapAfter = Math.floor(Math.max(0, p.progress) / LAP_LENGTH);
  if (lapAfter > lapBefore && lapAfter < TOTAL_LAPS) {
    recordLap(state);
    state.message = `LAP ${lapAfter + 1}/${TOTAL_LAPS}`;
    state.messageTimer = 1.4;
  }
  if (p.progress >= TOTAL_DISTANCE && !p.finished) {
    p.finished = true;
    p.finishTime = state.raceTime;
    recordLap(state);
    state.phase = 'finished';
    state.message = 'FINISH!';
    state.messageTimer = 3;
  }
  return state;
}
