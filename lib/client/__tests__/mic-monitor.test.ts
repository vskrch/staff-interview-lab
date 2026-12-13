import { levelFromRms, MicMonitor, type MicAudioContext } from "../mic-monitor";

interface FakeAnalyser {
  fftSize: number;
  smoothingTimeConstant: number;
  connect: (node: unknown) => void;
  getFloatTimeDomainData: (array: Float32Array) => void;
}

function fakeContext(
  levels: number[],
  sampleRate = 1000,
): {
  context: MicAudioContext;
  analyser: FakeAnalyser;
  closed: () => boolean;
  gain: () => number | null;
} {
  let index = 0;
  let closed = false;
  let gainNode: { gain: { value: number } } | null = null;
  const analyser: FakeAnalyser = {
    fftSize: 20,
    smoothingTimeConstant: 0,
    connect: () => undefined,
    getFloatTimeDomainData: (array) => {
      const amplitude = levels[Math.min(index, levels.length - 1)] ?? 0;
      index += 1;
      for (let i = 0; i < array.length; i += 1) array[i] = amplitude;
    },
  };
  const context: MicAudioContext = {
    sampleRate,
    destination: {} as AudioNode,
    createMediaStreamSource: () => ({ connect: () => undefined }),
    createAnalyser: () => analyser,
    createGain: () => {
      gainNode = { gain: { value: 1 } };
      return {
        gain: gainNode.gain,
        connect: () => undefined,
      };
    },
    close: () => {
      closed = true;
    },
  };
  return {
    context,
    analyser,
    closed: () => closed,
    gain: () => gainNode?.gain.value ?? null,
  };
}

const config = {
  minSpeechMs: 40,
  hangoverMs: 40,
  calibrationMs: 40,
  thresholdMultiplier: 2,
  minThreshold: 0.01,
  maxThreshold: 0.5,
};

function monitorFor(context: MicAudioContext) {
  const events: string[] = [];
  const levels: number[] = [];
  const monitor = new MicMonitor({
    stream: {} as MediaStream,
    config,
    intervalMs: 20,
    fftSize: 20,
    contextFactory: () => context,
    onLevel: (level) => levels.push(level),
    onSpeechStarted: () => events.push("started"),
    onSpeechStopped: () => events.push("stopped"),
  });
  return { monitor, events, levels };
}

describe("levelFromRms", () => {
  it("maps silence and speech into 0..1", () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(0.1)).toBeCloseTo(0.5);
    expect(levelFromRms(1)).toBe(1);
    expect(levelFromRms(-2)).toBe(0);
  });
});

describe("MicMonitor", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("calibrates, reports speech boundaries and a level", () => {
    const { context } = fakeContext([0, 0, 0.1, 0.1, 0, 0]);
    const { monitor, events, levels } = monitorFor(context);
    monitor.start();
    expect(monitor.running).toBe(true);
    jest.advanceTimersByTime(120);
    expect(events).toEqual(["started", "stopped"]);
    expect(levels.some((level) => level > 0)).toBe(true);
    monitor.stop();
    expect(monitor.running).toBe(false);
  });

  it("closes its context on stop", () => {
    const { context, closed } = fakeContext([0]);
    const { monitor } = monitorFor(context);
    monitor.start();
    monitor.stop();
    expect(closed()).toBe(true);
  });

  it("derives a power-of-two block and mutes the monitor tap", () => {
    const { context, analyser, gain } = fakeContext([0], 48_000);
    const monitor = new MicMonitor({
      stream: {} as MediaStream,
      config,
      intervalMs: 20,
      contextFactory: () => context,
    });
    monitor.start();
    expect(analyser.fftSize).toBe(1024);
    expect(gain()).toBe(0);
    monitor.stop();
  });

  it("reports a read failure once and stops", () => {
    const { context, analyser } = fakeContext([0]);
    analyser.getFloatTimeDomainData = () => {
      throw new Error("device lost");
    };
    const errors: string[] = [];
    const monitor = new MicMonitor({
      stream: {} as MediaStream,
      config,
      intervalMs: 20,
      fftSize: 20,
      contextFactory: () => context,
      onError: (error) => errors.push(error.message),
    });
    monitor.start();
    jest.advanceTimersByTime(20);
    expect(errors).toEqual(["device lost"]);
    expect(monitor.running).toBe(false);
  });
});
