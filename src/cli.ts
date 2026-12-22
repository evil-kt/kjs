import { build } from "./build.js"

const [project = "example", ...extra] = process.argv.slice(2)
if (extra.length || project.startsWith("-")) {
  console.log("Usage: npm run build -- [project-directory]")
  if (extra.length || project !== "--help") process.exitCode = 1
} else {
  try {
    await build(project)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
