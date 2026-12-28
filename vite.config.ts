import { release } from "node:os";
import { defineConfig } from "vite-plus";
import { localWorkerDevPlugin } from "./src/worker/local-dev.ts";

const isGvisor = release().toLowerCase().includes("gvisor");

export default defineConfig(async ({ command }) => {
  const plugins =
    command === "serve" && isGvisor
      ? [localWorkerDevPlugin()]
      : [
          (await import("@cloudflare/vite-plugin")).cloudflare({
            types: {
              includeRuntime: !isGvisor,
            },
          }),
        ];

  return {
    plugins,
    server: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
    },
    preview: {
      host: "0.0.0.0",
      port: 3000,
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
