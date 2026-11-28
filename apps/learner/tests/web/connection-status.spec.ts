import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { connectedSnapshot } from "../connectedFixtures";

/**
 * The connection status (offline, a saved request not yet recorded, a slow server) used to be
 * inserted at the top of the learning column, pushing the course down while the learner read.
 * It now sits at the bottom of the window: nothing on the page moves when it appears or goes.
 * On a phone it is a card the learning pane ends above; beside the companion pane it is a band
 * across the window's end (tests/connected-web/layout-room.spec.ts checks that it never covers
 * the lesson's buttons). With the companion open it stays clear of it: above the sheet on a phone,
 * under the docked panel's end beside the lesson. The "Your course" menu marks the view on screen without English words,
 * so it reads the same in Hebrew.
 */
const TEXT = {
  en: {
    resume: "Continue learning →",
    offline: "You’re offline.",
    slow: "The server is slow to answer.",
    read: "I've read this · continue",
    path: "Learning path",
  },
  he: {
    resume: "המשך למידה ←",
    offline: "אין חיבור.",
    slow: "השרת עונה לאט.",
    read: "סימון החלק כנקרא",
    path: "מסלול הלמידה",
  },
} as const;
type Locale = keyof typeof TEXT;

/** The connected host on fixtures: one course, opened at its roadmap. `/read` can be held. */
async function openCourse(page: Page, locale: Locale) {
  const snapshot = connectedSnapshot();
  const held: { release?: () => void } = {};
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { id: "public-user", displayName: "Public learner", locale },
      },
    }),
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === "/api/me/locale")
      return route.fulfill({
        json: { preference: locale, locale, source: "user" },
      });
    if (path === "/api/enrollments")
      return route.fulfill({
        json: [
          {
            id: snapshot.enrollmentId,
            title: snapshot.course.title,
            version: "1.0.0",
            status: "active",
          },
        ],
      });
    if (path === "/api/workspaces") return route.fulfill({ json: [] });
    if (path === "/api/me/notifications")
      return route.fulfill({
        json: { items: [], unread: 0, nextCursor: null },
      });
    if (path.endsWith("/companion"))
      return route.fulfill({ json: { messages: [] } });
    if (path.endsWith("/read")) {
      await new Promise<void>((resolve) => (held.release = resolve));
      const input = request.postDataJSON();
      snapshot.lessons[0]!.completedBlockIds.push(input.blockId);
      snapshot.revision++;
      return route.fulfill({ json: { revision: snapshot.revision } });
    }
    if (path === `/api/enrollments/${snapshot.enrollmentId}`)
      return route.fulfill({ json: snapshot });
    return route.fulfill({ status: 404, json: { error: "NOT_FOUND" } });
  });
  await page.goto(`/?locale=${locale}`);
  await expect(page.locator("html")).toHaveAttribute(
    "dir",
    locale === "he" ? "rtl" : "ltr",
  );
  await page
    .getByRole("button", { name: TEXT[locale].resume, exact: true })
    .first()
    .click();
  await expect(page.locator(".connected-main h1").first()).toBeVisible();
  return held;
}

/** Where the header, the column and everything in it are, in page coordinates. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector<HTMLElement>(".connected-main")!;
    const scrollTop = window.scrollY + main.scrollTop;
    return [
      document.querySelector(".connected-header")!,
      main,
      ...Array.from(main.querySelectorAll("h1, h2, button, summary")).slice(
        0,
        12,
      ),
    ].map((element) => {
      const box = element.getBoundingClientRect();
      return [
        Math.round(box.x),
        Math.round(box.y + scrollTop),
        Math.round(box.width),
      ].join(",");
    });
  });
}
/** The layout once the page has finished drawing (the same twice in a row). */
async function settledLayout(page: Page) {
  let last = await layout(page);
  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(150);
    const next = await layout(page);
    if (JSON.stringify(next) === JSON.stringify(last)) return next;
    last = next;
  }
  throw new Error("the page kept moving");
}
async function expectAccessible(page: Page) {
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
}
/**
 * The status's text keeps its contrast while it slides in, not only once it rests: an
 * accessibility check can run at any moment (the connected learner journeys run one as soon as
 * the status shows). Its slide used to fade it in too, and a check run part way measured its text
 * at 4.1:1. This replays the status's animations and holds them at points along the way while
 * axe checks its contrast.
 */
async function expectReadableWhileArriving(page: Page) {
  const status = page.locator(".connected-connection");
  try {
    for (const progress of [0.1, 0.25, 0.5, 0.75]) {
      await status.evaluate((element, progress) => {
        const html = element as HTMLElement;
        html.style.animation = "none";
        void html.offsetWidth;
        html.style.animation = "";
        for (const animation of html.getAnimations()) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getComputedTiming().duration ?? 0) * progress;
        }
      }, progress);
      const result = await new AxeBuilder({ page }).include(".connected-connection").withRules(["color-contrast"]).analyze();
      expect(result.violations, `${progress * 100}% of the way in`).toEqual([]);
    }
  } finally {
    await status.evaluate((element) => {
      for (const animation of element.getAnimations()) animation.finish();
    });
  }
}
/** The status floats inside the window, below the header, and does not widen the page. */
async function expectFloating(page: Page) {
  const status = page.locator(".connected-connection");
  // Measured where it rests, after its short slide in.
  await status.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  const box = (await status.boundingBox())!;
  const header = (await page.locator(".connected-header").boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(
    await status.evaluate((element) => getComputedStyle(element).position),
  ).toBe("fixed");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y).toBeGreaterThan(header.y + header.height);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
  if (!(await page.locator(".connected-host.is-compact").count())) {
    // Beside the companion pane: a band across the whole window.
    expect(box.x).toBeLessThanOrEqual(0.5);
    expect(box.width).toBeGreaterThanOrEqual(viewport.width - 1);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(viewport.width);
  // The sticky answer actions and the column's end make room for it.
  expect(
    await page.evaluate(() =>
      document.documentElement.style.getPropertyValue(
        "--connected-status-offset",
      ),
    ),
  ).toBe(`${Math.ceil(box.height) + 16}px`);
}

for (const locale of ["en", "he"] as const) {
  test(`${locale}: going offline shows the status over the page without moving it`, async ({
    page,
    context,
  }) => {
    const text = TEXT[locale];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openCourse(page, locale);
    await expect(page.locator(".connected-connection")).toHaveCount(0);
    const before = await settledLayout(page);

    await context.setOffline(true);
    const status = page.getByRole("status").filter({ hasText: text.offline });
    await expect(status).toBeVisible();
    expect(await settledLayout(page)).toEqual(before);
    await expectReadableWhileArriving(page);
    await expectFloating(page);
    await expectAccessible(page);

    await context.setOffline(false);
    await expect(page.locator(".connected-connection")).toHaveCount(0);
    expect(await settledLayout(page)).toEqual(before);
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue(
          "--connected-status-offset",
        ),
      ),
    ).toBe("");
    expect(errors).toEqual([]);
  });

  test(`${locale}: the current view in the course menu is marked without English words`, async ({
    page,
  }) => {
    const text = TEXT[locale];
    await openCourse(page, locale);
    await page.locator(".connected-menu-toggle").click();
    const current = page
      .locator(".connected-menu-panel")
      .locator('button[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAccessibleName(text.path);
    // The marker is drawn, not written: no generated text in any language.
    const generated = await current.evaluate((element) =>
      ["::before", "::after"].map(
        (pseudo) => getComputedStyle(element, pseudo).content,
      ),
    );
    for (const content of generated)
      expect(content === "none" || content === '""').toBe(true);
    const marker = await current.evaluate((element) => {
      const style = getComputedStyle(element, "::before");
      return { width: style.width, background: style.backgroundColor };
    });
    expect(marker.width).toBe("4px");
    expect(marker.background).not.toBe("rgba(0, 0, 0, 0)");
    if (locale === "he")
      expect(
        await page
          .locator(".connected-menu-panel")
          .evaluate((panel) => (panel as HTMLElement).innerText),
      ).not.toMatch(/\bshown\b/i);
    await expectAccessible(page);
  });
}

test("a slow answer from the server is reported over the page without moving it", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const held = await openCourse(page, "en");
  await page.getByTestId("next-step").getByRole("button").click();
  const read = page.getByRole("button", { name: TEXT.en.read, exact: true });
  await expect(read).toBeVisible();
  await read.click();
  await expect.poll(() => Boolean(held.release)).toBe(true);
  const before = await settledLayout(page);
  // The status appears after the request has run for six seconds.
  const status = page.getByRole("status").filter({ hasText: TEXT.en.slow });
  await expect(status).toBeVisible({ timeout: 15_000 });
  expect(await layout(page)).toEqual(before);
  await expectFloating(page);
  held.release!();
  await expect(page.locator(".connected-connection")).toHaveCount(0);
});

for (const locale of ["en", "he"] as const) {
  test(`${locale}: with the companion open the status stays clear of it`, async ({ page, context }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openCourse(page, locale);
    await page.getByTestId("next-step").getByRole("button").click();
    const trigger = page.locator(".connected-header .connected-companion-trigger");
    await trigger.click();
    const companion = page.locator("#connected-companion");
    await expect(companion).toBeVisible();
    await context.setOffline(true);
    const status = page.locator(".connected-connection");
    await expect(status).toBeVisible();
    await status.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    await companion.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    const band = (await status.boundingBox())!;
    const box = (await companion.boundingBox())!;
    if ((await companion.getAttribute("data-placement")) === "sheet") {
      // A phone: the card floats just above the sheet, never over it, and the learning pane ends
      // above the sheet.
      expect(band.y + band.height, "the status is above the sheet").toBeLessThanOrEqual(box.y + 1);
      const pane = (await page.locator(".connected-main").boundingBox())!;
      expect(pane.y + pane.height, "the learning pane ends above the sheet").toBeLessThanOrEqual(box.y + 1);
    } else {
      // Beside the lesson: the band crosses the window's end and the panel ends above it.
      expect(band.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 1);
      expect(box.y + box.height, "the panel ends above the status").toBeLessThanOrEqual(band.y + 1);
    }
    await expectAccessible(page);
    await context.setOffline(false);
    await expect(status).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
