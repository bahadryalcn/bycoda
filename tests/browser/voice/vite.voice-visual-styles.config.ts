import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { paneHostFixture } from "../support/paneHost";
const mock = fileURLToPath(new URL("./voice-visual-styles-mocks.ts", import.meta.url));
export default defineConfig({
  // This isolated fixture must not crawl every application HTML entrypoint.
  optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "react/jsx-runtime"] },
  plugins: [
    paneHostFixture(),
    react(),
    {
      name: "bounded-voice-fixture-css",
      enforce: "pre",
      transform(code, id) {
        if (id.replaceAll("\\", "/").endsWith("/src/styles/index.css"))
          return code
            .replace(
              '@import "tailwindcss" source("..");',
              '@import "tailwindcss" source(none);\n@source "../shared/ui";\n@source "../features/voice";\n@source "../features/assistant";\n@source "../features/sessions/ui/QuestionForm.tsx";',
            )
            .replaceAll(/@source "\.\.\/\.\.\/node_modules[^;]+;/g, "");
      },
    },
    tailwindcss(),
  ],
  resolve: {
    alias: [
      "localVoice",
      "localVoiceClient",
      "voiceConversation",
      "voiceLocalTalker",
      "useVoiceTalker",
      "sessionsStore",
      "assistantClient",
      "voiceHistoryTransport",
      "assistantHostRead",
    ].map((name) => ({
      find: new RegExp(`(?:.*\\/)${name}$`),
      replacement: mock,
    })),
  },
  build: {
    outDir: "temp/build/voice-visual-styles",
    emptyOutDir: false,
    rolldownOptions: {
      input: [
        "tests/browser/voice/presented-catalog.html",
        "tests/browser/voice/voice-visual-styles.html",
        "tests/browser/voice/voice-overlay.html",
        "tests/browser/voice/voice-native-menu.html",
      ],
    },
  },
  server: { host: "127.0.0.1", port: 1497, strictPort: true },
  preview: { host: "127.0.0.1", port: 1497, strictPort: true },
});
