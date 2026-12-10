import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // FIXED: Was './' — breaks /driver/bundle?bundle_payment=verify reload.
  // Browser looked for /driver/assets/... instead of /assets/... = white page + "Expected JS but got text/html".
  // Capacitor serves from https://localhost, NOT file://, so '/' works on phone + web.
  base: '/',
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
  worker: {
    format: 'es'
  },
  define: {
    global: 'globalThis'
  },
  optimizeDeps: {
    exclude: ['@capacitor/core', '@capacitor/status-bar']
  },
  build: {
    chunkSizeWarningLimit: 1500,
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('leaflet')) return 'leaflet-vendor'
            if (id.includes('mapbox-gl')) return 'mapbox-vendor'
            if (id.includes('maplibre')) return 'maplibre-vendor'
            if (id.includes('supabase')) return 'supabase-vendor'
            return 'vendor'
          }
        }
      }
    }
  }
})