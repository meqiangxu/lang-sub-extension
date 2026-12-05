import {AUDIO_CONFIG} from '../shared/constants';

export interface AudioChunk {
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
  reason: 'hangover' | 'hard-cut' | 'flush';
  createdAt: number;
}

export interface VadChunkerOptions {
  sampleRate?: number;
  preRollMs?: number;
  rmsThreshold?: number;
  silenceHangoverMs?: number;
  minChunkMs?: number;
  maxChunkMs?: number;
  hardCutSearchWindowMs?: number;
  hardCutEnergyWindowMs?: number;
  hardCutOverlapMs?: number;
  subFrameMs?: number;
  now?: () => number;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

class Float32RingBuffer {
  private readonly buffer: Float32Array;
  private writePos = 0;
  private filled = 0;

  constructor(private readonly capacity: number) {
    this.buffer = new Float32Array(Math.max(0, capacity));
  }

  push(samples: Float32Array): void {
    if (this.capacity === 0 || samples.length === 0) return;

    if (samples.length >= this.capacity) {
      // Only the last `capacity` samples remain in the ring
      const tail = samples.subarray(samples.length - this.capacity);
      this.buffer.set(tail, 0);
      this.writePos = 0;
      this.filled = this.capacity;
      return;
    }

    const firstPart = Math.min(samples.length, this.capacity - this.writePos);
    this.buffer.set(samples.subarray(0, firstPart), this.writePos);
    const remaining = samples.length - firstPart;
    if (remaining > 0) {
      this.buffer.set(samples.subarray(firstPart), 0);
    }

    this.writePos = (this.writePos + samples.length) % this.capacity;
    this.filled = Math.min(this.capacity, this.filled + samples.length);
  }

  readAll(): Float32Array {
    if (this.filled === 0) return new Float32Array(0);
    const out = new Float32Array(this.filled);
    if (this.filled < this.capacity) {
      out.set(this.buffer.subarray(0, this.filled), 0);
    } else {
      const tailLen = this.capacity - this.writePos;
      out.set(this.buffer.subarray(this.writePos), 0);
      if (this.writePos > 0) {
        out.set(this.buffer.subarray(0, this.writePos), tailLen);
      }
    }
    return out;
  }

  clear(): void {
    this.writePos = 0;
    this.filled = 0;
  }
}

function concatFloat32Arrays(
  segments: Float32Array[],
  totalLength: number,
): Float32Array {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const seg of segments) {
    out.set(seg, offset);
    offset += seg.length;
  }
  return out;
}

/**
 * Stateful RMS-based Voice Activity Detector and utterance chunker:
 * - Prepends configurable pre-roll buffer on speech onset
 * - Flushes after silence hangover duration
 * - Discards transient clicks shorter than minChunkMs
 * - Forces clean hard-cut at maxChunkMs at the lowest-energy window in the last 1.0s,
 *   retaining a 200ms overlap and zero dropped samples for continuous speech.
 */
export class VadChunker {
  private readonly sampleRate: number;
  private readonly preRollSamples: number;
  private readonly silenceHangoverSamples: number;
  private readonly minChunkSamples: number;
  private readonly maxChunkSamples: number;
  private readonly hardCutSearchWindowSamples: number;
  private readonly hardCutEnergyWindowSamples: number;
  private readonly hardCutOverlapSamples: number;
  private readonly subFrameSamples: number;
  private readonly now: () => number;

  private rmsThreshold: number;
  private readonly preRoll: Float32RingBuffer;

  private inSpeech = false;
  private activeSegments: Float32Array[] = [];
  private activeLength = 0;
  private preRollPrependedSamples = 0;
  private silenceSamples = 0;
  private continuedFromHardCut = false;

  constructor(options: VadChunkerOptions = {}) {
    this.sampleRate = options.sampleRate ?? AUDIO_CONFIG.TARGET_SAMPLE_RATE;
    const preRollMs = options.preRollMs ?? AUDIO_CONFIG.PRE_ROLL_MS;
    const silenceHangoverMs =
      options.silenceHangoverMs ?? AUDIO_CONFIG.SILENCE_HANGOVER_MS;
    const minChunkMs = options.minChunkMs ?? AUDIO_CONFIG.MIN_CHUNK_MS;
    const maxChunkMs = options.maxChunkMs ?? AUDIO_CONFIG.MAX_CHUNK_MS;
    const hardCutSearchWindowMs =
      options.hardCutSearchWindowMs ?? AUDIO_CONFIG.HARD_CUT_SEARCH_WINDOW_MS;
    const hardCutEnergyWindowMs =
      options.hardCutEnergyWindowMs ?? AUDIO_CONFIG.HARD_CUT_ENERGY_WINDOW_MS;
    const hardCutOverlapMs =
      options.hardCutOverlapMs ?? AUDIO_CONFIG.HARD_CUT_OVERLAP_MS;
    const subFrameMs = options.subFrameMs ?? 20;

    this.rmsThreshold =
      options.rmsThreshold ?? AUDIO_CONFIG.DEFAULT_VAD_THRESHOLD;
    this.preRollSamples = Math.round((this.sampleRate * preRollMs) / 1000);
    this.silenceHangoverSamples = Math.round(
      (this.sampleRate * silenceHangoverMs) / 1000,
    );
    this.minChunkSamples = Math.round((this.sampleRate * minChunkMs) / 1000);
    this.maxChunkSamples = Math.round((this.sampleRate * maxChunkMs) / 1000);
    this.hardCutSearchWindowSamples = Math.round(
      (this.sampleRate * hardCutSearchWindowMs) / 1000,
    );
    this.hardCutEnergyWindowSamples = Math.round(
      (this.sampleRate * hardCutEnergyWindowMs) / 1000,
    );
    this.hardCutOverlapSamples = Math.round(
      (this.sampleRate * hardCutOverlapMs) / 1000,
    );
    this.subFrameSamples = Math.max(
      1,
      Math.round((this.sampleRate * subFrameMs) / 1000),
    );
    this.now = options.now ?? (() => Date.now());

    this.preRoll = new Float32RingBuffer(this.preRollSamples);
  }

  get threshold(): number {
    return this.rmsThreshold;
  }

  get isSpeaking(): boolean {
    return this.inSpeech;
  }

  setThreshold(threshold: number): void {
    if (Number.isFinite(threshold) && threshold > 0) {
      this.rmsThreshold = threshold;
    }
  }

  reset(): void {
    this.inSpeech = false;
    this.activeSegments = [];
    this.activeLength = 0;
    this.preRollPrependedSamples = 0;
    this.silenceSamples = 0;
    this.continuedFromHardCut = false;
    this.preRoll.clear();
  }

  /**
   * Feeds a 16kHz mono Float32 PCM frame into the VAD state machine.
   * Returns zero or more completed audio chunks ready for transcription.
   */
  push(frame: Float32Array, precomputedRms?: number): AudioChunk[] {
    if (frame.length === 0) return [];

    const emitted: AudioChunk[] = [];

    if (frame.length <= this.subFrameSamples) {
      const rms = precomputedRms ?? computeRms(frame);
      this.processSubFrame(frame, rms, emitted);
      return emitted;
    }

    for (
      let offset = 0;
      offset < frame.length;
      offset += this.subFrameSamples
    ) {
      const end = Math.min(offset + this.subFrameSamples, frame.length);
      const sub = frame.subarray(offset, end);
      this.processSubFrame(sub, computeRms(sub), emitted);
    }

    return emitted;
  }

  /**
   * Flushes any in-progress utterance (e.g., when user clicks Stop).
   */
  flush(): AudioChunk | null {
    if (!this.inSpeech || this.activeLength === 0) {
      this.reset();
      return null;
    }

    const utteranceSpanSamples =
      this.activeLength - this.preRollPrependedSamples - this.silenceSamples;
    const minRequired = this.continuedFromHardCut
      ? Math.min(
          this.minChunkSamples,
          this.hardCutOverlapSamples + Math.round(this.sampleRate * 0.1),
        )
      : this.minChunkSamples;

    let result: AudioChunk | null = null;
    if (utteranceSpanSamples >= minRequired) {
      const samples = concatFloat32Arrays(
        this.activeSegments,
        this.activeLength,
      );
      result = this.makeChunk(samples, 'flush');
    }

    this.reset();
    return result;
  }

  private processSubFrame(
    frame: Float32Array,
    rms: number,
    emitted: AudioChunk[],
  ): void {
    const isVoice = rms >= this.rmsThreshold;

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true;
        this.silenceSamples = 0;
        this.continuedFromHardCut = false;

        const preRollData = this.preRoll.readAll();
        this.preRoll.clear();
        this.preRollPrependedSamples = preRollData.length;

        this.activeSegments = [];
        this.activeLength = 0;

        if (preRollData.length > 0) {
          this.appendActive(preRollData);
        }
        this.appendActive(frame.slice());
      } else {
        this.preRoll.push(frame);
      }
      return;
    }

    // Currently in active speech
    this.appendActive(frame.slice());

    if (isVoice) {
      this.silenceSamples = 0;
    } else {
      this.silenceSamples += frame.length;
    }

    // 1. Check hard-cut maximum chunk duration
    if (this.activeLength >= this.maxChunkSamples) {
      const chunk = this.performHardCut();
      if (chunk) {
        emitted.push(chunk);
      }
      return;
    }

    // 2. Check silence hangover (end-of-utterance)
    if (this.silenceSamples >= this.silenceHangoverSamples) {
      const fullBuffer = concatFloat32Arrays(
        this.activeSegments,
        this.activeLength,
      );
      const utteranceSpanSamples =
        this.activeLength - this.preRollPrependedSamples - this.silenceSamples;
      const minRequired = this.continuedFromHardCut
        ? Math.min(
            this.minChunkSamples,
            this.hardCutOverlapSamples + Math.round(this.sampleRate * 0.1),
          )
        : this.minChunkSamples;

      if (utteranceSpanSamples >= minRequired) {
        emitted.push(this.makeChunk(fullBuffer, 'hangover'));
      }

      // Transition back to idle and seed pre-roll with the trailing silence tail
      this.inSpeech = false;
      this.activeSegments = [];
      this.activeLength = 0;
      this.preRollPrependedSamples = 0;
      this.silenceSamples = 0;
      this.continuedFromHardCut = false;
      this.preRoll.clear();

      if (this.preRollSamples > 0 && fullBuffer.length > 0) {
        const tailStart = Math.max(0, fullBuffer.length - this.preRollSamples);
        this.preRoll.push(fullBuffer.subarray(tailStart));
      }
    }
  }

  private appendActive(samples: Float32Array): void {
    this.activeSegments.push(samples);
    this.activeLength += samples.length;
  }

  private performHardCut(): AudioChunk {
    const fullBuffer = concatFloat32Arrays(
      this.activeSegments,
      this.activeLength,
    );
    const cutIndex = this.findLowestEnergyCutIndex(fullBuffer);

    const chunkSamples = fullBuffer.slice(0, cutIndex);
    const chunk = this.makeChunk(chunkSamples, 'hard-cut');

    // Keep overlap before cutIndex plus ALL remaining samples after cutIndex
    const nextStart = Math.max(0, cutIndex - this.hardCutOverlapSamples);
    const remainder = fullBuffer.slice(nextStart);

    this.activeSegments = remainder.length > 0 ? [remainder] : [];
    this.activeLength = remainder.length;
    this.preRollPrependedSamples = 0;
    this.continuedFromHardCut = true;
    // Clamp silenceSamples to remainder length so trailing silence tracking stays accurate
    this.silenceSamples = Math.min(this.silenceSamples, remainder.length);
    this.inSpeech = true;

    return chunk;
  }

  private findLowestEnergyCutIndex(samples: Float32Array): number {
    const totalLen = samples.length;
    const minCut = Math.min(this.minChunkSamples, totalLen);
    const searchStart = Math.max(
      minCut,
      totalLen - this.hardCutSearchWindowSamples,
    );
    const searchSpan = totalLen - searchStart;
    const energyWin = Math.min(this.hardCutEnergyWindowSamples, searchSpan);

    if (energyWin <= 0 || searchSpan < energyWin) {
      return Math.min(this.maxChunkSamples, totalLen);
    }

    // Prefix sum of squared energies over [searchStart, totalLen) to avoid float drift
    const prefix = new Float64Array(searchSpan + 1);
    for (let i = 0; i < searchSpan; i++) {
      const v = samples[searchStart + i];
      prefix[i + 1] = prefix[i] + v * v;
    }

    let bestOffset = searchSpan - energyWin;
    let minEnergy = Number.POSITIVE_INFINITY;

    for (let offset = 0; offset <= searchSpan - energyWin; offset++) {
      const energy = prefix[offset + energyWin] - prefix[offset];
      if (energy < minEnergy) {
        minEnergy = energy;
        bestOffset = offset;
      }
    }

    const cutIndex = searchStart + bestOffset + Math.floor(energyWin / 2);
    return Math.max(minCut, Math.min(totalLen, cutIndex));
  }

  private makeChunk(
    samples: Float32Array,
    reason: AudioChunk['reason'],
  ): AudioChunk {
    return {
      samples,
      sampleRate: this.sampleRate,
      durationMs: (samples.length / this.sampleRate) * 1000,
      reason,
      createdAt: this.now(),
    };
  }
}
