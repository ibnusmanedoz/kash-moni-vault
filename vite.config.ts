import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Modes:
//   vite build --mode extension  -> dist-extension/ (Chrome MV3, manifest copied from extension/)
//   vite build --mode android    -> dist/ (Capacitor webDir)
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: './',
  define: {
    __PLATFORM__: JSON.stringify(mode === 'extension' ? 'extension' : mode === 'android' ? 'android' : 'web-dev'),
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  publicDir: mode === 'extension' ? 'extension' : 'public',
  build: {
    outDir: mode === 'extension' ? 'dist-extension' : 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // MV3 forbids inline scripts; keep every chunk a separate file.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'node',
    testTimeout: 30000,
  },
}));
