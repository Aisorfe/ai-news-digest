import { ConfigProvider } from 'antd';
import 'antd/dist/reset.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthenticatedApp } from './auth';
import './feed.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root element');

createRoot(root).render(
  <StrictMode>
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: '#315ee9',
          colorText: '#17243b',
          colorTextSecondary: '#566984',
          colorBorder: '#dce4f1',
          borderRadius: 9,
          fontFamily:
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        components: {
          Menu: {
            darkItemBg: '#111f37',
            darkItemSelectedBg: '#244480',
            darkItemHoverBg: '#1b3155',
            darkItemColor: '#c4d2ec',
            itemMarginInline: 0,
          },
        },
      }}
    >
      <AuthenticatedApp />
    </ConfigProvider>
  </StrictMode>,
);
