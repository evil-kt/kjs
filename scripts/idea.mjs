// The npm CLI and development tests use the same isolated IDEA launcher.
// Workspace examples resolve the CLI through a symlink and skip npm pack.
import { prepareKmr } from "./prepare-kmr.mjs"
if (!process.argv.includes("--installed")) await prepareKmr()
if (process.argv[2]?.startsWith("run")) {
  const {buildLanguage}=await import("./language-runtime.mjs")
  await buildLanguage()
}
await import("../tool/idea-launch.mjs")
