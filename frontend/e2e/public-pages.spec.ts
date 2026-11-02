import { expect, test } from "@playwright/test";

for (const width of [360, 390, 768, 1280]) {
  test(`public pages and navigation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Задачи на день");
    for (const path of ["/", "/features", "/pricing"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
      if (width === 390 || width === 1280) {
        await page.screenshot({ path: `test-results/public-${path.slice(1) || "home"}-${width}.png`, fullPage: true, animations: "disabled" });
      }
    }
    await expect(page.getByText("49 ₽").first()).toBeVisible();
    await page.getByRole("link", { name: "Как подключить Premium" }).first().click();
    await expect(page).toHaveURL(/#connect-premium$/);
    await page.locator("a:visible").filter({ hasText: "Начать бесплатно" }).first().click();
    await expect(page).toHaveURL(/\/register$/);
  });
}
