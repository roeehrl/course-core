import { expect, test, type Page } from "./health";
import AxeBuilder from "@axe-core/playwright";

/*
 * In-lesson navigation and reading settings (owner walkthrough, 2026-11-28): the step row names
 * every step and its state, the step on screen and the learner's place always agree, a read part
 * opens from the row, and the Text panel changes lesson text at once and is saved to the account.
 */
async function signIn(page: Page, session = "/test/session") {
  const token = (await (await page.request.post(session)).json()).token;
  await page.goto(`/#signin=${token}`);
}
async function openFirstLesson(page: Page) {
  await signIn(page);
  await page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Ordering values", exact: true }) })
    .getByRole("button", { name: "Open course", exact: true }).click();
  await page.getByRole("button", { name: "Start course", exact: true }).click();
  await page.getByRole("button", { name: "Start the course →", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Minimum", exact: true })).toBeVisible();
}
test.use({ companionPane: "default" });
const axe = (page: Page) => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
const proseSize = (page: Page) =>
  page.locator('.connected-prose div[dir="auto"]').first().evaluate((el) => getComputedStyle(el).fontSize);

test("the step row names each step, opens a read part to re-read and keeps the learner's place", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openFirstLesson(page);
  const rail = page.getByRole("navigation", { name: "Your place in this lesson" });
  const steps = rail.getByRole("listitem");
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText("Part 1");
  await expect(steps.nth(1)).toContainText("Questions");
  await expect(steps.nth(2)).toContainText("Finish");
  await expect(rail.locator('[aria-current="step"]')).toContainText("Part 1");
  // Steps that wait for the reading are not buttons.
  await expect(rail.getByRole("button")).toHaveCount(1);
  expect((await axe(page)).violations, "reading").toEqual([]);
  await info.attach("reading", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

  await page.getByRole("button", { name: "I've read this · continue", exact: true }).click();
  await expect(page.locator("#connected-steps-summary")).toHaveText("Questions · 0 of 2 answered correctly on your own");
  await expect(page.locator(".connected-reading-card")).toHaveCount(0);
  await expect(rail.locator('[aria-current="step"]')).toContainText("Questions");

  // Re-read the part from the row: the row, the summary and the card agree, and the place is kept.
  await rail.getByRole("button", { name: /Part 1/ }).click();
  const card = page.getByRole("article", { name: "Reading part 1" });
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await expect(page.locator("#connected-steps-summary")).toHaveText("Re-reading Part 1 of 1");
  await expect(steps.nth(0)).toContainText(info.project.name === "phone" ? "Part 1" : "Viewing now");
  await expect(steps.nth(0)).toHaveClass(/is-viewing/);
  await expect(page.getByTestId("rereading")).toContainText("Your place is saved at the questions.");
  await expect(card.getByRole("button", { name: "I've read this · continue" })).toHaveCount(0);
  expect((await axe(page)).violations, "re-reading").toEqual([]);
  await info.attach("re-reading", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await page.getByRole("button", { name: "Back to the questions", exact: true }).click();
  await expect(page.locator(".connected-reading-card")).toHaveCount(0);
  await expect(page.getByTestId("rereading")).toHaveCount(0);
  // Nothing in the row runs past the window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("reading settings change lesson text at once, are saved to the account and come back on a new visit", async ({ page }, info) => {
  await openFirstLesson(page);
  expect(await proseSize(page)).toBe("20px");
  const toggle = page.getByRole("button", { name: "Reading settings", exact: true });
  await toggle.click();
  const panel = page.getByRole("dialog", { name: "Reading settings" });
  await expect(panel).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/me/reading-preferences") && r.request().method() === "PUT");
  await panel.getByRole("button", { name: "Larger text", exact: true }).click();
  await panel.getByRole("button", { name: "Larger text", exact: true }).click();
  expect(await proseSize(page)).toBe("24px");
  await panel.getByRole("group", { name: "Typeface" }).getByRole("radio", { name: "Serif" }).check({ force: true });
  await panel.getByRole("group", { name: "Colours" }).getByRole("radio", { name: "Light" }).check({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect((await saved).status()).toBe(200);
  expect((await axe(page)).violations, "panel").toEqual([]);
  await info.attach("settings", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  // The panel stays inside the window, and the page does not scroll sideways at the larger size.
  const box = (await panel.boundingBox())!, view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // A new visit on a device that remembers nothing: the account brings the settings back.
  await expect.poll(async () => (await (await page.request.get("/api/me/reading-preferences")).json()).preferences)
    .toMatchObject({ textSize: 5, typeface: "serif", colours: "light" });
  await page.evaluate(() => localStorage.removeItem("course-core.reading"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-reading-typeface", "serif");
  // Reset puts everything back and clears the saved set.
  await page.getByRole("button", { name: "Reading settings", exact: true }).click();
  const cleared = page.waitForResponse((r) => r.url().endsWith("/api/me/reading-preferences") && r.request().method() === "PUT");
  await page.getByRole("dialog").getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  expect((await (await cleared).json()).preferences).toBeNull();
});
