// Source checkout bootstrap. The published CLI has its own pinned lock.
// Use the same package layout and content-addressed cache in both cases.
import { packRuntimes } from "./runtime-release.mjs"
export const { stdlib } = await packRuntimes({only:"stdlib"})
