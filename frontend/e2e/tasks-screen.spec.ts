import { test, expect } from "@playwright/test";
import { fixture, tasks } from "./fixtures";
import type { Task } from "../src/lib/types";

for (const width of [320, 390, 736, 1024]) {
  test(`unified tasks fit both themes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    await page.goto("/app/tasks");
    await expect(page.getByText(tasks[0].title, { exact: true })).toBeVisible();
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
      const row = page.locator("article").first();
      expect(await row.locator("strong").evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      expect(await row.locator("[title^='Часовой пояс']").evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12);
      if (width <= 390) expect((await row.boundingBox())!.y).toBeLessThanOrEqual(330);
      await page.screenshot({ path: `test-results/tasks-screen-${width}-${theme}.png`, fullPage: true, animations: "disabled" });
      await page.getByRole("button", { name: "Фильтры", exact: true }).click();
      const contrast = await page.getByRole("dialog").evaluate(dialog => {
        const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const luminance = (value: string) => rgb(value).map(channel => {
          const normalized = channel / 255;
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
        const foreground = luminance(getComputedStyle(dialog.querySelector("p")!).color);
        const background = luminance(getComputedStyle(dialog).backgroundColor);
        return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: "Фильтры", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByLabel("Работа", { exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Фильтры", exact: true })).toBeFocused();
    await expect(page).not.toHaveURL(/categories=/);
  });
}

test("completed history uses shared description/category filters and keeps its first page after a page error", async ({ page }) => {
  const seed: Task[] = Array.from({ length: 22 }, (_, i) => ({ id: i + 20, title: `История ${i + 1}`, description: "needle in description", category_id: 1, status: "done", deadline: null, completed_at: i === 0 ? null : "2026-11-15T12:00:00Z" }));
  seed.push({ id: 1, title: "Активная задача", description: "needle in description", category_id: 1, status: "pending", deadline: null });
  await fixture(page, false, 60, 0, false, true, seed);
  let failNext = true;
  await page.route("**/api/v1/tasks?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("status") === "done" && params.get("offset") === "20" && failNext) return route.fulfill({status: 503, json: {message: "temporary"}});
    return route.fallback();
  });
  await page.goto("/app/tasks?search=needle&category=1&period=undated");
  await expect(page.getByText("История 1", { exact: true })).toBeVisible();
  await expect(page.getByText("История 21", { exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "Показать ещё завершённые" }).click();
  await expect(page.getByRole("heading", { name: "Не удалось загрузить завершённые" })).toBeVisible();
  await expect(page.getByText("История 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Активная задача", { exact: true })).toBeVisible();
  failNext = false;
  await page.getByRole("button", { name: "Попробовать снова" }).click();
  await expect(page.getByText("История 21", { exact: true })).toBeVisible();
  await expect(page.getByText("История 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Завершённые · 22/ }).click();
  await expect(page.getByText("История 1", { exact: true })).not.toBeVisible();
  await page.goBack();
  await expect(page.getByText("История 21", { exact: true })).toBeVisible();
});

test("creation outside the search preserves context and opens the actual returned ID", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/tasks?category=1&search=absent&new=1");
  await page.getByLabel("Название", { exact: true }).fill("Новая скрытая задача");
  await expect(page.getByLabel("Категория", { exact: true })).toHaveValue("1");
  await page.getByRole("button", { name: "Создать задачу", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page).toHaveURL(/category=1&search=absent/);
  await page.getByRole("button", { name: "Показать задачу", exact: true }).click();
  await expect(page).toHaveURL(/task=4/);
  await expect(page.getByLabel("Название", { exact: true })).toHaveValue("Новая скрытая задача");
});

test("task focus cancellation and failure preserve the list; confirmed success opens the real focus", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/tasks?period=all&category=1");
  await page.getByRole("button", { name: `Действия: ${tasks[0].title}` }).click();
  await page.getByRole("menuitem", { name: "Начать фокус", exact: true }).click();
  await page.getByRole("button", { name: "Пока не начинать", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/tasks\?period=all&category=1/);
  await page.route("**/api/v1/pomodoros/start", route => route.fulfill({status: 503, json: { message: "temporary" }}));
  await page.getByRole("button", { name: `Действия: ${tasks[0].title}` }).click();
  await page.getByRole("menuitem", { name: "Начать фокус", exact: true }).click();
  await page.getByRole("button", { name: "Начать сессию", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/app\/tasks/);
  await page.unroute("**/api/v1/pomodoros/start");
  await page.getByRole("button", { name: "Начать сессию", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/focus$/);
  await expect(page.getByRole("button", { name: /Отменить случайный старт/ })).toBeVisible();
});

test("legacy today links retain meaningful query parameters", async ({page}) => {
  await fixture(page);
  await page.goto("/app/today?new=1&category=2&pick=focus&search=прогулка&status=done");
  await expect(page).toHaveURL(/\/app\/tasks\?/);
  await expect(page).toHaveURL(/period=today/);
  await expect(page).toHaveURL(/pick=focus/);
  await expect(page).toHaveURL(/category=2/);
  await expect(page.getByLabel("Название", {exact: true})).toBeVisible();
  await expect(page.getByLabel("Категория", {exact: true})).toHaveValue("2");
});

test.describe("profile and device time zones differ", () => {
  test.use({timezoneId: "America/New_York"});
  test("today rows show the profile calendar day", async ({ page }) => {
    const deadline = new Date();
    deadline.setUTCHours(0, 30, 0, 0);
    const value = deadline.toISOString();
    const seed: Task[] = [{ id: 1, title: "Часовой пояс профиля", description: "", status: "pending", deadline: value }];
    await fixture(page, false, 60, 0, false, true, seed);
    await page.goto("/app/tasks?period=today");
    await expect(page.getByText("Часовой пояс профиля", {exact: true})).toBeVisible();
    const expected = deadline.toLocaleString("ru-RU", {timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
    await expect(page.locator("article").getByText(expected, {exact: false})).toBeVisible();
  });
});

for (const failedRefetch of [false, true]) {
  test(`concurrent focus start reconciles only confirmed server sessions, failed refetch ${failedRefetch}`, async ({ page }) => {
    await fixture(page);
    let requested = false;
    await page.route("**/api/v1/pomodoros/start", async route => {
      requested = true;
      await route.fulfill({ status: 409, json: { code: "CONFLICT", message: "active session" } });
    });
    await page.route("**/api/v1/me/focus**", async route => {
      if (!requested) return route.fallback();
      if (failedRefetch) return route.fulfill({status: 503, json: {message: "temporary"}});
      const now = Date.now();
      return route.fulfill({json: { focus: {
        server_now: new Date(now).toISOString(), phase: "focus",
        session: {id: 30, task_id: 1, started_at: new Date(now).toISOString(), duration_minutes: 25, status: "active"},
        phase_ends_at: new Date(now + 1500000).toISOString(), remaining_work_seconds: 1500,
        completed_in_cycle: 0, available_actions: [], cancel_until: new Date(now + 30000).toISOString(),
      }}});
    });
    await page.goto("/app/tasks?category=1");
    await page.getByRole("button", {name: `Действия: ${tasks[0].title}`}).click();
    await page.getByRole("menuitem", {name: "Начать фокус", exact: true}).click();
    await page.getByRole("button", {name: "Начать сессию", exact: true}).click();
    if (failedRefetch) {
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Не удалось проверить активную сессию");
      await expect(page).toHaveURL(/\/app\/tasks\?category=1/);
      await expect(page.getByText("Восстановлена активная сессия.", {exact: true})).not.toBeVisible();
    } else {
      await expect(page).toHaveURL(/\/app\/focus$/);
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.getByText("Восстановлена активная сессия.", {exact: true})).toBeVisible();
    }
  });
}
