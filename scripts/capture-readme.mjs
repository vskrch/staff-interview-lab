#!/usr/bin/env node
/**
 * Regenerate the README screenshots from a real mock session (no API key, no
 * network). Starts `next start` on a spare port against a temporary ledger,
 * then captures setup, interview, debrief, replay, guided, drill and history.
 *
 * Usage: npm run build && npm run docs:screenshots
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const images = join(repoRoot, "docs", "images");
const port = 3210;
const base = `http://127.0.0.1:${String(port)}`;
const dataDir = mkdtempSync(join(tmpdir(), "interview-lab-readme-"));

mkdirSync(images, { recursive: true });

const server = spawn(
  process.execPath,
  [
    join(repoRoot, "node_modules", "next", "dist", "bin", "next"),
    "start",
    "-p",
    String(port),
  ],
  {
    cwd: repoRoot,
    env: {
      ...process.env,
      PROVIDER_MODE: "mock",
      LAB_DATA_DIR: dataDir,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "pipe",
  },
);

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(base);
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`next start did not answer on ${base}`);
}

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 980 },
  deviceScaleFactor: 2,
});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

async function shot(name, fullPage = false) {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: join(images, `${name}.png`),
    fullPage,
  });
  process.stdout.write(`captured docs/images/${name}.png\n`);
}

async function chooseCard() {
  await page
    .getByRole("radio", { name: /Multi-tenant webhook delivery/ })
    .check();
}

async function start(mode) {
  await page.goto(base);
  await chooseCard();
  if (mode !== "interview") {
    await page
      .getByRole("radio", {
        name: mode === "guided" ? "Guided (hints)" : "Drill",
      })
      .check();
  }
  if (mode === "drill") {
    await page.getByRole("radio", { name: "Sizing", exact: true }).check();
  }
  await page.getByRole("button", { name: "Start interview" }).click();
  await page.waitForURL(/\/interview\/[0-9a-f-]{36}$/);
  await page
    .getByLabel("Transcript")
    .getByText(mode === "drill" ? "focus on capacity" : "Take a moment")
    .waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
}

async function answer(text) {
  const input = page.getByLabel("Your answer");
  await input.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByLabel("Transcript").getByText(text).waitFor();
  await page.waitForTimeout(1600);
}

async function end() {
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("heading", { name: "Debrief" }).waitFor();
  await page.waitForTimeout(1200);
}

async function drawWhiteboard() {
  const whiteboard = page.getByTestId("whiteboard");
  await whiteboard.waitFor();
  await page.waitForSelector(".excalidraw canvas", { state: "visible" });
  await page.waitForTimeout(700);
  const box = await whiteboard.boundingBox();
  if (!box) throw new Error("whiteboard has no bounding box");
  const x = box.x;
  const y = box.y;
  const first = { x: x + 250, y: y + 150, w: 160, h: 110 };
  const second = { x: x + 520, y: y + 150, w: 160, h: 110 };

  async function pick(tool) {
    const radio = page.getByTestId(`toolbar-${tool}`);
    if (!(await radio.isChecked())) await radio.locator("..").click();
    await page.waitForTimeout(200);
  }

  async function rect(area) {
    await pick("rectangle");
    await page.mouse.move(area.x, area.y);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.move(area.x + area.w, area.y + area.h, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  }

  async function label(area, text) {
    await page.mouse.dblclick(area.x + area.w / 2, area.y + area.h / 2);
    await page.waitForTimeout(250);
    await page.keyboard.type(text);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }

  await rect(first);
  await rect(second);
  await pick("selection");
  await label(first, "Outbox");
  await label(second, "Workers");
  await pick("arrow");
  const arrowY = first.y + first.h - 22;
  await page.mouse.move(first.x + first.w - 25, arrowY);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(second.x + 25, arrowY, { steps: 20 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await pick("selection");
  await page.mouse.click(x + 900, y + 420);
  await page.waitForTimeout(3000);
}

try {
  await waitForServer();

  await page.goto(base);
  await page.getByRole("heading", { name: "Staff Interview Lab" }).waitFor();
  await chooseCard();
  await page
    .getByRole("button", { name: "Start interview" })
    .scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await shot("setup", true);

  await start("interview");
  await drawWhiteboard();
  await answer(
    "I would write each event to an outbox in the same transaction, then let delivery workers read it.",
  );
  await answer(
    "A worker crash after the receiver returns 200 causes a duplicate, so receivers dedupe on the event id.",
  );
  await page.getByRole("button", { name: "Enable voice" }).click();
  await page.getByText(/Voice ready \(mock\)/).waitFor();
  await page.waitForTimeout(800);
  await shot("interview");
  await end();
  await shot("debrief", true);
  await page.getByRole("link", { name: /^“/ }).first().click();
  await page.getByRole("heading", { name: "Replay" }).waitFor();
  await page.waitForTimeout(800);
  await shot("replay");
  await page.goBack();
  await page.getByRole("heading", { name: "Debrief" }).waitFor();

  await start("guided");
  const hint = page.getByRole("button", { name: "Hint", exact: true });
  await hint.click();
  await page.waitForTimeout(500);
  await hint.click();
  await page.waitForTimeout(700);
  await shot("guided");

  await start("drill");
  await answer(
    "At 50 million events a day I would size for 1200 per second at peak and keep the queue bounded.",
  );
  await end();
  await page
    .getByRole("heading", { name: "Drill: sizing and communication" })
    .waitFor();
  await shot("drill", true);

  await page.goto(`${base}/sessions`);
  await page.getByRole("heading", { name: "Sessions" }).waitFor();
  await page
    .getByText("Multi-tenant webhook delivery")
    .first()
    .waitFor({ timeout: 20_000 });
  await page.waitForTimeout(700);
  await shot("history");

  if (pageErrors.length > 0) {
    throw new Error(`page errors: ${pageErrors.join(" | ")}`);
  }
  process.stdout.write(`readme screenshots written to ${images}\n`);
} finally {
  await browser.close();
  server.kill("SIGTERM");
  rmSync(dataDir, { recursive: true, force: true });
}
