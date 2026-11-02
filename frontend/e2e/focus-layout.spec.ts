import { test, expect } from "@playwright/test";
import { fixture } from "./fixtures";

for (const width of [390, 1280]) {
  for (const state of ["idle", "focus", "extra-break", "rest"] as const) {
    test(`focus ${state} layout at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 884 });
      await fixture(page, state !== "idle", state === "rest" ? 1498 : 0);
      await page.goto("/app/focus");
      if (state === "extra-break") {
        await page.getByRole("button", { name: "Перерыв · 5 минут", exact: true }).click();
      }
      const panel = page.getByRole("region", { name: "Таймер фокуса" });
      const status = { idle: "Готов к началу", focus: "Фокус идёт", "extra-break": "Дополнительный перерыв", rest: "Отдых после сессии" }[state];
      await expect(panel.getByText(status, { exact: true })).toBeVisible();
      const action = state === "idle" ? "Начать фокус" : state === "focus" ? "Закончить" : "Продолжить работу";
      await expect(panel.getByRole("button", { name: action, exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByText("Вернуться к фокусу", { exact: true })).not.toBeVisible();
      for (const theme of ["light", "dark"]) {
        await page.evaluate(async (value) => {
          document.documentElement.dataset.theme = value;
          document.documentElement.dataset.accent = value === "dark" ? "violet" : "default";
          await document.fonts.ready;
        }, theme);
        await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
        await page.screenshot({ path: `test-results/focus-${state}-${theme}-${width}.png`, fullPage: true, animations: "disabled" });
      }
      if (state === "idle") {
        await page.getByRole("link", { name: "Ещё", exact: true }).click();
        for (const name of ["Прогресс", "Категории", "Магазин и награды", "Аккаунт и настройки"]) {
          await expect(page.getByRole("main").getByRole("link", { name, exact: true })).toBeVisible();
        }
      }
    });
  }
}

for (const width of [390, 1920]) {
  test(`focus is centered and start confirmation has spacing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixture(page);
    await page.goto("/app/focus");
    const panel = page.getByRole("region", { name: "Таймер фокуса" });
    await expect(panel).toBeVisible();
    const mainBox = (await page.getByRole("main").boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    expect(Math.abs(panelBox.x + panelBox.width / 2 - mainBox.x - mainBox.width / 2)).toBeLessThan(2);
    await page.screenshot({ path: `test-results/focus-centered-${width}.png`, fullPage: true });
    await page.getByRole("button", { name: "Начать фокус", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Начать 25 минут фокуса?" });
    const start = dialog.getByRole("button", { name: "Начать сессию", exact: true });
    const cancel = dialog.getByRole("button", { name: "Пока не начинать", exact: true });
    await expect(start).toBeInViewport({ ratio: 1 });
    const startBox = (await start.boundingBox())!;
    const cancelBox = (await cancel.boundingBox())!;
    const textBox = (await dialog.getByText(/В первые 30 секунд можно отменить/).boundingBox())!;
    expect(startBox.y - textBox.y - textBox.height).toBeGreaterThanOrEqual(23);
    if (cancelBox.y > startBox.y + startBox.height / 2) {
      expect(cancelBox.y - startBox.y - startBox.height).toBeGreaterThanOrEqual(11);
    } else {
      expect(cancelBox.x - startBox.x - startBox.width).toBeGreaterThanOrEqual(11);
    }
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
      await page.screenshot({ path: `test-results/focus-confirmation-${theme}-${width}.png`, fullPage: true, animations: "disabled" });
    }
    await cancel.click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Начать фокус", exact: true })).toBeFocused();
  });
}
