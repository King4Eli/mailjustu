// Bundles the three server entrypoints into self-contained ESM files, so
// the runtime image needs no node_modules at all.
import { build } from "esbuild";

await build({
  entryPoints: {
    main: "src/server/main.ts",
    worker: "src/server/worker.ts",
    migrate: "src/server/migrate.ts",
  },
  outdir: "dist/server",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  legalComments: "none",
  // Some CommonJS dependencies call require() on node builtins.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: "info",
});
