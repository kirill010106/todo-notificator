import { FIELD, type Route } from "./physics";

export function generateRoute(seed: number): Route {
  let state = seed >>> 0;
  const random = (min: number, max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return min + Math.floor(state / 4294967296 * (max - min + 1));
  };
  const start = { x: 110, y: random(100, 500) };
  const dock = { x: 890, y: random(100, 500) };
  const obstacles: Route["obstacles"] = [];
  const walls = random(2, 3);
  // Separated bulkheads with wide openings leave room to stop and turn between them.
  for (let i = 0; i < walls; i++) {
    const x = 280 + i * (440 / (walls - 1)) + random(-25, 25);
    const width = random(25, 50);
    const gap = random(150, 210);
    const top = random(70, FIELD.height - gap - 70);
    obstacles.push({ x, y: 0, width, height: top });
    obstacles.push({ x, y: top + gap, width, height: FIELD.height - top - gap });
  }
  return {
    title: `Сектор #${seed >>> 0}`,
    description: "Пройди через проёмы переборок и пристыкуйся к узлу.",
    start, dock, obstacles,
  };
}
