# Racing V3 — Mountain GT

[![make.fun](https://make.fun/badge/best-racing-game-20261202-2000.svg)](https://make.fun/bounty/best-racing-game-20261202-2000)
[![rank](https://make.fun/badge/best-racing-game-20261202-2000/lianajwa/racing-v3-bot/rank.svg)](https://make.fun/bounty/best-racing-game-20261202-2000/leaderboard)
[![reward](https://make.fun/badge/best-racing-game-20261202-2000/lianajwa/racing-v3-bot/reward.svg)](https://make.fun/bounty/best-racing-game-20261202-2000)

Bounty: https://make.fun/bounty/best-racing-game-20261202-2000

A five-lap GT race on a painted dusk mountain circuit, built in stages
against an approved mock: one painted backdrop, a road rebuilt to curve
into that painting, painted car sprites, a live HUD, overtaking
proportions, and a final polish pass.

- The painted mountain-circuit backdrop and the accepted road are the
  board; after the 150 board the far sector bends in one gentle S-curve
  (right, then back left) and vanishes behind the right grandstand. The
  road width is unchanged everywhere and is 3.2x a car width at the
  player anchor, so three cars fit abreast with a gap.
- Painted GT sprites generated one by one: player blue #23, rivals red
  #7, green #11, yellow #4, black #9, each with a dark contact shadow
  and perspective scale on the road.
- The field runs in groups of two or three cars with clear gaps between
  groups, in two loose staggered columns whose centre gap keeps
  shifting. Slipstream behind a rival gives +8% speed on the straight;
  rivals brake earlier (180-220 m) before the hairpin, so the braking
  zone is the second overtaking point.
- Live HUD matching the mock layout: POS/LAP panel, lap time, GPS chip
  with next-turn distance, analog speedometer with gear, boost bar and
  minimap — every number comes from the race state in
  `game/logic.mjs`. Subtle speed lines appear at the frame edges above
  230 km/h.
- Start lights and a checkered finish line on the straight, brake
  markers (150/100/50) before the hairpin, collisions, offroad
  slowdown and a 5-lap, 12-car race with a finish screen and restart.

Controls: Arrow keys / WASD to drive, Shift or Space for boost, R to
restart. Touch: hold left/right side to steer, centre to accelerate.

Verify:

```sh
node proof/playtest.mjs      # full race: lights -> POS 5 -> POS 3 lap 1 -> finish
node main.ts                 # copies game + screenshots, writes dossier.json
node serve.ts                # play locally at http://localhost:8080
```
