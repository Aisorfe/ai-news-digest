import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TamaguiProvider } from 'tamagui';
import { AuthenticatedApp } from './auth';
import { tamaguiConfig } from './tamagui.config';
import './feed.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root element');

createRoot(root).render(
  <StrictMode>
    <TamaguiProvider config={tamaguiConfig} defaultTheme="dark">
      <AuthenticatedApp />
    </TamaguiProvider>
  </StrictMode>,
);
import '@fontsource-variable/inter';
