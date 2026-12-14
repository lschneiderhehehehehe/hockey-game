# Hockey Game (Cardinals vs St. Bonaventure)

First-person Three.js hockey game on Hono + Cloudflare Pages.

## Features
- Full-size rink with arena seating, crowd, truss roof, scoreboard and boards/glass
- Player tunnels (ice entrance/exit) on both sides, two team benches with seated players, two penalty boxes, scorer's table
- Skaters and goalies built from rigged limbs; sticks are held by both hands and animate on shot / pass / poke (puck leaves the stick when the blade makes contact)
- Larger goals (3.0 m x 1.5 m); goalies react with a short delay, so scoring is easier
- Goalie butterfly: thighs and shins fold out and under the body
- Cutscenes: team intro (both teams skate out of their tunnels), and a Cardinals goal hug celebration. Skip with Enter / Space / click.
- Fights: press **G** near an opponent to drop the gloves (sticks and gloves come off, bare fists). Left click / Space punches, hold right click / Shift blocks. Health bars show at the top; a knockout drops the loser, or the linesmen break it up after 30 s. Computer players also start fights (more likely after you poke-check them), including NPC vs NPC. Both fighters then serve a 15 s fighting major in their team's penalty box, and the game restarts with a faceoff.
- Realism: synthesized sound (skate scrape, stick/puck shots and passes, boards, goal net, saves, body-check thuds, punches, referee whistle, goal horn, crowd ambience and roars; spatial volume/pan by distance). Press **M** to mute. Body checks: skaters colliding at speed knock each other back, can jar the puck loose, shake the camera and fire the crowd up. Ice spray particles on hockey stops, shots and board hits.
- Practice mode and full game mode

## Files
- `src/index.tsx`, `src/renderer.tsx` – Hono app and HTML shell (`ASSET_VERSION` cache-busts ES modules)
- `public/static/game.js` – game logic, physics, AI, cutscenes
- `public/static/arena.js` – arena, tunnels, benches, penalty boxes
- `public/static/players.js` – skater, goalie, first-person rigs
- `public/static/style.css` – UI and cutscene styles

## Development
```
npm run build && pm2 start ecosystem.config.cjs   # port 3000
```
Debug hooks: `window.hockey.cam(x,y,z,yaw,pitch)`, `window.hockey.test.*`.

## Status
Deployment: not deployed yet (preview only). Tech: Hono, Three.js 0.160, Vite, Cloudflare Pages.
