const BASE64_CHUNK_SIZE = 8192;

function writeAsciiString(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Converts normalized Float32 PCM samples ([-1, 1]) into 16-bit signed linear PCM.
 */
export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i];
    if (!Number.isFinite(raw)) {
      out[i] = 0;
      continue;
    }
    const clamped = Math.max(-1, Math.min(1, raw));
    out[i] =
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

/**
 * Encodes mono Float32 PCM audio into a standard 44-byte header 16-bit RIFF/WAVE ArrayBuffer.
 */
export function encodeWav(
  samples: Float32Array,
  sampleRate = 16000,
): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataByteLength = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAsciiString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAsciiString(view, 8, 'WAVE');

  // fmt sub-chunk
  writeAsciiString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeAsciiString(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  // Write 16-bit little-endian PCM payload
  const pcm16 = float32ToInt16(samples);
  let offset = 44;
  for (let i = 0; i < pcm16.length; i++) {
    view.setInt16(offset, pcm16[i], true);
    offset += 2;
  }

  return buffer;
}

/**
 * Encodes an ArrayBuffer into base64 using a chunked loop to avoid call-stack overflow on large buffers.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';

  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(
      i,
      Math.min(i + BASE64_CHUNK_SIZE, bytes.length),
    );
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

/**
 * Convenience helper: encodes Float32 mono PCM directly to base64-encoded WAV string.
 */
export function encodeWavBase64(
  samples: Float32Array,
  sampleRate = 16000,
): string {
  return arrayBufferToBase64(encodeWav(samples, sampleRate));
}
