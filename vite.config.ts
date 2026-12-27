import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { intentMiddleware } from "./server/middleware";

/**
 * Serves POST /api/intent (natural-language → commands via Gemini) from the
 * Vite dev and preview servers. GEMINI_API_KEY is read from .env.local on the
 * server only; it is never bundled into browser code (only VITE_-prefixed
 * variables are).
 */
function intentApi(): Plugin {
  let getEnv: () => Record<string, string> = () => ({});
  return {
    name: "voice-canvas-intent-api",
    configResolved(config) {
      getEnv = () => loadEnv(config.mode, config.root, "");
      const env = getEnv();
      config.logger.info(
        env.GEMINI_API_KEY?.trim()
          ? `  ➜  Intent API: Gemini (${env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite"}) at /api/intent`
          : "  ➜  Intent API: GEMINI_API_KEY not set (add it to .env.local); using rules only",
      );
    },
    configureServer(server) {
      server.middlewares.use(intentMiddleware(() => getEnv()));
    },
    configurePreviewServer(server) {
      server.middlewares.use(intentMiddleware(() => getEnv()));
    },
  };
}

export default defineConfig(({ command }) => ({
  // Relative in production so the built site works from any folder (GitHub Pages serves it under /<repo>/).
  base: command === "build" ? "./" : "/",
  plugins: [react(), intentApi()],
  test: { environment: "node", include: ["src/**/*.test.ts", "server/**/*.test.ts"] },
}));
