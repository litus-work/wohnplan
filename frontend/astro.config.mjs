import { defineConfig } from "astro/config";

// In development the Django API runs on :8000; in production Caddy routes /api and /media.
export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || "http://localhost:4321",
  vite: {
    server: {
      proxy: {
        "/api": "http://127.0.0.1:8000",
        "/media": "http://127.0.0.1:8000",
      },
    },
  },
});
