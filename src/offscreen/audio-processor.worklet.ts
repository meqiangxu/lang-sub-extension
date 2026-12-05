// Ambient AudioWorkletGlobalScope declarations for strict TypeScript checking
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (
    options?: AudioWorkletNodeOptions,
  ) => AudioWorkletProcessor,
): void;

declare const sampleRate: number;

interface WorkletProcessorOptions {
  targetSampleRate?: number;
  frameSamples?: number;
}

/**
 * Downsamples incoming tab audio stream from AudioContext.sampleRate (typically 48kHz / 44.1kHz)
 * to 16kHz mono Float32 using continuous linear interpolation across render quanta,
 * computes frame RMS energy, and posts zero-copy PCM frames to offscreen.ts via MessagePort.
 */
class AudioCaptureProcessor extends AudioWorkletProcessor {
  private readonly targetSampleRate: number;
  private readonly frameSamples: number;
  private readonly ratio: number;
  private readonly passthrough: boolean;

  private active = true;
  private phase = 0;
  private prevSample = 0;
  private monoScratch = new Float32Array(128);
  private frameBuffer: Float32Array;
  private framePos = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const opts = (options?.processorOptions ?? {}) as WorkletProcessorOptions;
    this.targetSampleRate = opts.targetSampleRate ?? 16000;
    this.frameSamples = opts.frameSamples ?? 320; // 20ms at 16kHz
    this.ratio = sampleRate / this.targetSampleRate;
    this.passthrough = Math.abs(this.ratio - 1) < 1e-4;
    this.frameBuffer = new Float32Array(this.frameSamples);

    this.port.onmessage = (event: MessageEvent<{type?: string}>) => {
      if (event.data?.type === 'STOP') {
        this.active = false;
      }
    };
  }

  override process(inputs: Float32Array[][]): boolean {
    if (!this.active) {
      return false;
    }

    const inputChannels = inputs[0];
    if (!inputChannels || inputChannels.length === 0) {
      return true;
    }

    const numChannels = inputChannels.length;
    const frameLength = inputChannels[0].length;
    if (frameLength === 0) {
      return true;
    }

    // Downmix multi-channel input to mono
    if (this.monoScratch.length < frameLength) {
      this.monoScratch = new Float32Array(frameLength);
    }
    const mono = this.monoScratch;
    if (numChannels === 1) {
      mono.set(inputChannels[0]);
    } else {
      const invChannels = 1 / numChannels;
      for (let i = 0; i < frameLength; i++) {
        let sum = 0;
        for (let ch = 0; ch < numChannels; ch++) {
          sum += inputChannels[ch][i];
        }
        mono[i] = sum * invChannels;
      }
    }

    // Downsample to targetSampleRate with continuous linear interpolation
    if (this.passthrough) {
      for (let i = 0; i < frameLength; i++) {
        this.pushDownsampledSample(mono[i]);
      }
    } else {
      const lastIndex = frameLength - 1;
      while (this.phase < lastIndex) {
        const i0 = Math.floor(this.phase);
        const frac = this.phase - i0;
        const s0 = i0 < 0 ? this.prevSample : mono[i0];
        const s1 = mono[i0 + 1];
        this.pushDownsampledSample(s0 + (s1 - s0) * frac);
        this.phase += this.ratio;
      }
      this.prevSample = mono[lastIndex];
      this.phase -= frameLength;
    }

    return true;
  }

  private pushDownsampledSample(sample: number): void {
    this.frameBuffer[this.framePos++] = sample;
    if (this.framePos < this.frameSamples) {
      return;
    }

    let sumSq = 0;
    for (let i = 0; i < this.frameSamples; i++) {
      const v = this.frameBuffer[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.frameSamples);

    const transferFrame = this.frameBuffer;
    this.frameBuffer = new Float32Array(this.frameSamples);
    this.framePos = 0;

    this.port.postMessage(
      {
        type: 'PCM_FRAME',
        pcm: transferFrame,
        rms,
      },
      [transferFrame.buffer],
    );
  }
}

registerProcessor('audio-capture-processor', AudioCaptureProcessor);
