/**
 * WebRTC Ears transport for the live transcription session (SPEC §9). The
 * browser authenticates with the ephemeral token from `/voice-token`; the
 * long-lived key never leaves the server.
 */
import { EarsConnection, EarsController } from "./ears";

export const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";

export interface OpenAITransportOptions {
  token: string;
  model: string;
  stream: MediaStream;
  onTranscript: (text: string) => void;
  onDisconnect: (connection: EarsConnection) => void;
  onCommit: () => void;
  peerFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  fetchImpl?: typeof fetch;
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

  const close = () => {
    if (closed) return;
    closed = true;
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
    if (closed || notified) return;
    notified = true;
    options.onDisconnect(handle);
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
  channel.addEventListener("open", () => {
    channel.send(
      JSON.stringify({
        type: "transcription_session.update",
        session: { input_audio_format: "pcm16" },
      }),
    );
  });
  peer.addEventListener("connectionstatechange", () => {
    // "disconnected" is often transient; only a failed transport is fatal.
    if (peer.connectionState === "failed") notifyDisconnect();
  });

  try {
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
  const controller: EarsController = new EarsController({
    onTranscript: input.onTranscript,
    onFallback: input.onFallback,
    onProviderEvent: input.onProviderEvent,
    connect: async () => {
      const token = await input.mintToken();
      if (!token) throw new Error("Voice is unavailable");
      const stream = await input.getStream();
      const connection = await connectOpenAIEars({
        token: token.token,
        model: token.model,
        stream,
        // Route through the controller so blank transcripts are dropped.
        onTranscript: (text) => {
          controller.transcript(text);
        },
        onDisconnect: (source) => {
          void controller.handleDisconnect(source);
        },
        onCommit: () => undefined,
      });
      try {
        input.onStream?.(stream);
      } catch (error) {
        connection.close();
        throw error;
      }
      return connection;
    },
  });
  return controller;
}
