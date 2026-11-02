import { expect, test } from "@playwright/test";
import { fixture } from "./fixtures";

test("logout warns about interrupting focus and retains its session intent until the next reconciliation", async ({ page }) => {
  await fixture(page, true);
  await page.goto("/app/account");
  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  await expect(page.getByText("Если есть активная сессия фокуса", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem("todo:focus-exit:1"))).toBe("9");
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBeNull();
});

test("lost logout request is reconciled for its session after returning", async ({ page }) => {
  await fixture(page, true);
  await page.route("**/logout", route => route.abort());
  // Retain the intent until the next visit so it survives the failed request.
  let returned = false;
  const idle = () => ({ server_now: new Date().toISOString(), phase: "idle", session: null,
    phase_ends_at: null, remaining_work_seconds: 0, completed_in_cycle: 0, available_actions: ["start"],
    last_interruption: { session_id: 9, reason: "logout" } });
  await page.route("**/me/focus/presence", async route => {
    if (!returned) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
    const request = route.request().postDataJSON();
    if (request.abandon_session_id) expect(request.abandon_session_id).toBe(9);
    await route.fulfill({ json: { focus: idle() } });
  });
  await page.goto("/app/account");
  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("todo:focus-exit:1"))).toBe("9");
  returned = true;
  await page.route("**/me/focus", route => route.fulfill({ json: { focus: idle() } }));
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("todo:focus-exit:1"))).toBeNull();
  await expect(page.getByText("Сессия прервана при выходе из аккаунта.", { exact: false })).toBeVisible();
});
