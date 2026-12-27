import { release } from "node:os";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { localWorkerDevPlugin } from "./src/worker/local-dev.ts";

const isGvisor = release().toLowerCase().includes("gvisor");

export default defineConfig(({ command }) => ({
  plugins:
    command === "serve" && isGvisor
      ? [localWorkerDevPlugin()]
      : [
          cloudflare({
            types: {
              includeRuntime: !isGvisor,
            },
          }),
        ],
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
}));
