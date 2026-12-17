import {
  EarsConnection,
  EarsController,
  createMockEars,
  requestMicrophone,
} from "../ears";

function fakeConnection(): EarsConnection & {
  commits: number;
  closed: number;
} {
  const handle = {
    commits: 0,
    closed: 0,
    commit: () => {
      handle.commits += 1;
    },
    close: () => {
      handle.closed += 1;
    },
  };
  return handle;
}

const noSleep = () => Promise.resolve();

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("EarsController", () => {
  it("connects once and commits on speech stop", async () => {
    const connection = fakeConnection();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(connection);
      },
      sleep: noSleep,
    });
    await ears.start();
    await ears.start();
    expect(connects).toBe(1);
    expect(ears.connected).toBe(true);
    ears.speechStopped();
    expect(connection.commits).toBe(1);
  });

  it("retries 3 times between failures before falling back", async () => {
    const kinds: string[] = [];
    let connects = 0;
    let fallback = "";
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.reject(new Error("offline"));
      },
      sleep: noSleep,
      onProviderEvent: (kind) => kinds.push(kind),
      onFallback: (reason) => {
        fallback = reason;
      },
    });
    await ears.start();
    expect(connects).toBe(4);
    expect(kinds.filter((k) => k === "reconnect")).toHaveLength(3);
    expect(kinds.filter((k) => k === "error")).toHaveLength(4);
    expect(kinds.at(-1)).toBe("fallback_to_text");
    expect(fallback).toMatch(/reconnect/);
    expect(ears.connected).toBe(false);
  });

  it("reconnects after a disconnect with a fresh connection", async () => {
    const first = fakeConnection();
    const second = fakeConnection();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(connects === 1 ? first : second);
      },
      sleep: noSleep,
    });
    await ears.start();
    await ears.handleDisconnect();
    expect(first.closed).toBe(1);
    expect(connects).toBe(2);
    ears.speechStopped();
    expect(second.commits).toBe(1);
  });

  it("coalesces concurrent starts into one connection", async () => {
    const gate = deferred<EarsConnection>();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return gate.promise;
      },
      sleep: noSleep,
    });
    const first = ears.start();
    const second = ears.start();
    expect(connects).toBe(1);
    gate.resolve(fakeConnection());
    await Promise.all([first, second]);
    expect(ears.connected).toBe(true);
  });

  it("closes a connection that resolves after pause", async () => {
    const gate = deferred<EarsConnection>();
    const connection = fakeConnection();
    const ears = new EarsController({
      connect: () => gate.promise,
      sleep: noSleep,
    });
    const run = ears.start();
    ears.pause();
    gate.resolve(connection);
    await run;
    expect(connection.closed).toBe(1);
    expect(ears.connected).toBe(false);
  });

  it("does not attach a connection that resolves after pause", async () => {
    const gate = deferred<EarsConnection>();
    const connection = fakeConnection();
    const accepted: EarsConnection[] = [];
    let seen: AbortSignal | undefined;
    const ears = new EarsController({
      connect: (signal) => {
        seen = signal;
        return gate.promise;
      },
      sleep: noSleep,
      onConnection: (value) => accepted.push(value),
    });
    const run = ears.start();
    ears.pause();
    expect(seen?.aborted).toBe(true);
    gate.resolve(connection);
    await run;
    expect(accepted).toEqual([]);
    expect(connection.closed).toBe(1);
  });

  it("ignores a disconnect reported by a stale connection", async () => {
    const first = fakeConnection();
    const second = fakeConnection();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(connects === 1 ? first : second);
      },
      sleep: noSleep,
    });
    await ears.start();
    await ears.handleDisconnect(first);
    expect(connects).toBe(2);
    await ears.handleDisconnect(first);
    expect(connects).toBe(2);
    expect(second.closed).toBe(0);
    expect(ears.connected).toBe(true);
  });

  it("pause closes the ears and resume reconnects", async () => {
    const first = fakeConnection();
    const second = fakeConnection();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(connects === 1 ? first : second);
      },
      sleep: noSleep,
    });
    await ears.start();
    ears.pause();
    expect(first.closed).toBe(1);
    expect(ears.connected).toBe(false);
    await ears.resume();
    expect(connects).toBe(2);
    expect(ears.connected).toBe(true);
  });

  it("does not reconnect a disconnected transport while paused", async () => {
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(fakeConnection());
      },
      sleep: noSleep,
    });
    await ears.start();
    ears.pause();
    await ears.handleDisconnect();
    expect(connects).toBe(1);
  });

  it("stop is final", async () => {
    const connection = fakeConnection();
    let connects = 0;
    const ears = new EarsController({
      connect: () => {
        connects += 1;
        return Promise.resolve(connection);
      },
      sleep: noSleep,
    });
    await ears.start();
    ears.stop();
    expect(connection.closed).toBe(1);
    await ears.resume();
    expect(connects).toBe(1);
  });

  it("trims and forwards transcripts, dropping blanks", () => {
    const seen: string[] = [];
    const ears = new EarsController({
      connect: () => Promise.resolve(fakeConnection()),
      onTranscript: (text) => seen.push(text),
      sleep: noSleep,
    });
    ears.transcript("  hello there  ");
    ears.transcript("   ");
    expect(seen).toEqual(["hello there"]);
  });
});

describe("requestMicrophone", () => {
  it("asks for echo cancellation and noise suppression", async () => {
    let constraints: MediaStreamConstraints | null = null;
    const stream = { id: "stream" } as unknown as MediaStream;
    const devices = {
      getUserMedia: (input: MediaStreamConstraints) => {
        constraints = input;
        return Promise.resolve(stream);
      },
    } as Pick<MediaDevices, "getUserMedia">;
    const result = await requestMicrophone(devices);
    expect(result).toBe(stream);
    expect(constraints).toEqual({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
  });

  it("explains a missing mediaDevices", async () => {
    await expect(requestMicrophone(undefined)).rejects.toThrow(/microphone/i);
  });
});

describe("createMockEars", () => {
  it("produces one transcript per hold", () => {
    const turns: string[] = [];
    const ears = createMockEars((text) => turns.push(text), {
      phrase: "mock words",
    });
    ears.start();
    ears.begin();
    expect(ears.end()).toBe("mock words");
    expect(ears.end()).toBeNull();
    ears.begin();
    expect(ears.end()).toBe("mock words");
    expect(turns).toEqual(["mock words", "mock words"]);
  });

  it("ignores holds before start or after stop", () => {
    const turns: string[] = [];
    const ears = createMockEars((text) => turns.push(text));
    ears.begin();
    expect(ears.end()).toBeNull();
    ears.start();
    ears.stop();
    ears.begin();
    expect(ears.end()).toBeNull();
    expect(turns).toHaveLength(0);
  });

  it("swallows a configured number of failures", () => {
    const turns: string[] = [];
    const ears = createMockEars((text) => turns.push(text), {
      failuresBeforeSuccess: 1,
    });
    ears.start();
    ears.begin();
    expect(ears.end()).toBeNull();
    ears.begin();
    expect(ears.end()).not.toBeNull();
    expect(turns).toHaveLength(1);
  });
});
