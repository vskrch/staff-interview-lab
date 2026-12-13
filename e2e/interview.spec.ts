import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const ALLOWED = "127.0.0.1";

/** SPEC §11: any browser request to another host fails the test. */
async function guardEgress(page: Page, seen: string[]): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== ALLOWED && url.hostname !== "localhost") {
      seen.push(url.href);
      await route.abort();
      return;
    }
    await route.continue();
  });
}

async function expectNoSeriousAxe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter(
    (violation) =>
      violation.impact === "serious" || violation.impact === "critical",
  );
  expect(bad).toEqual([]);
}

test("setup to interview to debrief", async ({ page }) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Staff Interview Lab" }),
  ).toBeVisible();
  await expectNoSeriousAxe(page);

  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const sessionUrl = new URL(page.url());

  await expect(page.getByText("Mock provider")).toBeVisible();
  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("Take a moment");
  await expectNoSeriousAxe(page);

  const input = page.getByLabel("Your answer");
  const answers = [
    "I would start with an outbox table written in the same transaction.",
    "Delivery workers pull from the outbox and call each subscriber.",
    "A receiver dedupes on the event id, so retries are safe.",
  ];
  for (const [index, answer] of answers.entries()) {
    await input.fill(answer);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(transcript).toContainText(answer);
    if (index === 0) {
      await expect(transcript).toContainText("What breaks first", {
        timeout: 20_000,
      });
    }
  }

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("active", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  expect(new URL(page.url()).pathname).toBe(
    `/sessions/${String(sessionUrl.pathname.split("/").pop())}`,
  );
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByLabel("Transcript")).toContainText(answers[0] ?? "");
  await expectNoSeriousAxe(page);

  expect(foreign).toEqual([]);
});

test("a second tab is told the session is open elsewhere", async ({
  page,
  context,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const url = page.url();

  const other = await context.newPage();
  await guardEgress(other, foreign);
  await other.goto(url);
  await expect(
    other.getByText("This session is open in another tab."),
  ).toBeVisible({
    timeout: 20_000,
  });
  await other.close();
  expect(foreign).toEqual([]);
});
