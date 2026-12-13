import {
  EnergyVad,
  type EnergyVadOptions,
  type VadConfig,
  type VadEvent,
} from "../vad";

const SAMPLE_RATE = 16_000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000;

const CONFIG: VadConfig = {
  minSpeechMs: 250,
  hangoverMs: 700,
  calibrationMs: 1000,
  thresholdMultiplier: 3,
  minThreshold: 0.01,
  maxThreshold: 0.2,
};

/** Identical synthetic frames let tests count boundaries exactly. */
function silence(frames = 1, frameSamples = FRAME_SAMPLES): Float32Array {
  return new Float32Array(frameSamples * frames);
}

/** 200 Hz fits a whole number of cycles per 20 ms frame at 16 kHz. */
function tone(
  frames = 1,
  amplitude = 0.5,
  frameSamples = FRAME_SAMPLES,
): Float32Array {
  const samples = new Float32Array(frameSamples * frames);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = amplitude * Math.sin((2 * Math.PI * 200 * i) / SAMPLE_RATE);
  }
  return samples;
}

function feed(
  vad: EnergyVad,
  buffers: Float32Array[],
  startMs = 0,
): VadEvent[] {
  const events: VadEvent[] = [];
  let cursorMs = startMs;
  for (const buffer of buffers) {
    events.push(...vad.process(buffer, SAMPLE_RATE, cursorMs));
    cursorMs += (buffer.length / SAMPLE_RATE) * 1000;
  }
  return events;
}

/** Calibrate on a quiet second, then return the ready VAD. */
function calibratedVad(
  config: VadConfig = CONFIG,
  options?: EnergyVadOptions,
): EnergyVad {
  const vad = new EnergyVad(config, options);
  expect(feed(vad, [silence(50)])).toEqual([]);
  expect(vad.calibrated).toBe(true);
  return vad;
}

describe("EnergyVad calibration", () => {
  it("stays silent and uncalibrated until calibrationMs of frames", () => {
    const vad = new EnergyVad(CONFIG);
    expect(vad.calibrated).toBe(false);
    expect(vad.threshold).toBe(CONFIG.minThreshold);

    expect(feed(vad, [silence(49)])).toEqual([]);
    expect(vad.calibrated).toBe(false);

    expect(feed(vad, [silence(1)], 980)).toEqual([]);
    expect(vad.calibrated).toBe(true);
  });

  it("uses the pooled noise floor times the multiplier, floored at minThreshold", () => {
    const vad = new EnergyVad(CONFIG);
    // The silent second pools to RMS 0, so the floor is minThreshold (0.01).
    feed(vad, [silence(50)]);
    expect(vad.threshold).toBeCloseTo(0.03, 12);
  });

  it("multiplies a measured floor and pools across calibration frames", () => {
    const vad = new EnergyVad(CONFIG);
    // A constant 0.05 reads RMS 0.05: 0.05 * 3 = 0.15, inside the clamp.
    feed(vad, [new Float32Array(FRAME_SAMPLES * 50).fill(0.05)]);
    expect(vad.calibrated).toBe(true);
    // Float32 0.05 is exact only to ~1e-8, and the RMS squares it.
    expect(vad.threshold).toBeCloseTo(0.15, 6);
  });

  it("clamps a loud floor to maxThreshold", () => {
    const vad = new EnergyVad(CONFIG);
    // Tone RMS is 0.354; 0.354 * 3 exceeds maxThreshold (0.2).
    expect(feed(vad, [tone(50)])).toEqual([]);
    expect(vad.calibrated).toBe(true);
    expect(vad.threshold).toBeCloseTo(CONFIG.maxThreshold, 12);
  });

  it("calibrates progressively with fractional frameMs", () => {
    const frameSamples = (SAMPLE_RATE * 30) / 1000;
    const vad = new EnergyVad(CONFIG, { frameMs: 30 });

    expect(feed(vad, [silence(33, frameSamples)])).toEqual([]);
    expect(vad.calibrated).toBe(false); // 990 ms

    expect(feed(vad, [silence(1, frameSamples)])).toEqual([]);
    expect(vad.calibrated).toBe(true); // 1020 ms
  });

  it("emits nothing during calibration, even above the eventual threshold", () => {
    const vad = new EnergyVad(CONFIG);
    for (let i = 0; i < 50; i += 1) {
      expect(vad.process(tone(), SAMPLE_RATE, i * FRAME_MS)).toEqual([]);
    }
  });

  it("ignores an empty buffer", () => {
    const vad = calibratedVad();
    expect(vad.process(new Float32Array(0), SAMPLE_RATE, 0)).toEqual([]);
  });
});

describe("EnergyVad speech detection", () => {
  it("emits nothing for steady silence after calibration", () => {
    const vad = calibratedVad();
    expect(feed(vad, [silence(200)])).toEqual([]);
  });

  it("treats sound below the calibrated threshold as silence", () => {
    const vad = calibratedVad();
    expect(feed(vad, [tone(200, 0.02)])).toEqual([]);
  });

  it("starts speech at the frame that reaches minSpeechMs", () => {
    const vad = calibratedVad();

    for (let i = 0; i < 12; i += 1) {
      expect(vad.process(tone(), SAMPLE_RATE, i * FRAME_MS)).toEqual([]);
    }
    // 13 frames = 260 ms, the first multiple of 20 that covers 250 ms.
    expect(vad.process(tone(), SAMPLE_RATE, 240)).toEqual([
      { type: "speechStarted" },
    ]);
  });

  it("breaks an onset run on a below-threshold frame", () => {
    const vad = calibratedVad();

    for (let i = 0; i < 12; i += 1) {
      expect(vad.process(tone(), SAMPLE_RATE, i * FRAME_MS)).toEqual([]);
    }
    expect(vad.process(silence(), SAMPLE_RATE, 240)).toEqual([]);
    for (let i = 0; i < 12; i += 1) {
      expect(vad.process(tone(), SAMPLE_RATE, 260 + i * FRAME_MS)).toEqual([]);
    }
    expect(vad.process(tone(), SAMPLE_RATE, 500)).toEqual([
      { type: "speechStarted" },
    ]);
  });

  it("ignores clicks shorter than minSpeechMs", () => {
    const vad = calibratedVad();

    // 5 frames = 100 ms of tone, then quiet.
    expect(feed(vad, [tone(5), silence(100)])).toEqual([]);
    // Two clicks separated by a pause still never qualify.
    expect(feed(vad, [tone(5), silence(10), tone(5), silence(100)])).toEqual(
      [],
    );
  });

  it("stops only after hangoverMs of below-threshold frames", () => {
    const vad = calibratedVad();

    expect(feed(vad, [tone(13)])).toEqual([{ type: "speechStarted" }]);
    for (let i = 0; i < 34; i += 1) {
      expect(vad.process(silence(), SAMPLE_RATE, 260 + i * FRAME_MS)).toEqual(
        [],
      );
    }
    // 35 frames = 700 ms.
    expect(vad.process(silence(), SAMPLE_RATE, 260 + 34 * FRAME_MS)).toEqual([
      { type: "speechStopped" },
    ]);
  });

  it("keeps speech alive through a dip shorter than hangoverMs", () => {
    const vad = calibratedVad();

    expect(feed(vad, [tone(20)])).toEqual([{ type: "speechStarted" }]);
    expect(feed(vad, [silence(34)])).toEqual([]);
    expect(feed(vad, [tone(5)])).toEqual([]);
    expect(feed(vad, [silence(34)])).toEqual([]);
    expect(feed(vad, [silence(1)])).toEqual([{ type: "speechStopped" }]);
  });

  it("handles repeated speech runs without duplicate starts", () => {
    const vad = calibratedVad();

    const events = feed(vad, [tone(20), silence(40), tone(20), silence(40)]);

    expect(events).toEqual([
      { type: "speechStarted" },
      { type: "speechStopped" },
      { type: "speechStarted" },
      { type: "speechStopped" },
    ]);
  });

  it("reassembles frames across irregular buffer sizes", () => {
    const parts = [silence(50), tone(20), silence(40)];
    const stream = new Float32Array(
      parts.reduce((total, part) => total + part.length, 0),
    );
    let writeAt = 0;
    for (const part of parts) {
      stream.set(part, writeAt);
      writeAt += part.length;
    }

    const vad = new EnergyVad(CONFIG);
    const events: VadEvent[] = [];
    const sizes = [97, 640, 13, 400];
    let readAt = 0;
    let sizeIndex = 0;
    while (readAt < stream.length) {
      const size = Math.min(
        sizes[sizeIndex % sizes.length]!,
        stream.length - readAt,
      );
      const timestampMs = (readAt / SAMPLE_RATE) * 1000;
      events.push(
        ...vad.process(
          stream.subarray(readAt, readAt + size),
          SAMPLE_RATE,
          timestampMs,
        ),
      );
      readAt += size;
      sizeIndex += 1;
    }

    expect(events).toEqual([
      { type: "speechStarted" },
      { type: "speechStopped" },
    ]);
  });

  it("honors a custom frameMs for onset", () => {
    const frameSamples = (SAMPLE_RATE * 10) / 1000;
    const vad = calibratedVad(CONFIG, { frameMs: 10 });

    // 250 ms at 10 ms frames needs 25 frames.
    for (let i = 0; i < 24; i += 1) {
      expect(
        vad.process(tone(1, 0.5, frameSamples), SAMPLE_RATE, i * 10),
      ).toEqual([]);
    }
    expect(vad.process(tone(1, 0.5, frameSamples), SAMPLE_RATE, 240)).toEqual([
      { type: "speechStarted" },
    ]);
  });
});

describe("EnergyVad reset", () => {
  it("clears speech state but keeps the calibrated floor", () => {
    const vad = calibratedVad();
    expect(feed(vad, [tone(13)])).toEqual([{ type: "speechStarted" }]);

    vad.reset();
    expect(vad.calibrated).toBe(true);
    expect(vad.threshold).toBeCloseTo(0.03, 12);

    // No pending speech to stop, and silence starts a fresh state.
    expect(feed(vad, [silence(40)])).toEqual([]);
    expect(feed(vad, [tone(13)])).toEqual([{ type: "speechStarted" }]);
  });

  it("restarts calibration when reset before it completes", () => {
    const vad = new EnergyVad(CONFIG);
    feed(vad, [silence(25)]);
    vad.reset();

    expect(vad.calibrated).toBe(false);
    expect(feed(vad, [silence(49)])).toEqual([]);
    expect(vad.calibrated).toBe(false);

    feed(vad, [silence(1)]);
    expect(vad.calibrated).toBe(true);
  });
});
