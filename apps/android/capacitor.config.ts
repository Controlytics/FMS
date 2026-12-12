import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.digilog.filtermanagement',
  appName: 'FMS',
  webDir: '../web/dist',
  android: {
    // FE-01 (2026-12-10): https only, no http content inside the app.
    allowMixedContent: false,
    // INF-04 (2026-12-10): chrome://inspect could attach to the signed-in app over
    // USB and read its session. Off, also in a debug build, unless the developer
    // building it sets FMS_WEBVIEW_DEBUG=1 for `npx cap copy` (never for a tablet).
    webContentsDebuggingEnabled: process.env.FMS_WEBVIEW_DEBUG === '1',
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
