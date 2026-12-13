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
  onStream?: (stream: MediaStream) => void;
  onTranscript: (text: string) => void;
  onDisconnect: () => void;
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
  for (const track of options.stream.getTracks()) {
    peer.addTrack(track, options.stream);
  }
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
    if (
      peer.connectionState === "failed" ||
      peer.connectionState === "disconnected"
    ) {
      options.onDisconnect();
    }
  });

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
    peer.close();
    throw new Error(
      `The transcription session failed (${String(response.status)}).`,
    );
  }
  await peer.setRemoteDescription({
    type: "answer",
    sdp: await response.text(),
  });

  return {
    commit: () => {
      options.onCommit();
      if (channel.readyState === "open") {
        channel.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      }
    },
    close: () => {
      channel.close();
      peer.close();
      for (const track of options.stream.getTracks()) track.stop();
    },
  };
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
      input.onStream?.(stream);
      return connectOpenAIEars({
        token: token.token,
        model: token.model,
        stream,
        onTranscript: input.onTranscript,
        onDisconnect: () => {
          void controller.handleDisconnect();
        },
        onCommit: () => undefined,
      });
    },
  });
  return controller;
}
