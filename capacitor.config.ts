import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.newaibo.app',
  appName: 'Aibo',
  webDir: 'dist-pages',
  android: {
    allowMixedContent: false,
    backgroundColor: '#1c1922',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
