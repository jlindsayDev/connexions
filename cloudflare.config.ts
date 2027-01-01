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
        "/wordle/*",
        "/bonus/*",
        "/four-by-three/*",
        "/stats/*",
        "/auth/*",
        "/user/*",
        "/sync",
        "/fetch_all",
      ],
    },
    triggers: [triggers.scheduled({ schedule: "0 14 * * *" })],
    env: {
      // Omit `id` for a clean start (`cf deploy` auto-provisions this database),
      // or set `id: "<your-d1-uuid>"` after running `cf d1 create --name connexions`.
      DB: bindings.d1({
        name: "connexions",
      }),
    },
    observability: {
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
      },
    },
  },
});
