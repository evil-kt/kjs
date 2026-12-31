import { compileModule } from "./compiler.mjs"
import { inputs } from "./inputs.mjs"

const {sources,libs} = inputs(import.meta.dirname)
process.stdout.write(compileModule(sources, "kmr-compiler", libs, false))
