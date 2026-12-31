#!/usr/bin/env node
import { parseArgs } from "node:util"
import { kmrCommand, usage } from "./kmr-backend.mjs"

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" }, klib: { type: "string", multiple: true },
      main: { type: "boolean" }, check: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  })
  const { check, help, ...options } = values
  if (help) console.log(usage.replace("kjs <compile|check> --backend=kmr", "node kjs-kmr-cli.mjs [--check]"))
  else await kmrCommand([check ? "check" : "compile", ...positionals], options)
} catch (error) {
  console.error("[kjs-kmr]", error.message)
  process.exitCode = 1
}
