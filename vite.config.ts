import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react({ jsxImportSource: "/src/jsx" })], // Apple emoji in all text, see src/jsx/jsx-runtime.ts
  // the rust crypto package loads its .wasm via new URL(..., import.meta.url); pre-bundling breaks that
  optimizeDeps: { exclude: ["@matrix-org/matrix-sdk-crypto-wasm"] },
  // voice typing's microphone worklet stays a file: inlined it would be a data: URL, which the CSP doesn't run
  build: { assetsInlineLimit: (file) => (file.endsWith(".worklet.js") ? false : undefined) },
});
