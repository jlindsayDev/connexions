import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "connexions",
    compatibilityDate: "2026-09-05",
    entrypoint: "./src/worker/index.ts",
    assets: {
      notFoundHandling: "404-page",
      runWorkerFirst: [
        "/puzzles/*",
        "/bonus/*",
        "/four-by-three/*",
        "/stats/*",
        "/sync",
        "/fetch_all",
      ],
    },
    triggers: [triggers.scheduled({ schedule: "0 14 * * *" })],
    env: {
      DB: bindings.d1({
        name: "connexions",
        id: "4fbf6d1e-ca1d-4db9-ae65-0c5e21f2712d",
      }),
    },
  },
});
