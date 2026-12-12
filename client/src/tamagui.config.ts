import { defaultConfig } from '@tamagui/config/v6';
import { createTamagui } from 'tamagui';

export const eventPalette = {
  background: '#1c1c1c',
  border: '#383838',
  text: '#f5f5f5',
  muted: '#b3b3b3',
  accent: '#22c55e',
};

export const tamaguiConfig = createTamagui({
  ...defaultConfig,
  fonts: {
    ...defaultConfig.fonts,
    body: { ...defaultConfig.fonts.body, family: 'Inter Variable' },
    heading: { ...defaultConfig.fonts.heading, family: 'Inter Variable' },
  },
});
