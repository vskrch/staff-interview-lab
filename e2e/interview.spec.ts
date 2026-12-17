import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, type Locator, type Page } from "@playwright/test";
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

// debt: TD-22 — Excalidraw's own controls are excluded from the app-wide scan.
const ROOM_EXCLUDES = ['[data-testid="whiteboard"]'];

async function expectNoSeriousAxe(
  page: Page,
  exclude: string[] = [],
): Promise<void> {
  let builder = new AxeBuilder({ page });
  for (const selector of exclude) builder = builder.exclude(selector);
  const results = await builder.analyze();
  const bad = results.violations.filter(
    (violation) =>
      violation.impact === "serious" ||
      violation.impact === "critical" ||
      violation.impact === "moderate",
  );
  expect(
    bad.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
}

/** Keyboard only: press Tab until `target` is the focused element. */
async function tabUntilFocused(page: Page, target: Locator): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    const focused = await target.evaluate(
      (element) => element === document.activeElement,
    );
    if (focused) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("setup to interview to debrief", async ({ page }) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Staff Interview Lab" }),
  ).toBeVisible();
  await expect(page.getByText(/Daily budget left: \$/)).toBeVisible();
  await expectNoSeriousAxe(page);

  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const sessionUrl = new URL(page.url());

  await expect(page.getByText("Mock provider")).toBeVisible();
  await expect(page.getByLabel("Session spend")).toBeVisible();
  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("Take a moment");
  await expectNoSeriousAxe(page, ROOM_EXCLUDES);

  const input = page.getByLabel("Your answer");
  const answers = [
    "I would always start with an outbox table written in the same transaction.",
    "Delivery workers pull from the outbox and call each subscriber.",
    "A receiver dedupes on the event id, so retries are safe.",
  ];
  for (const [index, answer] of answers.entries()) {
    await input.fill(answer);
    await page.getByRole("button", { name: "Send", exact: true }).click();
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
  await expect(page.getByLabel("Transcript")).toContainText(
    "outbox table written in the same transaction",
  );

  const evidence = page.getByRole("link", {
    name: /outbox table written in the same transaction/,
  });
  await expect(evidence.first()).toBeVisible({ timeout: 20_000 });
  expect(await evidence.first().getAttribute("href")).toMatch(
    /\/sessions\/[0-9a-f-]+\/replay\?at=\d+$/,
  );
  await expect(
    page.getByText("Practice feedback from an uncalibrated rubric."),
  ).toBeVisible();
  await expect(page.getByText("Contradictions")).toBeVisible();
  await expect(page.getByText("Unrepaired")).toBeVisible();
  await expectNoSeriousAxe(page);

  const replayWrites: string[] = [];
  const recordWrite = (request: { method(): string; url(): string }) => {
    if (request.method() !== "GET") replayWrites.push(request.url());
  };
  page.on("request", recordWrite);
  await evidence.first().click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]+\/replay\?at=\d+$/);
  await expect(page.getByRole("heading", { name: "Replay" })).toBeVisible();
  await expect(page.getByLabel("Transcript at this event")).toContainText(
    "outbox table written in the same transaction",
  );
  const counter = page.getByText(/Event \d+ of \d+/);
  const atFirst = await counter.textContent();
  await page.keyboard.press("ArrowLeft");
  await expect(counter).not.toHaveText(atFirst ?? "");
  await page.keyboard.press("End");
  await expectNoSeriousAxe(page);
  expect(replayWrites).toEqual([]);
  page.off("request", recordWrite);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  expect(foreign).toEqual([]);
});

test("the debrief recommends a focused drill and prefills setup", async ({
  page,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);
  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const input = page.getByLabel("Your answer");
  await input.fill(
    "The outbox row is written in the same database as the event.",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Transcript")).toContainText("outbox row");
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/2\.0 \/ 4 at 100% coverage/)).toBeVisible({
    timeout: 20_000,
  });
  const next = page.getByRole("link", { name: /Start Capacity drill/ });
  await expect(next).toBeVisible();
  expect(await next.getAttribute("href")).toMatch(
    /\/\?mode=drill&focus=sizing&card=.+&durationMin=10$/,
  );
  await next.click();
  await page.waitForURL(/\/\?mode=drill&focus=sizing/);
  await expect(
    page.getByRole("radio", { name: "Drill", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("radio", { name: "Sizing", exact: true }),
  ).toBeChecked();
  await expect(page.getByRole("radio", { name: "10 min" })).toBeChecked();
  expect(foreign).toEqual([]);
});

test("the text interview runs by keyboard alone", async ({ page }) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Start interview" }),
  ).toBeVisible();

  // Scenario: arrow keys move to the next card.
  const checkedCard = page.locator('input[name="card"]:checked');
  await tabUntilFocused(page, checkedCard);
  const firstCard = await checkedCard.inputValue();
  await page.keyboard.press("ArrowDown");
  const secondCard = await page.evaluate(() => {
    const active = document.activeElement as HTMLInputElement | null;
    return active?.name === "card" ? active.value : "";
  });
  expect(secondCard).not.toBe(firstCard);
  await expect(
    page.locator(`input[name="card"][value="${secondCard}"]`),
  ).toBeChecked();

  // Format stays Interview; level Staff; clock 30 min; Text channel.
  await tabUntilFocused(page, page.locator('input[name="mode"]:checked'));
  await tabUntilFocused(page, page.locator('input[name="level"]:checked'));
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Staff" })).toBeChecked();
  await tabUntilFocused(page, page.locator('input[name="duration"]:checked'));
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('input[name="duration"]:checked')).toHaveValue(
    "30",
  );
  await tabUntilFocused(page, page.locator('input[name="input"]:checked'));
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('input[name="input"][value="text"]')).toBeChecked();
  await expect(page.getByText(/30 minutes · staff level/)).toBeVisible();

  const start = page.getByRole("button", { name: "Start interview" });
  await tabUntilFocused(page, start);
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("Take a moment", { timeout: 20_000 });
  const input = page.getByLabel("Your answer");
  // A text room opens with the answer input focused.
  await expect(input).toBeFocused();

  const answers = [
    "I would always start with an outbox table written in the same transaction.",
    "Delivery workers pull from the outbox and call each subscriber.",
    "A receiver dedupes on the event id, so retries are safe.",
  ];
  for (const [index, answer] of answers.entries()) {
    await page.keyboard.type(answer);
    await expect(input).toHaveValue(answer);
    await page.keyboard.press("Enter");
    await expect(transcript).toContainText(answer);
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    if (index === 0) {
      await expect(transcript).toContainText("What breaks first", {
        timeout: 20_000,
      });
    }
  }

  const pause = page.getByRole("button", { name: "Pause" });
  await tabUntilFocused(page, pause);
  await page.keyboard.press("Enter");
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  const resume = page.getByRole("button", { name: "Resume" });
  await tabUntilFocused(page, resume);
  await page.keyboard.press("Enter");
  await expect(page.getByText("active", { exact: true })).toBeVisible();

  const end = page.getByRole("button", { name: "End", exact: true });
  await tabUntilFocused(page, end);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await tabUntilFocused(
    page,
    page.getByRole("button", { name: "End session" }),
  );
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByLabel("Transcript")).toContainText(answers[2] ?? "");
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

test("whiteboard revisions are debounced, bound and restored", async ({
  page,
}) => {
  const foreign: string[] = [];
  const fontRequests: string[] = [];
  await guardEgress(page, foreign);
  page.on("request", (request) => {
    if (request.url().includes("/excalidraw-assets/fonts/")) {
      fontRequests.push(request.url());
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const whiteboard = page.getByTestId("whiteboard");
  await expect(whiteboard).toBeVisible();
  await page.waitForSelector(".excalidraw canvas", { state: "visible" });
  await page.waitForTimeout(500);
  const box = await whiteboard.boundingBox();
  expect(box).not.toBeNull();
  const x = box?.x ?? 0;
  const y = box?.y ?? 0;

  // Clear of the left properties panel that opens once a shape is selected.
  const box1 = { x: x + 260, y: y + 160, w: 150, h: 110 };
  const box2 = { x: x + 520, y: y + 160, w: 150, h: 110 };

  // The toolbar testids sit on hidden radio inputs; the clickable target is
  // the wrapping label. Excalidraw drops back to selection after each shape,
  // so re-pick the tool unless it is already active.
  async function pick(tool: string) {
    const radio = page.getByTestId(`toolbar-${tool}`);
    if (!(await radio.isChecked())) await radio.locator("..").click();
    await page.waitForTimeout(250);
  }
  async function drawRect(rect: {
    x: number;
    y: number;
    w: number;
    h: number;
  }) {
    await pick("rectangle");
    await page.mouse.move(rect.x, rect.y);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.move(rect.x + rect.w / 2, rect.y + rect.h / 2, {
      steps: 6,
    });
    await page.mouse.move(rect.x + rect.w, rect.y + rect.h, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  }
  async function label(
    rect: { x: number; y: number; w: number; h: number },
    text: string,
  ) {
    await page.mouse.dblclick(rect.x + rect.w / 2, rect.y + rect.h / 2);
    await page.waitForTimeout(250);
    expect(
      await page.evaluate(() =>
        Boolean(document.querySelector(".excalidraw textarea")),
      ),
    ).toBe(true);
    await page.keyboard.type(text);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
  await drawRect(box1);
  await drawRect(box2);
  await pick("selection");
  await label(box1, "Outbox");
  await label(box2, "Workers");

  await pick("arrow");
  await page.mouse.move(box1.x + 25, box1.y + box1.h / 2);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(box2.x + box2.w - 25, box2.y + box2.h / 2, {
    steps: 20,
  });
  await page.waitForTimeout(80);
  await page.mouse.up();

  const readState = async () =>
    (await page.evaluate(async () => {
      const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
      const id = location.pathname.split("/").pop() ?? "";
      const response = await fetch(`/api/sessions/${id}?clientId=${clientId}`);
      return (await response.json()) as unknown;
    })) as {
      events: {
        type: string;
        payload: {
          graph?: { nodes: { label: string | null }[]; edges: unknown[] };
        };
      }[];
      state: { latestScene: unknown[] | null; latestClientSeq: number };
    };

  await expect
    .poll(
      async () => {
        const state = await readState();
        return state.events.filter((event) => event.type === "diagram_revision")
          .length;
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);

  await page.waitForTimeout(4000);
  const afterDraw = await readState();
  const revisions = afterDraw.events.filter(
    (event) => event.type === "diagram_revision",
  );
  const graph = revisions.at(-1)?.payload.graph;
  const labels = (graph?.nodes ?? []).map((node) => node.label).filter(Boolean);
  expect(labels).toEqual(expect.arrayContaining(["Outbox", "Workers"]));
  expect(revisions.at(-1)?.payload.graph?.edges.length ?? 0).toBeGreaterThan(0);
  expect(afterDraw.state.latestScene?.length ?? 0).toBeGreaterThan(0);
  expect(fontRequests.length).toBeGreaterThan(0);
  expect(
    fontRequests.every((url) =>
      url.startsWith("http://127.0.0.1:3100/excalidraw-assets/fonts/"),
    ),
  ).toBe(true);

  if (process.env.EXPORT_SCENE_FIXTURES === "1") {
    const path = join(
      process.cwd(),
      "lib/interview/__tests__/fixtures/two-box-arrow.scene.json",
    );
    writeFileSync(
      path,
      `${JSON.stringify(afterDraw.state.latestScene, null, 2)}\n`,
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
      afterDraw.state.latestScene,
    );
  }

  const before = afterDraw.state.latestClientSeq;
  await page.reload();
  await expect(page.getByTestId("whiteboard")).toBeVisible();
  const afterReload = await readState();
  expect(afterReload.state.latestClientSeq).toBe(before);
  expect(afterReload.state.latestScene?.length ?? 0).toBeGreaterThan(0);

  expect(foreign).toEqual([]);
});

test("replay redraws the whiteboard when stepping across diagram revisions", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const foreign: string[] = [];
  await guardEgress(page, foreign);
  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const fixture = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        "lib",
        "interview",
        "__tests__",
        "fixtures",
        "two-box-arrow.scene.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>[];
  const withoutArrow = fixture.filter((element) => element.type !== "arrow");
  const graph = {
    nodes: [{ id: "n1", label: "Outbox" }],
    edges: [],
    unknowns: [],
  };
  const revisions = await page.evaluate(
    async ({ firstScene, secondScene, sharedGraph }) => {
      const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
      const id = location.pathname.split("/").pop() ?? "";
      const append = async (clientSeq: number, scene: unknown) => {
        const response = await fetch(`/api/sessions/${id}/events`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientId,
            eventId: crypto.randomUUID(),
            type: "diagram_revision",
            payload: { clientSeq, scene, graph: sharedGraph },
          }),
        });
        if (!response.ok) {
          throw new Error(`revision failed: ${String(response.status)}`);
        }
        const body = (await response.json()) as {
          event: { sequence: number };
        };
        return body.event.sequence;
      };
      return [await append(1, firstScene), await append(2, secondScene)];
    },
    { firstScene: fixture, secondScene: withoutArrow, sharedGraph: graph },
  );
  const firstRevision = revisions[0];
  expect(firstRevision).toBeDefined();

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  await page.goto(
    `/sessions/${page.url().split("/").pop() ?? ""}/replay?at=${String(firstRevision)}`,
  );
  const board = page.getByTestId("whiteboard");
  await expect(board).toBeVisible();
  await page.waitForSelector(".excalidraw canvas", { state: "visible" });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
  const counter = page.getByText(/Event \d+ of \d+/);
  const counterBefore = await counter.textContent();
  const before = await board.screenshot();
  await page.keyboard.press("End");
  await expect(counter).not.toHaveText(counterBefore ?? "");
  await page.waitForTimeout(800);
  const after = await board.screenshot();
  expect(before.equals(after)).toBe(false);
  expect(foreign).toEqual([]);
});

test("a server-ended session closes the room and opens the debrief", async ({
  page,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);
  await page.goto("/");
  await page.getByRole("radio", { name: "Voice", exact: true }).check();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Enable voice" }).click();
  await expect(page.getByText(/Voice ready \(mock\)/)).toBeVisible();
  await page.evaluate(async () => {
    const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
    const id = location.pathname.split("/").pop() ?? "";
    const snapshot = (await fetch(
      `/api/sessions/${id}?clientId=${clientId}`,
    ).then((response) => response.json())) as {
      state: { version: number };
    };
    const response = await fetch(`/api/sessions/${id}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId,
        eventId: crypto.randomUUID(),
        expectedVersion: snapshot.state.version,
        type: "ended",
        payload: { reason: "candidate" },
      }),
    });
    if (!response.ok) throw new Error(`end failed: ${String(response.status)}`);
  });
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  expect(foreign).toEqual([]);
});

test("the interviewer-unavailable banner appears after failures and clears", async ({
  page,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const input = page.getByLabel("Your answer");
  await expect(input).toBeVisible();
  await input.fill(
    "One queue, capped retries, and a dead letter path. [fail-brain]",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const banner = page.getByText("Interviewer unavailable, retrying.");
  await expect(banner).toBeVisible({ timeout: 30_000 });

  await input.fill("The receiver dedupes on the event id before doing work.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(banner).not.toBeVisible({ timeout: 30_000 });

  expect(foreign).toEqual([]);
});

test("an ended whiteboard session shows a read-only final diagram and a sparse debrief", async ({
  page,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const whiteboard = page.getByTestId("whiteboard");
  await expect(whiteboard).toBeVisible();
  await page.waitForSelector(".excalidraw canvas", { state: "visible" });
  const box = await whiteboard.boundingBox();
  const x = box?.x ?? 0;
  const y = box?.y ?? 0;
  await page.getByTestId("toolbar-rectangle").locator("..").click();
  await page.waitForTimeout(250);
  await page.mouse.move(x + 260, y + 160);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(x + 410, y + 270, { steps: 8 });
  await page.mouse.up();
  // The revision flushes after 1.5 s of idle; end only once it is stored.
  await page.waitForTimeout(2200);

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);

  await expect(
    page.getByRole("heading", { name: "Final diagram" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Not enough evidence for an overall score/),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("toolbar-rectangle")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  // Excalidraw's embedded read-only chrome has unnamed buttons; the section
  // carries the diagram as a text alternative (node/edge list) instead.
  await expectNoSeriousAxe(page, ['[aria-label="Final diagram"]']);

  expect(foreign).toEqual([]);
});

test("a failed assessment shows pending and the retry recovers", async ({
  page,
}) => {
  const foreign: string[] = [];
  await guardEgress(page, foreign);

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const input = page.getByLabel("Your answer");
  await input.fill(
    "I would keep the outbox in the database and drain it with workers. [fail-assessor]",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Transcript")).toContainText("outbox");

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);

  await expect(
    page.getByRole("heading", { name: "Assessment pending" }),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/2\.0 \/ 4 at 100% coverage/)).toBeVisible({
    timeout: 20_000,
  });

  expect(foreign).toEqual([]);
});

test("the P0 journey: drawing, debrief, both exports, a server restart and delete", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const foreign: string[] = [];
  await guardEgress(page, foreign);
  const dataDir = join(tmpdir(), "interview-lab-e2e-data");

  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const url = page.url();
  const sessionId = String(url.split("/").pop());

  const whiteboard = page.getByTestId("whiteboard");
  await expect(whiteboard).toBeVisible();
  await page.waitForSelector(".excalidraw canvas", { state: "visible" });
  const box = await whiteboard.boundingBox();
  const x = box?.x ?? 0;
  const y = box?.y ?? 0;
  await page.getByTestId("toolbar-rectangle").locator("..").click();
  await page.waitForTimeout(250);
  await page.mouse.move(x + 260, y + 160);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(x + 410, y + 270, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(2200);

  const input = page.getByLabel("Your answer");
  for (const answer of [
    "I would keep the outbox in the same database and drain it with workers.",
    "A receiver dedupes on the event id, so retries are safe.",
  ]) {
    await input.fill(answer);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Transcript")).toContainText(answer);
  }

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/2\.0 \/ 4 at 100% coverage/)).toBeVisible({
    timeout: 20_000,
  });

  const sceneWrites: string[] = [];
  const recordSceneWrite = (request: { method(): string; url(): string }) => {
    if (request.method() !== "GET") sceneWrites.push(request.url());
  };
  page.on("request", recordSceneWrite);
  const sceneEvidence = page.getByRole("link", { name: /^“/ }).first();
  await expect(sceneEvidence).toBeVisible({ timeout: 20_000 });
  await sceneEvidence.click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]+\/replay\?at=\d+$/);
  await expect(page.getByTestId("whiteboard")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Transcript at this event")).toContainText(
    "outbox",
  );
  expect(sceneWrites).toEqual([]);
  page.off("request", recordSceneWrite);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  const jsonDownload = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Export JSON" }).click(),
  ]);
  const jsonPath = await jsonDownload[0].path();
  const exported = JSON.parse(readFileSync(jsonPath, "utf8")) as {
    events: { type: string; payload: { text?: string } }[];
  };
  expect(exported.events.map((event) => event.type)).toContain(
    "diagram_revision",
  );
  expect(
    exported.events.some(
      (event) =>
        event.payload.text ===
        "A receiver dedupes on the event id, so retries are safe.",
    ),
  ).toBe(true);

  const mdDownload = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Export Markdown" }).click(),
  ]);
  const markdown = readFileSync(await mdDownload[0].path(), "utf8");
  expect(markdown).toContain("# Debrief:");
  expect(markdown).toContain("## Transcript");
  expect(markdown).toContain("A receiver dedupes on the event id");

  const child = spawn("npm", ["run", "start", "--", "-p", "3101"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PROVIDER_MODE: "mock",
      LAB_DATA_DIR: dataDir,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
  });
  try {
    let listed: { id: string }[] = [];
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        const response = await fetch("http://127.0.0.1:3101/api/sessions");
        if (response.ok) {
          const body = (await response.json()) as {
            sessions: { id: string }[];
          };
          listed = body.sessions;
          break;
        }
      } catch {
        // The second server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(listed.map((session) => session.id)).toContain(sessionId);
  } finally {
    child.kill("SIGTERM");
  }

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete session" }).click();
  await page.waitForURL(/\/sessions$/);
  await expect(page.locator(`a[href="/sessions/${sessionId}"]`)).toHaveCount(0);
  expect(existsSync(join(dataDir, `${sessionId}.jsonl`))).toBe(false);
  await expectNoSeriousAxe(page);

  expect(foreign).toEqual([]);
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

test("the canary key and transcript never leak", async ({ page }) => {
  test.setTimeout(120_000);
  const base = "http://127.0.0.1:3102";
  const CANARY_KEY = "sk-proj-CANARYKEY0123456789abcdefCANARY";
  const CANARY_TRANSCRIPT = "CANARY-TRANSCRIPT-9f43";
  const dir = mkdtempSync(join(tmpdir(), "interview-lab-canary-"));
  const dataDir = join(dir, "data");
  let log = "";
  const server = spawn(
    process.execPath,
    [
      join(process.cwd(), "node_modules", "next", "dist", "bin", "next"),
      "start",
      "-p",
      "3102",
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PROVIDER_MODE: "mock",
        LAB_DATA_DIR: dataDir,
        OPENAI_API_KEY: CANARY_KEY,
        PAID_TESTS_BUDGET_USD: "0",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const capture = (chunk: Buffer) => {
    log += String(chunk);
  };
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);
  const foreign: string[] = [];
  try {
    let up = false;
    for (let attempt = 0; attempt < 80 && !up; attempt += 1) {
      try {
        const response = await fetch(`${base}/api/budget`);
        if (response.ok) up = true;
      } catch {
        // The server is still starting.
      }
      if (!up) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(up).toBe(true);

    await guardEgress(page, foreign);
    const bodyReads: Promise<string>[] = [];
    page.on("response", (response) => {
      if (!response.url().startsWith(base)) return;
      bodyReads.push(
        response
          .body()
          .then((body) => body.toString("latin1"))
          .catch(() => ""),
      );
    });

    await page.goto(`${base}/`);
    await page.getByRole("radio", { name: "Text", exact: true }).check();
    await page.getByRole("button", { name: "Start interview" }).click();
    await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
    const input = page.getByLabel("Your answer");
    await input.fill(`My answer mentions ${CANARY_TRANSCRIPT} end to end.`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Transcript")).toContainText(
      CANARY_TRANSCRIPT,
    );
    await page.evaluate(async () => {
      await fetch("/api/sessions").then((response) => response.json());
    });
    const localStorageDump = JSON.stringify(
      await page.evaluate(() => {
        const values: Record<string, string> = {};
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const key = window.localStorage.key(index);
          if (key !== null) {
            values[key] = window.localStorage.getItem(key) ?? "";
          }
        }
        return values;
      }),
    );
    expect(localStorageDump).not.toContain(CANARY_KEY);
    expect(await page.content()).not.toContain(CANARY_KEY);

    const canaryBytes = Buffer.from(CANARY_KEY);
    for (const file of walk(join(process.cwd(), ".next", "static"))) {
      expect(readFileSync(file).includes(canaryBytes)).toBe(false);
    }
    const dataFiles = walk(dataDir);
    expect(dataFiles.some((file) => file.endsWith(".jsonl"))).toBe(true);
    let ledgerText = "";
    for (const file of dataFiles) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toContain(CANARY_KEY);
      if (file.endsWith(".jsonl")) ledgerText += content;
    }
    expect(ledgerText).toContain(CANARY_TRANSCRIPT);

    const bodies = await Promise.all(bodyReads);
    expect(bodies.join("\n")).not.toContain(CANARY_KEY);
    expect(log).not.toContain(CANARY_KEY);
    expect(log).not.toContain(CANARY_TRANSCRIPT);
    expect(foreign).toEqual([]);
  } finally {
    if (server.exitCode === null) {
      await new Promise<void>((resolve) => {
        server.once("exit", () => {
          resolve();
        });
        server.kill("SIGTERM");
        setTimeout(resolve, 2000);
      });
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push-to-talk commits one turn and stores no audio", async ({ page }) => {
  const foreign: string[] = [];
  const leaks: string[] = [];
  await guardEgress(page, foreign);
  page.on("request", (request) => {
    const haystack = `${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ""}`;
    if (/sk-[A-Za-z0-9_-]{20,}/.test(haystack)) leaks.push(request.url());
  });

  await page.goto("/");
  await page.getByRole("radio", { name: "Voice", exact: true }).check();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  const sessionId = page.url().split("/").pop() ?? "";

  await page.getByRole("button", { name: "Enable voice" }).click();
  await expect(page.getByText(/Voice ready \(mock\)/)).toBeVisible();
  await page.locator("body").press("Escape");
  await expectNoSeriousAxe(page, ROOM_EXCLUDES);

  // Space on a focused control is the control's key, not push-to-talk.
  await page.getByRole("button", { name: "Pause" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("active", { exact: true })).toBeVisible();

  await page.keyboard.down("Space");
  await page.waitForTimeout(300);
  await page.keyboard.up("Space");

  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("mock spoken answer", {
    timeout: 20_000,
  });
  await expect(transcript).toContainText("Interviewer:", { timeout: 20_000 });

  await expect
    .poll(
      async () =>
        page.evaluate(async (id: string) => {
          const clientId =
            sessionStorage.getItem("interview-lab-client-id") ?? "";
          const response = await fetch(
            `/api/sessions/${id}?clientId=${clientId}`,
          );
          const body = (await response.json()) as {
            events: {
              type: string;
              payload: { kind?: string; detail?: { stage?: string } };
            }[];
          };
          return body.events.some(
            (event) =>
              event.type === "provider_event" &&
              event.payload.kind === "latency" &&
              event.payload.detail?.stage === "voiceTurn",
          );
        }, sessionId),
      { timeout: 20_000 },
    )
    .toBe(true);

  const input = page.getByLabel("Your answer");
  await input.fill("x");
  await input.fill("");
  await expect
    .poll(
      async () =>
        page.evaluate(async (id: string) => {
          const clientId =
            sessionStorage.getItem("interview-lab-client-id") ?? "";
          const response = await fetch(
            `/api/sessions/${id}?clientId=${clientId}`,
          );
          const body = (await response.json()) as {
            events: { type: string; payload: { kind?: string } }[];
          };
          return body.events.some(
            (event) =>
              event.type === "provider_event" &&
              event.payload.kind === "interrupted",
          );
        }, sessionId),
      { timeout: 20_000 },
    )
    .toBe(true);

  await page.getByRole("button", { name: "Repeat" }).click();
  const interviewerBefore = await page.evaluate(async (id: string) => {
    const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
    const response = await fetch(`/api/sessions/${id}?clientId=${clientId}`);
    const body = (await response.json()) as { events: { type: string }[] };
    return body.events.filter((event) => event.type === "interviewer_turn")
      .length;
  }, sessionId);
  await page.waitForTimeout(500);
  const interviewerAfter = await page.evaluate(async (id: string) => {
    const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
    const response = await fetch(`/api/sessions/${id}?clientId=${clientId}`);
    const body = (await response.json()) as { events: { type: string }[] };
    return body.events.filter((event) => event.type === "interviewer_turn")
      .length;
  }, sessionId);
  expect(interviewerAfter).toBe(interviewerBefore);

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Voice paused with the session.")).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Voice is back.")).toBeVisible();

  const turns = await page.evaluate(async (id: string) => {
    const clientId = sessionStorage.getItem("interview-lab-client-id") ?? "";
    const response = await fetch(`/api/sessions/${id}?clientId=${clientId}`);
    const body = (await response.json()) as {
      events: { type: string; payload: { source?: string } }[];
    };
    return body.events.filter(
      (event) =>
        event.type === "candidate_turn" && event.payload.source === "voice",
    ).length;
  }, sessionId);
  expect(turns).toBe(1);

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByText(/VAD hangover: 700 ms/)).toBeVisible();
  await expect(page.getByText(/total: p50 \d+ ms/)).toBeVisible({
    timeout: 20_000,
  });

  const files = walk(join(tmpdir(), "interview-lab-e2e-data"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(file.endsWith(".jsonl")).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("data:audio");
    expect(text).not.toMatch(/"audio"\s*:/);
  }

  expect(leaks).toEqual([]);
  expect(foreign).toEqual([]);
});

test("guided hints escalate, work by keyboard, and the debrief counts them", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("radio", { name: /Multi-tenant webhook delivery/ })
    .check();
  await page.getByRole("radio", { name: "Guided (hints)" }).check();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const hint = page.getByRole("button", { name: "Hint", exact: true });
  await expect(hint).toBeVisible();
  const transcript = page.getByLabel("Transcript");

  await hint.focus();
  await page.keyboard.press("Enter");
  await expect(transcript).toContainText("Which requirement matters most");

  await hint.click();
  await expect(transcript).toContainText("What delivery guarantee");

  await hint.click();
  await expect(transcript).toContainText("Which constraints cover security");

  await hint.click();
  await expect(transcript).toContainText("all the hints for this part");
  await expectNoSeriousAxe(page, ROOM_EXCLUDES);

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(page.getByText("Guided session: 4 hints.")).toBeVisible();
});

test("a 10-minute sizing drill ends in a two-dimension debrief", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("radio", { name: /Multi-tenant webhook delivery/ })
    .check();
  await page.getByRole("radio", { name: "Drill", exact: true }).check();
  await page.getByRole("radio", { name: "Sizing", exact: true }).check();
  await expect(page.getByRole("radio", { name: "10 min" })).toBeChecked();
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);

  const transcript = page.getByLabel("Transcript");
  await expect(transcript).toContainText("focus on capacity");

  const input = page.getByLabel("Your answer");
  await input.fill(
    "At 50 million events a day I would size for 1200 per second at peak.",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(transcript).toContainText("1200 per second");

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Drill: sizing and communication" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "sizing", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "communication", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("2 / 4")).toHaveCount(2);
  await expectNoSeriousAxe(page);
});

test("history renders rows after a direct visit", async ({ page }) => {
  // Regression: a prerendered /sessions shell carries the build-time CSP nonce,
  // while middleware issues a fresh one per request. Every chunk is blocked and
  // the ledger stays on "Loading...".
  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);

  const debriefUrl = page.url();
  await page.goto(debriefUrl);
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  await page.goto(`${debriefUrl}/replay`);
  await expect(page.getByRole("heading", { name: "Replay" })).toBeVisible();

  await page.goto("/sessions");
  await expect(
    page.getByRole("link", { name: /Chat presence/ }).first(),
  ).toBeVisible({ timeout: 20_000 });
});

test("history recovers from a failed ledger read", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);

  let failed = false;
  await page.route(/\/api\/sessions$/, async (route) => {
    if (!failed) {
      failed = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto("/sessions");
  await expect(
    page.getByText(/Failed to fetch|Cannot load sessions/).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("link", { name: /Chat presence/ }).first(),
  ).toBeVisible({ timeout: 20_000 });
});

test("replay recovers from a failed session read", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  const debriefUrl = page.url();

  let failed = false;
  await page.route(/\/api\/sessions\/[0-9a-f-]+\?/, async (route) => {
    if (!failed) {
      failed = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(`${debriefUrl}/replay`);
  await expect(
    page.getByRole("heading", { name: "Replay unavailable" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Replay", exact: true }),
  ).toBeVisible({ timeout: 20_000 });
});

test("a direct 404 renders without a CSP script failure", async ({ page }) => {
  const cspErrors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /Content Security Policy|Refused to execute/i.test(message.text())
    ) {
      cspErrors.push(message.text());
    }
  });
  await page.goto("/missing-room");
  await expect(
    page.getByRole("heading", { name: "Page not found." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to setup" })).toBeVisible();
  await expectNoSeriousAxe(page);
  expect(cspErrors).toEqual([]);
});
