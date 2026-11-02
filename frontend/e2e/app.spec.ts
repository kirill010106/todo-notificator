import { test, expect } from "@playwright/test";
import { fixture, tasks } from "./fixtures";
test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
});
for (const width of [360, 768, 1440]) {
  test(`today, editor and focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixture(page);
    await page.goto("/app/today");
    await expect(page.getByText(tasks[0].title, { exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `test-results/today-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.getByText(tasks[0].title, { exact: true }).click();
    await expect(page.getByLabel("Название")).toHaveValue(tasks[0].title);
    await page.screenshot({
      path: `test-results/editor-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await page.goto("/app/focus");
    await expect(
      page.getByRole("heading", { name: "Время для фокуса" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Начать фокус", exact: true })).toBeInViewport();
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `test-results/focus-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  });
  test(`dark theme at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixture(page);
    await page.goto("/app/account");
    await page.getByRole("button", { name: "Тёмная", exact: true }).click();
    await page.goto("/app/today");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `test-results/dark-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.goto("/app/focus");
    await expect(page.getByRole("button", { name: "Начать фокус", exact: true })).toBeInViewport();
    await page.evaluate(() => { document.documentElement.dataset.accent = "violet"; });
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({ path: `test-results/focus-dark-${width}.png`, fullPage: true, animations: "disabled" });
  });
}
test("failed finish preserves the active session", async ({ page }) => {
  await fixture(page, true);
  await page.route("**/pomodoros/9/stop", (route) =>
    route.fulfill({
      status: 500,
      json: { error: "Сервер временно недоступен" },
    }),
  );
  await page.goto("/app/focus");
  await page.getByRole("button", { name: "Закончить", exact: true }).click();
  await page.getByRole("button", { name: "Да, задача выполнена" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Сервер временно не смог выполнить действие",
  );
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Закончить", exact: true }),
  ).toBeVisible();
});
test("verification works without authentication", async ({ page }) => {
  await page.route("**/api/v1/verify?token=abc", (route) =>
    route.fulfill({ json: { status: "OK" } }),
  );
  await page.goto("/?token=abc");
  await expect(
    page.getByRole("heading", { name: "Email подтверждён" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
});
test("creation sends an idempotency key and nullable task fields", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/app/tasks?new=1");
  await page.getByLabel("Название").fill("Новая задача");
  const sent = page.waitForRequest(
    (request) =>
      request.url().endsWith("/tasks") && request.method() === "POST",
  );
  await page
    .getByRole("button", { name: "Создать задачу", exact: true })
    .click();
  const request = await sent;
  expect(request.postDataJSON()).toMatchObject({
    title: "Новая задача",
    deadline: null,
    reminders: [],
    category_id: null,
  });
  expect(request.headers()["idempotency-key"]).toBeTruthy();
  await expect(page.getByRole("dialog")).not.toBeVisible();
});
test("editing clears an existing deadline with null", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/tasks");
  await page.getByText(tasks[0].title, { exact: true }).click();
  await page.getByRole("button", { name: "Убрать срок", exact: true }).click();
  const sent = page.waitForRequest(
    (request) =>
      request.url().endsWith("/tasks/1") && request.method() === "PATCH",
  );
  await page.getByRole("button", { name: "Сохранить изменения" }).click();
  expect((await sent).postDataJSON().deadline).toBeNull();
});
test("search, sorting and bulk completion use the API", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/tasks");
  await page.getByLabel("Поиск задач").fill("встреча");
  const searched = page.waitForRequest(
    (request) =>
      new URL(request.url()).searchParams.get("search") === "встреча",
  );
  await page.getByRole("button", { name: "Искать", exact: true }).click();
  await searched;
  await page.getByRole("button", { name: "Фильтры", exact: true }).click();
  await page.getByLabel("Сортировка").selectOption("deadline");
  await page.getByRole("button", { name: "Выбрать", exact: true }).click();
  await page.getByLabel(`Выбрать: ${tasks[0].title}`, { exact: true }).check();
  const bulk = page.waitForRequest((request) =>
    request.url().endsWith("/tasks/bulk-complete"),
  );
  await page.getByRole("button", { name: "Завершить", exact: true }).click();
  expect((await bulk).postDataJSON()).toEqual({ task_ids: [1] });
});
test("category creation uses the existing contract", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/categories");
  await page.getByRole("button", { name: "Добавить категорию" }).click();
  await page.getByLabel("Название").fill("Учёба");
  const sent = page.waitForRequest(
    (request) =>
      request.url().endsWith("/categories") && request.method() === "POST",
  );
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ name: "Учёба" });
});
test("progress and server personal rewards remain available", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/app/progress");
  await expect(page.getByRole("heading", { name: "Первый шаг" })).toBeVisible();
  await page.getByRole("button", {name: "Впереди", exact: true}).click();
  await expect(page.getByText("7 / 10 задач")).toBeVisible();
  await expect(page.getByRole("heading", {name: "Первый шаг"})).toHaveCount(0);
  await page.getByRole("button", {name: "Архив", exact: true}).click();
  await expect(page.getByRole("heading", {name: "Полуночник"})).toBeVisible();
  await page.goto("/app/rewards");
  await page.getByRole("button", { name: "Своя награда" }).click();
  await page.getByLabel("Что тебя порадует?").fill("Книга");
  await page.getByRole("button", { name: "Добавить награду" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Книга" })).toBeVisible();
  await page.getByRole("button", {name: "Получить награду", exact: true}).click();
  const sent = page.waitForRequest((r) => r.url().endsWith("/me/shop/actions"));
  await page.getByRole("button", {name: "Подтвердить · 50 монет"}).click();
  expect((await sent).headers()["idempotency-key"]).toBeTruthy();
  await expect(page.getByText("0 монет", {exact: true})).toBeVisible();
});
test("retired mechanics are absent and personal rewards come first", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/rewards");
  await expect(page.getByText(/Сундук|Двойной фокус|Забрать 50 XP/)).toHaveCount(0);
  const headings = await page.getByRole("heading", { level: 2 }).allTextContents();
  expect(headings.indexOf("Личные награды")).toBeLessThan(headings.indexOf("Оформление и звуки"));
  await page.goto("/app/progress");
  await expect(page.getByText("Ежедневный ритм")).toHaveCount(0);
});
test("Today uses server totals and requests the next page on demand", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/v1/me/today?**", async (route) => {
    const offset = Number(
      new URL(route.request().url()).searchParams.get("today_offset"),
    );
    const batch = offset
      ? [{ ...tasks[0], id: 21, title: "Задача со второй страницы" }]
      : Array.from({ length: 20 }, (_, i) => ({
          ...tasks[0],
          id: i + 1,
          title: `Задача ${i + 1}`,
        }));
    await route.fulfill({
      json: {
        server_now: new Date().toISOString(),
        timezone: "Europe/Moscow",
        today: { tasks: batch, pagination: { total: 21, offset, limit: 20 } },
        overdue: { tasks: [], pagination: { total: 0, limit: 20, offset: 0 } },
      },
    });
  });
  await page.goto("/app/today");
  await expect(
    page.getByText("Задача со второй страницы", { exact: true }),
  ).not.toBeVisible();
  await page.getByRole("button", { name: "Далее", exact: true }).click();
  await expect(
    page.getByText("Задача со второй страницы", { exact: true }),
  ).toBeVisible();
});
test("Today surfaces a server failure", async ({ page }) => {
  await fixture(page);
  await page.route("**/api/v1/me/today?**", (route) =>
    route.fulfill({ status: 503, json: { error: "Попробуйте позже" } }),
  );
  await page.goto("/app/today");
  await expect(
    page.getByRole("heading", { name: "Не удалось загрузить задачи" }),
  ).toBeVisible();
});
test("idle focus after creating a task has no missing-session error", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/app/tasks?new=1");
  await page.getByLabel("Название").fill("Без таймера");
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith("/me/focus"),
  );
  await page
    .getByRole("button", { name: "Создать задачу", exact: true })
    .click();
  expect((await refreshed).status()).toBe(200);
  await expect(
    page.getByText("session not found", { exact: false }),
  ).not.toBeVisible();
});
test("extra break survives reload and resumes the same session", async ({
  page,
}) => {
  await fixture(page, true);
  let starts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/pomodoros/start")) starts++;
  });
  await page.goto("/app/focus");
  await page
    .getByRole("button", { name: "Перерыв · 5 минут", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Продолжить работу", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Продолжить работу", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Закончить", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Перерыв · 5 минут", exact: true }),
  ).not.toBeVisible();
  expect(starts).toBe(0);
});
for (const count of [0, 3])
  test(`automatic completion restores server recovery after cycle ${count + 1}`, async ({
    page,
  }) => {
    await fixture(page, true, 1498, count);
    const completed = page.waitForRequest((request) =>
      request.url().endsWith("/pomodoros/9/stop"),
    );
    await page.goto("/app/focus");
    expect((await completed).postDataJSON()).toEqual({
      action: "completed",
      finish_task: false,
    });
    await expect(
      page.getByRole("button", { name: "Продолжить работу", exact: true }),
    ).toBeVisible();
    const restored = page.waitForResponse((response) =>
      response.url().endsWith("/me/bootstrap"),
    );
    await page.reload();
    const snapshot = (await (await restored).json()).focus;
    expect(snapshot.phase).toBe("recovery_break");
    expect(
      Math.round(
        (Date.parse(snapshot.phase_ends_at) - Date.parse(snapshot.server_now)) /
          1000,
      ),
    ).toBeGreaterThan(count === 3 ? 895 : 295);
    await page
      .getByRole("button", { name: "Закончить отдых", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Начать фокус", exact: true }),
    ).toBeVisible();
  });
test("early finish is a guided task outcome", async ({ page }) => {
  await fixture(page, true);
  await page.goto("/app/focus");
  await page.getByRole("button", { name: "Закончить", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Задача уже выполнена?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Нет, хочу прерваться" }).click();
  await expect(
    page.getByRole("heading", { name: "Нужна передышка?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Взять перерыв · 5 минут" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Продолжить работу", exact: true }),
  ).toBeVisible();
});
test("dialog traps focus and restores it to its opener", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/tasks");
  const task = page.getByText(tasks[0].title, { exact: true });
  await task.click();
  await expect(page.getByLabel("Название")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.getByRole("button", { name: "Закрыть", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(task.locator("..")).toBeFocused();
});
test("logout clears authentication", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/account");
  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(
    await page.evaluate(() => localStorage.getItem("access_token")),
  ).toBeNull();
});
test("mobile landing has no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Задачи на день/ }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 360);
});

test("focus picker uses task filters and asks before starting", async ({
  page,
}) => {
  await fixture(page);
  let starts = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/pomodoros/start")) starts++;
  });
  await page.goto("/app/focus");
  await page.getByRole("link", { name: "Выбрать задачу из списка" }).click();
  await expect(
    page.getByRole("heading", { name: "Выбери задачу для фокуса" }),
  ).toBeVisible();
  await page.getByLabel("Поиск задач").fill("идею");
  await page.getByRole("button", { name: "Искать", exact: true }).click();
  await expect(page).toHaveURL(/pick=focus/);
  await page
    .getByRole("button", { name: `Выбрать для фокуса: ${tasks[0].title}` })
    .click();
  await expect(page).toHaveURL(/app\/focus/);
  expect(starts).toBe(0);
  await page.getByRole("button", { name: "Начать фокус", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(starts).toBe(0);
  await page.getByRole("button", { name: "Пока не начинать" }).click();
  expect(starts).toBe(0);
  await page.getByRole("button", { name: "Начать фокус", exact: true }).click();
  await page
    .getByRole("button", { name: "Начать сессию", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /Отменить случайный старт/ }),
  ).toBeVisible();
  expect(starts).toBe(1);
  await page.getByRole("button", { name: /Отменить случайный старт/ }).click();
  await expect(
    page.getByRole("button", { name: "Начать фокус", exact: true }),
  ).toBeVisible();
});
test("shop purchase requires confirmation and is restored from server", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/app/rewards");
  await page.getByRole("button", { name: "Купить · 40 монет" }).click();
  await expect(page.getByRole("dialog")).toContainText("Стоимость: 40 монет");
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Купить · 40 монет" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Купить · 40 монет" }).click();
  await page.getByRole("button", { name: "Подтвердить · 40 монет" }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Применить", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "ocean");
  await expect(page.getByRole("button", { name: "Купить · 30 монет" })).toBeDisabled();
});
test("account plan and logout are reachable through More on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await fixture(page);
  await page.goto("/app/today");
  await page.getByRole("link", { name: "Ещё", exact: true }).last().click();
  await page.getByRole("link", { name: "Аккаунт и настройки", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Premium", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Выйти из аккаунта", exact: true }).click();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(page).toHaveURL(/login/);
});

for (const width of [360, 768, 1440])
  test(`shop layout in both themes at ${width}px`, async ({ page }) => {
    await fixture(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/app/rewards");
    await expect(
      page.getByRole("heading", { name: "Магазин и награды" }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `test-results/shop-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.goto("/app/account");
    await page.getByRole("button", { name: "Тёмная", exact: true }).click();
    await page.goto("/app/rewards");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `test-results/shop-dark-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  });
