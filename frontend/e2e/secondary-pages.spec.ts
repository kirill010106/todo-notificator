import { expect, test } from "@playwright/test";
import { fixture } from "./fixtures";

for (const width of [360, 768, 1440]) {
  test(`secondary pages at ${width}px`, async ({ page }) => {
    await fixture(page);
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["categories", "progress", "rewards"]) {
      await page.goto(`/app/${name}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width);
      if (name === "categories") {
        const add = page.getByRole("button", { name: "Добавить категорию" });
        await expect(add).toBeVisible();
        expect(await add.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
      }
      await page.screenshot({ path: `test-results/${name}-${width}.png`, fullPage: true, animations: "disabled" });
      await page.getByRole("link", { name: "← Ещё", exact: true }).click();
      await expect(page).toHaveURL(/\/app\/more$/);
    }
  });
}

test("category limit blocks creation but keeps editing available", async ({ page }) => {
  await fixture(page);
  const response = page.waitForResponse(r => r.url().endsWith("/me/bootstrap"));
  await page.goto("/app/categories");
  const bootstrap = await (await response).json();
  bootstrap.categories.push({ id: 3, name: "Учёба" });
  await page.route("**/me/bootstrap", route => route.fulfill({ json: bootstrap }));
  await page.reload();
  await expect(page.getByRole("button", { name: "Добавить категорию" })).toBeDisabled();
  await expect(page.getByText(/Использовано 3 из 3/)).toBeVisible();
  await page.getByRole("button", { name: "Изменить", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("personal reward explains an insufficient balance", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/rewards");
  await page.getByRole("button", { name: "Своя награда" }).click();
  await page.getByLabel("Что тебя порадует?").fill("Книга");
  await page.getByLabel("Стоимость в монетах").fill("100");
  await page.getByRole("button", { name: "Добавить награду", exact: true }).click();
  await expect(page.getByText("Не хватает 50 монет", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Получить награду", exact: true })).toBeDisabled();
});
