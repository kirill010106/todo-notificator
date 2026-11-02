import { describe, expect, it } from "vitest";
import { advance, brakingPoint, canCapture, createFlight, PHYSICS, ROUTES, speed, type Route } from "./physics";

const empty: Route = { title: "test", description: "", start: { x: 200, y: 300 }, dock: { x: 800, y: 300 }, obstacles: [] };
const coast = { x: 0, y: 0 };
describe("docking physics", () => {
  it("predicts the stopping point for stationary, axial and diagonal motion", () => {
    const initial = createFlight(empty);
    expect(brakingPoint(initial)).toEqual(empty.start);
    const moving = { ...initial, vx: -48, vy: 64 };
    const predicted = brakingPoint(moving);
    const stopped = advance(moving, { x: .6, y: -.8 }, 1, empty);
    expect(predicted.x).toBeCloseTo(176);
    expect(predicted.y).toBeCloseTo(332);
    expect(Math.hypot(stopped.x - predicted.x, stopped.y - predicted.y)).toBeLessThan(.4);
    expect(brakingPoint({ ...initial, vx: 80 }).x).toBeCloseTo(240);
  });
  it("accelerates, coasts and reverses with opposite thrust", () => {
    const moving = advance(createFlight(empty), { x: 1, y: 0 }, 1, empty);
    expect(moving.vx).toBeCloseTo(80);
    const drifting = advance(moving, coast, 1, empty);
    expect(drifting.vx).toBeCloseTo(moving.vx);
    expect(drifting.x - moving.x).toBeCloseTo(80);
    const reversed = advance(drifting, { x: -1, y: 0 }, 1.5, empty);
    expect(reversed.vx).toBeCloseTo(-40);
  });
  it("normalizes diagonal thrust and caps velocity", () => {
    const axial = advance(createFlight(empty), { x: 1, y: 0 }, .5, empty);
    const diagonal = advance(createFlight(empty), { x: 1, y: 1 }, .5, empty);
    expect(speed(diagonal)).toBeCloseTo(speed(axial));
    const fast = advance(createFlight(empty), { x: 1, y: 0 }, 2, empty);
    expect(speed(fast)).toBeCloseTo(PHYSICS.maxSpeed);
  });
  it("produces the same flight at 30, 60 and 120 Hz", () => {
    const flights = [30, 60, 120].map(hz => {
      let s = createFlight(empty);
      for (let frame = 0; frame < hz * 5; frame++) {
        s = advance(s, { x: frame < hz ? 1 : 0, y: 0 }, 1 / hz, empty);
      }
      return s;
    });
    for (const s of flights) {
      expect(s.x).toBeCloseTo(flights[0].x, 7);
      expect(s.vx).toBeCloseTo(flights[0].vx, 7);
    }
  });
  it("accepts exact capture boundaries and rejects values above them", () => {
    const s = { ...createFlight(empty), x: 778, vx: 25 };
    expect(canCapture(s, empty)).toBe(true);
    expect(canCapture({ ...s, x: 777.9 }, empty)).toBe(false);
    expect(canCapture({ ...s, vx: 25.1 }, empty)).toBe(false);
    const centered = { ...s, x: 800, vx: 0 };
    expect(advance(centered, coast, .59, empty).docked).toBe(false);
    expect(advance(centered, coast, .6, empty).docked).toBe(true);
  });
  it("requires a new full hold after leaving capture conditions", () => {
    let s = advance({ ...createFlight(empty), x: 800 }, coast, .4, empty);
    s = advance({ ...s, vx: 26 }, coast, PHYSICS.step, empty);
    expect(s.capture).toBe(0);
    s = advance({ ...s, vx: 0 }, coast, .4, empty);
    expect(s.docked).toBe(false);
    s = advance(s, coast, .2, empty);
    expect(s.docked).toBe(true);
    expect(s.hits).toBe(0);
    expect(advance(s, { x: 1, y: 0 }, 1, empty).time).toBe(s.time);
  });
  it("blocks capture on a solid surface and counts contact only once", () => {
    const route = { ...empty, obstacles: [{ x: 810, y: 200, width: 20, height: 200 }] };
    const s = advance({ ...createFlight(route), x: 800 }, coast, 1, route);
    expect(s.docked).toBe(false);
    expect(s.hits).toBe(1);
    let separated = advance(s, { x: -1, y: 0 }, .2, route);
    separated = { ...separated, x: 800, vx: 0 };
    expect(advance(separated, coast, PHYSICS.step, route).hits).toBe(2);
  });
  it("does not tunnel through a thin wall during a long frame", () => {
    const route = { ...empty, obstacles: [{ x: 300, y: 0, width: 2, height: 600 }] };
    const s = advance({ ...createFlight(route), x: 280, vx: 140 }, coast, .2, route);
    expect(s.x).toBeLessThanOrEqual(290);
    expect(s.vx).toBeLessThan(0);
    expect(speed(s)).toBeLessThan(140);
    expect(s.hits).toBe(1);
  });
  it.each([
    { x: 11, y: 300, vx: -140, vy: 0 }, { x: 989, y: 300, vx: 140, vy: 0 },
    { x: 200, y: 11, vx: 0, vy: -140 }, { x: 200, y: 589, vx: 0, vy: 140 },
  ])("keeps the ship inside the field after boundary impact: %o", initial => {
    const s = advance({ ...createFlight(empty), ...initial }, coast, .1, empty);
    expect(s.x).toBeGreaterThanOrEqual(10); expect(s.x).toBeLessThanOrEqual(990);
    expect(s.y).toBeGreaterThanOrEqual(10); expect(s.y).toBeLessThanOrEqual(590);
    expect(s.hits).toBe(1); expect(speed(s)).toBeLessThan(140);
  });
  it.each(ROUTES.map((route, i) => ({ route, i })))("can fly route $i using directional thrust only", ({ route, i }) => {
    const waypoints = i === 1 ? [{ x: 170, y: 120 }, { x: 620, y: 120 }, { x: 620, y: 420 }, route.dock]
      : i === 2 ? [{ x: 600, y: 450 }, { x: 600, y: 300 }, route.dock] : [route.dock];
    let s = createFlight(route), waypoint = 0;
    for (let n = 0; n < 120 * 60 && !s.docked; n++) {
      const target = waypoints[waypoint];
      const dx = target.x - s.x, dy = target.y - s.y;
      if (Math.hypot(dx, dy) < 10 && speed(s) < 8 && waypoint < waypoints.length - 1) waypoint++;
      const steer = (distance: number, velocity: number) => {
        const desired = Math.sign(distance) * Math.min(65, Math.sqrt(2 * PHYSICS.acceleration * Math.abs(distance)) * .55);
        return Math.abs(desired - velocity) < 1 ? 0 : Math.sign(desired - velocity);
      };
      s = advance(s, { x: steer(dx, s.vx), y: steer(dy, s.vy) }, 1 / 60, route);
    }
    expect(s.docked).toBe(true);
    expect(s.hits).toBe(0);
  });
});
