import {
  createPcm16Decoder,
  pcm16ToFloat32,
  scheduleChunks,
  totalDurationMs,
} from "../pcm";

function pcm16(values: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length * 2);
  const view = new DataView(buffer);
  values.forEach((value, index) => {
    view.setInt16(index * 2, value, true);
  });
  return buffer;
}

describe("scheduleChunks", () => {
  it("returns nothing for no chunks", () => {
    expect(scheduleChunks([])).toEqual([]);
  });

  it("places a single chunk at zero", () => {
    expect(scheduleChunks([100])).toEqual([{ startMs: 0, endMs: 100 }]);
    expect(scheduleChunks([100.4])).toEqual([{ startMs: 0, endMs: 100 }]);
    expect(scheduleChunks([100.5])).toEqual([{ startMs: 0, endMs: 101 }]);
  });

  it("lays chunks back to back with rounded exact boundaries", () => {
    // Exact cursor: 0, 40, 80.3, 100 -> rounded: 0, 40, 80, 100.
    expect(scheduleChunks([40, 40.3, 19.7])).toEqual([
      { startMs: 0, endMs: 40 },
      { startMs: 40, endMs: 80 },
      { startMs: 80, endMs: 100 },
    ]);
  });

  it("rounds once per boundary from the accumulated float", () => {
    // Exact cursor: 0, 12.4, 24.8, 37.2.
    expect(scheduleChunks([12.4, 12.4, 12.4])).toEqual([
      { startMs: 0, endMs: 12 },
      { startMs: 12, endMs: 25 },
      { startMs: 25, endMs: 37 },
    ]);
  });

  it("never leaves a gap or overlap across many chunks", () => {
    const durations = [33.3, 66.7, 12.4, 87.6, 0.4, 0.4, 0.4, 5.5];
    const chunks = scheduleChunks(durations);

    expect(chunks).toHaveLength(durations.length);
    chunks.forEach((chunk, index) => {
      expect(chunk.endMs).toBeGreaterThanOrEqual(chunk.startMs);
      if (index > 0) expect(chunk.startMs).toBe(chunks[index - 1]!.endMs);
    });

    const exact = durations.reduce((total, duration) => total + duration, 0);
    expect(totalDurationMs(chunks)).toBe(chunks[chunks.length - 1]!.endMs);
    expect(Math.abs(totalDurationMs(chunks) - exact)).toBeLessThanOrEqual(1);
  });

  it("keeps long float sums within a millisecond", () => {
    const durations = new Array<number>(1000).fill(0.3);
    const chunks = scheduleChunks(durations);

    expect(Math.abs(totalDurationMs(chunks) - 300)).toBeLessThanOrEqual(1);
    for (let i = 1; i < chunks.length; i += 1) {
      expect(chunks[i]!.startMs).toBe(chunks[i - 1]!.endMs);
    }
  });
});

describe("totalDurationMs", () => {
  it("is zero for no chunks", () => {
    expect(totalDurationMs([])).toBe(0);
  });

  it("sums chunk durations, gaps included", () => {
    expect(
      totalDurationMs([
        { startMs: 0, endMs: 10 },
        { startMs: 20, endMs: 35 },
      ]),
    ).toBe(25);
  });
});

describe("pcm16ToFloat32", () => {
  it("converts known little-endian bytes, including the extremes", () => {
    const buffer = new ArrayBuffer(4);
    const view = new DataView(buffer);
    view.setUint8(0, 0x00);
    view.setUint8(1, 0x80); // -32768
    view.setUint8(2, 0xff);
    view.setUint8(3, 0x7f); // 32767

    const samples = pcm16ToFloat32(buffer);

    expect(samples).toHaveLength(2);
    expect(samples[0]).toBe(-1);
    expect(samples[1]).toBeCloseTo(32767 / 32768, 7);
    expect(samples[1]).toBeLessThan(1);
  });

  it("scales signed values into [-1, 1]", () => {
    const samples = pcm16ToFloat32(pcm16([0, 16384, -16384, 32767, -32768]));

    expect(samples[0]).toBe(0);
    expect(samples[1]).toBeCloseTo(0.5, 12);
    expect(samples[2]).toBeCloseTo(-0.5, 12);
    expect(samples[3]).toBeCloseTo(32767 / 32768, 7);
    expect(samples[4]).toBe(-1);
    for (const sample of samples) {
      expect(sample).toBeGreaterThanOrEqual(-1);
      expect(sample).toBeLessThanOrEqual(1);
    }
  });

  it("returns an empty array for an empty buffer", () => {
    expect(pcm16ToFloat32(new ArrayBuffer(0))).toHaveLength(0);
  });

  it("ignores a trailing odd byte", () => {
    const buffer = new ArrayBuffer(3);
    const view = new DataView(buffer);
    view.setUint8(0, 0x00);
    view.setUint8(1, 0x40); // 16384
    view.setUint8(2, 0xff); // incomplete sample

    const samples = pcm16ToFloat32(buffer);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toBeCloseTo(0.5, 12);
  });
});

describe("createPcm16Decoder", () => {
  it("carries a half sample across chunk boundaries", () => {
    const bytes = new Uint8Array(pcm16([1000, -2000, 3000]));
    const decoder = createPcm16Decoder();

    const first = decoder.push(bytes.subarray(0, 3));
    expect(Array.from(first)).toEqual([1000 / 32768]);

    const second = decoder.push(bytes.subarray(3));
    expect(Array.from(second)).toEqual([-2000 / 32768, 3000 / 32768]);
  });

  it("decodes the same samples however the stream is split", () => {
    const values = [0, 16384, -16384, 32767, -32768, 1234];
    const bytes = new Uint8Array(pcm16(values));
    const whole = pcm16ToFloat32(bytes.buffer);

    for (const split of [1, 3, 5]) {
      const decoder = createPcm16Decoder();
      const parts = [
        decoder.push(bytes.subarray(0, split)),
        decoder.push(bytes.subarray(split)),
      ];
      const joined = new Float32Array(
        parts.flatMap((part) => Array.from(part)),
      );
      expect(Array.from(joined)).toEqual(Array.from(whole));
    }
  });
});
