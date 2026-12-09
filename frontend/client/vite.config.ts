import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the NewJobDay server runs on :4321; API calls are forwarded to it.
const server = 'http://localhost:4321';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  return {
    // Default /app/ for monolith server; set VITE_BASE=/ when deploying on Cloudflare Pages subdomain.
    base: env.VITE_BASE || '/app/',
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: { '/api': server, '/healthz': server },
    },
  };
});
