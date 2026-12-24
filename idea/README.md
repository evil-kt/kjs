# kjs Kotlin/JS · IDEA 263

## 安装和使用

需要 IntelliJ IDEA 2026.3，启用自带的 Kotlin 和 Java 插件。默认从 `~/Applications/IntelliJ IDEA.app/Contents` 读取安装，其他路径请设置 `IDEA_HOME`。项目目录运行 `npx kjs idea`。使用 `npx kjs idea --prepare` 只准备所需文件。启动器在 kjs 缓存中链接未修改的文件，单独写入两个修改后的 Kotlin JAR 和配套插件，IDEA 安装本身不变。单独在普通 IDEA 中安装 ZIP 缺少 K2 扩展点。

用 `npm run pack:starter` 生成并解压 `release/kvue-vite-starter.tar.gz`，进入模板目录运行 `npm ci` 和 `npx kjs idea`，等待 KSP 和索引完成。也可以使用 `npx kjs idea /绝对路径/kotlin.json` 打开指定工程。无需启动 Vite 或配置 Gradle。

插件只为已信任的 `kotlin.json` 工程和旧式 `package.json.kjs` 工程启动本地 `node_modules/kjs/tool/idea.mjs`。该程序读取 npm 包清单、执行配置启用的 KSP 处理器并启动项目专用的 TypeScript 6 推断服务。Kotlin 编译器插件在生成反向声明的编译进程运行。IDEA 索引 KLIB 与生成源码。新环境默认自动发现匹配的 npm 处理器和编译器插件。可用 `trustedPlugins` 限制允许执行的包。重新安装依赖后可以使用 **Tools → Sync kjs Project**。缺少 Node 时，在启动 IDEA 的环境中指定 `KJS_NODE` 绝对路径。

## 从 Vite 跳转

使用 `npx kjs idea` 在本机打开运行 Vite 的同一工程。项目完成同步后，点击 [Vite 浮层](../docs/vite-diagnostics.md) 中的 Kotlin 文件位置。插件会在当前项目中打开对应文件并定位到出错字符。`npm run test:idea:overlay` 可验证真实 IDEA 编辑器中的文件和光标位置。

## TypeScript 调用与期望键

`npm run idea:types` 打开[类型示例](../examples/type-system/README.md)。IDE 与 CLI 共用 `kjs-ts-3` 声明快照格式和 `typescript.fallback` 策略。升级时请配套更新工程里的 kjs 与插件。打开 [Views.kt](../examples/type-system/src/Views.kt)，可直接查看 `deep.count`、`shallow.count.value` 和 `watch` 回调的类型。`npm run test:idea:types` 检查嵌套候选键、联合记录、只读属性、双 Lambda 回调、宽对象和配置切换。测试还会检查实际的 Vue 调用日志，防止正确的补全结果掩盖额外的 TS 请求。更多细节见[类型系统说明](../docs/type-system.md)。

## jso 调用点补全

使用 `npm run idea:jso` 可以在沙箱打开 [Profile.kt](../examples/kvue-jso/src/Profile.kt)。`npm run test:idea:jso` 检查嵌套属性、未保存的编辑和错误写入。`npm run test:idea:klib` 另验证[两个独立的业务包](../docs/klib-projections.md)和结构子类型。

## 实测记录

在 macOS arm64、Node 23.11.0、IDEA 2026.3（IU-263.7307.200）中验证。执行 `npm run test:idea:shelf` 可复测。命令会编译插件，打包本地 kjs，并在系统临时目录用书架源码、清单和两个本地 npm 包安装独立工程。测试使用独立配置的真实无界面 IDEA，禁用 Gradle 插件，系统 Java、Gradle、Maven、Webpack 命令均设为失败哨兵。使用已下载的 kjs 工具缓存。插件自身编译和启动使用 IDEA 的 JBR 与 Kotlin SDK。

| 检查 | 结果 |
| --- | --- |
| 从清单打开 | 由 `PackageOpen` 识别，项目启动活动自动导入，未预置 `.idea`、`.iml`、`tsconfig.json` 或构建产物 |
| Kotlin 模型 | Kotlin/JS、ES 模块和 ES2015，`src` 与生成源码根 `.kjs-idea/kotlin` |
| JS 库 | Kotlin 标准库与 DOM 兼容库 2.5.0，KVUE Runtime 和 KVUI 0.0.2，均为 `kotlin.js` 类型 |
| npm 来源 | 3 个 KLIB、5 个 KSP 类路径条目和 2 个编译器插件类路径条目均来自 `node_modules/@icecreamqaq/kvue`，两条类路径共享一个诊断库 |
| K2 检查 | 七个应用 Kotlin 文件无错误 |
| [透明导入](../docs/transparent-imports.md) | `local.catalog.` 补全三个具名函数，`local.readingStatus.` 补全 `statusLabel`。`npm.vue.` 包含 `ref`、`computed`、`watch`，仅为已导入的 `capitalize` 生成绑定 |
| 未保存的新 import | 临时导入 `npm.vue.ref as stateOf` 和本地 JS 函数，`stateOf(42).` 补全 `value: Int`，撤销后自动恢复。`capitalize` 的别名传入数字时报告 TS2345 |
| `findBook(bookKey).` | `author`、`initial`、`key`、`pages`、`subtitle`、`title` |
| `reading(bookKey).` | `current`、`progress`、`save` |
| `select(arrayOf("key", "title"))` | 回调参数只补全 `key`、`title`。访问 `author` 报未解析引用，回调类型无法确定时同时出现类型推断诊断 |
| 未保存的字段选择改成 `key` 和 `author` | 回调参数只补全 `author`、`key`，此前的错误消失 |
| 保存 `RenderFun` 实现变化 | 复用原推断进程 |
| 给 `catalog.ts` 中的 `Book` 新增 `edition` 并保存 | 自动同步，补全中出现 `edition`，库和源码根数量不变 |
| TS 引入 Kotlin | 后台生成 `shelf.d.mts`。加入模板的 `tsconfig.json` 后，`tsc --noEmit` 通过 |

[测试启动器](test/ShelfStarter.kt)只在测试沙箱中注册。正式插件从 [plugin.xml](resources/META-INF/plugin.xml) 注册打开器、启动活动、K2 扩展与补全贡献器。测试不手工添加 facet、库和生成源码，也不预先传入 TS socket。

## 多环境工程

`npm run test:idea:environments` 会单独打开 [三个模块的示例](../examples/environments/kotlin.json)。源码目录互不重叠的环境可同时分析，各自拥有 Kotlin facet、库、生成源码和 TS 推断上下文。共享模块以 IDEA 原生模块依赖注册，`friends` 设置额外的 internal 可见性。源码根重叠时使用 **Tools → Select kjs Environment** 选择当前分析环境。

## 当前边界

- 每次打开一个包含 `src` 的应用目录。npm 依赖可以位于 workspace 的上级 `node_modules`。目前不从 monorepo 顶层递归导入全部子项目。
- Kotlin 直接导入 JS/TS 具名值时，按环境读取源文件和 npm 清单。新增导入需要短暂的模型同步。TS 引用 Kotlin 时，`virtual:kotlin` 由 Vite 解析，TS 编辑器还需要模板中的 `paths` 映射。
- 首次导入、声明变化和 TS 保存后的同步需要运行 Node 与 KSP。Kotlin 编辑器可在反向声明生成前开始工作。编译错误可能导致反向声明暂时停留在上次成功版本。
- 依赖 IDEA 和 Kotlin 内部 API，插件限定 263 系列。应用构建、检查和热更新继续使用 npm 脚本。
