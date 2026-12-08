import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import pkg from './package.json' with { type: 'json' };

// In development the SPA is served by Vite and the API by `librebooks serve`
// (default port 8740); everything under /api is proxied there.
const api = process.env.LIBREBOOKS_API ?? 'http://127.0.0.1:8740';

export default defineConfig({
  plugins: [react()],
  // The web UI's own version, sent with feedback (src/feedback/FeedbackMode.tsx).
  define: { __LIBREBOOKS_VERSION__: JSON.stringify(pkg.version) },
  resolve: {
    alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5740,
    strictPort: true,
    proxy: {
      '/api': { target: api, changeOrigin: false, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2023',
    rolldownOptions: {
      output: {
        // Libraries in their own chunks: they change less often than the app,
        // so an update re-downloads only what changed. Anything else a window
        // uses is left to automatic splitting, so it loads with that window.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\/](react|react-dom|scheduler|react-router)[\/]/, priority: 30 },
            { name: 'mantine', test: /node_modules[\/](@mantine[\/](core|hooks)|@floating-ui|react-remove-scroll|react-number-format|react-textarea-autosize|clsx|tabbable|use-sidecar|use-callback-ref|react-style-singleton|get-nonce|detect-node-es|tslib)[\/]/, priority: 20 },
            { name: 'tanstack', test: /node_modules[\/]@tanstack[\/]/, priority: 20 },
            // Icons are tiny: one chunk beats dozens of 300-byte requests.
            { name: 'icons', test: /node_modules[\/]@tabler[\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
