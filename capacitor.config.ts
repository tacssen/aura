import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.aura.companion',
  appName: 'Aura',
  webDir: 'dist',
  backgroundColor: '#0D0D0D',
  android: {
    allowMixedContent: true,
    backgroundColor: '#0D0D0D'
  }
};

export default config;
