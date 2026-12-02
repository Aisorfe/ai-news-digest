import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, root, 'PORT');
  const proxy = {
    '/api/': {
      target: `http://127.0.0.1:${PORT}`,
      rewrite: (path: string) => path.slice('/api'.length),
    },
  };

  return {
    server: { proxy },
    preview: { proxy },
  };
});
