import { Hono } from 'hono'
import { renderer } from './renderer'

const app = new Hono()

app.use(renderer)

app.get('/', (c) => {
  return c.render(
    <main id="game-root">
      <div id="hud" class="hidden">
        <div id="hud-game" class="hidden scoreboard">
          <span class="sb-team">CARDINALS <b id="hud-home-score">0</b></span>
          <span class="sb-clock"><span id="hud-period">P1</span> <b id="hud-clock">2:00</b></span>
          <span class="sb-team">ST. BONAVENTURE <b id="hud-away-score">0</b></span>
        </div>
        <div id="hud-mode" class="mode-tag">PRACTICE</div>
        <ul id="hud-checklist" class="checklist"></ul>
      </div>

      <div id="crosshair" class="hidden"></div>
      <div id="charge" class="hidden"><div id="charge-fill"></div></div>
      <div id="banner" class="hidden"></div>
      <div id="penalty-tag" class="hidden"></div>
      <div id="hit-flash"></div>
      <div id="fight-hud" class="hidden">
        <div class="fh-side">
          <span id="fh-left-name" class="fh-name">CARDINALS</span>
          <div class="fh-bar"><div id="fh-left-fill" class="fh-fill fh-home"></div></div>
        </div>
        <span class="fh-vs">FIGHT</span>
        <div class="fh-side">
          <span id="fh-right-name" class="fh-name">BONNIES</span>
          <div class="fh-bar"><div id="fh-right-fill" class="fh-fill fh-away"></div></div>
        </div>
      </div>

      <div id="cine" class="hidden">
        <div class="cine-bar cine-top"></div>
        <div class="cine-bar cine-bottom"></div>
        <div id="cine-title"></div>
        <div id="cine-skip">Press ENTER or click to skip</div>
      </div>
      <div id="fade"></div>

      <section id="overlay" class="screen">
        <div class="panel">
          <h1 id="overlay-title"></h1>
          <div id="overlay-text"></div>
          <button id="overlay-btn" class="btn" type="button"></button>
          <button id="overlay-skip-btn" class="btn btn-alt hidden" type="button">Skip to Game vs St. Bonaventure</button>
        </div>
      </section>

      <section id="modal" class="screen hidden">
        <div class="panel">
          <h2 id="modal-title"></h2>
          <p id="modal-text"></p>
          <div id="modal-actions" class="actions"></div>
        </div>
      </section>
    </main>
  )
})

export default app
