import { PHYSICS, speed, type Flight, type Route } from "./physics";

export function approachGuidance(flight: Flight, route: Route) {
  const dx = route.dock.x - flight.x, dy = route.dock.y - flight.y;
  const distance = Math.max(0, Math.hypot(dx, dy) - (PHYSICS.captureRadius - PHYSICS.radius));
  const velocity = speed(flight);
  let message = "Подведи зонд к области захвата";
  if (flight.contacts.length) message = "Отойди от поверхности и повтори заход";
  else if (distance <= 1e-9) message = velocity > PHYSICS.dockSpeed
    ? "Снизь скорость для захвата" : "Удерживай положение до фиксации";
  else if (dx * flight.vx + dy * flight.vy > 0 &&
    velocity > PHYSICS.dockSpeed && velocity * velocity / (2 * PHYSICS.acceleration) >= distance) {
    message = "Начинай тормозить обратной тягой";
  }
  return { distance, message };
}
