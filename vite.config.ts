import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Pocket Perps — Drift mainnet live data + paper trading (mobile-first).
export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the demo from /<repo>/ — base is set at build time via
  // env, defaulting to '/' for local preview.
  base: process.env.PAGES_BASE || '/',
  define: {
    'process.env': {},
    global: 'globalThis',
  },
  resolve: {
    alias: {
      buffer: 'buffer',
      // node-cache (used by @drift-labs/sdk) does require('events') and extends
      // events.EventEmitter. Vite does not polyfill Node built-ins for the
      // browser build, so resolve 'events' to the npm polyfill explicitly.
      // Without this the app crashes at startup: "Class extends value
      // undefined is not a constructor or null".
      events: 'events',
    },
  },
  optimizeDeps: {
    include: ['buffer', '@drift-labs/sdk', '@solana/web3.js'],
    esbuildOptions: {
      define: { global: 'globalThis' },
    },
  },
  build: {
    target: 'es2020',
    commonjsOptions: { transformMixedEsModules: true },
  },
});
