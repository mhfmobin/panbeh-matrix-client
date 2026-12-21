import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "ir.panbeh.app",
  appName: "Panbeh",
  webDir: "dist",
  // https://localhost: a secure origin, so WebCrypto/IndexedDB behave as on the web
  android: { allowMixedContent: false },
  server: { androidScheme: "https" },
  // the page scrolls only inside itself; the app answers its own notifications (Notifier.swift)
  ios: { contentInset: "never", scrollEnabled: false, handleApplicationNotifications: false },
};

export default config;
