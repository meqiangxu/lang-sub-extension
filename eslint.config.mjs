import {defineConfig} from 'eslint/config';
import gtsConfig from 'gts';

export default defineConfig([
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'public/**',
      '**/*.d.ts',
    ],
  },
  ...gtsConfig,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
    },
  },
  {
    files: ['src/offscreen/audio-processor.worklet.ts'],
    rules: {
      // Worklet runs in AudioWorkletGlobalScope; `registerProcessor` and `sampleRate` are ambient globals
      'no-undef': 'off',
    },
  },
]);
