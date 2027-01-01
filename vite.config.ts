import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';

const { version } = JSON.parse(readFileSync('./package.json', 'utf8'));

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Sprint Command',
        short_name: 'Sprint',
        description: '84-day freelance execution console',
        theme_color: '#262624',
        background_color: '#262624',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,ico}'],
        globIgnores: ['**/pdf-*.js'], // The bundled PDF parser and worker load on demand.
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/rest\/v1(?:[/?]|$)/],
        importScripts: ['remove-legacy-rest-cache.js'],
      },
    }),
  ],
  build: { target: 'es2020', sourcemap: false },
  server: { host: true },
  preview: { host: true, port: 4173, strictPort: true, allowedHosts: true },
});
