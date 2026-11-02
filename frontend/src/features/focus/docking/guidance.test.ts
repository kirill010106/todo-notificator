import { expect, it } from "vitest";
import { approachGuidance } from "./guidance";
import { createFlight, ROUTES } from "./physics";

it("does not tell a distant fast ship to slow down prematurely", () => {
  const route = ROUTES[0];
  const result = approachGuidance({ ...createFlight(route), vx: 100 }, route);
  expect(result.distance).toBe(638);
  expect(result.message).toBe("Подведи зонд к области захвата");
});
it("warns at braking distance only when approaching the dock", () => {
  const flight = { ...createFlight(ROUTES[0]), x: 760, vx: 100 };
  expect(approachGuidance(flight, ROUTES[0]).message).toBe("Начинай тормозить обратной тягой");
  expect(approachGuidance({ ...flight, vx: -100 }, ROUTES[0]).message).toBe("Подведи зонд к области захвата");
});
it("distinguishes high speed, holding position and contact inside the capture area", () => {
  const flight = { ...createFlight(ROUTES[0]), ...ROUTES[0].dock, vx: 26 };
  expect(approachGuidance(flight, ROUTES[0]).message).toBe("Снизь скорость для захвата");
  expect(approachGuidance({ ...flight, vx: 25 }, ROUTES[0]).message).toBe("Удерживай положение до фиксации");
  expect(approachGuidance({ ...flight, contacts: ["wall:0"] }, ROUTES[0]).message).toBe("Отойди от поверхности и повтори заход");
});
