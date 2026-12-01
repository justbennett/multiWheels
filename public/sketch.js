/** @const {number} Draw 100 ms into the past for snapshot interpolation. */
const INTERP_DELAY = 100;
/** @const {string[]} Player colors. */
const COLORS = ['rgb(74 144 217)', 'rgb(232 130.99 57.99)', 'rgb(56 161.01 105)', 'rgb(155 89.01 182)'];

WALL_COLORS = {
    solid: { col1: '#00000000', col2: '#646464', },
    grip: { col1: '#00000000', col2: '#07144F' },
    ice: { col1: '#3568C2D1', col2: '#00C8C8',  },
    fire: { col1: '#C01B1B', col2: '#840202', },
    rubber: { col1: '#22A20E', col2: '#0A4D00'},
    spring: { col1: '#C23ED4', col2: '#CF48C6'}
}
/** @type {WebSocket | null} */
let ws;
/** @type {number | null} */
let myIndex = null;
/** @type {string} */
let status = 'Connecting...';
/** @type {{ worldIndex: number, worlds: { index: number, name: string }[], playerCount: number, maxPlayers: number, isHost: boolean, serverIp: string, serverPort: number | string } | null} */
let lobbyState = null;
/** @type {{ t: number, wheels: { x: number, y: number, angle: number, isKing: boolean }[] }[]} */
let snapshots = [];
/** @type {string} */
let lastSent = '';
/** @type {Array<{ x1: number, y1: number, x2: number, y2: number, type: string }>} */
let currentWalls = Sim.WORLDS[0].walls;
/** @type {number | null} Estimated client-server clock offset. */
let clockOffset = null;
/** @type {{ left: boolean, right: boolean, boost: boolean }} */
const touchInput = { left: false, right: false, boost: false };

/** @type {HTMLElement | null} Lobby controls container. */
let lobbyUiEl = null;

let countdownText = '';
/** Initialize canvas, controls, listeners, and connection. */
function setup() {
  createCanvas(windowWidth, windowHeight);
  setupLobbyUi();
  setupTouchControls();
  setupFullscreenButton();
  setupSteeringZone();
  connect();
}

/** Create the lobby overlay. */
function setupLobbyUi() {
  lobbyUiEl = document.createElement('div');
  lobbyUiEl.id = 'lobby-ui';
  Object.assign(lobbyUiEl.style, {
    position: 'fixed',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    background: 'rgba(255 255 255 / 0.94)',
    color: 'rgb(17.01 17.01 17.01)',
    padding: '20px 24px',
    borderRadius: '12px',
    boxShadow: '0 8px 28px rgba(0 0 0 / 0.35)',
    display: 'none',
    flexDirection: 'column',
    gap: '12px',
    minWidth: '260px',
    zIndex: '20',
    fontFamily: 'sans-serif',
  });

  const playerAnnounce = document.createElement('div');
  playerAnnounce.id = 'lobby-players';
  playerAnnounce.style.fontWeight = 'bold';

  const label = document.createElement('label');
  label.textContent = 'World: ';
  label.htmlFor = 'world-select';

  const selector = document.createElement('select');
  selector.id = 'world-select';
  Sim.WORLDS.forEach((w, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = w.name;
    selector.appendChild(opt);
  });
  selector.addEventListener('change', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'select_world', worldIndex: Number(selector.value) }));
  });

  const startBtn = document.createElement('button');
  startBtn.id = 'start-match-btn';
  startBtn.textContent = 'Start Match';
  startBtn.style.padding = '8px 14px';
  startBtn.style.cursor = 'pointer';
  startBtn.addEventListener('click', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'start_game' }));
  });
  
  const title = document.createElement('h2');
  title.textContent = 'Welcome to MultiWheels!';
  title.style.margin = '0 0 8px 0';

  const lobbyDesc = document.createElement('p');
  lobbyDesc.textContent = 'Waiting for players to join.';
  lobbyDesc.style.margin = '0 0 12px 0';

  const inviteLink = document.createElement('a');
  inviteLink.id = 'lobby-invite';
  inviteLink.target = '_blank';
  inviteLink.rel = 'noopener';
  inviteLink.style.color = 'rgb(26 86 219)';
  inviteLink.style.wordBreak = 'break-all';

  label.appendChild(selector);
  lobbyUiEl.append(title, lobbyDesc, playerAnnounce, inviteLink, label, startBtn);
  document.body.appendChild(lobbyUiEl);
}

/** Sync the lobby overlay with lobbyState. */
function renderLobbyUi() {
  if (!lobbyUiEl) return;
  if (!lobbyState || myIndex !== null) {
    lobbyUiEl.style.display = 'none';
    return;
  }

  lobbyUiEl.style.display = 'flex';
  const playersEl = document.getElementById('lobby-players');
  const selectorEl = document.getElementById('world-select');
  const startBtn = document.getElementById('start-match-btn');
  

  playersEl.textContent = `Players in lobby: ${lobbyState.playerCount} / ${lobbyState.maxPlayers} (You: P${lobbyState.you + 1})`;
  const inviteLink = document.getElementById('lobby-invite');
  if (lobbyState.serverIp && lobbyState.serverPort) {
    const inviteUrl = `http://${lobbyState.serverIp}:${lobbyState.serverPort}/`;
    inviteLink.textContent = `Invite link`;
    inviteLink.href = inviteUrl;
  } else {
    inviteLink.textContent = '';
    inviteLink.removeAttribute('href');
  }
  selectorEl.value = String(lobbyState.worldIndex);
  selectorEl.disabled = !lobbyState.isHost;
  startBtn.style.display = lobbyState.isHost ? 'block' : 'none';
}

let goTimer = null;
/** Open the WebSocket and route server messages. */
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'lobby') {
      lobbyState = m;
      if (Sim.WORLDS[m.worldIndex]) currentWalls = Sim.WORLDS[m.worldIndex].walls;
      status = m.isHost
        ? 'Select a world and press Start Match (or wait for up to 4 players).'
        : `Waiting for host to start world (${Sim.WORLDS[m.worldIndex]?.name ?? 'World'})...`;
      renderLobbyUi();

    } else if (m.type === 'start') {
      lobbyState = null;
      renderLobbyUi();
      myIndex = m.you;
      status = '';
      if (Sim.WORLDS[m.world]) currentWalls = Sim.WORLDS[m.world].walls;
      const sizeMatches = m.size && m.size.width === Sim.W && m.size.height === Sim.H;
      if (m.world === undefined || !sizeMatches) {
        status = 'Server and page are out of sync. Restart the server, then refresh.';
      }
      snapshots = [];
      lastSent = '';
      if (goTimer) { clearTimeout(goTimer); goTimer = null; }
      countdownText = m.countdownMs > 0 ? String(Math.ceil(m.countdownMs / 1000)) : '';
    } else if (m.type === 'countdown') {
      countdownText = String(m.seconds);
    } else if (m.type === 'go') {
      countdownText = 'GO!';
      if (goTimer) clearTimeout(goTimer);
      goTimer = setTimeout(() => {
        countdownText = '';
        goTimer = null;
      }, 400);
    } else if (m.type === 'state') {
      const arrivalTime = performance.now();
      const rawOffset = arrivalTime - m.serverTime; // network delay plus the gap between the two clocks
      if (clockOffset === null || rawOffset < clockOffset) clockOffset = rawOffset; // fastest packet reads truest
      else clockOffset += (rawOffset - clockOffset) * 0.01;                        // creep up if delay really rises
      snapshots.push({ t: m.serverTime, wheels: m.wheels });
      if (snapshots.length > 30) snapshots.shift();
    } else if (m.type === 'player_left') {
      status = `Player ${m.leftSlot + 1} left (${m.playerCount} remaining).`;
      setTimeout(() => {
        if (myIndex !== null && status.startsWith('Player ')) status = '';
      }, 2500);
    } else if (m.type === 'full') {
      lobbyState = null;
      renderLobbyUi();
      status = 'Room is full (4/4 players). Try again shortly.';
      myIndex = null;
    } else if (m.type === 'opponent_left') {
      lobbyState = null;
      renderLobbyUi();
      status = 'Match ended. Refresh to join a new lobby.';
      myIndex = null;
    }
  };
  ws.onclose = () => {
    lobbyState = null;
    renderLobbyUi();
    if (!status.startsWith('Match ended') && !status.startsWith('Room is full')) {
      status = 'Disconnected. Refresh to reconnect.';
    }
    myIndex = null;
  };
}

/** Resize the canvas with the window. */
function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}


/** Set up the fullscreen button when supported. */
function setupFullscreenButton() {
  const fullscreenButton = document.getElementById('fullscreen-button');
  const aboutButton = document.getElementById('about-button');
  const aboutModal = document.getElementById('about-modal');
  const page = document.documentElement;
  const enterFullscreen = page.requestFullscreen || page.webkitRequestFullscreen;
  const alreadyFullscreen = window.matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches
    || navigator.standalone;

  // Hide unsupported or unnecessary fullscreen controls.
  if (!enterFullscreen || alreadyFullscreen) fullscreenButton.style.display = 'none';
  else {
    fullscreenButton.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        } else {
          await enterFullscreen.call(page);
          if (screen.orientation && screen.orientation.lock) {
            await screen.orientation.lock('landscape').catch(() => { }); // not every browser allows it
          }
        }
      } catch (error) {
        console.warn('Fullscreen was refused', error);
      }
    });
  }

  // Toggle the about modal.
  aboutButton.addEventListener('click', () => {
    aboutModal.style.display = aboutModal.style.display === 'block' ? 'none' : 'block';
  });
  document.getElementById('close-about').addEventListener('click', () => {
    document.getElementById('about-modal').style.display = 'none';
  });
}


/** Render the interpolated world and HUD. */
function draw() {
  background(30); // Letterbox bars.

  // Fit the world inside the window without stretching.
  const zoom = Math.min(width / Sim.W, height / Sim.H);
  const offsetX = (width - Sim.W * zoom) / 2;
  const offsetY = (height - Sim.H * zoom) / 2;

  sendInput();

  const canSample = myIndex !== null && ws && ws.readyState === WebSocket.OPEN;
  const wheels = canSample ? sampleState() : null;

  push();
  translate(offsetX, offsetY);
  scale(zoom);

  // Clip drawing to the world.
  drawingContext.save();
  drawingContext.beginPath();
  drawingContext.rect(0, 0, Sim.W, Sim.H);
  drawingContext.clip();

  push();
  noStroke();
  fill(220);
  rect(0, 0, Sim.W, Sim.H);
  pop();

  for (const w of currentWalls) {
   drawWall(w);
  }
  if (wheels) wheels.forEach((w, i) => {
    if (w && w.active !== false) drawWheel(w, COLORS[i] || 'rgb(102 102 102)', i === myIndex);
  });

  drawingContext.restore();
  pop();
  if (countdownText && !lobbyState) {
    push();
    fill(0, 0, 0, 140);
    noStroke();
    rectMode(CENTER);
    rect(width / 2, height / 2, 180, 110, 16);
    fill(255);
    textAlign(CENTER, CENTER);
    textSize(56);
    text(countdownText, width / 2, height / 2);
    pop();
  }

  if (status) {
    push();
    fill(200, 200, 200, 150);
    rectMode(CENTER);
    noStroke(); rect(width / 2, height / 4, 1000, 60, 10);
    noStroke(); fill(0); textAlign(CENTER, CENTER); textSize(16);
    text(status, width / 2, height / 4);
    stroke(0);
    pop();
  }
}

/** Draw a wall */
function drawWall(w) {
 push();
    fill(WALL_COLORS[w.type]?.col1 ?? 'rgba(0 0 0 / 0)');
    stroke(WALL_COLORS[w.type]?.col2 ?? 'rgb(0 0 0)');
    let dy = w.y2 - w.y1;
    let dx = w.x2 - w.x1;
    let angle = Math.atan2(dy, dx);
    let length = Math.sqrt(dx * dx + dy * dy);
    translate(w.x1, w.y1);
    rotate(angle);
    strokeWeight(1);
    rect(0, 0, length, 2, 0.5);
    pop();
}
/** Attach pointer controls and update virtual input. */
function setupTouchControls() {
  if (new URLSearchParams(location.search).has('touch')) document.body.classList.add('show-controls');

  for (const button of document.querySelectorAll('#controls button')) {
    const action = button.dataset.action;

    const press = (event) => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId); // Track slides outside the button.
      touchInput[action] = true;
      button.classList.add('held');
    };
    const release = () => {
      touchInput[action] = false;
      button.classList.remove('held');
    };

    button.addEventListener('pointerdown', press);
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
    button.addEventListener('contextmenu', (event) => event.preventDefault()); // Disable long-press menu.
  }
}

/** Send input to the server when it changes. */
function sendInput() {
  if (myIndex === null || !ws || ws.readyState !== WebSocket.OPEN) return;
  const msg = JSON.stringify({
    type: 'input',
    left: keyIsDown('KeyA') || keyIsDown('ArrowLeft') || touchInput.left,
    right: keyIsDown('KeyD') || keyIsDown('ArrowRight') || touchInput.right,
    boost: keyIsDown('KeyW') || keyIsDown('ArrowUp') || keyIsDown('Space') || touchInput.boost,
  });
  if (msg !== lastSent) { ws.send(msg); lastSent = msg; }
}

/** @returns {{ x: number, y: number, angle: number, active: boolean, isKing: boolean }[] | null} Interpolated wheel state. */
function sampleState() {
  if (snapshots.length === 0 || clockOffset === null) return null;
  const renderT = performance.now() - clockOffset - INTERP_DELAY;
  while (snapshots.length > 2 && snapshots[1].t <= renderT) snapshots.shift();
  if (snapshots.length === 1) return snapshots[0].wheels;

  const [a, b] = snapshots;
  const k = constrain((renderT - a.t) / (b.t - a.t), 0, 1); // Clamp to snapshots.
  return a.wheels.map((wa, i) => {
    const wb = b.wheels[i];
    if (!wb) return wa;
    const isActive = wa.active !== false && wb.active !== false;
    const isKing = k < 0.5 ? wa.isKing === true : wb.isKing === true;
    // Blend across the wrap using the shortest path.
    let deltaX = wb.x - wa.x;
    if (deltaX > Sim.WRAP_PERIOD / 2) deltaX -= Sim.WRAP_PERIOD;
    else if (deltaX < -Sim.WRAP_PERIOD / 2) deltaX += Sim.WRAP_PERIOD;
    let blendedX = wa.x + deltaX * k;
    if (blendedX < -Sim.WRAP_MARGIN) blendedX += Sim.WRAP_PERIOD;
    if (blendedX >= Sim.W + Sim.WRAP_MARGIN) blendedX -= Sim.WRAP_PERIOD;
    return { x: blendedX, y: lerp(wa.y, wb.y, k), angle: lerp(wa.angle, wb.angle, k), active: isActive, isKing };
  });
}

/** @param {{ x: number, y: number, angle: number, active: boolean }} w @param {string} col @param {boolean} isMe Draw a wheel. */
function drawWheel(w, col, isMe) {
  const r = 10;
  push();
  if (isMe) { noStroke(); fill(col); textAlign(CENTER); textSize(10); text('▼', w.x, w.y - 16); stroke(0); }
  translate(w.x, w.y);
  fill(col);
  circle(0, 0, r * 2);
  noFill();
  circle(0, 0, r * 1.7);
  rotate(w.angle);
  stroke(0, 0, 0, 75);
  for (let i = 0; i <= 8; i++) {
    line(-r, 0, 0, 0);
    rotate(QUARTER_PI);
  }

  pop();

  if (w.isKing) { // Draw the king crown.
    push();
    translate(w.x, w.y - r * 1.8);
    noStroke();
    fill(255, 255, 0, 200);
    
    beginShape();
    vertex(0 - r * 0.5, 0 + r * 0.5);
    vertex(0 - r * 0.75, 0 - r * 0.25);
    vertex(0 - r * 0.4, 0 - r * 0.1);
    vertex(0, 0 - r * 0.6);
    vertex(0 + r * 0.4, 0 - r * 0.1);
    vertex(0 + r * 0.75, 0 - r * 0.25);
    vertex(0 + r * 0.5, 0 + r * 0.5)
    vertex(0 - r * 0.5, 0 + r * 0.5);
    endShape();
    pop();
  }
}

/** @const {number} Steering dead zone. */
const STEER_DEADZONE_PX = 10;
/** @const {number} Maximum knob travel. */
const STEER_MAX_TRAVEL_PX = 45;

/** Initialize the virtual steering pad. */
function setupSteeringZone() {
  const steerZone = document.getElementById('steer-zone');
  const ring = steerZone.querySelector('.ring');
  const knob = steerZone.querySelector('.knob');
  let activePointerId = null;
  let anchorX = 0;

  steerZone.addEventListener('pointerdown', (event) => {
    if (activePointerId !== null) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    steerZone.setPointerCapture(event.pointerId);
    anchorX = event.clientX;
    for (const element of [ring, knob]) {
      element.style.left = event.clientX + 'px';
      element.style.top = event.clientY + 'px';
    }
    steerZone.classList.add('active');
  });

  steerZone.addEventListener('pointermove', (event) => {
    if (event.pointerId !== activePointerId) return;
    let slideX = event.clientX - anchorX;

    // Move the anchor after maximum travel.
    if (slideX > STEER_MAX_TRAVEL_PX) { anchorX = event.clientX - STEER_MAX_TRAVEL_PX; slideX = STEER_MAX_TRAVEL_PX; }
    else if (slideX < -STEER_MAX_TRAVEL_PX) { anchorX = event.clientX + STEER_MAX_TRAVEL_PX; slideX = -STEER_MAX_TRAVEL_PX; }

    touchInput.left = slideX < -STEER_DEADZONE_PX;
    touchInput.right = slideX > STEER_DEADZONE_PX;
    ring.style.left = anchorX + 'px';
    knob.style.left = (anchorX + slideX) + 'px';
  });

  const stopSteering = (event) => {
    if (event.pointerId !== activePointerId) return;
    activePointerId = null;
    touchInput.left = false;
    touchInput.right = false;
    steerZone.classList.remove('active');
    for (const element of [ring, knob]) { element.style.left = ''; element.style.top = ''; }
  };
  steerZone.addEventListener('pointerup', stopSteering);
  steerZone.addEventListener('pointercancel', stopSteering);
  steerZone.addEventListener('lostpointercapture', stopSteering);
  steerZone.addEventListener('contextmenu', (event) => event.preventDefault());
}

/** @returns {boolean} Prevent steering keys from scrolling. */
function keyPressed() {
  if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return false; // stop page scroll
}