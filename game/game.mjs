// Mountain GT renderer: draws the painted circuit board, the cars on
// its road, and the live HUD over the top. Every number on screen
// comes from logic.mjs; this file only turns state into pixels.
//
// How a frame is built, back to front:
//   1. the painted board image fills the canvas — mountains, stands,
//      fences and the road surface are one painting, not layers;
//   2. the chequered finish line, brake boards and start gantry are
//      drawn on that road in its own perspective;
//   3. rival sprites are placed far-to-near so nearer cars overlap
//      farther ones, each grounded by its contact shadow;
//   4. the player car sits at the fixed chase anchor, large in frame;
//   5. speed lines streak the frame edges at high speed;
//   6. the HUD panels go on last, clear of the road centre.
//
// The HUD mirrors the approved mock: position and lap top-left, lap
// time top-centre, GPS and next-turn top-right, the analog
// speedometer bottom-left, the boost bar bottom-centre, and the
// minimap bottom-right. Nothing in the HUD is a picture of a number:
// position, lap, times, speed, gear, boost and turn distance are all
// read from the live race state on every frame.
//
// Screenshot poses (?shot=start, ?shot=turn, ?shot=overtake,
// ?shot=finish) freeze that same state at named moments; the dossier
// pictures are renders of this code in those poses, in the order
// cover, start, overtake, finish.
//
// Controls: arrow keys or WASD drive, Shift or Space spends boost,
// R restarts the race. On touch screens the left and right thirds
// steer and the middle third accelerates. The simulation steps twice
// per animation frame so steering stays smooth at any refresh rate,
// and a screenshot pose never steps at all — it holds its moment.
//
// Reading the frame at a glance:
//   - the big cyan number top-left is the live position, with the
//     lap under it; the centre clock is the current lap time;
//   - the GPS chip counts the whole race, and the gold line under
//     it names the next corner and its distance in metres;
//   - the round dial bottom-left is the speedometer, its digital
//     readout and gear taken from the same speed the physics uses;
//   - the segmented bar bottom-centre is boost charge, filled
//     cyan while the tow or the button is feeding it;
//   - the minimap dots are the field: red for the four painted
//     rivals, pale for the rest, cyan for the player.
//
// The painted board never moves. Speed is shown by the cars, the
// streaks at the frame edges, and the numbers — the road itself
// stays the accepted painting from the first frame to the finish.

import {
  LAP_LENGTH,
  TOTAL_LAPS,
  createRace,
  formatTime,
  gearFor,
  nextTurn,
  playerLap,
  playerPosition,
  stepRace,
} from './logic.mjs';

const W = 1600;
const H = 900;
const VP_Y = 452;
const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');

const CYAN = '#2dd4ee';
const PAPER = '#f6fafc';
const GOLD = '#f5c542';
const PANEL_FILL = 'rgba(6,18,28,0.9)';
const PANEL_EDGE = 'rgba(45,212,238,0.9)';

const board = new Image();
board.src = 'assets/track-board.jpg';

const sprites = {};
for (const id of ['player', 'red', 'green', 'yellow', 'black']) {
  const img = new Image();
  img.src = id === 'player' ? 'assets/cars/player-blue.png' : `assets/cars/rival-${id}.png`;
  sprites[id] = img;
}

// Road geometry over the painting. The near road and the camera are
// the accepted ones; far away, just after the 100 board, the road
// sweeps right then back left and disappears behind the grandstand.
// The width formula never changes, so the road is exactly as wide at
// the horizon as the painting says it should be.
const PLAYER_S = 0.37;
const CAR_WIDTH_FACTOR = 0.625;
const CAR_ROAD_SCALE = 0.86;

function farSCurveOffset(s) {
  if (s <= 0.7) return 0;
  const u = (s - 0.7) / 0.3;
  const bump = Math.sin(Math.PI * u) ** 2;
  const settle = u * u * u * (10 - 15 * u + 6 * u * u);
  return 180 * bump - 75 * settle;
}

function trackPoint(s) {
  const y = H - (H - VP_Y) * Math.pow(s, 1.55);
  const center = 790 + 255 * Math.pow(s, 1.85) + 10 * Math.sin(s * 2.1) * (1 - s) + farSCurveOffset(s);
  const half = 900 * Math.pow(1 - s, 1.12) + 26;
  return { y, center, half };
}

function roadX(s, lat) {
  const t = trackPoint(s);
  return t.center + lat * t.half * 0.72;
}

function carRoadX(s, lat) {
  const t = trackPoint(s);
  return t.center + lat * t.half * CAR_ROAD_SCALE;
}

// A rival `gap` metres ahead maps to a depth on the painted road.
// The mapping spreads packs along the visible road instead of letting
// them stack at one depth.
function rivalScreen(gap) {
  if (gap < -12) return null;
  const s = gap >= 0 ? PLAYER_S + 0.6 * (gap / (gap + 64)) : PLAYER_S + gap * 0.012;
  const t = trackPoint(s);
  return { s, y: t.y, half: t.half, width: t.half * CAR_WIDTH_FACTOR };
}

let state = createRace(23);
const keys = new Set();
let pointerSteer = 0;
let pointerThrottle = false;

// Screenshot poses: ?shot=… freezes the race in a named moment so the
// dossier pictures are renders of this same code.
const params = new URLSearchParams(location.search);
const shot = params.get('shot');

function placeRivals(placements, fallbackSpeed) {
  for (const a of state.ai) {
    const placed = placements[a.id];
    const fallbackGap = -28 - Math.floor(a.index / 2) * 18 - (a.index % 2) * 9;
    a.progress = state.player.progress + (placed ? placed.gap : fallbackGap);
    if (placed) a.lat = placed.lat;
    a.speed = placed ? placed.speed : fallbackSpeed;
  }
}

if (shot === 'race') {
  state.phase = 'racing';
  state.raceTime = 72.4;
  state.player.progress = LAP_LENGTH + 380;
  state.player.lapStartTime = 48.22;
  state.player.speed = 187;
  state.player.boost = 68;
  state.player.lat = 0;
  const gaps = { red: 22, green: 31, yellow: 49, black: 58 };
  const lats = { red: -0.76, green: 0.76, yellow: -0.71, black: 0.71 };
  for (const a of state.ai) {
    a.progress = state.player.progress + (gaps[a.id] ?? -14 - Math.floor(a.index / 2) * 18 - (a.index % 2) * 9);
    if (lats[a.id] != null) a.lat = lats[a.id];
    a.speed = 205;
  }
}
if (shot === 'overtake') {
  state.phase = 'racing';
  state.raceTime = 41.2;
  state.player.progress = LAP_LENGTH + 430;
  state.player.lapStartTime = 22.78;
  state.player.speed = 292;
  state.player.boost = 68;
  state.player.lat = 0.02;
  placeRivals({
    red: { gap: -14, lat: -0.76, speed: 284 },
    green: { gap: -2, lat: 0.76, speed: 286 },
    yellow: { gap: 44, lat: -0.76, speed: 280 },
    black: { gap: 72, lat: 0.76, speed: 288 },
  }, 260);
}
if (shot === 'start') {
  state.phase = 'lights';
  state.lightsOn = 4;
  state.lightTimer = 2.2;
  state.player.progress = 0;
  state.player.speed = 0;
  state.player.boost = 52;
  state.player.lat = 0;
  for (const a of state.ai) a.speed = 0;
}
if (shot === 'turn') {
  state.phase = 'racing';
  state.raceTime = 96.5;
  state.player.progress = 2 * LAP_LENGTH + 545;
  state.player.lapStartTime = 74.1;
  state.player.speed = 118;
  state.player.boost = 41;
  state.player.lat = -0.3;
  placeRivals({
    red: { gap: 24, lat: -0.7, speed: 102 },
    green: { gap: 38, lat: 0.6, speed: 108 },
    yellow: { gap: 66, lat: -0.5, speed: 96 },
    black: { gap: 80, lat: 0.4, speed: 112 },
  }, 150);
}
if (shot === 'finish') {
  state.phase = 'finished';
  state.raceTime = 112.5;
  state.player.progress = TOTAL_LAPS * LAP_LENGTH;
  state.player.speed = 164;
  state.player.boost = 23;
  state.player.lat = 0.1;
  state.player.finished = true;
  state.player.finishTime = 112.5;
  state.player.bestLap = 21.87;
  state.player.lastLap = 21.87;
  state.message = 'FINISH!';
  state.messageTimer = 3;
  const gaps = { red: -20, green: -29, yellow: -47, black: -56 };
  for (const a of state.ai) {
    a.progress = state.player.progress + (gaps[a.id] ?? -72 - Math.floor(a.index / 2) * 18 - (a.index % 2) * 9);
    a.speed = 150;
  }
}

addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  keys.add(key);
  if (key === 'r') state = createRace(23);
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointerdown', (e) => {
  const x = e.clientX / innerWidth;
  pointerSteer = x < 0.33 ? -1 : x > 0.67 ? 1 : 0;
  pointerThrottle = x >= 0.33 && x <= 0.67;
});
addEventListener('pointerup', () => {
  pointerSteer = 0;
  pointerThrottle = false;
});

function readInput() {
  const left = keys.has('arrowleft') || keys.has('a');
  const right = keys.has('arrowright') || keys.has('d');
  return {
    throttle: keys.has('arrowup') || keys.has('w') || pointerThrottle,
    brake: keys.has('arrowdown') || keys.has('s'),
    steer: (right ? 1 : 0) - (left ? 1 : 0) + pointerSteer,
    boost: keys.has('shift') || keys.has(' '),
  };
}

// Small drawing helpers so the HUD code below reads as layout, not
// canvas bookkeeping.
function quad(points, fill) {
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function panel(points, fill = 'rgba(6,18,28,0.88)') {
  quad(points, fill);
  ctx.strokeStyle = PANEL_EDGE;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function roundedPanel(x, y, w, h, r = 10) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = PANEL_FILL;
  ctx.fill();
  ctx.strokeStyle = PANEL_EDGE;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function text(value, x, y, font, color, align = 'left') {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(value, x, y);
}

function disc(x, y, r, fill) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

// The chequered line lies across the road at the lap boundary: two
// rows of twelve squares following the road's perspective.
function drawFinishLine() {
  const cols = 12;
  const rows = 2;
  const s0 = 0.5;
  const s1 = 0.515;
  for (let r = 0; r < rows; r++) {
    const sa = s0 + ((s1 - s0) * r) / rows;
    const sb = s0 + ((s1 - s0) * (r + 1)) / rows;
    for (let c = 0; c < cols; c++) {
      const la = -1 + (2 * c) / cols;
      const lb = -1 + (2 * (c + 1)) / cols;
      const light = (r + c) % 2 === 0;
      quad(
        [
          [roadX(sa, la), trackPoint(sa).y],
          [roadX(sa, lb), trackPoint(sa).y],
          [roadX(sb, lb), trackPoint(sb).y],
          [roadX(sb, la), trackPoint(sb).y],
        ],
        light ? 'rgba(245,245,240,0.95)' : 'rgba(18,18,20,0.95)',
      );
    }
  }
}

// The start gantry straddles the road with the five start lights.
function drawGantry() {
  const s = 0.63;
  const t = trackPoint(s);
  const scale = t.half / trackPoint(0.08).half;
  const leftX = roadX(s, -1.1);
  const rightX = roadX(s, 1.1);
  const topY = t.y - 230 * scale - 40;
  ctx.strokeStyle = 'rgba(30,34,38,0.95)';
  ctx.lineWidth = Math.max(3, 9 * scale);
  ctx.beginPath();
  ctx.moveTo(leftX, t.y);
  ctx.lineTo(leftX, topY);
  ctx.lineTo(rightX, topY);
  ctx.lineTo(rightX, t.y);
  ctx.stroke();
  const cx = (leftX + rightX) / 2;
  const lightR = Math.max(4, 13 * scale);
  for (let i = 0; i < 5; i++) {
    let color = '#2a2f33';
    if (state.phase === 'lights' && i < state.lightsOn) color = '#e63b2e';
    if (state.phase === 'racing' && state.raceTime < 1.2) color = '#37d67a';
    disc(cx + (i - 2) * lightR * 2.6, topY, lightR, color);
  }
}

// Brake boards on the right verge count down to the hairpin.
function drawBrakeMarkers() {
  const markers = [
    { s: 0.6, label: '150' },
    { s: 0.7, label: '100' },
    { s: 0.8, label: '50' },
    { s: 0.88, label: '>>' },
  ];
  for (const m of markers) {
    const t = trackPoint(m.s);
    const scale = t.half / trackPoint(0.08).half;
    const x = roadX(m.s, 1.14);
    const w = Math.max(26, 84 * scale);
    const h = w * 0.62;
    ctx.strokeStyle = 'rgba(35,38,40,0.9)';
    ctx.lineWidth = Math.max(2, 5 * scale);
    ctx.beginPath();
    ctx.moveTo(x, t.y);
    ctx.lineTo(x, t.y - h);
    ctx.stroke();
    ctx.fillStyle = 'rgba(16,22,28,0.92)';
    ctx.fillRect(x - w / 2, t.y - h * 1.9, w, h);
    ctx.strokeStyle = '#e8e8e2';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x - w / 2, t.y - h * 1.9, w, h);
    text(m.label, x, t.y - h * 1.28, `italic 700 ${Math.max(10, h * 0.52)}px Arial, sans-serif`, '#f2f2ea', 'center');
  }
}

// One car sprite with its contact shadow: two soft ellipses under the
// body keep it sitting on the asphalt instead of floating over it.
function drawCar(img, cx, bottomY, width, tilt = 0) {
  if (!img.complete || img.naturalWidth === 0) return;
  const height = (width * img.naturalHeight) / img.naturalWidth;
  for (const [alpha, rx, ry, lift] of [
    [0.5, 0.46, 0.09, 0.03],
    [0.35, 0.38, 0.06, 0.02],
  ]) {
    ctx.fillStyle = `rgba(5,8,10,${alpha})`;
    ctx.beginPath();
    ctx.ellipse(cx, bottomY - height * lift, width * rx, height * ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(cx, bottomY);
  ctx.rotate(tilt);
  ctx.drawImage(img, -width / 2, -height, width, height);
  ctx.restore();
}

function drawCars() {
  const p = state.player;
  const visible = [];
  for (const a of state.ai) {
    if (!sprites[a.id]) continue;
    const gap = a.progress - p.progress;
    const scr = rivalScreen(gap);
    if (scr) visible.push({ a, gap, scr });
  }
  visible.sort((x, y) => y.gap - x.gap);
  for (const { a, scr } of visible) {
    drawCar(sprites[a.id], carRoadX(scr.s, a.lat), scr.y + 4, scr.width);
  }
  const t = trackPoint(PLAYER_S);
  const bob = state.phase === 'racing' ? Math.sin(state.raceTime * 22) * Math.min(2, p.speed / 140) : 0;
  const tilt = (readInput().steer || 0) * 0.012;
  drawCar(sprites.player, carRoadX(PLAYER_S, p.lat), t.y + 6 + bob, t.half * CAR_WIDTH_FACTOR, tilt);
}

// Speed lines at the frame edges once the car is genuinely fast, so a
// 292 km/h speedometer also reads in the picture. The streaks are
// seeded per frame bucket: they jump like motion blur, never flicker.
function drawSpeedLines() {
  const speed = state.player.speed;
  if (state.phase !== 'racing' || speed < 230) return;
  const strength = Math.min(1, (speed - 230) / 80);
  const bucket = Math.floor(state.raceTime * 24);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < 30; i++) {
    const seed = Math.sin((i + 1) * 127.1 + bucket * 311.7) * 43758.5453;
    const frac = seed - Math.floor(seed);
    const side = i % 2 === 0 ? 0 : 1;
    const y = 120 + frac * (H - 260);
    const len = (50 + frac * 110) * (0.5 + strength * 0.7);
    const x = side === 0 ? 8 + frac * 30 : W - 8 - frac * 30;
    const tilt = (y - H / 2) * 0.06;
    ctx.strokeStyle = `rgba(230,244,248,${(0.08 + strength * 0.14).toFixed(3)})`;
    ctx.lineWidth = 2.5 + frac * 2.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(side === 0 ? x + len : x - len, y + tilt);
    ctx.stroke();
  }
  ctx.restore();
}

// Analog speedometer: tick ring, needle, digital speed and gear.
function drawSpeedometer(speed) {
  const cx = 152;
  const cy = 738;
  const r = 128;
  disc(cx, cy, r, 'rgba(6,18,28,0.9)');
  ctx.strokeStyle = PANEL_EDGE;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  const a0 = Math.PI * 0.78;
  const a1 = Math.PI * 2.22;
  for (let i = 0; i <= 16; i++) {
    const a = a0 + ((a1 - a0) * i) / 16;
    const major = i % 4 === 0;
    ctx.strokeStyle = i > 13 ? '#e0564b' : '#dfe9ee';
    ctx.lineWidth = major ? 3 : 1.6;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (major ? r - 22 : r - 13), cy + Math.sin(a) * (major ? r - 22 : r - 13));
    ctx.lineTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
    ctx.stroke();
  }
  const na = a0 + (a1 - a0) * Math.min(1, speed / 320);
  ctx.strokeStyle = '#f4f7f8';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(na) * (r - 34), cy + Math.sin(na) * (r - 34));
  ctx.stroke();
  text(String(Math.round(speed)), cx - 8, cy + 62, 'italic 800 62px Arial, sans-serif', CYAN, 'center');
  text('km/h', cx + 62, cy + 62, 'italic 700 22px Arial, sans-serif', CYAN, 'center');
  text(`GEAR ${gearFor(speed)}`, cx, cy + 94, 'italic 800 26px Arial, sans-serif', GOLD, 'center');
}

// The minimap outline is this circuit's own shape; dots ride it at
// each car's lap fraction.
const MAP_PATH = [
  [0.3, 0.08], [0.52, 0.05], [0.72, 0.14], [0.8, 0.32], [0.66, 0.48],
  [0.78, 0.66], [0.62, 0.84], [0.38, 0.88], [0.22, 0.7], [0.3, 0.48], [0.18, 0.28],
];

function mapPoint(frac, x0, y0, w, h) {
  const n = MAP_PATH.length;
  const pos = (((frac % 1) + 1) % 1) * n;
  const i = Math.floor(pos) % n;
  const j = (i + 1) % n;
  const t = pos - Math.floor(pos);
  return [
    x0 + (MAP_PATH[i][0] + (MAP_PATH[j][0] - MAP_PATH[i][0]) * t) * w,
    y0 + (MAP_PATH[i][1] + (MAP_PATH[j][1] - MAP_PATH[i][1]) * t) * h,
  ];
}

function drawMinimap() {
  const x = 1318;
  const y = 612;
  const w = 258;
  const h = 258;
  roundedPanel(x, y, w, h, 14);
  roundedPanel(x + 74, y - 18, 110, 30, 8);
  text('MINIMAP', x + 129, y + 4, 'italic 800 19px Arial, sans-serif', CYAN, 'center');
  ctx.beginPath();
  MAP_PATH.forEach(([px, py], i) => {
    const mx = x + 18 + px * (w - 36);
    const my = y + 22 + py * (h - 44);
    if (i === 0) ctx.moveTo(mx, my);
    else ctx.lineTo(mx, my);
  });
  ctx.closePath();
  ctx.strokeStyle = CYAN;
  ctx.lineWidth = 4;
  ctx.stroke();
  for (const a of state.ai) {
    const [mx, my] = mapPoint(a.progress / LAP_LENGTH, x + 18, y + 22, w - 36, h - 44);
    disc(mx, my, sprites[a.id] ? 5 : 3.5, sprites[a.id] ? '#e0564b' : 'rgba(200,210,215,0.75)');
  }
  const [px, py] = mapPoint(state.player.progress / LAP_LENGTH, x + 18, y + 22, w - 36, h - 44);
  disc(px, py, 7, CYAN);
  ctx.strokeStyle = '#eafcff';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawPositionPanel(pos, lap) {
  panel([[24, 28], [318, 28], [366, 88], [318, 152], [24, 152]]);
  text('POS', 44, 82, 'italic 800 36px Arial, sans-serif', CYAN);
  text(String(pos), 126, 92, 'italic 800 68px Arial, sans-serif', CYAN);
  const posWidth = ctx.measureText(String(pos)).width;
  text('/12', 132 + posWidth, 92, 'italic 800 42px Arial, sans-serif', '#f2f7f9');
  text(`LAP ${lap}/${TOTAL_LAPS}`, 44, 134, 'italic 700 30px Arial, sans-serif', '#f2f7f9');
}

function drawGpsChip(turn) {
  roundedPanel(1328, 28, 248, 46, 10);
  text('GPS', 1344, 59, 'italic 800 20px Arial, sans-serif', CYAN);
  text(formatTime(state.raceTime), 1406, 62, 'italic 800 30px Arial, sans-serif', PAPER);
  ctx.fillStyle = 'rgba(6,18,28,0.72)';
  ctx.fillRect(1252, 80, 324, 34);
  text(`NEXT: ${turn.label} ${turn.dist}m`, 1568, 104, 'italic 800 21px Arial, sans-serif', GOLD, 'right');
}

function drawBoostBar(boost) {
  roundedPanel(558, 836, 484, 42, 10);
  text('BOOST', 578, 865, 'italic 800 24px Arial, sans-serif', PAPER);
  const filled = Math.round((boost / 100) * 10);
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = i < filled ? CYAN : 'rgba(120,140,150,0.35)';
    ctx.fillRect(676 + i * 27, 850, 21, 14);
  }
  text(`${Math.round(boost)}%`, 956, 865, 'italic 800 24px Arial, sans-serif', PAPER);
}

function drawStartLights() {
  for (let i = 0; i < 5; i++) {
    disc(800 + (i - 2) * 58, 210, 22, i < state.lightsOn ? '#e63b2e' : 'rgba(20,26,30,0.85)');
    ctx.strokeStyle = 'rgba(240,245,247,0.7)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  text('Panah/WASD: gas · rem · setir — Shift: boost', 800, 270, 'italic 700 24px Arial, sans-serif', PAPER, 'center');
}

function drawMessage() {
  if (state.messageTimer <= 0 || !state.message) return;
  const font = 'italic 800 58px Arial, sans-serif';
  text(state.message, 802, 322, font, 'rgba(0,0,0,0.5)', 'center');
  text(state.message, 800, 320, font, state.message === 'GO!' ? '#37d67a' : PAPER, 'center');
}

function drawFinishPanel(pos) {
  const p = state.player;
  panel([[520, 330], [1080, 330], [1080, 540], [520, 540]]);
  text(`FINISH POS ${pos}/12`, 800, 400, 'italic 800 48px Arial, sans-serif', PAPER, 'center');
  const font = 'italic 700 28px Arial, sans-serif';
  text(`Waktu ${formatTime(p.finishTime)} · Lap terbaik ${formatTime(p.bestLap)}`, 800, 452, font, PAPER, 'center');
  text('Tekan R untuk balapan lagi', 800, 500, font, PAPER, 'center');
}

function drawHUD() {
  const p = state.player;
  const pos = playerPosition(state);
  const lap = playerLap(state);
  const lapTime = state.phase === 'lights' ? 0 : state.raceTime - p.lapStartTime;
  const turn = nextTurn(p.progress);

  drawPositionPanel(pos, lap);

  const lapFont = 'italic 800 46px Arial, sans-serif';
  text(`LAP ${formatTime(lapTime)}`, 802, 74, lapFont, 'rgba(0,0,0,0.45)', 'center');
  text(`LAP ${formatTime(lapTime)}`, 800, 72, lapFont, PAPER, 'center');

  drawGpsChip(turn);
  drawSpeedometer(p.speed);
  drawBoostBar(p.boost);
  drawMinimap();

  if (state.phase === 'lights') drawStartLights();
  drawMessage();
  if (state.phase === 'finished') drawFinishPanel(pos);
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  if (board.complete && board.naturalWidth) ctx.drawImage(board, 0, 0, W, H);
  drawFinishLine();
  drawBrakeMarkers();
  drawGantry();
  drawCars();
  drawSpeedLines();
  drawHUD();
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;
  if (!shot) {
    const input = readInput();
    const steps = 2;
    for (let i = 0; i < steps; i++) stepRace(state, input, dt / steps);
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
