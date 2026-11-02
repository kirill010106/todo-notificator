export const FIELD = { width: 1000, height: 600 };
export const PHYSICS = {
  radius: 10, captureRadius: 32, dockSpeed: 25, captureSeconds: 0.6,
  acceleration: 80, maxSpeed: 140, restitution: 0.35, step: 1 / 120,
};
type Point = { x: number; y: number };
export type Obstacle = Point & { width: number; height: number };
export type Route = {
  title: string; description: string; start: Point; dock: Point; obstacles: Obstacle[];
};
export const ROUTES: Route[] = [
  {
    title: "Прямой подход", description: "Поймай инерцию. Начни тормозить до узла.",
    start: { x: 160, y: 300 }, dock: { x: 820, y: 300 },
    obstacles: [{ x: 865, y: 175, width: 110, height: 250 }],
  },
  {
    title: "Обход корпуса", description: "Обойди выступ сверху и погаси боковой снос.",
    start: { x: 170, y: 420 }, dock: { x: 820, y: 420 },
    obstacles: [{ x: 440, y: 210, width: 100, height: 390 }, { x: 865, y: 320, width: 110, height: 200 }],
  },
  {
    title: "Подход из-за угла", description: "Войди в нишу слева на небольшой скорости.",
    start: { x: 180, y: 450 }, dock: { x: 850, y: 300 },
    obstacles: [
      { x: 700, y: 180, width: 240, height: 30 },
      { x: 700, y: 390, width: 240, height: 30 },
      { x: 910, y: 210, width: 30, height: 180 },
    ],
  },
];
export type Flight = Point & {
  vx: number; vy: number; time: number; capture: number; hits: number;
  docked: boolean; contacts: string[]; remainder: number;
};
export const createFlight = (route: Route): Flight => ({
  ...route.start, vx: 0, vy: 0, time: 0, capture: 0, hits: 0,
  docked: false, contacts: [], remainder: 0,
});
export const speed = (s: Flight) => Math.hypot(s.vx, s.vy);
export function brakingPoint(s: Flight) {
  const factor = speed(s) / (2 * PHYSICS.acceleration);
  return { x: s.x + s.vx * factor, y: s.y + s.vy * factor };
}
export const canCapture = (s: Flight, route: Route) =>
  Math.hypot(s.x - route.dock.x, s.y - route.dock.y) <= PHYSICS.captureRadius - PHYSICS.radius + 1e-9 &&
  speed(s) <= PHYSICS.dockSpeed + 1e-9;

function bounce(s: Flight, nx: number, ny: number, depth: number) {
  s.x += nx * depth;
  s.y += ny * depth;
  const normal = s.vx * nx + s.vy * ny;
  if (normal < 0) {
    s.vx -= (1 + PHYSICS.restitution) * normal * nx;
    s.vy -= (1 + PHYSICS.restitution) * normal * ny;
  }
}

function collide(s: Flight, box: Obstacle) {
  const px = Math.max(box.x, Math.min(s.x, box.x + box.width));
  const py = Math.max(box.y, Math.min(s.y, box.y + box.height));
  const dx = s.x - px, dy = s.y - py;
  const distance = Math.hypot(dx, dy);
  if (distance > PHYSICS.radius + 1e-9) return false;
  if (distance > 0) bounce(s, dx / distance, dy / distance, Math.max(0, PHYSICS.radius - distance));
  else {
    // Choose the nearest exit even when a restored/test position is inside a wall.
    const exits = [
      { depth: s.x - box.x + PHYSICS.radius, nx: -1, ny: 0 },
      { depth: box.x + box.width - s.x + PHYSICS.radius, nx: 1, ny: 0 },
      { depth: s.y - box.y + PHYSICS.radius, nx: 0, ny: -1 },
      { depth: box.y + box.height - s.y + PHYSICS.radius, nx: 0, ny: 1 },
    ];
    const exit = exits.reduce((a, b) => a.depth < b.depth ? a : b);
    bounce(s, exit.nx, exit.ny, exit.depth);
  }
  return true;
}

function tick(s: Flight, input: Point, route: Route) {
  const dt = PHYSICS.step;
  const magnitude = Math.max(1, Math.hypot(input.x, input.y));
  s.vx += input.x / magnitude * PHYSICS.acceleration * dt;
  s.vy += input.y / magnitude * PHYSICS.acceleration * dt;
  const scale = Math.max(1, speed(s) / PHYSICS.maxSpeed);
  s.vx /= scale; s.vy /= scale;
  s.x += s.vx * dt; s.y += s.vy * dt;
  s.time += dt;
  const contacts: string[] = [];
  const edges = [
    { id: "left", depth: PHYSICS.radius - s.x, nx: 1, ny: 0 },
    { id: "right", depth: s.x + PHYSICS.radius - FIELD.width, nx: -1, ny: 0 },
    { id: "top", depth: PHYSICS.radius - s.y, nx: 0, ny: 1 },
    { id: "bottom", depth: s.y + PHYSICS.radius - FIELD.height, nx: 0, ny: -1 },
  ];
  for (const edge of edges) if (edge.depth >= -1e-9) {
    contacts.push(edge.id);
    bounce(s, edge.nx, edge.ny, Math.max(0, edge.depth));
  }
  route.obstacles.forEach((box, i) => {
    if (collide(s, box)) contacts.push(`wall:${i}`);
  });
  s.hits += contacts.filter(id => !s.contacts.includes(id)).length;
  s.contacts = contacts;
  s.capture = !contacts.length && canCapture(s, route) ? s.capture + dt : 0;
  if (s.capture + 1e-9 >= PHYSICS.captureSeconds) s.docked = true;
}

export function advance(flight: Flight, input: Point, seconds: number, route: Route): Flight {
  const s = { ...flight };
  s.remainder += seconds;
  while (s.remainder + 1e-9 >= PHYSICS.step && !s.docked) {
    tick(s, input, route);
    s.remainder = Math.max(0, s.remainder - PHYSICS.step);
  }
  return s;
}
