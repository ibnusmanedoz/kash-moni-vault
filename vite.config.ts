import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Modes:
//   vite build --mode extension  -> dist-extension/ (Chrome MV3, manifest copied from extension/)
//   vite build --mode android    -> dist/ (Capacitor webDir)
// Browser dev server only: KMV_SESSION_MINUTES lengthens the unlock session for long local testing.
// The extension and Android builds always use the fixed 5 minutes.
const devMinutes = Number(process.env.KMV_SESSION_MINUTES);

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: './',
  define: {
    __PLATFORM__: JSON.stringify(mode === 'extension' ? 'extension' : mode === 'android' ? 'android' : 'web-dev'),
    __APP_VERSION__: JSON.stringify(pkg.version),
    __DEV_SESSION_MINUTES__: JSON.stringify(
      mode !== 'extension' && mode !== 'android' && Number.isFinite(devMinutes) && devMinutes > 0 ? devMinutes : 5,
    ),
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
