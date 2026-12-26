import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";
import { zodoPublicSite } from "../corporate-site/vite-public-site.mjs";

process.env.BROWSERSLIST_IGNORE_OLD_DATA = "1";

export default defineConfig(() => ({
  server: {
    host: "::",
    port: 8080,

    // Add this proxy section 👇👇👇
    proxy: {
      "/api": {
        target: "http://localhost:3000", // your backend
        changeOrigin: true,
        secure: false,
      },
    },

    allowedHosts: [
      "63e2a783-f40f-4008-b9fb-51a1239414b4-00-10gdgnkdug5zu.worf.replit.dev",
      "localhost",
      "127.0.0.1",
    ],
  },

  plugins: [zodoPublicSite(), react()],

  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        assetFileNames: (asset) => asset.name?.endsWith("pdf.worker.min.mjs")
          ? "assets/pdf.worker.min-[hash].js"
          : "assets/[name]-[hash][extname]",
      },
    },
  },

  // The workflows set VITE_API_URL to the live API for the build. Tests must never call it.
  test: { env: { VITE_API_URL: "http://localhost:3000" } },

  resolve: {
    alias: [
      { find: "zod", replacement: path.resolve(import.meta.dirname, "./node_modules/zod") },
      { find: /^@contracts\/(.+)$/, replacement: path.resolve(import.meta.dirname, "../packages/contracts/$1.ts") },
      { find: "@contracts", replacement: path.resolve(import.meta.dirname, "../packages/contracts/index.ts") },
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
    ],
  },
}));
