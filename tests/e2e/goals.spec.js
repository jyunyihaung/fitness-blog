import { expect, test } from "@playwright/test";
import { HEADERS } from "../../assets/js/google-sheets.js";

test("Goals loads after first sheet selection, retries expired auth and clears on switch", async ({ page }) => {
  let expire = false;
  const writes = [];
  await page.route("https://accounts.google.com/gsi/client", route => route.fulfill({
    contentType: "application/javascript",
    body: `window.google = { accounts: { oauth2: { initTokenClient(options) {
      return { requestAccessToken() {
        window.authCount = (window.authCount || 0) + 1;
        options.callback({ access_token: "synthetic-" + window.authCount, expires_in: 3600 });
      }};
    }}}};`,
  }));
  await page.route("https://sheets.googleapis.com/v4/spreadsheets/**", route => {
    const request = route.request();
    if (request.method() !== "GET") writes.push(request.method());
    const url = new URL(request.url());
    const ranges = url.searchParams.getAll("ranges");
    if (!ranges.length) {
      if (expire) {
        expire = false;
        return route.fulfill({ status: 401, json: {} });
      }
      return route.fulfill({ json: {
        properties: { title: "Synthetic" },
        sheets: Object.keys(HEADERS).map(title => ({ properties: { title } })),
      } });
    }
    return route.fulfill({ json: { valueRanges: ranges.map(range => {
      const title = range.split("!")[0];
      const values = [HEADERS[title]];
      if (range === "Schema!A:B") values.push(["app_id", "powerlifting-training-tracker"], ["schema_version", "1"]);
      if (range === "Goals" && url.pathname.includes("/first/")) {
        values.push(["goal-1", "squat", "125", "95", "2027-01-01", "test goal", ""]);
      }
      return { values };
    }) } });
  });
  const select = id => page.evaluate(async sheetId => {
    const { appState } = await import("./assets/js/app-state.js");
    appState.setSelectedSpreadsheet({ id: sheetId, name: sheetId });
  }, id);
  await page.goto("#/goals");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "setup");
  const button = page.locator("[data-load-goals]");
  const form = page.locator("[data-goals-form]");
  const target = form.locator('[data-lift="squat"] [data-target-weight]');
  await expect(button).toHaveText("前往 Dashboard 選擇試算表");
  await button.click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await select("first");
  await page.locator('[data-route-link="/goals"]').click();
  await expect(button).toHaveText("連線並載入目標");
  await button.click();
  await expect(form).toBeVisible();
  await expect(target).toHaveValue("125");
  await expect(form.locator('[data-lift="squat"] [data-goal-notes]')).toHaveValue("test goal");
  await select("second");
  await expect(form).toBeHidden();
  await expect(target).toHaveValue("");
  expire = true;
  await button.click();
  await expect(page.locator("[data-goal-connection-message]")).toContainText("授權已過期");
  await button.click();
  await expect(form).toBeVisible();
  await expect(target).toHaveValue("");
  const authorizations = await page.evaluate(() => window.authCount);
  expect(authorizations).toBe(2);
  // A previously selected file must also work after reloading the app.
  await page.reload();
  await expect(button).toBeEnabled();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const goalsOnly = url => url.searchParams.get("ranges") === "Goals";
  await page.route(goalsOnly, async route => {
    await held;
    await route.fallback();
  }, { times: 1 });
  const pending = page.waitForRequest(request => goalsOnly(new URL(request.url())));
  await button.click();
  await pending;
  await select("first");
  release();
  await expect(button).toBeEnabled();
  await expect(form).toBeHidden();
  await button.click();
  await expect(target).toHaveValue("125");
  expect(writes).toEqual([]);
});
