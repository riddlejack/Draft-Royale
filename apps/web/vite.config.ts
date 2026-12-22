import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// `vite build` makes the app; `vite build --ssr` makes the copy the server draws pages with, in one file beside it.
export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react()],
  build: isSsrBuild
    ? { outDir: "dist-server", copyPublicDir: false, minify: false, rollupOptions: { input: fileURLToPath(new URL("src/site/server.tsx", import.meta.url)), output: { format: "cjs", inlineDynamicImports: true, entryFileNames: "pages.cjs" } } }
    : { manifest: true, rollupOptions: { output: { manualChunks: (id) => /\/node_modules\/(react|react-dom|scheduler)\//.test(id) ? "react" : undefined } } },
  ...(isSsrBuild ? { ssr: { noExternal: true as const }, define: { "process.env.NODE_ENV": '"production"' } } : {}),
  resolve: {
    alias: {
      "@draft-royale/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
    },
  },
  server: {
    proxy: {
      "/api": process.env.API_URL ?? "http://localhost:4141",
      "/og": process.env.API_URL ?? "http://localhost:4141",
    },
  },
  preview: {
    proxy: {
      "/api": process.env.API_URL ?? "http://localhost:4141",
      "/og": process.env.API_URL ?? "http://localhost:4141",
    },
  },
}));
