# First-Person Hockey

## Project Overview
- **Name**: webapp (First-Person Hockey)
- **Goal**: A first-person 3D hockey game built with Three.js on a Hono / Cloudflare Pages app.
- **Part 1 - Practice**: Learn the controls on a practice rink with four drills.
- **Part 2 - Game**: After practice, play a 3-period game against ST. BONAVENTURE.

## Features
### Done
- First-person skating with momentum (thrust, glide, grip, and carving turns), mouse look, and a stick in view
- Red Cardinals home team with a cardinal crest on the jersey and at center ice
- St. Bonaventure in gold and green
- Crowd in the stands during games (cheers after goals)
- Practice drills (checklist in the HUD):
  1. Skate through 6 cones in order
  2. Stickhandle (keep the puck for 10 seconds while moving)
  3. Pass to your partner 3 times (E or right click)
  4. Score 3 goals on the practice goalie
- Practice completion unlocks "Play St. Bonaventure" (button or Enter)
- Game mode: 3 periods of 2 minutes, scoreboard and clock, AI teammates and opponents, goalies, faceoffs after goals, period-end and final screens
- Shot charging (hold Space / left click, release to shoot)
- Poke check (F) to take the puck from an opponent

### Not Yet Implemented
- Penalties, offsides, icing, and face-off dots as rules
- Sound effects and crowd audio
- Player selection, team rosters, or stats
- Saving progress between visits
- Mobile / touch controls

## Controls
| Key | Action |
| --- | --- |
| W A S D | Skate |
| Mouse | Look and turn |
| Shift | Sprint |
| Hold Space / Left click | Charge a shot, release to fire |
| E / Right click | Pass to the teammate you are facing |
| F | Poke check |
| Enter | Start the game (after practice is complete) |
| Esc | Pause |

## Routes
- `GET /`: the game page
- `GET /static/game.js`: game logic (Three.js scene, AI, game flow)
- `GET /static/style.css`: HUD and screen styles

## Data Architecture
- **Data Models**: In-memory game state only (score, clock, practice progress)
- **Storage Services**: None. Progress resets on reload.
- **Libraries**: Three.js 0.160.0 via jsDelivr CDN (import map in `src/renderer.tsx`)

## Deployment
- **Platform**: Cloudflare Pages (Hono)
- **Status**: Built and running in the sandbox. Not yet deployed to production.
- **Local dev**: `npm run build`, then `pm2 start ecosystem.config.cjs` (port 3000)
- **Deploy**: `npm run deploy`
- **Last Updated**: 2026-12-07
