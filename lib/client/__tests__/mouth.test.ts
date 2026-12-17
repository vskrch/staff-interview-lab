/** @jest-environment node */
import { MouthController, type MouthSink } from "../mouth";

function pcmBytes(samples: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples * 2);
  return bytes;
}

function streamOf(
  chunks: Uint8Array<ArrayBuffer>[],
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

class FakeSink implements MouthSink {
  now = 0;
  scheduled: { atMs: number; samples: number }[] = [];
  stops = 0;
  currentTimeMs(): number {
    return this.now;
  }
  schedule(samples: Float32Array<ArrayBuffer>, atMs: number): number {
    this.scheduled.push({ atMs, samples: samples.length });
    return (samples.length / 24_000) * 1000;
  }
  stop(): void {
    this.stops += 1;
  }
}

const sessionId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const clientId = "33333333-3333-4333-8333-333333333333";

function mouthWith(
  fetchImpl: typeof fetch,
  sink = new FakeSink(),
  hooks: ConstructorParameters<typeof MouthController>[0]["hooks"] = {},
) {
  const controller = new MouthController({
    sessionId,
    clientId,
    createSink: () => sink,
    fetchImpl,
    hooks,
  });
  return { controller, sink };
}

describe("MouthController", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("schedules chunks back to back and announces start and end", async () => {
    jest.useFakeTimers();
    const events: string[] = [];
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(streamOf([pcmBytes(2_400), pcmBytes(2_400)])),
      )) as typeof fetch;
    const { controller, sink } = mouthWith(fetchImpl, new FakeSink(), {
      onEvent: (kind) => events.push(kind),
    });
    const ok = await controller.speak(turnId);
    expect(ok).toBe(true);
    expect(sink.scheduled).toEqual([
      { atMs: 0, samples: 2_400 },
      { atMs: 100, samples: 2_400 },
    ]);
    expect(controller.playing).toBe(true);
    expect(events).toEqual(["audioStarted"]);
    jest.advanceTimersByTime(200);
    expect(controller.playing).toBe(false);
    expect(events).toEqual(["audioStarted", "audioEnded"]);
  });

  it("stops playback and reports the milliseconds heard", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(streamOf([pcmBytes(24_000)])),
      )) as typeof fetch;
    const { controller, sink } = mouthWith(fetchImpl);
    await controller.speak(turnId);
    sink.stops = 0;
    sink.now = 420;
    expect(controller.stop()).toBe(420);
    expect(controller.playing).toBe(false);
    expect(sink.stops).toBe(1);
  });

  it("posts the stored event id and can replay it for Repeat", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Promise.resolve(
        new Response(streamOf([pcmBytes(240)]), { status: 200 }),
      );
    }) as typeof fetch;
    const { controller } = mouthWith(fetchImpl);
    await controller.speak(turnId);
    await controller.speak(turnId);
    expect(bodies).toEqual([
      { eventId: turnId, clientId },
      { eventId: turnId, clientId },
    ]);
    expect(controller.lastEventId).toBe(turnId);
  });

  it("disables the mouth after three consecutive failures", async () => {
    let calls = 0;
    const disabled: string[] = [];
    const fetchImpl = (() => {
      calls += 1;
      return Promise.resolve(new Response("nope", { status: 500 }));
    }) as typeof fetch;
    const { controller } = mouthWith(fetchImpl, new FakeSink(), {
      onDisabled: () => disabled.push("off"),
    });
    expect(await controller.speak(turnId)).toBe(false);
    expect(await controller.speak(turnId)).toBe(false);
    expect(controller.disabled).toBe(false);
    expect(await controller.speak(turnId)).toBe(false);
    expect(controller.disabled).toBe(true);
    expect(disabled).toEqual(["off"]);
    expect(await controller.speak(turnId)).toBe(false);
    expect(calls).toBe(3);
  });

  it("stops scheduling when playback is interrupted mid-stream", async () => {
    let push: (chunk: Uint8Array<ArrayBuffer>) => void = () => undefined;
    let finish = () => undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(pcmBytes(2_400));
        push = (chunk) => {
          controller.enqueue(chunk);
        };
        finish = () => {
          controller.close();
        };
      },
    });
    const fetchImpl = (() =>
      Promise.resolve(new Response(stream))) as typeof fetch;
    const { controller, sink } = mouthWith(fetchImpl);
    let firstScheduled: (() => void) | null = null;
    const scheduled = new Promise<void>((resolve) => {
      firstScheduled = resolve;
    });
    const schedule = sink.schedule.bind(sink);
    sink.schedule = (samples, atMs) => {
      const duration = schedule(samples, atMs);
      firstScheduled?.();
      return duration;
    };

    const speaking = controller.speak(turnId);
    await scheduled;
    controller.stop();
    push(pcmBytes(2_400));
    finish();

    expect(await speaking).toBe(false);
    expect(sink.scheduled).toHaveLength(1);
  });

  it("keeps going after a failure that is followed by success", async () => {
    let calls = 0;
    const fetchImpl = (() => {
      calls += 1;
      if (calls === 1)
        return Promise.resolve(new Response("x", { status: 500 }));
      return Promise.resolve(new Response(streamOf([pcmBytes(240)])));
    }) as typeof fetch;
    const { controller } = mouthWith(fetchImpl);
    expect(await controller.speak(turnId)).toBe(false);
    expect(await controller.speak(turnId)).toBe(true);
    expect(controller.disabled).toBe(false);
  });

  it("counts failures across the session, not only consecutive ones", async () => {
    let calls = 0;
    const fetchImpl = (() => {
      calls += 1;
      return calls % 2 === 1
        ? Promise.resolve(new Response("x", { status: 500 }))
        : Promise.resolve(new Response(streamOf([pcmBytes(240)])));
    }) as typeof fetch;
    const { controller } = mouthWith(fetchImpl);
    expect(await controller.speak(turnId)).toBe(false);
    expect(await controller.speak(turnId)).toBe(true);
    expect(await controller.speak(turnId)).toBe(false);
    expect(await controller.speak(turnId)).toBe(true);
    expect(await controller.speak(turnId)).toBe(false);
    expect(controller.disabled).toBe(true);
  });

  it("schedules every sample when a chunk ends mid-sample", async () => {
    const bytes = new Uint8Array(6);
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(
          streamOf([
            bytes.subarray(0, 1),
            bytes.subarray(1, 2),
            bytes.subarray(2),
          ]),
        ),
      )) as typeof fetch;
    const { controller, sink } = mouthWith(fetchImpl);
    await controller.speak(turnId);
    // A one-byte chunk decodes to nothing and must not schedule an empty buffer.
    expect(sink.scheduled.every((item) => item.samples > 0)).toBe(true);
    const total = sink.scheduled.reduce((sum, item) => sum + item.samples, 0);
    expect(total).toBe(3);
  });
});
