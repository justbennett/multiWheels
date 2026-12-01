const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const Sim = require('./public/sim.js');


/** @type {string} Network IP for sharing. */
const SERVER_IP = getServerIp();

/** @type {number} */
const PORT = process.env.PORT || 3000;
/** @type {string} Directory containing static browser assets. */
const PUBLIC = path.join(__dirname, 'public');
/** @type {Record<string, string>} */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
/** @type {number} */
const MAX_PLAYERS = 4;
/** @type {number} Countdown before simulation ticks start. */
const COUNTDOWN_MS = 3000;

/** @type {http.Server} HTTP server for lobby and static assets. */
const server = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];
  const file = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

/** @returns {string} Network interface IP, or localhost. */
function getServerIp() {
  const interfaces = os.networkInterfaces();
  let fallbackIp = null;

  // Prefer LAN IP.
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (iface.address.startsWith('192.168.')) return iface.address;
        if (fallbackIp === null) fallbackIp = iface.address;
      }
    }
  }

  // Fall back to a resolvable LAN hostname.
  try {
    const hostname = os.hostname();
    if (hostname && hostname !== 'localhost') {
      const dns = require('dns');
      const resolved = dns.lookupSync
        ? dns.lookupSync(hostname)
        : null;
      if (resolved && resolved.address && resolved.address.startsWith('192.168.')) {
        return resolved.address;
      }
    }
  } catch (e) {
    // Ignore DNS errors.
  }

  if (!fallbackIp) {
    console.warn('[WARN] No external IPv4 address found. Using "localhost" as the server IP. This may not be reachable from other devices on your network.');
  }
  return fallbackIp || 'localhost';
}
/** @type {WebSocketServer} Lobby and gameplay synchronization. */
const wss = new WebSocketServer({ server, maxPayload: 1024 });

/** @param {WebSocket | null | undefined} ws @param {object} msg */
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

/** @type {{ index: number, name: string }[]} */
const worldOptions = Sim.WORLDS.map((w, index) => ({ index, name: w.name }));

/** @returns {number} Starting world index. */
function resolveInitialWorldIndex() {
  const pinnedWorld = Number(process.env.WORLD);
  if (Number.isInteger(pinnedWorld) && pinnedWorld >= 0 && pinnedWorld < Sim.WORLDS.length) {
    return pinnedWorld;
  }
  return 0;
}

/** @returns {{ worldIndex: number, players: WebSocket[] }} Fresh lobby state. */
function createLobby() {
  return {
    worldIndex: resolveInitialWorldIndex(),
    players: [],
  };
}

let lobby = createLobby();

/** Broadcast lobby state to all sockets. */
function broadcastLobby() {
  const payload = {
    type: 'lobby',
    worldIndex: lobby.worldIndex,
    worlds: worldOptions,
    playerCount: lobby.players.length,
    maxPlayers: MAX_PLAYERS,
    hostSlot: 0,
    serverIp: SERVER_IP,
    serverPort: PORT,
  };
  lobby.players.forEach((ws, slot) => {
    ws.slot = slot;
    send(ws, { ...payload, you: slot, isHost: slot === 0 });
  });
}

/** @param {{ worldIndex: number, players: WebSocket[] }} currentLobby Start a match after countdown. */
function launchMatch(currentLobby) {
  const players = currentLobby.players.filter((ws) => ws.readyState === 1);
  if (players.length === 0) return;

  const worldIndex = currentLobby.worldIndex;
  const room = {
    world: Sim.createWorld(worldIndex, players.length),
    players,
    timer: null,
    over: false,
    started: false,
    countdownMs: COUNTDOWN_MS,
    countdownElapsedMs: 0,
    lastShownSec: Math.ceil(COUNTDOWN_MS / 1000),
  };

  players.forEach((ws, i) => {
    ws.lobby = null;
    ws.room = room;
    ws.slot = i;
    send(ws, {
      type: 'start',
      you: i,
      playerCount: players.length,
      world: worldIndex,
      size: { width: Sim.W, height: Sim.H },
      countdownMs: room.countdownMs,
    });
  });

  let last = Date.now(), acc = 0, countdownTick = 0, simTick = 0;
  room.timer = setInterval(() => {
    const now = Date.now();
    const elapsed = Math.min(now - last, 250);
    last = now;

    if (!room.started) {
      room.countdownMs = Math.max(0, room.countdownMs - elapsed);
      room.countdownElapsedMs += elapsed;
      const shownSec = Math.ceil(room.countdownMs / 1000);
      if (shownSec !== room.lastShownSec && shownSec > 0) {
        room.lastShownSec = shownSec;
        for (const ws of room.players) {
          send(ws, { type: 'countdown', seconds: shownSec, remainingMs: room.countdownMs });
        }
      }

      if (room.countdownMs <= 0) {
        room.started = true;
        acc = 0;
        simTick = 0;
        for (const wheel of room.world.wheels) {
          wheel.input.boostPressed = false;
          wheel.boostQueued = false;
          wheel.boostWait = 0;
        }
        for (const ws of room.players) {
          send(ws, { type: 'go' });
        }
      }

      if (countdownTick++ % 12 === 0) {
        const msg = {
          type: 'state',
          serverTime: room.countdownElapsedMs,
          wheels: Sim.snapshot(room.world),
          countdownMs: room.countdownMs,
        };
        for (const ws of room.players) send(ws, msg);
      }
      return;
    }

    acc = Math.min(acc + elapsed, 250);
    while (acc >= Sim.STEP_MS) {
      Sim.step(room.world);
      acc -= Sim.STEP_MS;
      simTick++;
      if (simTick % 2 === 0) { // 30 Hz snapshots
        const msg = {
          type: 'state',
          serverTime: room.countdownElapsedMs + simTick * Sim.STEP_MS,
          wheels: Sim.snapshot(room.world),
        };
        for (const ws of room.players) send(ws, msg);
      }
    }
  }, 8);
}

/** @param {WebSocket} ws Remove a socket from the lobby. */
function removeFromLobby(ws) {
  const idx = lobby.players.indexOf(ws);
  if (idx === -1) return;
  lobby.players.splice(idx, 1);
  ws.lobby = null;
  ws.slot = null;
  broadcastLobby();
}

/** @param {object} room @param {WebSocket} ws Mark a seat inactive without renumbering. */
function handlePlayerLeaveRoom(room, ws) {
  if (room.over) return;
  const seatSlot = ws.slot;
  ws.room = null;
  ws.slot = null;

  if (typeof seatSlot === 'number' && room.world.wheels[seatSlot]) {
    const wheel = room.world.wheels[seatSlot];
    wheel.active = false;
    wheel.vx = 0;
    wheel.vy = 0;
    wheel.spin = 0;
    wheel.input = { left: false, right: false, boost: false, boostPressed: false };
  }

  const activeCount = room.world.wheels.filter((w) => w.active).length;
  for (const p of room.players) {
    if (p && p.readyState === 1) {
      send(p, { type: 'player_left', leftSlot: seatSlot, playerCount: activeCount });
    }
  }

  if (activeCount === 0) {
    room.over = true;
    clearInterval(room.timer);
  }
}

wss.on('connection', (ws) => {
  ws.room = null;
  ws.lobby = null;
  ws.slot = null;

  if (lobby.players.length < MAX_PLAYERS) {
    lobby.players.push(ws);
    ws.lobby = lobby;
    broadcastLobby();

    if (lobby.players.length === MAX_PLAYERS) {
      const fullLobby = lobby;
      lobby = createLobby();
      launchMatch(fullLobby);
    }
  } else {
    ws.close();
  }

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (ws.lobby) {
      if (m.type === 'select_world' && ws.slot === 0) {
        if (Number.isInteger(m.worldIndex) && m.worldIndex >= 0 && m.worldIndex < Sim.WORLDS.length) {
          ws.lobby.worldIndex = m.worldIndex;
          broadcastLobby();
        }
      } else if (m.type === 'start_game' && ws.slot === 0 && ws.lobby.players.length >= 1) {
        const startingLobby = ws.lobby;
        if (startingLobby === lobby) lobby = createLobby();
        launchMatch(startingLobby);
      }
      return;
    }

    if (!ws.room || ws.room.over) return;
    if (m.type === 'input') {
      const wheel = ws.room.world.wheels[ws.slot];
      if (!wheel || !wheel.active) return;
      const wasBoosting = wheel.input.boost;
      wheel.input = {
        left: m.left === true,
        right: m.right === true,
        boost: m.boost === true,
        boostPressed: wheel.input.boostPressed || (m.boost === true && !wasBoosting),
      };
    }
  });

  ws.on('close', () => {
    if (ws.lobby) removeFromLobby(ws);
    if (ws.room) handlePlayerLeaveRoom(ws.room, ws);
  });
});

/** Start the game server and log the URL. */
server.listen(PORT, () => console.log(`http://localhost:${PORT}`));