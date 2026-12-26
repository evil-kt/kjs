// The experimental compiler must not invoke the release-only stdlib
// exporter, even on a fresh source checkout. Pin the same runtime as the
// published CLI. The installed CLI already has its own runtime lock.
import { readFileSync } from "node:fs"
export const stdlib = process.env.KJS_STOCK_COMPILER==="1"
  ? JSON.parse(readFileSync(new URL("./stock-stdlib.lock.json",import.meta.url),"utf8"))
  : (await (await import("./runtime-release.mjs")).packRuntimes({only:"stdlib"})).stdlib
