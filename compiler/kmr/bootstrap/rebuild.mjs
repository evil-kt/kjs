// The stage needs read access only. Its parent captures the requested module.
import { buildModule } from "./inputs.mjs"
import { compileKotlin } from "./kjs-kmr.mjs"

process.stdout.write(buildModule(import.meta.dirname, compileKotlin, process.argv[2] ?? "backend"))
