import {describe, expect, it} from 'vitest';
import {computeRms, VadChunker} from '../src/core/vad-chunker';

const SAMPLE_RATE = 16000;

function makeConstantSignal(
  durationMs: number,
  amplitude: number,
): Float32Array {
  const length = Math.round((SAMPLE_RATE * durationMs) / 1000);
  const out = new Float32Array(length);
  out.fill(amplitude);
  return out;
}

function makeSineSignal(
  durationMs: number,
  amplitude: number,
  freqHz = 440,
): Float32Array {
  const length = Math.round((SAMPLE_RATE * durationMs) / 1000);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / SAMPLE_RATE) * amplitude;
  }
  return out;
}

function pushInFrames(chunker: VadChunker, signal: Float32Array, frameMs = 20) {
  const frameLen = Math.round((SAMPLE_RATE * frameMs) / 1000);
  const chunks = [];
  for (let offset = 0; offset < signal.length; offset += frameLen) {
    const slice = signal.subarray(
      offset,
      Math.min(offset + frameLen, signal.length),
    );
    chunks.push(...chunker.push(slice));
  }
  return chunks;
}

describe('vad-chunker', () => {
  it('computes RMS accurately', () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(makeConstantSignal(20, 0))).toBe(0);
    expect(computeRms(makeConstantSignal(20, 0.25))).toBeCloseTo(0.25, 5);
    expect(computeRms(makeSineSignal(100, 0.2, 400))).toBeCloseTo(
      0.2 / Math.SQRT2,
      2,
    );
  });

  it('ignores pure silence completely', () => {
    const chunker = new VadChunker({rmsThreshold: 0.012});
    const chunks = pushInFrames(chunker, makeConstantSignal(3000, 0.002));
    expect(chunks).toHaveLength(0);
    expect(chunker.isSpeaking).toBe(false);
    expect(chunker.flush()).toBeNull();
  });

  it('ignores transient clicks shorter than 600ms', () => {
    const chunker = new VadChunker({rmsThreshold: 0.012});

    // 500ms silence -> 200ms loud click -> 800ms silence
    expect(pushInFrames(chunker, makeConstantSignal(500, 0.0))).toHaveLength(0);
    expect(pushInFrames(chunker, makeConstantSignal(200, 0.2))).toHaveLength(0);
    expect(pushInFrames(chunker, makeConstantSignal(800, 0.0))).toHaveLength(0);

    // 500ms transient noise (still < 600ms) -> 700ms silence
    expect(pushInFrames(chunker, makeConstantSignal(500, 0.15))).toHaveLength(
      0,
    );
    expect(pushInFrames(chunker, makeConstantSignal(700, 0.0))).toHaveLength(0);
    expect(chunker.isSpeaking).toBe(false);
  });

  it('prepends 300ms pre-roll on speech onset and emits after 550ms silence hangover', () => {
    const chunker = new VadChunker({
      rmsThreshold: 0.012,
      preRollMs: 300,
      silenceHangoverMs: 550,
      minChunkMs: 600,
    });

    // Feed 500ms quiet background with a distinct sub-threshold marker amplitude (0.005)
    pushInFrames(chunker, makeConstantSignal(200, 0.001));
    pushInFrames(chunker, makeConstantSignal(300, 0.005));

    // Feed 1000ms speech (amplitude 0.15)
    const duringSpeech = pushInFrames(chunker, makeConstantSignal(1000, 0.15));
    expect(duringSpeech).toHaveLength(0);
    expect(chunker.isSpeaking).toBe(true);

    // 400ms silence should NOT trigger hangover yet (< 550ms)
    const partialSilence = pushInFrames(chunker, makeConstantSignal(400, 0.0));
    expect(partialSilence).toHaveLength(0);
    expect(chunker.isSpeaking).toBe(true);

    // Another 160ms silence (total 560ms >= 550ms) triggers emission!
    const emitted = pushInFrames(chunker, makeConstantSignal(160, 0.0));
    expect(emitted).toHaveLength(1);
    expect(chunker.isSpeaking).toBe(false);

    const chunk = emitted[0];
    expect(chunk.reason).toBe('hangover');
    expect(chunk.sampleRate).toBe(SAMPLE_RATE);

    // Total length should be 300ms pre-roll + 1000ms speech + 560ms hangover = 1860ms
    const expectedPreRollSamples = Math.round((SAMPLE_RATE * 300) / 1000);
    expect(chunk.durationMs).toBeCloseTo(1860, -1);

    // Verify the exact 300ms pre-roll marker (0.005) was prepended before speech (0.15)
    expect(chunk.samples[0]).toBeCloseTo(0.005, 5);
    expect(chunk.samples[expectedPreRollSamples - 1]).toBeCloseTo(0.005, 5);
    expect(chunk.samples[expectedPreRollSamples]).toBeCloseTo(0.15, 5);
  });

  it('forces clean hard-cut at 6.5s at the lowest-energy window without dropping subsequent speech', () => {
    const chunker = new VadChunker({
      rmsThreshold: 0.012,
      preRollMs: 300,
      silenceHangoverMs: 550,
      minChunkMs: 600,
      maxChunkMs: 6500,
      hardCutSearchWindowMs: 1000,
      hardCutEnergyWindowMs: 100,
      hardCutOverlapMs: 200,
    });

    // Build 9 seconds of continuous speech with an intentional brief lower-energy dip
    // around 5.8s-5.9s (amplitude 0.02, still above 0.012 threshold so hangover doesn't trigger)
    const speechParts = [
      makeConstantSignal(5800, 0.2), // 0.0s .. 5.8s
      makeConstantSignal(100, 0.02), // 5.8s .. 5.9s (lowest-energy 100ms window inside [5.5s, 6.5s])
      makeConstantSignal(3100, 0.25), // 5.9s .. 9.0s (distinct amplitude 0.25 to verify continuity)
    ];

    const emitted = [];
    for (const part of speechParts) {
      emitted.push(...pushInFrames(chunker, part));
    }

    // At least one hard-cut must have fired around 6.5s
    expect(emitted.length).toBeGreaterThanOrEqual(1);
    const firstChunk = emitted[0];
    expect(firstChunk.reason).toBe('hard-cut');

    // Cut point should land near the midpoint of the dip (~5.85s)
    expect(firstChunk.durationMs).toBeGreaterThanOrEqual(5750);
    expect(firstChunk.durationMs).toBeLessThanOrEqual(5950);

    // Now end speech with 600ms silence -> second chunk should emit all remaining speech
    const tailChunks = pushInFrames(chunker, makeConstantSignal(600, 0.0));
    expect(tailChunks).toHaveLength(1);
    const secondChunk = tailChunks[0];
    expect(secondChunk.reason).toBe('hangover');

    // Second chunk should start with ~200ms overlap (0.20 / 0.02) and contain the full 3100ms of 0.25 speech
    const expectedSecondSpeechMs = 9000 - firstChunk.durationMs + 200; // overlap + remaining speech
    expect(secondChunk.durationMs).toBeGreaterThanOrEqual(
      expectedSecondSpeechMs + 500,
    );
    // Verify the post-cut 0.25 samples were NOT dropped
    let countPostCutSamples = 0;
    for (let i = 0; i < secondChunk.samples.length; i++) {
      if (Math.abs(secondChunk.samples[i] - 0.25) < 0.001) {
        countPostCutSamples++;
      }
    }
    // Full 3100ms of 0.25 speech = 49,600 samples — none should be dropped!
    expect(countPostCutSamples).toBe(Math.round((SAMPLE_RATE * 3100) / 1000));
  });

  it('supports live threshold adjustment and explicit flush()', () => {
    const chunker = new VadChunker({rmsThreshold: 0.05});

    // Signal at 0.03 is ignored under threshold 0.05
    pushInFrames(chunker, makeConstantSignal(800, 0.03));
    expect(chunker.isSpeaking).toBe(false);

    // Lower threshold to 0.01 -> now speech is detected
    chunker.setThreshold(0.01);
    expect(chunker.threshold).toBe(0.01);
    pushInFrames(chunker, makeConstantSignal(900, 0.03));
    expect(chunker.isSpeaking).toBe(true);

    // Explicit flush returns the buffered utterance
    const flushed = chunker.flush();
    expect(flushed).not.toBeNull();
    expect(flushed?.reason).toBe('flush');
    expect(flushed?.durationMs).toBeGreaterThanOrEqual(900);
    expect(chunker.isSpeaking).toBe(false);
  });
});
