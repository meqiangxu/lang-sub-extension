import {describe, expect, it} from 'vitest';
import {
  arrayBufferToBase64,
  encodeWav,
  encodeWavBase64,
  float32ToInt16,
} from '../src/core/wav-encoder';

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe('wav-encoder', () => {
  it('writes valid RIFF/WAVE/fmt/data headers and exact 16kHz mono metadata', () => {
    const sampleRate = 16000;
    const samples = new Float32Array(sampleRate); // 1 second
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
    }

    const buffer = encodeWav(samples, sampleRate);
    const dataByteLength = samples.length * 2;
    expect(buffer.byteLength).toBe(44 + dataByteLength);

    const view = new DataView(buffer);
    expect(readAscii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + dataByteLength);
    expect(readAscii(view, 8, 4)).toBe('WAVE');
    expect(readAscii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16); // PCM subchunk size
    expect(view.getUint16(20, true)).toBe(1); // PCM format
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(16000); // Sample rate
    expect(view.getUint32(28, true)).toBe(32000); // Byte rate = 16000 * 1 * 2
    expect(view.getUint16(32, true)).toBe(2); // Block align
    expect(view.getUint16(34, true)).toBe(16); // Bits per sample
    expect(readAscii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(dataByteLength);
  });

  it('clamps out-of-range and non-finite Float32 samples accurately to Int16', () => {
    const samples = new Float32Array([
      -2.5,
      -1.0,
      -0.5,
      0,
      0.5,
      1.0,
      3.0,
      Number.NaN,
      Infinity,
    ]);
    const int16 = float32ToInt16(samples);

    expect(int16[0]).toBe(-32768);
    expect(int16[1]).toBe(-32768);
    expect(int16[2]).toBe(-16384);
    expect(int16[3]).toBe(0);
    expect(int16[4]).toBe(16384);
    expect(int16[5]).toBe(32767);
    expect(int16[6]).toBe(32767);
    expect(int16[7]).toBe(0);
    expect(int16[8]).toBe(0);
  });

  it('encodes empty audio cleanly with 44-byte header only', () => {
    const buffer = encodeWav(new Float32Array(0), 16000);
    expect(buffer.byteLength).toBe(44);
    const view = new DataView(buffer);
    expect(view.getUint32(4, true)).toBe(36);
    expect(view.getUint32(40, true)).toBe(0);
  });

  it('base64-encodes 6.5s+ buffers cleanly without call-stack errors and round-trips losslessly', () => {
    const sampleRate = 16000;
    const durationSec = 8; // > 6.5s => 128,000 samples => 256,044 bytes
    const samples = new Float32Array(sampleRate * durationSec);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 300 * i) / sampleRate) * 0.8;
    }

    const wavBuffer = encodeWav(samples, sampleRate);
    expect(wavBuffer.byteLength).toBe(44 + samples.length * 2);

    const b64 = arrayBufferToBase64(wavBuffer);
    expect(b64.length).toBeGreaterThan(300_000);
    expect(encodeWavBase64(samples, sampleRate)).toBe(b64);

    // Round-trip verify via Buffer in Node
    const decoded = Buffer.from(b64, 'base64');
    expect(decoded.byteLength).toBe(wavBuffer.byteLength);
    expect(decoded.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(decoded.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(decoded.equals(Buffer.from(wavBuffer))).toBe(true);
  });
});
