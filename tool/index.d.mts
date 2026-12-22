import type { CompilerSettings, Toolchain, ToolchainOptions } from "../lib/toolchain.js"

export interface KotlinEnvironment {
  name?: string
  extends?: string | string[]
  platform?: string | string[]
  include?: string[]
  exclude?: string[]
  dependsOn?: string[]
  friends?: string[]
  runtime?: "managed" | "system"
  dependencies?: string[]
  ksp?: string[]
  kspOptions?: Record<string, string>
  compilerPlugins?: string[]
  compilerPluginOptions?: Record<string, Record<string,string>>
  trustedPlugins?: string[]
  compilerOptions?: CompilerSettings
  typescript?: {
    fallback?: "typescript" | "dynamic" | "error"
    config?: string
    types?: string[]
    files?: string[]
    api?: string
    npm?: Record<string, string[] | { package: string, exports?: string[] }>
  }
  bindings?: { globals?: string[], modules?: string[] }
  output?: { type?: "klib" | "library" | "application" | "check", name?: string, dir?: string }
}
export type KotlinConfig = KotlinEnvironment | (KotlinEnvironment & { name: string, include: string[] })[]
export interface ResolvedEnvironment {
  fallback: "typescript" | "dynamic" | "error"
  name: string
  module: string
  root: string
  cache: string
  include: string[]
  exclude: string[]
  dependsOn: string[]
  friends: string[]
  dependencies: ResolvedEnvironment[]
  platform: { names: string[], lib: string[], types: string[], sources: string[] }
  config: KotlinEnvironment
  tools: ToolchainOptions
  output: string
  hmr: boolean
  js: string
  klib: string
  types: string
}
export interface CompileResult {
  name: string
  changed: boolean
  kind: "klib" | "application" | "library" | "check"
  js?: string
  types?: string
  klib?: string
}
export function environmentsAt(root: string, options?: { dev?: boolean, inspect?: boolean }): ResolvedEnvironment[]
export function projectAt(root: string, options?: { env?: string, dev?: boolean }): ResolvedEnvironment
export function setup(root?: string, options?: { env?: string }): Promise<Toolchain>
export function compile(root?: string, options?: { force?: boolean, env?: string, all?: boolean, dev?: boolean }): Promise<CompileResult & { results: CompileResult[] }>
export function developmentSession(root: string, env?: string): {
  build(options?: {force?: boolean, timestamp?:number}): Promise<{changed:boolean,js?:string,types?:string}>
  close(): Promise<void>
}
