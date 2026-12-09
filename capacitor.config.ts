import type { CapacitorConfig } from '@capacitor/cli';

const allowInsecureMobileDev = process.env.VOW_ALLOW_INSECURE_MOBILE_DEV === 'true';

const config: CapacitorConfig = {
  // Provisional identifier: confirm the final reverse-DNS id before first store release.
  appId: 'com.vow.app',
  appName: 'Vow',
  webDir: 'dist',
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    cleartext: allowInsecureMobileDev
  },
  ios: {
    // Match the native WKWebView backing surface to Vow's dark app canvas.
    // This colors the exposed safe-area/window surface without changing layout insets.
    backgroundColor: '#0B0C10'
  },
  android: {
    allowMixedContent: allowInsecureMobileDev
  }
};

export default config;
