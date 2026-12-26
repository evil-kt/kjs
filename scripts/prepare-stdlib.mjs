// Source checkouts build the same runtime that the npm release packages.
import { packRuntimes } from "./runtime-release.mjs"
export const { stdlib } = await packRuntimes({only:"stdlib"})
