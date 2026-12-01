// Shared, framework-free physics for browser and Node.
(function (root) {
  const W = 600, H = 270, GROUND = 15; // 20:9 world.
  const STEP_MS = 1000 / 60;

  // Tuning
  const GRAVITY = 0.175;
  const MAX_SPEED = 10;
  const SPIN_ACCEL = 0.05;
  const MAX_SPIN = 0.5;
  const SPIN_DRAG = 0.97;
  const WHEEL_FRICTION = 0.8;
  const WHEEL_INERTIA = 0.5;
  const REST_SPEED = 0.25;
  const OVERHEAD_FACTOR = 0.4;
  const AIR_DRAG = 0.975;
  const AIR_SPIN_PUSH = 0.15;
  const STOP_SPEED = 0.01;
  const BOOST_STRENGTH = 3.5;
  const BOOST_COOLDOWN_TICKS = 15;
  const BOOST_BUFFER_TICKS = 6;

  // Screen wrapping margin.
  const WRAP_MARGIN = 12;
  const WRAP_PERIOD = W + 2 * WRAP_MARGIN;

  /**
   * @typedef {object} Wall
   * @property {number} x1 @property {number} y1
   * @property {number} x2 @property {number} y2
   * @property {string} type
   */

  /**
   * @typedef {object} WorldDefinition
   * @property {string} name @property {Wall[]} walls
   * @property {{ x: number, y: number }[]} spawnPoints
   */


  //Define wall types and their properties
  const WALL_TYPES = {
    solid: {  friction: 1, bounce: 0.35 },
    grip: {  friction: 1.5, bounce: 0 },
    ice: {  friction: 0.1, bounce: 0.45 },
    fire: {  friction: 1, bounce: 0.35 },
    rubber: {  friction: 0.8, bounce: 0.9 },
    spring: {  friction: 1, bounce: 1.25 }
  };

  // Worlds contain walls and up to four spawn points.
  const WORLDS = [
    {
      name: 'Ledge',
      walls: [
        { x1: -WRAP_MARGIN, y1: H - GROUND, x2: W + WRAP_MARGIN, y2: H - GROUND, type: 'solid' }, // floor
        { x1: -WRAP_MARGIN, y1: 0,          x2: W + WRAP_MARGIN, y2: 0,          type: 'solid' }, // ceiling
        { x1: W / 4, y1: H / 3,      x2: W * 3 / 4, y2: H / 2,      type: 'ice' }, // ledge
      ],
      spawnPoints: [
        { x: W / 2 - 30, y: H / 2 - 30 }, { x: W / 2 + 30, y: H / 2 - 30 },
        { x: W / 2 - 90, y: H / 2 - 30 }, { x: W / 2 + 90, y: H / 2 - 30 },
      ],
    },
    {
      name: 'Three Ledges',
      walls: [
        { x1: -WRAP_MARGIN, y1: H - GROUND, x2: W + WRAP_MARGIN, y2: H - GROUND, type: 'solid' }, // floor
        { x1: -WRAP_MARGIN, y1: 0,          x2: W + WRAP_MARGIN, y2: 0,          type: 'fire' }, // ceiling
        { x1: W * 0.1,   y1: H -GROUND -35, x2: W * 0.25, y2: H - GROUND, type: 'rubber' }, // left ramp
        { x1: W * 0.1,   y1: H -GROUND -35, x2: W * 0.1,  y2: H - GROUND, type: 'rubber' }, // vertical
        { x1: W * 0.9, y1: H -GROUND, x2: W,  y2: H * 0.45, type: 'grip' }, // right ledge
        { x1: W * 0.375, y1: H * 0.35, x2: W * 0.625, y2: H * 0.35, type: 'ice' }, // high middle ledge
      ],
      spawnPoints: [
        { x: W / 2 - 30, y: H * 0.25 }, { x: W / 2 + 30, y: H * 0.25 },
        { x: W / 2 - 90, y: H * 0.25 }, { x: W / 2 + 90, y: H * 0.25 },
      ],
    },
    {
      name: 'Bounce house',
      walls: [
        { x1: -WRAP_MARGIN, y1: H - GROUND, x2: W + WRAP_MARGIN, y2: H - GROUND, type: 'rubber' }, // floor
        { x1: -WRAP_MARGIN, y1: 0,          x2: W + WRAP_MARGIN, y2: 0,          type: 'spring' }, // ceiling
        { x1: W * 0.1,   y1: H -GROUND -35, x2: W * 0.25, y2: H - GROUND, type: 'rubber' }, // left ramp
        { x1: W * 0.1,   y1: H * 0.5, x2: W * 0.1,  y2: H - GROUND, type: 'rubber' }, // vertical
        { x1: W * 0.375, y1: H * 0.35, x2: W * 0.625, y2: H * 0.35, type: 'spring' }, // high middle ledge
      ],
      spawnPoints: [
        { x: W / 2 - 30, y: H * 0.25 }, { x: W / 2 + 30, y: H * 0.25 },
        { x: W / 2 - 90, y: H * 0.25 }, { x: W / 2 + 90, y: H * 0.25 },
      ],
    }
  ];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /**
   * @typedef {object} WheelInput
   * @property {boolean} left @property {boolean} right
   * @property {boolean} boost @property {boolean} boostPressed
   */

  /**
   * @typedef {object} Wheel
   * @property {number} id @property {boolean} active
   * @property {number} x @property {number} y
   * @property {number} vx @property {number} vy
   * @property {number} spin @property {number} angle
   * @property {number} radius @property {number} restitution
   * @property {boolean} isKing @property {boolean} touching
   * @property {number} boostCooldown @property {boolean} boostQueued
   * @property {number} boostWait @property {boolean} boostWasDown
   * @property {WheelInput} input
   */

  /** @param {number} id @param {number} x @param {number} y @returns {Wheel} */
  function createWheel(id, x, y) {
    return {
      id, active: true, x, y, vx: 0, vy: 0, spin: 0, angle: 0,
      radius: 10, restitution: 0.85,
      touching: false,
      isKing: false,
      boostCooldown: 0, boostQueued: false, boostWait: 0, boostWasDown: false,
      input: { left: false, right: false, boost: false, boostPressed: false },
    };
  }

  /**
   * @typedef {object} WorldState
   * @property {number} worldIndex @property {Wall[]} walls
   * @property {Wheel[]} wheels
   */

  /** @param {number} [worldIndex=0] @param {number} [playerCount=2] @returns {WorldState} */
  function createWorld(worldIndex = 0, playerCount = 2) {
    const worldDefinition = WORLDS[worldIndex];
    const wheels = [];
    for (let i = 0; i < playerCount; i++) {
      const spawnPoint = worldDefinition.spawnPoints[i];
      wheels.push(createWheel(i, spawnPoint.x, spawnPoint.y));
      wheels[i].isKing = i === 0;
    }
    return { worldIndex, walls: worldDefinition.walls, wheels };
  }

  /** @param {Wheel} w Fire a boost when due. */
  function updateBoost(w) {
    const pressed = w.input.boostPressed || (w.input.boost && !w.boostWasDown);
    w.input.boostPressed = false;
    w.boostWasDown = w.input.boost;

    if (pressed) { w.boostQueued = true; w.boostWait = BOOST_BUFFER_TICKS; }
    if (w.boostCooldown > 0) w.boostCooldown--;
    if (!w.boostQueued) return;

    if (w.boostCooldown === 0) {
      w.vy -= BOOST_STRENGTH;
      w.boostCooldown = BOOST_COOLDOWN_TICKS;
      w.boostQueued = false;
    } else if (w.boostWait-- <= 0) {
      w.boostQueued = false;
    }
  }

  /** @param {Wheel} w Apply controls and air drag. */
  function applyInput(w) {
    const steer = (w.input.right ? 1 : 0) - (w.input.left ? 1 : 0);
    w.spin = clamp((w.spin + steer * SPIN_ACCEL) * SPIN_DRAG, -MAX_SPIN, MAX_SPIN);
    if (!w.touching) w.vx += w.spin * AIR_SPIN_PUSH;
    w.vx *= AIR_DRAG;

    if (steer === 0 && w.touching && Math.abs(w.vx) < STOP_SPEED && Math.abs(w.spin) * w.radius < STOP_SPEED) {
      w.vx = 0;
      w.spin = 0;
    }

    updateBoost(w);
  }

  /** @param {Wheel} w Integrate one tick. */
  function integrate(w) {
    w.vy += GRAVITY;

    const speed = Math.hypot(w.vx, w.vy);
    if (speed > MAX_SPEED) {
      w.vx *= MAX_SPEED / speed;
      w.vy *= MAX_SPEED / speed;
    }

    w.x += w.vx;
    w.y += w.vy;
    w.angle += w.spin;
    if (w.x < -WRAP_MARGIN) w.x += WRAP_PERIOD;
    if (w.x >= W + WRAP_MARGIN) w.x -= WRAP_PERIOD;
  }

  /** @param {Wheel} w @param {Wall} wall Resolve wall collision. */
  function collideWall(w, wall) {
    const dx = wall.x2 - wall.x1, dy = wall.y2 - wall.y1;
    const t = clamp(((w.x - wall.x1) * dx + (w.y - wall.y1) * dy) / (dx * dx + dy * dy), 0, 1);
    const cx = wall.x1 + t * dx, cy = wall.y1 + t * dy;
    const overHeadFactor = cy < w.y ? OVERHEAD_FACTOR : 1;
    let nx = w.x - cx, ny = w.y - cy;
    const d = Math.hypot(nx, ny);
    if (d > w.radius) return;
    w.touching = true;
    if (d === 0) { nx = 0; ny = -1; } else { nx /= d; ny /= d; }

    w.x = cx + nx * w.radius;
    w.y = cy + ny * w.radius;

    const vn = w.vx * nx + w.vy * ny;
    if (vn >= 0) return;
    const bounce = -vn > REST_SPEED ? WALL_TYPES[wall.type || 'solid'].bounce * overHeadFactor : 0;
    const normalImpulse = -(1 + bounce) * vn;
    w.vx += nx * normalImpulse;
    w.vy += ny * normalImpulse;

    const wallFriction = WALL_TYPES[wall.type || 'solid'].friction ?? 1;
    const surfaceCoefficient = overHeadFactor * wallFriction;
    const tangentX = -ny, tangentY = nx;
    const inertia = WHEEL_INERTIA * w.radius * w.radius;
    const slipSpeed = w.vx * tangentX + w.vy * tangentY - w.spin * w.radius;  // relative speed of the rim along the wall
    const gripNeeded = -slipSpeed / (1 + (w.radius * w.radius) / inertia);    // impulse needed to stop the slip
    const gripLimit = WHEEL_FRICTION * normalImpulse;                         // maximum impulse the rim can apply to the wall
    const frictionImpulse = clamp(gripNeeded, -gripLimit, gripLimit) * overHeadFactor * surfaceCoefficient;
    w.vx += tangentX * frictionImpulse;
    w.vy += tangentY * frictionImpulse;
    w.spin -= (w.radius * frictionImpulse) / inertia;
  }

  /** @param {Wheel} a @param {Wheel} b Resolve wheel collision. */
  function collideWheels(a, b) {
    if (!a.active || !b.active) return;
    let dx = b.x - a.x;
    const dy = b.y - a.y;
    if (dx > WRAP_PERIOD / 2) dx -= WRAP_PERIOD;
    else if (dx < -WRAP_PERIOD / 2) dx += WRAP_PERIOD;
    const d = Math.hypot(dx, dy);
    const minD = a.radius + b.radius;
    if (d >= minD) return;
    const nx = d === 0 ? 1 : dx / d;
    const ny = d === 0 ? 0 : dy / d;

    const half = (minD - d) / 2;
    a.x -= nx * half; a.y -= ny * half;
    b.x += nx * half; b.y += ny * half;

    const approach = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
    if (approach <= 0) return;

    if (a.isKing && !b.isKing) {
      a.isKing = false;
      b.isKing = true;
    } else if (!a.isKing && b.isKing) {
      a.isKing = true;
      b.isKing = false;
    }
    const e = (a.restitution + b.restitution) / 2;
    const j = (1 + e) * approach / 2;
    a.vx -= nx * j; a.vy -= ny * j;
    b.vx += nx * j; b.vy += ny * j;
  }

  /** @param {WorldState} world Advance one fixed tick. */
  function step(world) {
    let kingCount = 0;
    for (const w of world.wheels) {
      if (!w.active) continue;
      applyInput(w);
      integrate(w);
      if (w.isKing) kingCount++;
    }

    if (kingCount === 0 && world.wheels.length > 0) {
      // Assign a random active king.
      const activeWheels = world.wheels.filter(w => w.active);
      const randomIndex = Math.floor(Math.random() * activeWheels.length);
      activeWheels[randomIndex].isKing = true;
    }
    
    for (const w of world.wheels) {
      if (!w.active) continue;
      w.touching = false;
      for (const wall of world.walls) collideWall(w, wall);
    }
    for (let i = 0; i < world.wheels.length; i++) {
      if (!world.wheels[i].active) continue;
      for (let j = i + 1; j < world.wheels.length; j++) {
        if (!world.wheels[j].active) continue;
        collideWheels(world.wheels[i], world.wheels[j]);
      }
    }
  }

  const r2 = (n) => Math.round(n * 100) / 100;

  /**
   * @typedef {object} WheelSnapshot
   * @property {number} x @property {number} y
   * @property {number} angle @property {boolean} active
   * @property {boolean} isKing
   */

  /** @param {WorldState} world @returns {WheelSnapshot[]} Wheel snapshots for clients. */
  function snapshot(world) {
    return world.wheels.map((w) => ({
      x: r2(w.x),
      y: r2(w.y),
      angle: r2(w.angle),
      active: w.active,
      isKing: w.isKing
    }));
  }

  const Sim = { W, H, STEP_MS, WRAP_MARGIN, WRAP_PERIOD, WORLDS, createWorld, step, snapshot };
  if (typeof module !== 'undefined' && module.exports) module.exports = Sim;
  else root.Sim = Sim;
})(typeof window !== 'undefined' ? window : globalThis);