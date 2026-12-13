/** @jest-environment node */
import type { EarsConnection } from "../ears";
import { connectOpenAIEars } from "../openai-ears";

class FakeChannel {
  readyState = "open";
  closed = false;
  sent: string[] = [];
  private listeners = new Map<string, ((event: { data?: string }) => void)[]>();

  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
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

  it("reports only a failed transport, carrying the connection handle", async () => {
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
