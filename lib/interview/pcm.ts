/**
 * PCM helpers shared by the voice client (SPEC §9).
 *
 * The browser player lives elsewhere: this module never imports Web Audio, so it
 * stays usable from tests and from the Ears/Mouth scheduling code.
 */

/** A played chunk on the session's monotonic audio clock. */
export interface PcmChunk {
  startMs: number;
  endMs: number;
}

/**
 * Lay out chunks back to back on a monotonic timeline.
 *
 * Boundaries accumulate as exact floats and are rounded once each, so a chunk's
 * start equals the previous chunk's end (no gap, no overlap) while the overall
 * total stays within a millisecond of the exact sum.
 */
export function scheduleChunks(
  chunkDurationsMs: readonly number[],
): PcmChunk[] {
  const chunks: PcmChunk[] = [];
  let cursorMs = 0;
  for (const durationMs of chunkDurationsMs) {
    const startMs = Math.round(cursorMs);
    cursorMs += durationMs;
    const endMs = Math.round(cursorMs);
    chunks.push({ startMs, endMs });
  }
  return chunks;
}

/** Total audio length of the chunks, in milliseconds. */
export function totalDurationMs(chunks: readonly PcmChunk[]): number {
  let total = 0;
  for (const chunk of chunks) total += chunk.endMs - chunk.startMs;
  return total;
}

/**
 * Convert little-endian signed 16-bit PCM to float samples in [-1, 1].
 *
 * Divide by 32768 so -32768 maps to exactly -1 and 32767 stays below 1; a
 * trailing odd byte is ignored.
 */
export function pcm16ToFloat32(buffer: ArrayBuffer): Float32Array<ArrayBuffer> {
  const sampleCount = Math.floor(buffer.byteLength / 2);
  const view = new DataView(buffer);
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const value = view.getInt16(i * 2, true) / 32768;
    samples[i] = Math.max(-1, Math.min(1, value));
  }
  return samples;
}

/**
 * Stateful PCM16 decoder for chunked network audio.
 *
 * A stream chunk can end inside a 16-bit sample, so an odd trailing byte is
 * carried into the next chunk instead of being dropped (which would shift
 * every later sample and turn the rest of the utterance into noise).
 */
export function createPcm16Decoder(): {
  push(chunk: Uint8Array): Float32Array<ArrayBuffer>;
} {
  let leftover: Uint8Array | null = null;
  return {
    push(chunk: Uint8Array): Float32Array<ArrayBuffer> {
      let bytes = chunk;
      if (leftover) {
        bytes = new Uint8Array(leftover.byteLength + chunk.byteLength);
        bytes.set(leftover);
        bytes.set(chunk, leftover.byteLength);
        leftover = null;
      }
      const even = bytes.byteLength - (bytes.byteLength % 2);
      if (even < bytes.byteLength) leftover = bytes.slice(even);
      const copy = new Uint8Array(even);
      copy.set(bytes.subarray(0, even));
      return pcm16ToFloat32(copy.buffer);
    },
  };
}
