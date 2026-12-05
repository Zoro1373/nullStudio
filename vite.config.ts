import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const devPort = Number(process.env.VITE_PORT || 5173);
const backendPort = Number(process.env.PORT || 3000);
const backendHttpTarget = `http://127.0.0.1:${backendPort}`;
const backendWsTarget = `ws://127.0.0.1:${backendPort}`;

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: 'NullStudio',
        short_name: 'NullStudio',
        description: 'High-Performance Offline-First Collaborative Canvas with CRDT & Telemetry',
        theme_color: '#0f172a',
        background_color: '#080c16',
        display: 'standalone',
        icons: [
          {
            src: '/icon.svg',
            sizes: '192x192 512x512',
            type: 'image/svg+xml',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/uploads\//, /^\/ws(\/|$)/, /^\/socket\.io\//, /^ws:/, /^wss:/]
      }
    })
  ],
  worker: {
    format: 'es'
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    emptyOutDir: true
  },
  server: {
    port: devPort,
    proxy: {
      '/api': {
        target: backendHttpTarget,
        changeOrigin: true
      },
      '/uploads': {
        target: backendHttpTarget,
        changeOrigin: true
      },
      '/ws': {
        target: backendWsTarget,
        ws: true,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ws/, '')
      }
    }
  }
});
