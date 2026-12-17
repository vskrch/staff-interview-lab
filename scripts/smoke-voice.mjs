/**
 * Paid voice smoke (T13b, gate H2). Refuses to run before any network call when
 * PAID_TESTS_BUDGET_USD is 0. Otherwise it generates a two-minute speech file
 * with TTS, feeds it to Chromium as the microphone, runs one live voice session,
 * and reports latency, spend and billed transcription minutes.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Load .env.local like Next does, without overriding exported shell values. */
function loadDotEnvLocal() {
  const file = join(repoRoot, ".env.local");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const key = match[1];
    if (!key || process.env[key] !== undefined) continue;
    let value = match[2] ?? "";
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadDotEnvLocal();

const budget = Number(process.env.PAID_TESTS_BUDGET_USD ?? "0");
if (!(budget > 0)) {
  console.error(
    "smoke:voice refuses to run: set PAID_TESTS_BUDGET_USD above 0 to fund this paid smoke.",
  );
  process.exit(1);
}
if (!process.env.OPENAI_API_KEY) {
  console.error("smoke:voice needs OPENAI_API_KEY in the environment.");
  process.exit(1);
}

const API = "https://api.openai.com/v1";
const PORT = 3200;
const dataDir = mkdtempSync(join(tmpdir(), "voice-smoke-"));
const wavPath = join(dataDir, "speech.wav");
const PHRASES = [
  "I would put an outbox table next to the event table and write both in one transaction.",
  "Delivery workers read the outbox in batches, call each endpoint, and retry failures.",
  "A slow tenant gets its own queue and its own worker pool so it cannot block others.",
  "Receivers dedupe on the event id, so at least once delivery is safe.",
  "The signing secret rotates with overlap, and old secrets stay valid for one day.",
  "Peak traffic is ten times the average, so the queues absorb the burst.",
  "I would measure the age of the oldest event as the main alert.",
  "Replay reads the event store and re-enqueues the last seven days on request.",
  "Failures go to a dead letter queue after twenty four hours of retries.",
  "The endpoint call has a short timeout so workers do not pile up.",
];

function wavFromPcm(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function tts(text) {
  const response = await fetch(`${API}/audio/speech`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.TTS_MODEL ?? "gpt-4o-mini-tts",
      voice: "cedar",
      input: text,
      response_format: "wav",
    }),
  });
  if (!response.ok) {
    throw new Error(`TTS failed: ${response.status} ${await response.text()}`);
  }
  return Buffer.from(await response.arrayBuffer()).subarray(44);
}

function sessionAudio(pcmParts) {
  const silence = Buffer.alloc(24_000 * 2 * 1.2);
  const parts = [];
  for (const part of pcmParts) parts.push(part, silence);
  return wavFromPcm(Buffer.concat(parts), 24_000);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/budget`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The server did not start.");
}

function events() {
  const files = readdirSync(dataDir).filter((file) => file.endsWith(".jsonl"));
  return files.flatMap((file) =>
    readFileSync(join(dataDir, file), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
}

function spend(events) {
  let total = 0;
  for (const event of events) {
    if (event.payload?.usage?.costUsd) total += event.payload.usage.costUsd;
  }
  return total;
}

async function main() {
  // Validate the local prerequisites before any paid call: a production build
  // must exist and the smoke port must be free for its own server.
  if (!existsSync(join(repoRoot, ".next", "BUILD_ID"))) {
    console.error(
      "smoke:voice needs a production build; run `npm run build` first.",
    );
    process.exit(1);
  }
  const portBusy = await fetch(`http://127.0.0.1:${String(PORT)}/api/budget`)
    .then(() => true)
    .catch(() => false);
  if (portBusy) {
    console.error(
      `smoke:voice needs port ${String(PORT)} free; stop the app already listening there.`,
    );
    process.exit(1);
  }
  const pcmParts = [];
  for (const phrase of PHRASES) pcmParts.push(await tts(phrase));
  writeFileSync(wavPath, sessionAudio(pcmParts));
  const generatedAudioSeconds =
    pcmParts.reduce((total, part) => total + part.length, 0) / 2 / 24_000;

  const server = spawn("npm", ["run", "start", "--", "-p", String(PORT)], {
    env: {
      ...process.env,
      PROVIDER_MODE: "live",
      LAB_DATA_DIR: dataDir,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "inherit",
  });
  let browser;
  try {
    const startedAt = Date.now();
    await waitForServer();
    browser = await chromium.launch({
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--use-file-for-fake-audio-capture=" + wavPath,
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByRole("radio", { name: "Voice", exact: true }).check();
    await page.getByRole("button", { name: "Start interview" }).click();
    await page.waitForURL(/\/interview\//);
    await page.getByRole("button", { name: "Enable voice" }).click();
    while (Date.now() - startedAt < 120_000) {
      await page.waitForTimeout(2_000);
      if (spend(events()) >= budget) break;
    }
    await page.getByRole("button", { name: "End", exact: true }).click();
    await page.getByRole("button", { name: "End session" }).click();
    await page.waitForURL(/\/sessions\//);
    const all = events();
    const costs = spend(all);
    const latency = all
      .filter(
        (event) =>
          event.type === "provider_event" &&
          event.payload?.kind === "latency" &&
          event.payload?.detail?.stage === "voiceTurn",
      )
      .map((event) => event.payload.detail);
    const totals = latency
      .map((detail) => detail.totalMs)
      .sort((a, b) => a - b);
    const pick = (fraction) =>
      totals.length === 0
        ? 0
        : totals[
            Math.min(totals.length - 1, Math.ceil(fraction * totals.length) - 1)
          ];
    const minutes = Math.round((Date.now() - startedAt) / 60_000);
    console.log(
      JSON.stringify(
        {
          turns: latency.length,
          p50Ms: pick(0.5),
          p95Ms: pick(0.95),
          spendUsd: Number(costs.toFixed(4)),
          sessionMinutes: minutes,
          generatedAudioSeconds: Number(generatedAudioSeconds.toFixed(1)),
          generatedAudioMinutes: Number(
            (generatedAudioSeconds / 60).toFixed(2),
          ),
          billedTranscriptionMinutes: minutes,
          note: "Billed minutes assume one continuous live transcription connection; compare with generated audio to see silence billing (TD-8).",
          budgetUsd: budget,
        },
        null,
        2,
      ),
    );
    if (costs > budget) {
      console.error("smoke:voice overspent its budget.");
      process.exitCode = 1;
    }
    if (latency.length === 0) {
      console.error("smoke:voice produced no voice turns.");
      process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
