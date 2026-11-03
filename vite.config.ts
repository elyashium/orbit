import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: { "/api": "http://127.0.0.1:8787" },
    // Runtime data and brand folders aren't app code: watching them is wasteful and, on Windows,
    // can crash the watcher when another program locks a file there.
    watch: { ignored: ["**/.data/**", "**/candidate/**", "**/dist/**"] },
  },
});
