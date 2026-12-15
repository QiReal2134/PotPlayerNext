import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    fs: { allow: [".", "../formats"] },
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: ["es2022", "edge111"],
    minify: "esbuild",
    sourcemap: false,
  },
});
