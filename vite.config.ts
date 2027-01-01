import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Sprint Command',
        short_name: 'Sprint',
        description: 'Day-by-day execution tracker for the 84-day Shopify freelance sprint.',
        theme_color: '#171310',
        background_color: '#171310',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
      },
    }),
  ],
  base: './',
  // The sandbox preview is served under a proxied host name, so the host allowlist must accept it.
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
