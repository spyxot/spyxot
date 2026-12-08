import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The UI is served by `spyxot serve` from dist/ui. For UI development, run `spyxot serve --port 4810`
// in a workspace and `npx vite --config ui/vite.config.ts`: /api is proxied to it.
export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  plugins: [react()],
  build: {
    outDir: path.resolve(import.meta.dirname, "../dist/ui"),
    emptyOutDir: true,
    sourcemap: true,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        designSystem: path.resolve(import.meta.dirname, "design-system.html"),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4810",
        changeOrigin: true,
        // The server only accepts writes from its own origin. The dev page lives on :5173, so present the
        // proxied request as coming from the API's origin; the server's same-origin guard stays untouched.
        configure: (proxy) => proxy.on("proxyReq", (req) => req.getHeader("origin") && req.setHeader("origin", "http://127.0.0.1:4810")),
      },
    },
  },
});
