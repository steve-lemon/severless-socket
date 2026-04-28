import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

function fromRoot(path: string): string {
  return fileURLToPath(new URL(path, import.meta.url));
}

export default defineConfig({
  root: "web",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true
  },
  preview: {
    host: "127.0.0.1",
    port: 4173
  },
  resolve: {
    alias: [
      { find: "serverless-socket/client-v1", replacement: fromRoot("./src/client-v1/index.ts") },
      { find: "serverless-socket/client-v2", replacement: fromRoot("./src/client-v2/index.ts") },
      { find: "serverless-socket/client", replacement: fromRoot("./src/client/index.ts") },
      { find: "serverless-socket/core", replacement: fromRoot("./src/core/index.ts") },
      { find: "serverless-socket/domain", replacement: fromRoot("./src/domain/index.ts") },
      { find: "serverless-socket", replacement: fromRoot("./src/index.ts") }
    ]
  },
  build: {
    outDir: "../dist-web",
    emptyOutDir: true
  }
});
