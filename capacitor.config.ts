import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.buddyride.app',
  appName: 'BuddyRide',
  webDir: 'dist',
  // FIXED: Removed server.url - was forcing APK to load live https://www.buddyride.co.za and ignoring bundled dist/
  // That meant: no internet = blank app, site down = app down, local builds did nothing until Vercel deploy.
  // For dev live-reload only, temporarily add back:
  // server: { url: 'http://192.168.x.x:5173', cleartext: true }
  server: {
    // FIXED: Was cleartext: true - allowed HTTP, Play Store flags it
    cleartext: false,
    androidScheme: 'https',
  },
  backgroundColor: '#0066FF',
  android: {
    allowMixedContent: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#0066FF',
      showSpinner: false,
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#0066FF',
      overlaysWebView: false,
    },
  },
};

export default config;