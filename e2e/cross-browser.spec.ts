import { expect, test, type Page } from "@playwright/test";

async function guardEgress(page: Page, seen: string[]): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      seen.push(url.href);
      await route.abort();
      return;
    }
    await route.continue();
  });
}

test("text interview runs on every supported browser", async ({ page }) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("Take a moment", { timeout: 20_000 });
  const input = page.getByLabel("Your answer");
  const answer =
    "The outbox row is written in the same transaction, and workers dedupe on the event id.";
  await input.fill(answer);
  await expect(input).toHaveValue(answer);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Transcript")).toContainText(answer);

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByLabel("Transcript")).toContainText(answer);
  await expect(
    page.getByText("Practice feedback from an uncalibrated rubric."),
  ).toBeVisible();

  expect(foreign).toEqual([]);
});

test("P1 text flows run on every supported browser", async ({ page }) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  // Guided mode: one hint by keyboard, then a debrief that counts it.
  await page.goto("/");
  await page
    .getByRole("radio", { name: /Multi-tenant webhook delivery/ })
    .check();
  await page.getByRole("radio", { name: "Guided (hints)" }).check();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("Take a moment", { timeout: 20_000 });
  const hint = page.getByRole("button", { name: "Hint", exact: true });
  await hint.focus();
  await page.keyboard.press("Enter");
  await expect(transcript).toContainText("Which requirement matters most");
  const guidedAnswer = page.getByLabel("Your answer");
  await guidedAnswer.fill(
    "I would start with an outbox table and a retry policy.",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(transcript).toContainText("outbox table");
  await expect(transcript).toContainText("What breaks first", {
    timeout: 20_000,
  });
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByText("Guided session: 1 hints.")).toBeVisible();

  // Replay opens from the first evidence link.
  await page.getByRole("link", { name: /^“/ }).first().click();
  await expect(page.getByRole("heading", { name: "Replay" })).toBeVisible();
  await expect(page.getByLabel("Transcript at this event")).toContainText(
    "Take a moment",
  );
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  // Drill: a 10-minute sizing drill ends with the two focus scores.
  await page.goto("/");
  await page
    .getByRole("radio", { name: /Multi-tenant webhook delivery/ })
    .check();
  await page.getByRole("radio", { name: "Drill", exact: true }).check();
  await page.getByRole("radio", { name: "Sizing", exact: true }).check();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel("Transcript")).toContainText(
    "focus on capacity",
    { timeout: 20_000 },
  );
  const answer = page.getByLabel("Your answer");
  const text =
    "At 50 million events a day I would size for 1200 per second at peak.";
  await answer.fill(text);
  await expect(answer).toHaveValue(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Transcript")).toContainText("1200 per second");
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(
    page.getByRole("heading", { name: "Drill: sizing and communication" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "sizing", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "communication", exact: true }),
  ).toBeVisible();

  expect(foreign).toEqual([]);
});
