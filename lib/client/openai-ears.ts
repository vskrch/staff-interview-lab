/**
 * WebRTC Ears transport for the live transcription session (SPEC §9). The
 * browser authenticates with the ephemeral token from `/voice-token`; the
 * long-lived key never leaves the server.
 */
import { EarsConnection, EarsController } from "./ears";

export const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";

/** How long a "disconnected" transport gets to recover before reconnecting. */
const DISCONNECT_GRACE_MS = 5000;

/** How long the data channel has to open after the SDP answer. */
const CHANNEL_OPEN_TIMEOUT_MS = 5000;

export interface OpenAITransportOptions {
  token: string;
  model: string;
  stream: MediaStream;
  onTranscript: (text: string) => void;
  onDisconnect: (connection: EarsConnection) => void;
  onCommit: () => void;
  peerFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  fetchImpl?: typeof fetch;
  /** Aborting cancels a pending connect and closes its peer and mic tracks. */
  signal?: AbortSignal;
}

/** Opens one WebRTC transcription session and returns its connection handle. */
export async function connectOpenAIEars(
  options: OpenAITransportOptions,
): Promise<EarsConnection> {
  const peer = (
    options.peerFactory ?? ((config) => new RTCPeerConnection(config))
  )({});
  const channel = peer.createDataChannel("oai-events");
  const tracks = options.stream.getTracks();
  for (const track of tracks) {
    peer.addTrack(track, options.stream);
  }

  let closed = false;
  let notified = false;
  let ready = false;
  let disconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const clearDisconnectTimer = () => {
    if (disconnectTimer !== null) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    clearDisconnectTimer();
    try {
      channel.close();
    } catch {
      // The channel may already be closed.
    }
    try {
      peer.close();
    } catch {
      // The peer may already be closed.
    }
    for (const track of tracks) track.stop();
  };

  const handle: EarsConnection = {
    commit: () => {
      options.onCommit();
      if (channel.readyState === "open") {
        channel.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      }
    },
    close,
  };

  const notifyDisconnect = () => {
    if (closed || notified || !ready) return;
    notified = true;
    options.onDisconnect(handle);
  };

  const signal = options.signal;
  const waitForOpen = (): Promise<void> => {
    if (signal?.aborted) {
      return Promise.reject(new Error("Connection cancelled"));
    }
    if (channel.readyState === "open") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        channel.removeEventListener("open", onOpen);
        channel.removeEventListener("close", onClose);
        channel.removeEventListener("error", onError);
        signal?.removeEventListener("abort", onAbort);
        outcome();
      };
      const onOpen = () => {
        finish(resolve);
      };
      const onClose = () => {
        finish(() => {
          reject(
            new Error("The transcription channel closed before it opened."),
          );
        });
      };
      const onError = () => {
        finish(() => {
          reject(new Error("The transcription channel failed to open."));
        });
      };
      const onAbort = () => {
        finish(() => {
          reject(new Error("Connection cancelled"));
        });
      };
      const timer = setTimeout(() => {
        finish(() => {
          reject(new Error("The transcription channel did not open in time."));
        });
      }, CHANNEL_OPEN_TIMEOUT_MS);
      channel.addEventListener("open", onOpen);
      channel.addEventListener("close", onClose);
      channel.addEventListener("error", onError);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  channel.addEventListener("message", (event) => {
    let parsed: { type?: unknown; transcript?: unknown };
    try {
      parsed = JSON.parse(String(event.data)) as typeof parsed;
    } catch {
      return;
    }
    if (
      parsed.type === "conversation.item.input_audio_transcription.completed" &&
      typeof parsed.transcript === "string"
    ) {
      options.onTranscript(parsed.transcript);
    }
  });
  channel.addEventListener("close", () => {
    // A channel can close while the peer still looks connected (token expiry,
    // the provider ending the session), which leaves the ears silently dead.
    if (!closed) notifyDisconnect();
  });
  peer.addEventListener("connectionstatechange", () => {
    const state = peer.connectionState;
    if (state === "failed" || state === "closed") {
      clearDisconnectTimer();
      notifyDisconnect();
      return;
    }
    if (state === "disconnected") {
      // "disconnected" is often transient; reconnect only if it persists.
      disconnectTimer ??= setTimeout(() => {
        disconnectTimer = null;
        if (peer.connectionState === "disconnected") notifyDisconnect();
      }, DISCONNECT_GRACE_MS);
      return;
    }
    clearDisconnectTimer();
  });

  try {
    if (signal?.aborted) throw new Error("Connection cancelled");
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const doFetch = options.fetchImpl ?? fetch;
    const response = await doFetch(
      `${REALTIME_CALLS_URL}?model=${encodeURIComponent(options.model)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/sdp",
        },
        body: offer.sdp ?? "",
        ...(signal ? { signal } : {}),
      },
    );
    if (!response.ok) {
      throw new Error(
        `The transcription session failed (${String(response.status)}).`,
      );
    }
    await peer.setRemoteDescription({
      type: "answer",
      sdp: await response.text(),
    });
    // A completed SDP exchange is not a usable session until the data channel
    // opens; an early close or timeout is a failed connect attempt.
    await waitForOpen();
    ready = true;
    return handle;
  } catch (error) {
    close();
    throw error;
  }
}

/** A controller that mints a fresh token for every connect attempt. */
export function liveEars(input: {
  mintToken: () => Promise<{ token: string; model: string } | null>;
  getStream: () => Promise<MediaStream>;
  onTranscript: (text: string) => void;
  onFallback: (reason: string) => void;
  onStream?: (stream: MediaStream) => void;
  onProviderEvent?: ConstructorParameters<
    typeof EarsController
  >[0]["onProviderEvent"];
}): EarsController {
  const streams = new WeakMap<EarsConnection, MediaStream>();
  const controller: EarsController = new EarsController({
    onTranscript: input.onTranscript,
    onFallback: input.onFallback,
    onProviderEvent: input.onProviderEvent,
    // Attach the mic monitor only once the controller accepts the connection,
    // so a stale attempt resolving after resume cannot replace a healthy one.
    onConnection: (connection) => {
      const stream = streams.get(connection);
      if (stream) input.onStream?.(stream);
    },
    connect: async (signal) => {
      const cancelled = () => signal.aborted;
      const token = await input.mintToken();
      if (!token) throw new Error("Voice is unavailable");
      if (cancelled()) throw new Error("Connection cancelled");
      const stream = await input.getStream();
      if (cancelled()) {
        for (const track of stream.getTracks()) track.stop();
        throw new Error("Connection cancelled");
      }
      const connection = await connectOpenAIEars({
        token: token.token,
        model: token.model,
        stream,
        signal,
        // Route through the controller so blank transcripts are dropped.
        onTranscript: (text) => {
          controller.transcript(text);
        },
        onDisconnect: (source) => {
          void controller.handleDisconnect(source);
        },
        onCommit: () => undefined,
      });
      streams.set(connection, stream);
      return connection;
    },
  });
  return controller;
}
