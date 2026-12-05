import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
export default defineConfig(({ mode }) => {
  const port = process.env.PORT ?? loadEnv(mode, root, 'PORT').PORT ?? '3001';
  return {
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:' + port } },
    esbuild: { jsx: 'automatic' },
  };
});
