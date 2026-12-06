import {copyFileSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build, type Plugin} from 'vite';
import {defineConfig} from 'vitest/config';

const rootDir = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(rootDir, 'dist');

function extensionBundlePlugin(): Plugin {
  return {
    name: 'extension-bundle-plugin',
    apply: 'build',
    async closeBundle() {
      mkdirSync(distDir, {recursive: true});

      // Copy manifest and static HTML/CSS entry shells into dist/
      copyFileSync(
        resolve(rootDir, 'manifest.json'),
        resolve(distDir, 'manifest.json'),
      );
      copyFileSync(
        resolve(rootDir, 'src/popup/popup.html'),
        resolve(distDir, 'popup.html'),
      );
      copyFileSync(
        resolve(rootDir, 'src/popup/popup.css'),
        resolve(distDir, 'popup.css'),
      );
      copyFileSync(
        resolve(rootDir, 'src/offscreen/offscreen.html'),
        resolve(distDir, 'offscreen.html'),
      );

      // Build self-contained IIFE bundles with zero external imports
      const standaloneEntries: Array<{
        name: string;
        entry: string;
        fileName: string;
      }> = [
        {
          name: 'LangSubContent',
          entry: resolve(rootDir, 'src/content/content.ts'),
          fileName: 'content.js',
        },
        {
          name: 'LangSubAudioWorklet',
          entry: resolve(rootDir, 'src/offscreen/audio-processor.worklet.ts'),
          fileName: 'audio-processor.worklet.js',
        },
      ];

      for (const target of standaloneEntries) {
        await build({
          configFile: false,
          publicDir: false,
          logLevel: 'warn',
          build: {
            outDir: distDir,
            emptyOutDir: false,
            sourcemap: false,
            target: 'es2022',
            lib: {
              entry: target.entry,
              name: target.name,
              formats: ['iife'],
              fileName: () => target.fileName,
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });
      }
    },
  };
}

export default defineConfig({
  publicDir: 'public',
  plugins: [extensionBundlePlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        background: resolve(rootDir, 'src/background/background.ts'),
        offscreen: resolve(rootDir, 'src/offscreen/offscreen.ts'),
        popup: resolve(rootDir, 'src/popup/popup.ts'),
      },
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
