import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, root, 'PORT');
  // Tamagui reads optional build flags in both app code and optimized dependencies.
  const browserDefines = { 'process.env': '{}' };
  const proxy = {
    '/api/': {
      target: `http://127.0.0.1:${PORT}`,
      rewrite: (path: string) => path.slice('/api'.length),
    },
  };

  return {
    define: browserDefines,
    optimizeDeps: {
      rolldownOptions: { transform: { define: browserDefines } },
    },
    server: { proxy },
    preview: { proxy },
  };
});
