import { expect, it } from "vitest";
import { generateRoute } from "./generator";
import { advance, createFlight, PHYSICS, speed } from "./physics";

it("reproduces a seed and produces distinct sectors", () => {
  expect(generateRoute(42)).toEqual(generateRoute(42));
  expect(new Set(Array.from({ length: 100 }, (_, seed) => JSON.stringify(generateRoute(seed)))).size).toBe(100);
});

it("has a connected free path with clearance for the ship across 100 seeds", () => {
  for (const seed of [...Array.from({ length: 100 }, (_, i) => i), 4294967295]) {
    const route = generateRoute(seed);
    const free = (x: number, y: number) => x >= 20 && x <= 980 && y >= 20 && y <= 580 && route.obstacles.every(box => {
      const dx = x - Math.max(box.x, Math.min(x, box.x + box.width));
      const dy = y - Math.max(box.y, Math.min(y, box.y + box.height));
      return Math.hypot(dx, dy) > 20;
    });
    expect(free(route.start.x, route.start.y)).toBe(true);
    expect(free(route.dock.x, route.dock.y)).toBe(true);
    const queue = [{ x: Math.round(route.start.x / 20) * 20, y: Math.round(route.start.y / 20) * 20 }];
    const target = `${Math.round(route.dock.x / 20) * 20}:${Math.round(route.dock.y / 20) * 20}`;
    const visited = new Set([`${queue[0].x}:${queue[0].y}`]);
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      for (const [dx, dy] of [[20, 0], [-20, 0], [0, 20], [0, -20]]) {
        const x = p.x + dx, y = p.y + dy, key = `${x}:${y}`;
        if (!visited.has(key) && free(x, y)) { visited.add(key); queue.push({ x, y }); }
      }
    }
    expect(visited.has(target), `seed ${seed}`).toBe(true);
    for (const wall of route.obstacles) {
      expect(wall.width).toBeGreaterThan(0);
      expect(wall.x + wall.width).toBeLessThan(1000);
      expect(wall.y + wall.height).toBeLessThanOrEqual(600);
    }
  }
});

it.each([0, 1, 42, 2026, 4294967295])("can dock in seed %s with ordinary directional thrust", seed => {
  const route = generateRoute(seed);
  const waypoints = route.obstacles.filter((_, i) => i % 2 === 0).flatMap((top, i) => {
    const bottom = route.obstacles[i * 2 + 1];
    const y = (top.height + bottom.y) / 2;
    return [{ x: top.x - 55, y }, { x: top.x + top.width + 55, y }];
  });
  waypoints.push(route.dock);
  let flight = createFlight(route), waypoint = 0;
  for (let frame = 0; frame < 180 * 60 && !flight.docked; frame++) {
    const target = waypoints[waypoint], dx = target.x - flight.x, dy = target.y - flight.y;
    if (Math.hypot(dx, dy) < 10 && speed(flight) < 8 && waypoint < waypoints.length - 1) waypoint++;
    const steer = (d: number, v: number) => {
      const desired = Math.sign(d) * Math.min(65, Math.sqrt(2 * PHYSICS.acceleration * Math.abs(d)) * .55);
      return Math.abs(desired - v) < 1 ? 0 : Math.sign(desired - v);
    };
    flight = advance(flight, { x: steer(dx, flight.vx), y: steer(dy, flight.vy) }, 1 / 60, route);
  }
  expect(flight.docked).toBe(true);
  expect(flight.hits).toBe(0);
});
