/** @jest-environment node */
import type { EarsConnection } from "../ears";
import { connectOpenAIEars } from "../openai-ears";

class FakeChannel {
  closed = false;
  sent: string[] = [];
  private listeners = new Map<string, ((event: { data?: string }) => void)[]>();

  constructor(public readyState = "open") {}

  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    listener: (event: { data?: string }) => void,
  ) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = "closed";
  }

  emit(type: string, event: { data?: string } = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function fakePeer(channel: FakeChannel) {
  let state = "new";
  const listeners: (() => void)[] = [];
  return {
    peer: {
      createDataChannel: () => channel,
      addTrack: jest.fn(),
      createOffer: () => Promise.resolve({ type: "offer", sdp: "offer" }),
      setLocalDescription: jest.fn(() => Promise.resolve()),
      setRemoteDescription: jest.fn(() => Promise.resolve()),
      close: jest.fn(),
      addEventListener: (_type: string, listener: () => void) => {
        listeners.push(listener);
      },
      get connectionState() {
        return state;
      },
    } as unknown as RTCPeerConnection,
    setState(next: string) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

function fakeStream() {
  const stop = jest.fn();
  const stream = {
    getTracks: () => [{ stop } as unknown as MediaStreamTrack],
  } as unknown as MediaStream;
  return { stream, stop };
}

const options = {
  token: "ephemeral",
  model: "gpt-live-transcribe",
};

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("connectOpenAIEars", () => {
  it("closes the peer and stops the mic when the SDP exchange fails", async () => {
    const channel = new FakeChannel();
    const { peer } = fakePeer(channel);
    const { stream, stop } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("no", { status: 500 }))) as typeof fetch;

    await expect(
      connectOpenAIEars({
        ...options,
        stream,
        onTranscript: () => undefined,
        onDisconnect: () => undefined,
        onCommit: () => undefined,
        peerFactory: () => peer,
        fetchImpl,
      }),
    ).rejects.toThrow(/500/);

    expect(peer.close).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
  });

  it("rejects a channel that closes before it opens", async () => {
    const channel = new FakeChannel("connecting");
    const { peer } = fakePeer(channel);
    const { stream, stop } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;
    let disconnects = 0;
    const pending = connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: () => {
        disconnects += 1;
      },
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
    });
    await tick();
    channel.emit("close");
    await expect(pending).rejects.toThrow(/closed before it opened/);
    expect(peer.close).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    expect(disconnects).toBe(0);
  });

  it("waits for the data channel to open before connecting", async () => {
    const channel = new FakeChannel("connecting");
    const { peer } = fakePeer(channel);
    const { stream } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;
    let resolved = false;
    const pending = connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: () => undefined,
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
    }).then((connection) => {
      resolved = true;
      return connection;
    });
    await tick();
    expect(resolved).toBe(false);
    channel.readyState = "open";
    channel.emit("open");
    const connection = await pending;
    expect(resolved).toBe(true);
    expect(connection).toBeDefined();
  });

  it("rejects when the data channel never opens", async () => {
    jest.useFakeTimers();
    try {
      const channel = new FakeChannel("connecting");
      const { peer } = fakePeer(channel);
      const { stream, stop } = fakeStream();
      const fetchImpl = (() =>
        Promise.resolve(new Response("answer"))) as typeof fetch;
      const pending = connectOpenAIEars({
        ...options,
        stream,
        onTranscript: () => undefined,
        onDisconnect: () => undefined,
        onCommit: () => undefined,
        peerFactory: () => peer,
        fetchImpl,
      });
      const assertion = expect(pending).rejects.toThrow(/did not open/);
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5000);
      await assertion;
      expect(peer.close).toHaveBeenCalled();
      expect(stop).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not send the deprecated beta transcription update", async () => {
    const channel = new FakeChannel("open");
    const { peer } = fakePeer(channel);
    const { stream } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;
    await connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: () => undefined,
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
    });
    channel.emit("open");
    expect(channel.sent).toEqual([]);
  });

  it("aborts a pending connect and closes the peer when signalled", async () => {
    const channel = new FakeChannel("connecting");
    const { peer } = fakePeer(channel);
    const { stream, stop } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;
    const abort = new AbortController();
    const pending = connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: () => undefined,
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
      signal: abort.signal,
    });
    await tick();
    abort.abort();
    await expect(pending).rejects.toThrow(/cancelled/i);
    expect(peer.close).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
  });

  it("reports a failed transport immediately", async () => {
    const channel = new FakeChannel();
    const { peer, setState } = fakePeer(channel);
    const { stream } = fakeStream();
    const seen: EarsConnection[] = [];
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;

    const connection = await connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: (handle) => seen.push(handle),
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
    });

    setState("disconnected");
    expect(seen).toHaveLength(0);
    setState("failed");
    expect(seen).toEqual([connection]);
  });

  it("reconnects only after a disconnected transport persists", async () => {
    jest.useFakeTimers();
    try {
      const channel = new FakeChannel();
      const { peer, setState } = fakePeer(channel);
      const { stream } = fakeStream();
      const seen: EarsConnection[] = [];
      const fetchImpl = (() =>
        Promise.resolve(new Response("answer"))) as typeof fetch;

      await connectOpenAIEars({
        ...options,
        stream,
        onTranscript: () => undefined,
        onDisconnect: (handle) => seen.push(handle),
        onCommit: () => undefined,
        peerFactory: () => peer,
        fetchImpl,
      });

      setState("disconnected");
      setState("connected");
      jest.advanceTimersByTime(10_000);
      expect(seen).toHaveLength(0);

      setState("disconnected");
      jest.advanceTimersByTime(5_000);
      expect(seen).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reports a closed data channel and a closed peer", async () => {
    for (const closeWith of ["channel", "peer"] as const) {
      const channel = new FakeChannel();
      const { peer, setState } = fakePeer(channel);
      const { stream } = fakeStream();
      const seen: EarsConnection[] = [];
      const fetchImpl = (() =>
        Promise.resolve(new Response("answer"))) as typeof fetch;

      await connectOpenAIEars({
        ...options,
        stream,
        onTranscript: () => undefined,
        onDisconnect: (handle) => seen.push(handle),
        onCommit: () => undefined,
        peerFactory: () => peer,
        fetchImpl,
      });

      if (closeWith === "channel") channel.emit("close");
      else setState("closed");
      expect(seen).toHaveLength(1);
    }
  });

  it("commits and then closes without touching the tracks twice", async () => {
    const channel = new FakeChannel();
    const { peer } = fakePeer(channel);
    const { stream, stop } = fakeStream();
    const fetchImpl = (() =>
      Promise.resolve(new Response("answer"))) as typeof fetch;

    const connection = await connectOpenAIEars({
      ...options,
      stream,
      onTranscript: () => undefined,
      onDisconnect: () => undefined,
      onCommit: () => undefined,
      peerFactory: () => peer,
      fetchImpl,
    });

    connection.commit();
    expect(JSON.parse(channel.sent.at(-1) ?? "{}")).toEqual({
      type: "input_audio_buffer.commit",
    });
    connection.close();
    connection.close();
    expect(peer.close).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
