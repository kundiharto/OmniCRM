import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/public': api,
      '/docs/api': api,
      '/widget': api,
      '/livechat': api,
      '/tracker': api,
      '/hooks': api,
      '/socket.io': { target: api, ws: true },
    },
  },
});
