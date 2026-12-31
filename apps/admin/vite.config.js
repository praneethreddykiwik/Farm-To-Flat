import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Admin web panel dev server. Proxies /api to the local backend so the panel and API share an origin
// in development (no CORS juggling).
// Where /api goes. The local API by default; the admin page sweep (e2e/admin) starts an API of its
// own on another port and points this at it. A dev-server setting only: it is not part of the build.
const apiTarget = process.env.ADMIN_API_PROXY || 'http://localhost:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  // `vite preview` serves the production build, and it needs the same proxy: without it the built
  // panel calls the API cross-origin, which the dev CORS config (origin "*", no credentials) fails.
  // Same-origin here means previewing a real build behaves exactly like `vite dev`.
  preview: {
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
});
