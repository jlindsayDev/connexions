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
      // Omit `id` for a clean start (`cf deploy` auto-provisions this database),
      // or set `id: "<your-d1-uuid>"` after running `cf d1 create --name connexions`.
      DB: bindings.d1({
        name: "connexions",
      }),
    },
  },
});
