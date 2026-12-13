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
