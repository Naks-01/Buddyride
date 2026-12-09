import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // FIXED: Was default base '/' - Capacitor / file:// build loads index.html from file system, '/assets/...' 404s, app shows blank white screen on device. Now relative.
  base: './',
  server: {
    // FIXED: Was no host/port - couldn't test on real phone on LAN (Polokwane device). Now host true, port 5173.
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
    // FIXED: Was global: {} - replaced global with empty object, libraries checking `global.process` / `global.Buffer` broke. Now globalThis.
    global: 'globalThis'
  },
  optimizeDeps: {
    exclude: ['@capacitor/core', '@capacitor/status-bar']
  },
  build: {
    chunkSizeWarningLimit: 1500,
    // FIXED: Was no target - default is old browsers, larger bundle + no modern syntax. Now es2020 for mobile.
    target: 'es2020',
    sourcemap: false,
    // FIXED: Was commonjsOptions.include: [/node_modules/] - forced ALL node_modules through CommonJS transform, slow build + broke pure ESM libs. Removed, Vite handles ESM by default.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('leaflet')) return 'leaflet-vendor'
            if (id.includes('mapbox-gl')) return 'mapbox-vendor'
            if (id.includes('maplibre')) return 'maplibre-vendor'
            if (id.includes('supabase')) return 'supabase-vendor'
            // FIXED: Was 'react-vendor' and 'router-vendor' separate from 'vendor' - they import each other, caused "Circular chunk: vendor -> react-vendor -> vendor" warning. Now React + Router go in the same 'vendor' chunk, no circle.
            return 'vendor'
          }
        }
      }
    }
  }
})