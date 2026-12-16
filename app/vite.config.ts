import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// One SPA, two lazily loaded apps (/webmail, /admin) so each page only
// downloads (and applies the CSS of) the app it shows.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: "public",
  build: { outDir: "dist/web", emptyOutDir: true, sourcemap: true },
  server: {
    port: 5173,
    // `npm run dev:server` serves the API on :8080.
    proxy: { "/api": "http://localhost:8080" },
  },
});
