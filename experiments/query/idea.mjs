// Both demos now use the same K2 and project importer as npm consumers.
const [task, ...flags] = process.argv.slice(2)
if (flags.includes("--offline")) {
  process.env.npm_config_offline = "true"
  process.env.KJS_OFFLINE = "1"
}
process.env.KJS_QUERY_DEMO = flags.includes("--kvue") ? "directory" : "query"
process.argv = [...process.argv.slice(0,2), task === "test" ? "test" : "run"]
await import("../../tool/idea-launch.mjs")
