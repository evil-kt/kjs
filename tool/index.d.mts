import type { CompilerSettings, Toolchain, ToolchainOptions } from "../lib/toolchain.js"
import type ts from "typescript"

/** Data shared by Node and FIR. Never put a compiler object in the tree. */
export type TsType = readonly [kind: string, text: string, ...children: TsType[]]
export interface TsSymbol {
  readonly id: string
  readonly declarationId: string
  readonly origin: string
  readonly source: { readonly file: string, readonly offset: number }
  readonly name: string
  readonly module: string
  readonly export: string
  readonly alias: string
  readonly runtime: string
  readonly namespace: boolean
  readonly type: { readonly kind: "class" | "interface" | "alias" | "enum", readonly view: string,
    readonly params: ReadonlyArray<{ name: string, optional: boolean }>, readonly primitive?: string } | null
  readonly value: { readonly kind: "constructor" | "function" | "object" | "simple" | "plugin",
    readonly view?: string, readonly construct?: boolean, readonly call?: boolean,
    readonly containers?: readonly ("array" | "readonlyArray" | "nullable")[], readonly primitive?: string,
    readonly asyncKind?: "promise" | "promiseLike" | "asyncIterable",
    readonly iterationKind?: "iterable" | "iterator" | "iterableIterator",
    readonly collection?: "jsMap" | "readonlyMap" | "jsSet" | "readonlySet" } | null
  readonly bindings: readonly TsType[]
  readonly valueType?: TsType
  readonly metadata?: Readonly<Record<string,unknown>>
}
export interface BindingParameter {
  name: string
  type: TsType
  optional?: boolean
  key?: string
  /** Navigation-only UTF-16 token in BindingContext.source. Never enters the runtime contract. */
  source?: {offset: number, identifier: string}
}
/** Optional Kotlin-only surface for a claimed value. No adapter code is accepted from a KLIB.
 * Declarations share a package with other contributions from this plugin and module.
 * The trailing parameter always follows ordinary parameters, including optional callbacks. */
export type DslVariable = string | {name:string,bound?:TsType}
export interface DslMember {
  /** Only methods can introduce fresh type variables. */
  generics?: readonly DslVariable[]
  name: string
  returns: TsType
  /** Leave out for a property. [] denotes a method with no arguments. */
  parameters?: readonly {name:string, type:TsType}[]
  /** A missing adapter means an identity view on the same runtime receiver. */
  adapter?: string
  /** A property is read-only unless it has an explicit runtime setter. */
  setter?: string
  key?: string
}
export interface DslScope {
  name: string
  base: string
  parameters?: readonly DslVariable[]
  /** Relative path to another scope in this projection, e.g. TableView.Slots. */
  nestedIn?: string
  exported?: boolean
  object?: boolean
  /** Inherited receiver-preserving members, including all compatible overloads. */
  returnsSelf?: readonly string[]
  /** Share a SAM factory across virtual receivers. Keep named blocks for a downstream IR transform. */
  sam?: {type:string, factory:string, preserveAnnotation?:string}
  members: readonly DslMember[]
}
export interface DslProjection {
  /** Virtual class, receiver and namespace descriptions. Only base types reach the IR backend. */
  scopes?: readonly DslScope[]
  /** Shared l-value adapter, one invocation per supplied two-way binding. */
  writer?: string
  /** Shared factories for exact non-generic SAM interfaces owned by the framework. */
  samFactories?: Readonly<Record<string,string>>
  /** Source-backed projection for older plugins. Mutually exclusive with scopes. */
  declarations?: string
  imports?: readonly string[]
  adapter: string
  result: string
  aliases?: Readonly<Record<string, string>>
  parameters?: readonly BindingParameter[]
  trailing?: BindingParameter
  /** Direct calls on the trailing lambda receiver can satisfy the named input.
   * Other statements supply the optional body input. Scope names are local. */
  content?: {
    members?: readonly {scope:string, method:string, parameter:string}[]
    body?: string
  }
  /** Pass a writable expression to the local adapter parameter of the same name.
   * Its compiler plugin owns expansion to a read and a callback. Multiple names
   * may represent the same pair. A binding satisfies a required value and
   * excludes both the explicit value and its unary change handler. */
  writes?: readonly {
    name:string, value:string, change:string
    /** Override the local writer only for this exact non-null, non-generic target.
     * The writer owns conversion of the update event, never of the initial read. */
    coerce?: {target:string, writer:string}
  }[]
  /** A direct call to a local wrapper factory can also supply optional scalar inputs.
   * The adapter unwraps the object. FIR checks the original factory argument. */
  inputBox?: {type:string, factory:string, omitted?:string}
}
export interface DslContext {
  packageName: string
  /** A Kotlin class or SAM type, including nested generic arguments. */
  kotlin(name:string,...arguments_:TsType[]):TsType
}
export interface InvokeSignature {
  operation: string
  generics?: ReadonlyArray<{name:string, bound?:TsType}>
  parameters: readonly BindingParameter[]
}
export type KotlinBinding =
  | { invoke: InvokeSignature, overloads?: never }
  | { overloads: readonly InvokeSignature[], invoke?: never }
/** Local host guarantees for a void callback. Missing facts are unknown.
 * The adapter supplies the lifecycle and handles errors, never the KLIB. */
export interface JsCallbackPolicy {
  scope?: "context" | "caller"
  waits?: boolean
  handlesRejection?: boolean
}
export interface BindingContext {
  readonly ts: typeof ts
  readonly file: string
  readonly source: string
  readonly options: ts.CompilerOptions
  project(checker: ts.TypeChecker, type: ts.Type): TsType
  watchFile(path: string): void
}
/** Only valid during synchronous analysis of a requested npm export. */
export interface NpmBindingContext extends BindingContext {
  projectInput?(checker: ts.TypeChecker, type: ts.Type): TsType | undefined
  readonly program: ts.Program
  readonly checker: ts.TypeChecker
  readonly symbol: ts.Symbol
  readonly exported: ts.Symbol
  readonly declaration: ts.Declaration
  readonly type: ts.Type
}
export type EditorAnnotations = Readonly<Record<string,Readonly<Record<string,unknown>>>>
export interface EditorType {
  kind: "class"|"function"|"variable"|"dynamic"|"unresolved"|"star"
  nullable?: boolean
  package?: string
  names?: string[]
  name?: string
  arguments?: EditorType[]
  returns?: EditorType
  receiver?: EditorType
  suspend?: boolean
}
export interface EditorProperty {
  name:string, anchor:number, annotations:EditorAnnotations, type:EditorType, mutable:boolean,
  delegate?:{id?:string,parameters?:number,arguments:number,anchor:number}
}
export interface EditorClass {
  anchor:number
  name:string
  package:string
  visibility:string
  parameters:string[]
  annotations:EditorAnnotations
  properties:ReadonlyArray<EditorProperty>
  /** Additional declaration facts supplied by recent hosts. */
  bounds?:ReadonlyArray<readonly EditorType[]>
  nested?:ReadonlyArray<{
    name:string, anchor:number, annotations:EditorAnnotations, interface:boolean, visibility:string,
    parameters:string[], properties:ReadonlyArray<EditorProperty>
  }>
  methods?:ReadonlyArray<{
    name:string, anchor:number, annotations:EditorAnnotations, returns:EditorType,
    arguments:ReadonlyArray<{name:string, type:EditorType, annotations:EditorAnnotations}>
  }>
}
export interface EditorCall {
  name:string
  package:string
  id?:string
  declaration?:string
  anchor:number
  annotations:EditorAnnotations
  parameters:string[]
  arguments:ReadonlyArray<{
    name?:string,anchor:number,nameAnchor?:number,annotations?:EditorAnnotations,
    reference:boolean,variable?:string,isVal?:boolean
  }>
  ownerAnnotations:EditorAnnotations
  direct:boolean
  capturesLocal:boolean
  parentResolved?:boolean
  parentParameter?:string
  parentResult?:string
}
/** Anchor numbers are opaque handles valid only in this request. */
export interface EditorResult {
  /** Complete current set for this provider, including unsaved classes.
   * [] removes all of this provider's projected public values. */
  exports?: ReadonlyArray<{owner:number,name:string,type:string}>
  files?:ReadonlyArray<{owner:number,package:string,file:string,source:string,
    classifiers:string[],callables:string[],origins?:Record<string,number>}>
  diagnostics?:ReadonlyArray<{anchor:number,code:string,message:string,severity?:"ERROR"|"WARNING"}>
  links?:ReadonlyArray<{from:number,to:number}>
}
export interface EditorPlugin {
  version:1
  annotations:string[]
  callAnnotations?:string[]
  /** String literals on these tracked annotations affect the provider's
   * projections only. Kotlin ABI edits still require native analysis. */
  projectionAnnotations?:string[]
  project(snapshot:{classes:readonly EditorClass[],calls:readonly EditorCall[]},ctx:{
    signal:AbortSignal
    /** Static Map method on a version 1 bridge in the enabled processor classpath. */
    invoke(owner:string, method:string, data:Record<string,unknown>):Promise<unknown>
  }):EditorResult|Promise<EditorResult>
}
/** One generated unit per host. Offsets count UTF-16 units in LF-normalized text. */
export interface VirtualKotlinSource {
  /** Stable, unique Kotlin basename within this environment. */
  file: string
  kotlin: string
  /** Ordered, non-overlapping generated spans copied from the host. */
  mappings?: readonly {generated:number, original:number, length:number}[]
}
export interface VirtualKotlinProvider {
  version: 1
  extensions: readonly string[]
  compile(input:{file:string,relativePath:string,text:string,root:string,environment:string}):
    VirtualKotlinSource | undefined
  /** Ignore only artifacts from an older version of this provider, without deleting them. */
  isLegacySource?(input:{file:string,relativePath:string}): boolean
}

/** Editor projection of Kotlin regions inside an existing document. */
export interface EmbeddedKotlinProvider {
  version: 1
  /** File extensions including the dot. Runs in the trusted project Node process. */
  extensions: readonly string[]
  /** Offsets use UTF-16 code units and LF newlines. Regions must be ordered and disjoint. */
  project(document: {file: string, text: string}): {
    imports?: readonly string[]
    /** Optional Kotlin wrapper around the complete document, outside the reordered regions. */
    prefix?: string
    suffix?: string
    /** Analyze from this region, wrapping around to the preceding regions. Physical ranges stay ordered. */
    analysisStart?: number
    regions: ReadonlyArray<{start:number, end:number, prefix?:string, suffix?:string, replaceSyntax?:boolean}>
  } | undefined
}
/** Synchronous binding hooks. Only editor.project can be asynchronous. */
export interface BindingPlugin {
  name: string
  editor?:EditorPlugin
  embeddedKotlin?:EmbeddedKotlinProvider
  virtualKotlin?:VirtualKotlinProvider
  resolveId?(request: {specifier:string,root:string,roots:readonly string[],environment:string,resolved?:string}):
    string | {file:string, runtime?: `virtual:${string}`} | undefined
  load?(ctx: BindingContext): {exports: Record<string, Pick<TsSymbol,"valueType"|"metadata">>}
  loadExport?(symbol: TsSymbol, ctx: NpmBindingContext): Pick<TsSymbol,"valueType"|"metadata"> | undefined
  transform?(symbol: TsSymbol, ctx: BindingContext): TsSymbol | undefined
  generate?(symbol: TsSymbol, ctx: BindingContext): KotlinBinding | undefined
  projectDsl?(symbol:TsSymbol, ctx:DslContext):DslProjection | undefined
  /** Add a named ESM value to an existing Kotlin export's module. The public,
   * synchronous, parameterless factory is called once during ESM evaluation.
   * type is one TS type expression. File text includes generated KSP sources. */
  projectExports?(ctx:{root:string,files:readonly {file:string,read():string}[]}):
    readonly {name:string,origin:string,factory:string,type:string}[] | undefined
  /** Resolve a projected Kotlin companion import to an actual npm export. */
  dslOwner?(name:string, ctx:{module:string,exports:ReadonlySet<string>}):string|undefined
  lowerings?: Record<string,{adapter:string, context?:string, result?:string, callbacks?:Record<string,JsCallbackPolicy>}>
  kotlin?: string
}

export interface KotlinEnvironment {
  $schema?: string
  /** Additional Maven JS libraries indexed by coordinates, with a SHA-256 digest. */
  libraries?: Record<string,string>
  /** @deprecated Prefer typescript.api. */
  api?: string
  /** @deprecated Prefer typescript.npm. */
  npm?: NonNullable<KotlinEnvironment["typescript"]>["npm"]
  name?: string
  extends?: string | string[]
  platform?: string | string[]
  include?: string[]
  exclude?: string[]
  dependsOn?: string[]
  friends?: string[]
  /** Default auto tries JAVA_HOME, then PATH, then the managed JRE. */
  runtime?: "auto" | "managed" | "system"
  /** Java executable or JDK/JRE home, relative to the declaring config. Overrides runtime without fallback. */
  java?: string
  /** Enable the pinned kotlinx.coroutines libraries and kjs adapters for this environment. */
  coroutines?: boolean
  dependencies?: string[]
  /** Local Kotlin/JS KLIB files or directories, relative to this config. */
  localKlibs?: string[]
  ksp?: string[]
  kspOptions?: Record<string, string>
  compilerPlugins?: string[]
  plugins?: string[]
  compilerPluginOptions?: Record<string, Record<string,string>>
  trustedPlugins?: string[]
  compilerOptions?: CompilerSettings & {
    moduleKind?: "es" | "commonjs" | "plain" | "amd" | "umd"
    target?: "es5" | "es2015" | "es2020"
  }
  typescript?: {
    fallback?: "typescript" | "dynamic" | "error"
    config?: string
    types?: string[]
    files?: string[]
    api?: string
    npm?: Record<string, string[] | { package: string, exports?: string[] }>
  }
  bindings?: { globals?: string[], modules?: string[] }
  /** Native JS targets emit per-source ESMs by default. Publish the complete output directory. */
  output?: {
    type?: "klib" | "library" | "application" | "check", name?: string, dir?: string, includeKlib?: boolean
  }
}
export type KotlinConfig = KotlinEnvironment | (KotlinEnvironment & { name: string, include: string[] })[]
export interface ResolvedEnvironment {
  fallback: "typescript" | "dynamic" | "error"
  name: string
  module: string
  root: string
  cache: string
  outputDir?: string
  kind: "klib" | "application" | "library" | "check"
  include: string[]
  exclude: string[]
  dependsOn: string[]
  friends: string[]
  dependencies: ResolvedEnvironment[]
  platform: { names: string[], lib: string[], types: string[], sources: string[], notes: string[] }
  config: KotlinEnvironment
  tools: ToolchainOptions
  output: string
  hmr: boolean
  perFile: boolean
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
export function compile(root?: string, options?: { force?: boolean, env?: string, all?: boolean, dev?: boolean, checkOnly?: boolean, standalone?: boolean }): Promise<CompileResult & { results: CompileResult[] }>
export function developmentSession(root: string, env?: string): {
  build(options?: {force?: boolean, timestamp?:number}): Promise<{
    changed:boolean,js?:string,types?:string,
    /** Inputs to watch when the declaration graph was read this build. */
    typeInputs?:string[],
    stats?:{mode:string,snapshots?:{created:number,reused:number}}
  }>
  close(): Promise<void>
}
