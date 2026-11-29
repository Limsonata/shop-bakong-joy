// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config/dist/index.js";
import path from "path";
import { fileURLToPath } from "url";
import type { Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const asyncHooksPolyfill = path.resolve(__dirname, "src/polyfills/async_hooks.ts");

/**
 * Browser only: swap node:async_hooks for the polyfill. The server must keep
 * Node's real AsyncLocalStorage, which keeps each request's data separate;
 * the polyfill has one shared slot, so overlapping requests could read each
 * other's headers.
 */
const clientAsyncHooksPolyfill: Plugin = {
  name: "client-async-hooks-polyfill",
  enforce: "pre",
  resolveId(id) {
    if (id === "node:async_hooks" && this.environment?.name === "client") {
      return asyncHooksPolyfill;
    }
    return null;
  },
};

export default defineConfig({
  nitro: {
    preset: "vercel",
    output: {
      dir: ".vercel/output",
      serverDir: ".vercel/output/functions/__server.func",
      publicDir: ".vercel/output/static",
    },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  vite: {
    build: {
      chunkSizeWarningLimit: 1000,
    },
    server: {
      allowedHosts: [".ngrok-free.app", ".ngrok-free.dev", ".ngrok.io"],
    },
    optimizeDeps: {
      include: [
        "@supabase/supabase-js",
        "@tanstack/react-query",
        "@tanstack/react-router",
        "@tanstack/react-start",
        "@radix-ui/react-checkbox",
        "@radix-ui/react-dropdown-menu",
        "@radix-ui/react-label",
        "@radix-ui/react-select",
        "@radix-ui/react-slider",
        "@radix-ui/react-tabs",
        "@radix-ui/react-slot",
        "lucide-react",
        "qrcode.react",
        "sonner",
        "zod",
        "zustand",
        "zustand/middleware",
      ],
      esbuildOptions: {
        alias: {
          "node:async_hooks": asyncHooksPolyfill,
        },
      },
    },
    plugins: [clientAsyncHooksPolyfill],
  },
});
