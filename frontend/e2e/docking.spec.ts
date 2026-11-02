import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./fixtures";
import type { FocusSnapshot } from "../src/lib/types";

async function breakPage(page: Page, recovery = false) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await fixture(page, true, recovery ? 1498 : 60);
  await page.goto("/app/focus");
  let snapshot: FocusSnapshot;
  if (recovery) {
    const response = await page.waitForResponse(async response => response.url().endsWith("/me/focus") &&
      (await response.json()).focus?.phase === "recovery_break");
    snapshot = (await response.json()).focus;
  } else {
    const command = page.waitForResponse(response => response.url().endsWith("/pause"));
    await page.getByRole("button", { name: "Перерыв · 5 минут", exact: true }).click();
    snapshot = (await (await command).json()).focus;
  }
  await expect(page.getByRole("button", { name: "Выполнить стыковку" })).toBeEnabled();
  return snapshot;
}
async function openGame(page: Page) {
  await page.getByRole("button", { name: "Выполнить стыковку" }).click();
  await expect(page.getByRole("heading", { name: "Подготовка к стыковке" })).toBeVisible();
}
const board = (page: Page) => page.getByRole("group", { name: /^Поле стыковки/ });
async function startGame(page: Page) {
  await openGame(page);
  await page.getByRole("button", { name: "Начать манёвр", exact: true }).click();
  await expect(board(page)).toBeFocused();
  await expect(page.getByRole("button", { name: "Пауза", exact: true })).toBeVisible();
}

test("flies, pauses without losing momentum, resets and exits without business commands", async ({ page }) => {
  await breakPage(page);
  const commands: string[] = [];
  page.on("request", request => { if (request.method() === "POST") commands.push(request.url()); });
  await startGame(page);
  await page.keyboard.down("ArrowRight");
  await expect(page.getByTestId("flight-time")).not.toHaveText("0:00.0");
  await page.keyboard.up("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Манёвр на паузе" })).toBeVisible();
  const time = await page.getByTestId("flight-time").textContent();
  await page.clock.install();
  await page.clock.runFor(1000);
  expect(await page.getByTestId("flight-time").textContent()).toBe(time);
  await page.getByRole("button", { name: "Продолжить манёвр" }).click();
  await expect(board(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("heading", { name: "Манёвр на паузе" })).toBeVisible();
  await page.getByRole("button", { name: "Начать заново" }).click();
  await expect(page.getByTestId("flight-time")).toHaveText("0:00.0");
  await page.getByRole("button", { name: "К фокусу", exact: true }).click();
  await expect(page.getByRole("button", { name: "Выполнить стыковку" })).toBeFocused();
  expect(commands).toEqual([]);
});

for (const recovery of [false, true]) {
  test(`stops on expired ${recovery ? "recovery" : "extra"} break and never starts work itself`, async ({ page }) => {
    const snapshot = await breakPage(page, recovery);
    await startGame(page);
    const posts: string[] = [];
    page.on("request", request => { if (request.method() === "POST") posts.push(request.url()); });
    await page.route("**/me/focus", route => route.fulfill({ json: { focus: {
      ...snapshot, server_now: new Date(Date.parse(snapshot.phase_ends_at!) - 1200).toISOString(),
    } } }));
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Продолжить манёвр" }).click();
    await expect(board(page)).toBeFocused();
    await expect(page.getByRole("heading", { name: "Манёвр остановлен" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить манёвр" })).toHaveCount(0);
    expect(posts).toEqual([]);
  });
}

test("completes an actual keyboard flight, shows one result and can choose another route", async ({ page }) => {
  await breakPage(page);
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await startGame(page);
  await page.keyboard.down("ArrowRight");
  await page.clock.runFor(1760);
  await page.keyboard.up("ArrowRight");
  await page.clock.runFor(2960);
  await page.keyboard.down("ArrowLeft");
  await page.clock.runFor(1760);
  await page.keyboard.up("ArrowLeft");
  await page.clock.runFor(1000);
  await expect(page.getByRole("heading", { name: "Стыковка завершена" })).toHaveCount(1);
  const time = await page.getByTestId("flight-time").textContent();
  await page.clock.runFor(1000);
  expect(await page.getByTestId("flight-time").textContent()).toBe(time);
  await page.getByRole("button", { name: "Другой маршрут" }).click();
  await expect(page.getByRole("heading", { name: "Подготовка к стыковке" })).toBeVisible();
  await expect(page.getByTestId("flight-time")).toHaveText("0:00.0");
});

test("blocks an expired break between preparation and launch", async ({ page }) => {
  const snapshot = await breakPage(page);
  await openGame(page);
  await page.route("**/me/focus", route => route.fulfill({ json: { focus: {
    ...snapshot, server_now: snapshot.phase_ends_at,
  } } }));
  await page.getByRole("button", { name: "Начать манёвр", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Манёвр остановлен" })).toBeVisible();
  await expect(page.getByTestId("flight-time")).toHaveText("0:00.0");
});

test("opens a generated seed and preserves it when restarting", async ({ page }, testInfo) => {
  await breakPage(page);
  await page.setViewportSize({ width: 1024, height: 768 });
  await openGame(page);
  await page.getByRole("button", { name: /Случайный сектор/ }).click();
  await page.getByLabel("Seed", { exact: true }).fill("42");
  await page.getByRole("button", { name: "Открыть сектор" }).click();
  await expect(page.getByText("Сектор #42", { exact: true })).toBeVisible();
  const scene = await board(page).locator(":scope > svg").innerHTML();
  await page.getByRole("region", { name: "Стыковка", exact: true }).screenshot({ path: testInfo.outputPath("generated-42.png") });
  await page.getByRole("button", { name: "Начать манёвр", exact: true }).click();
  await expect(board(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Начать заново" }).click();
  await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("42");
  expect(await board(page).locator(":scope > svg").innerHTML()).toBe(scene);
  await page.getByRole("button", { name: "Новый сектор" }).click();
  const seed = await page.getByLabel("Seed", { exact: true }).inputValue();
  await expect(page.getByText(`Сектор #${seed}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Прямой подход/ }).click();
  await expect(page.getByLabel("Seed", { exact: true })).toHaveCount(0);
});

test("visibility loss freezes flight and capture until explicit revalidation", async ({ page }) => {
  await breakPage(page);
  await startGame(page);
  await page.keyboard.down("KeyD");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("heading", { name: "Манёвр на паузе" })).toBeVisible();
  const time = await page.getByTestId("flight-time").textContent();
  const progress = await page.getByRole("progressbar", { name: "Фиксация зонда" }).getAttribute("value");
  await page.clock.install();
  await page.clock.runFor(2000);
  expect(await page.getByTestId("flight-time").textContent()).toBe(time);
  expect(await page.getByRole("progressbar", { name: "Фиксация зонда" }).getAttribute("value")).toBe(progress);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.keyboard.up("KeyD");
  await expect(page.getByRole("heading", { name: "Манёвр на паузе" })).toBeVisible();
  const checked = page.waitForResponse(response => response.url().endsWith("/me/focus"));
  await page.getByRole("button", { name: "Продолжить манёвр" }).click();
  await checked;
  await expect(board(page)).toBeFocused();
});

test("rejects a different still-active break", async ({ page }) => {
  const snapshot = await breakPage(page);
  await openGame(page);
  await page.route("**/me/focus", route => route.fulfill({ json: { focus: {
    ...snapshot, server_now: new Date().toISOString(),
    phase_ends_at: new Date(Date.now() + 600000).toISOString(),
  } } }));
  await page.getByRole("button", { name: "Начать манёвр", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Манёвр остановлен" })).toBeVisible();
});

test("failed revalidation stays paused and can recover explicitly", async ({ page }) => {
  await breakPage(page);
  await startGame(page);
  await page.keyboard.press("Escape");
  await page.route("**/me/focus", route => route.fulfill({ status: 500, json: { message: "Unavailable" } }));
  await page.getByRole("button", { name: "Продолжить манёвр" }).click();
  await expect(page.getByRole("heading", { name: "Манёвр на паузе" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Продолжить манёвр" })).toBeEnabled({ timeout: 15000 });
  await page.unroute("**/me/focus");
  await page.getByRole("button", { name: "Продолжить манёвр" }).click();
  await expect(board(page)).toBeFocused();
});

for (const size of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
  test(`three routes and keyboard focus at ${size.width}px`, async ({ page }, testInfo) => {
    await breakPage(page);
    await page.setViewportSize(size);
    await openGame(page);
    const game = page.getByRole("region", { name: "Стыковка", exact: true });
    await game.screenshot({ path: testInfo.outputPath(`docking-preparation-${size.width}.png`) });
    for (const title of ["Прямой подход", "Обход корпуса", "Подход из-за угла"]) {
      await page.getByRole("button", { name: new RegExp(title) }).click();
      await expect(page.getByRole("button", { name: new RegExp(title) })).toHaveAttribute("aria-pressed", "true");
    }
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", size.width);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Начать манёвр", exact: true }).click();
    await expect(board(page)).toBeFocused();
    await game.screenshot({ path: testInfo.outputPath(`docking-${size.width}.png`) });
  });
}

for (const size of [{ width: 360, height: 800 }, { width: 768, height: 1024 }]) {
  test(`keeps focus usable without launching at ${size.width}px`, async ({ page }) => {
    await breakPage(page);
    await page.setViewportSize(size);
    await expect(page.getByRole("button", { name: "Выполнить стыковку" })).toBeDisabled();
    await expect(page.getByText("Для управления нужна клавиатура и окно от 1024 × 768.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить работу", exact: true })).toBeEnabled();
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", size.width);
  });
}
