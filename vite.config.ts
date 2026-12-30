import { release } from "node:os";
import { defineConfig } from "vite-plus";
import { localWorkerDevPlugin } from "./src/worker/local-dev.ts";

const isGvisor = release().toLowerCase().includes("gvisor");
const isSandboxedRuntime = isGvisor || Boolean(process.env.APPLET_ID || process.env.K_SERVICE);

export default defineConfig(async ({ command }) => {
  const plugins =
    command === "serve" && isSandboxedRuntime
      ? [localWorkerDevPlugin()]
      : [
          (await import("@cloudflare/vite-plugin")).cloudflare({
            types: {
              includeRuntime: !isSandboxedRuntime,
            },
          }),
        ];

  return {
    plugins,
    build: {
      target: "esnext",
      cssTarget: "esnext",
    },
    server: {
      host: "0.0.0.0",
      port: 3000,
      strictPort: true,
      allowedHosts: true,
    },
    preview: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
    },
    fmt: {
      semi: true,
      singleQuote: false,
      tabWidth: 2,
      printWidth: 100,
      trailingComma: "all",
      ignorePatterns: [".cloudflare/**", "dist/**", "README.md"],
    },
    lint: {
      ignorePatterns: [".cloudflare/**", "dist/**"],
      options: {
        typeAware: true,
        typeCheck: true,
      },
    },
  };
});
