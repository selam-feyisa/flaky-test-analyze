import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    allowedHosts: true,
    strictPort: false,
    proxy: { "/api": "http://localhost:3001" },
  },
  test: {
    environment: "node",
    // demo-project contains deliberately flaky tests; run it with scripts/run-tests.mjs instead
    exclude: ["demo-project/**", "node_modules/**", "dist/**"],
  },
});
