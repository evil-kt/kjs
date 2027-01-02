# kjs Kotlin/JS · IDEA 263

## 安装和使用

使用 IntelliJ IDEA 2026.3（263 系列）及自带的 Kotlin、Java 插件。TypeScript 编辑体验和项目 Node 解释器选择需要启用 JavaScript 插件。要求本地 Node.js 22.14+。

插件 ID 为 `com.evil-kt.kjs.idea`。如果已安装旧 ID `dev.kjs.query` 的版本，先卸载旧版再从磁盘安装新 ZIP。IDE 会把两个 ID 识别为不同的插件。

1. 从 [GitHub Releases](https://github.com/evil-kt/kjs/releases) 下载 ZIP 和同名的 `.sha256` 校验文件。在 **Settings → Plugins → ⚙ → Install Plugin from Disk** 选择 `kjs-idea-0.0.9.zip`，按提示重启。开发者可以在仓库中运行 `npm run build:idea` 生成 ZIP。
2. 在工程安装依赖。示例可执行 `npm ci`，若跳过安装脚本或没有工具链缓存，再执行 `npm run setup`。
3. **File → Open** 直接选择包含 `package.json` 和 `kotlin.json` 的目录。仅信任你认可的工程。无需启动 Vite、Gradle 或 `kjs idea`。
4. 检查状态栏的 `kjs 版本 · 环境`。悬停查看 Kotlin 版本、库和处理器数量。单环境工程点击可看 CLI 安装目录和 Node 路径。重叠环境点击可切换分析环境。

插件在工程受信任后解析本地或上层工作区 `node_modules` 中实际安装的 `@evil-kt/kjs`，只使用工程声明的依赖。Node 依次取自显式 `KJS_NODE`、IDEA 配置的本地解释器和 PATH。CLI 负责读取 npm 包、执行配置启用的 KSP 处理器并启动项目的 TypeScript 推断服务。IDEA 索引 KLIB 和生成源码。外部插件可用 `trustedPlugins` 筛选。

### 版本与兼容性

**同版发布，按兼容性使用。** 发布流程要求 CLI 和插件 ZIP 的版本号一致。工程导入时允许版本号不同。兼容时不弹更新提示，也不会自动安装插件、降级 CLI 或改写工程依赖。

0.0.9 新增可选的 [`embedded-kotlin` 能力](../docs/embedded-kotlin.md)。旧工程仍可使用兼容的 0.0.8 插件。使用嵌入文档时，请将 CLI 和插件都升级到 0.0.9 或更高的兼容版本，并安装对应的项目适配器。

0.0.8 的 CLI 需要 0.0.8 或更高版本的兼容插件。KMR 的符号来源追踪、改名预检和 TS 重启后的草稿恢复都依赖新版宿主。桥协议 2、语言 ABI 1 和类型 IR `kjs-ts-3` 保持不变。

0.0.7 的 CLI 需要 0.0.7 或更高版本的兼容插件。FIR 虚拟作用域、嵌套类型和泛型成员依赖新版宿主。插件可以在未保存时同步本地组件输入和导出的 TypeScript 声明。桥协议仍为 2。

0.0.6 的 CLI 需要 0.0.6 或更高版本的插件。它依赖宿主解析 `@JsType` 以及未保存的深浅代理、只读引用和类型变化。旧插件缺少相应的 FIR 支持，单独更新项目的语言包无法提供这些能力。

0.0.5 使用桥协议 2。已发布的 0.0.4 插件只接受协议 1，遇到新工程会提示 `Unsupported IDEA bridge ... (protocol 2)`，首次迁移需要更新插件。0.0.5 插件仍可打开协议 1 工程。

| 情况 | IDEA 行为 | 可选操作 |
| --- | --- | --- |
| 兼容 | 正常加载项目实现，悬停状态栏可核对插件和 CLI 版本 | 可保留当前插件 |
| 缺少可选能力 | 显示警告，保留 Kotlin 补全、类型检查和其他已支持功能 | 查看详情、下载配套插件或忽略当前版本的同一组缺失能力 |
| 低于最低版本、桥协议或语言 ABI、类型 IR 不匹配、缺少必需能力 | 显示错误和具体原因，清除该项目的旧模型。其他项目和独立 CLI 不受影响 | 查看详情、更新插件或更换项目依赖，然后重新同步 |

忽略设置按工程、项目 kjs 版本、宿主版本和缺失能力集合保存。核心错误始终显示。若有可确定的较新稳定版，下载按钮打开对应 GitHub Release 的 ZIP。开发版本或无法判断对应版本时打开发布列表。所有下载均需用户点击，安装仍由用户确认。

#### 协议 2

```json
{
  "kjsIdea": {
    "protocol": 2,
    "language": 1,
    "typeIR": "kjs-ts-3",
    "minPluginVersion": "0.0.8",
    "capabilities": {
      "required": [
        "project-language-runtime"
      ],
      "optional": [
        "live-typescript",
        "cross-language-rename",
        "embedded-kotlin"
      ]
    }
  }
}
```

启动项目代码前先检查最低版本、协议、语言 ABI、类型 IR 和必需能力。宿主把可用能力传给 Node，核对返回的能力交集和完整声明。版本比较按数字分段，例如 0.0.10 高于 0.0.9。未保存的 Kotlin 导出同步到 TS 需要启用 JavaScript 插件。跨语言重命名不可用时，仍可查找引用，存在外部引用的改名会被拦下以避免漏改。

一个 IDEA 实例可以同时打开安装了不同 kjs 版本的项目。选择依据是各项目实际安装的包，`package.json` 里的版本范围只负责依赖解析。IDEA 不会为了打开工程自动下载缺失的版本。插件监听包清单、锁文件及语言 JAR 的变化。若安装器没有触发文件系统事件，可使用 **Tools → Sync kjs Project**。

| 状态栏悬停信息 | 当前行为 |
| --- | --- |
| `project JVM <摘要>` | 使用该项目 `@evil-kt/kjs/lib/kjs-language.jar` 中的语义实现。相同版本重新打包时摘要可以不同 |
| `legacy IDE fallback` | 公开的 0.0.1–0.0.4 未携带项目语言包，使用宿主自带的兼容实现。项目 Node 服务仍按实际安装版本启动 |
| 同步失败通知 | 已声明但缺失、损坏或不兼容的运行时将停用。修复依赖后可重新加载，不会静默换用另一个版本 |

使用项目语言包需要支持 `kjsIdea.language` 的宿主 ZIP 和 npm 包。已发布的 v0.0.4 ZIP 尚无此功能。已支持的宿主在语言 ABI、Node 桥和类型模型兼容时可以独立升级项目依赖。IDEA 平台、Kotlin K2 接口或上述协议变化时仍可能需要更新宿主。

### 宿主和项目的分工

- **项目 npm 包**提供 JVM 本地调用求值、泛型和结构约束、投影记录、命名类型、上下文键提示和赋值检查。它与 CLI 使用同一份核心源码。Node 仍负责工程模型、TS 服务和 npm 插件。
- **IDEA ZIP** 提供 K2 扩展、PSI、编辑器交互、导航、重构及[稳定接口](../compiler/fir/LanguageApi.kt)。启用 JVM 求值时，补全与检查直接调用项目实现。只有需要 TypeScript 的操作才请求 Node。
- **隔离与信任**。一个项目使用自己的[类加载器](src/LanguageBundle.kt)，每个环境独立建立快照、类型表和调用缓存。替换包或关闭项目后，宿主放弃旧引用。语言包是会在 IDE 进程中执行的项目代码。仅打开可信工程并信任其 CLI 来源。类加载隔离用于避免版本冲突，摘要用于检测文件不一致，两者都不提供沙箱。`trustedPlugins` 仅筛选外部插件。
- **兼容检查**。宿主核对 `kjsIdea.protocol`、`ts-view-2`、`kjsIdea.language`、类型 IR 和安装版本。导入时检查 JAR 内的类清单和各类摘要，再确认 Node 读取的 JAR 摘要相同。CLI 0.0.1–0.0.3 没有桥协议字段，仍需通过原有模型检查。

### 开发与回归

`npm run build:language` 在本地源码目录生成 `lib/kjs-language.jar`。制包自动调用[构建脚本](../scripts/language-runtime.mjs)，API 与实现分别编译，只把实现放入 JAR。修改语义实现后重新构建，IDEA 就能刷新源码链接的项目。运行 `npm run build:idea` 构建宿主。

`npm run test:idea:language` 在隔离实例中同时打开两个真实 npm 工程。测试临时编译一份过滤下划线字段的变体，验证同一 Kotlin 源码的补全、未保存诊断、同版本替换、跨版本替换、损坏及不兼容恢复和项目关闭。测试变体仅用于验证加载路径。还可用 `npm run test:idea:installed` 检查书架、生成声明和导航。

仓库运行 `npm run pack:idea:installed` 生成 `release/kjs-idea-0.0.9.zip` 和 `release/kvue-idea-starter.tar.gz`。见[书架验证步骤](../examples/kvue-editor/README.md)。常规应用由 kjs 管理标准库。该示例额外携带匹配的本地标准库，方便离线验证。

仍可运行 `npx kjs idea` 启动隔离实例。此方式默认读取 `~/Applications/IntelliJ IDEA.app/Contents`，可通过 `IDEA_HOME` 指定其他目录。旧参数 `--stock` 仍可用。独立 ZIP 安装无需指定 IDEA 路径。

## 缺少依赖时

IDEA 同步时只使用已有工具链缓存。缺少托管标准库、协程或工具链时，在终端先执行 `kjs setup --env <环境名>`。缺少业务依赖时，通知会区分未声明的导入和已经声明但尚未安装的包，按工程的包管理器建议相应命令。可以用 **Copy command** 复制并检查命令，手动运行后选择 **Sync kjs Project**。关闭通知不会执行安装脚本或修改依赖。同步成功后旧通知会过期。

## 从 Vite 跳转

在安装插件的 IDEA 中打开运行 Vite 的同一工程。项目完成同步后，点击 [Vite 浮层](../docs/vite-diagnostics.md) 中的 Kotlin 文件位置。插件会在当前项目中打开对应文件并定位到出错字符。`npm run test:idea:overlay` 可验证真实 IDEA 编辑器中的文件和光标位置。

## 命名类型与 JS class

运行 `npm run idea:store` 打开 [BookStore 示例](../examples/native-store)。输入 `import local.store.` 可以看到标记为类型、值或同时占用两个位置的候选。补全 `BookSummary` 实例时仅显示 `id` 和 `title`。`Page<Book>` 和 `Page<Author>` 的元素提供不同的成员，错误诊断保留类型实参。

运行 `npm run idea:collections` 打开[书架集合示例](../examples/native-collections)。`catalog["kt"]!!.` 和直接导入的 `archive["js"]!!.` 可以补全 `id` 与 `title`，`featured.` 中没有 `add`、`clear` 或 `delete`。`npm run test:idea:collections` 覆盖实际的 K2 补全、错误输入与撤销。`npm run test:idea:live` 还验证 TS 编辑器会随 Kotlin 工厂改变读写限制。

`npm run test:idea:diagnostics` 在真实 K2 编辑器的未保存文档中插入[七处错误](../integration/diagnostics/edits.txt)再恢复。`user.address.postal.email` 仅标记 `email`。两个匿名对象赋值不兼容时，消息同时显示来源、目标和两边的字段。`npm run test:diagnostics` 使用相同源码核对 CLI 的行号和列号。详见[投影错误如何定位](../docs/type-system.md#投影错误如何定位)。

`npm run test:idea:store` 验证真实的 K2 分析、补全、未知字段、错误参数、只读限制和未保存的 `Ref<Book>` 导入。重新导出的类型和类保留原始声明位置。测试还会删除[临时生产者](../scripts/idea-store.mjs)，仅在 npm 依赖里留下清单和 KLIB，验证 `Page<Entry>`、`Index<Entry>.get` 和构造器值。使用启动器创建的隔离实例时，安装目录的编译器 JAR 保持原样。

## TS 使用未保存的 Kotlin 声明

在仓库根目录运行 `npm run idea:references`。等待首次同步，然后在 [Book.kt](../examples/idea-references/src/Book.kt) 的 `Book` 类里新增 `val edition get() = title.uppercase()`。[catalog.ts](../examples/idea-references/src/catalog.ts) 里的 `book.` 会提示 `edition`。把返回值改为数字，TS 会检查已有的字符串赋值。删除属性后会报告 TS2339。启用 JavaScript 插件并使用 TS 6，无需 Vite。

[FIR 导出器](src/FirExports.kt)读取已提交到 PSI 的文档和 K2 符号。这里的提交只指内存中的语法树更新。[TS 服务适配器](src/IdeaTypeScript.kt)通过可选的 JavaScript 插件发送文档版本，IDEA 编辑器和[引用服务](../tool/idea-references.mjs)共用草稿。`npm run test:idea:live` 和 `npm run test:idea:live:module` 分别验证按文件与按模块的导出。[使用方法、限制与测量](../docs/live-typescript.md)。

## 跨语言引用与原生重构

在仓库根目录使用 `npm run idea:references` 打开[示例](../examples/idea-references)，也可以运行 `npm run pack:references` 生成独立的 `release/idea-references-starter.tar.gz`。

在 `Book.kt` 的声明、`Reader.kt` 的调用点，或 JS、TS、Vue 的 `book.title` 上按 `Shift+F6`。如果有多个重构目标，选 `Rename Kotlin property 'Book.title'`。Kotlin 文件中可以行内改名，外部引用会打开 Kotlin 原生对话框。在对话框里输入 `displayName`，关闭纯文本和注释搜索，预览后确认。五个源码文件会一起更新，单次撤销可恢复全部修改。

对 `const { title } = book`，Kotlin 属性和 TS 局部变量共用一个位置。选 Kotlin 属性会保留局部变量名。选择语言插件提供的局部重命名时，行为由该插件决定。

| 用法 | 重命名后的行为 |
| --- | --- |
| `reader.js` 的 `book.title`，`BookCard.vue` 的脚本与模板 | 都改为 `book.displayName`。支持直接跳回 Kotlin 属性 |
| `const { title } = book` | `const { displayName: title } = book`，保留已有的局部引用 |
| `Pick<Volume, "title">`、`preview.title`、`book["title"]` | TS 根据原始声明定位到 `Book` 的同一成员，三个位置都更新 |
| `Album.title`、普通对象的 `title`、字符串 | 原样保留。`@JsName("code")` 则使 `inventoryId` 的 Kotlin 名和外部名分别演进 |
| `Book \| Album` 上的 `title` | 同一位置有两个声明来源，停止重命名 |

`npm run test:idea:references` 会将本地的 kjs 包安装到一个全新的临时项目中。无界面 IDEA 从 `kotlin.json` 导入，验证原生 `ReferencesSearch`、`GotoDeclarationAction`、`RenameProcessor` 和 `UndoManager`。测试从 Kotlin 声明、Kotlin 调用点和 8 处外部引用的真实编辑器光标出发。有多个候选时选择 IDE 注册的 Kotlin 属性选项。自动测试代填原生对话框，对比每个文件的内容，再检查撤销。退出 IDEA 后重新编译改名的 Kotlin 并检查 TS 和 JS。Vue 脚本与模板通过重构前后的源码定位和文档断言检查。

测试还会在 Kotlin 中行内将 `title` 改为 `displayName`，不保存，等待引用索引刷新，再从 Vue 模板改成 `headline`。两次撤销应依次恢复 `displayName` 和 `title`，每一步都重新检查 8 处外部引用。Kotlin 行内编辑时，临时输入和回滚保留当前引用快照。正式重构写入外部源码后再刷新，避免在处理器查找原名时丢失引用。

### 实现边界

- [引用数据](src/SourceLinks.kt)使用模块、源文件、所属类和导出名识别本次同步中的声明。类型结构相同不代表声明相同。路径和 UTF-16 范围仅用于当前版本。跨构建符号身份的设计见 [evil-kt 公共核心](../docs/evil-kt-core.md)。
- [查询通道](../tool/idea-queries.mjs)对每个环境调用 `index(overlays, renames, signal)`，支持同步与异步实现。相邻请求合并，只提交最新版本。一个环境的查询失败时，其他环境仍可返回结果。同步的 TS 查询进行中无法被即时打断，IDEA 会按版本拒绝过期结果。
- [TS 6 提供者](../tool/idea-references.mjs)持有语言服务，基于编译器生成的真实导出声明、`virtual:kotlin` 或按文件的导入路径解析使用方。虚拟文档通过内部 `documentAdapters` 注册。[Vue 适配器](../tool/idea-vue.mjs)使用可选的 Vue / Volar language-core，把虚拟脚本的可编辑位置还原到真实 SFC。没有可用的 SFC 映射时，对该模块的重命名采取保守处理。
- [IDEA 适配器](src/SourceReferences.kt)只在本地读取 PSI 和最新索引。未保存的 JS、TS、Vue 文档合并后异步发给当前工程的 Node 子进程，过期的回复会被丢弃。Kotlin 原生属性重命名和撤销通过 PSI 指针同步到内存中的导出声明。实际写入由 IDEA 完成，生成文件不参与编辑。编辑草稿不会交给 Vite。
- [编辑器重命名入口](src/SourceRename.kt)只为能够唯一解析到 Kotlin 属性的可编辑引用提供候选。Kotlin 文件仍由自带 Kotlin 插件处理。JS、TS 和 Vue 中的固定 `@JsName` 可以导航，不提供改名候选。外部语言自己声明的符号仍由相应语言插件处理。
- 原生跨语言重命名覆盖同一环境下 `@JsExport` 顶层类的公开属性，包括构造器中的 `val` / `var`。手写修改受支持的属性和函数会更新内存声明。动态键、`any`、无声明的运行时对象、外部 npm 库和插件派生的组件事件不属于本轮可追踪范围。Kotlin 到本地 TS 的反向导航支持可定位的具名导出。

## npm 声明导航

对 Kotlin 导入或调用的 npm 具名导出使用 **Go to Declaration**。例如 `import npm.catalog.caption as bookTitle` 中，若 `catalog` 把 `original` 重新导出为 `caption`，在 `caption` 或 `bookTitle(...)` 上跳转会定位到 `original`。存在多个重载时可从多个声明位置选择。

插件按 TS 实际解析的包查找声明。包中包含可读的源文件、有效的声明映射和匹配的标识符时，优先打开对应源码。支持外部 `.map` 和内嵌的 Base64 JSON。映射损坏、源码缺失、目标位于包外或需要网络时，保留声明位置。外部映射文件和源码读取上限各为 8 MiB。`kjs why 'catalog#caption'` 可查看同一组声明及可用的 `source` 坐标，行列从 1 开始。

在仓库执行 `npm run test:idea:references` 会创建临时 npm 包，验证别名、重新导出、声明回退和重载导航。该能力只提供导航，不会重写依赖源码。

## TypeScript 调用与期望键

在 [Vue 组件示例](../examples/vue-bindings) 目录运行 `npx kjs idea`。`npm run test:idea:bindings` 从仓库根目录启动独立的 IDEA 测试，覆盖 SFC 默认导出、`Holder<T>.value` 的参数、未完成的回调和 `getCard()` 返回值的补全。插件模型见 [KotlinBinding 与 TsView](../docs/binding-plugins.md)。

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

`npm run test:idea:environments` 会单独打开 [三个模块的示例](../examples/environments/kotlin.json)。源码目录互不重叠的环境可同时分析，各自拥有 Kotlin facet、库、生成源码和 TS 推断上下文。共享模块以 IDEA 原生模块依赖注册，`friends` 设置额外的 internal 可见性。源码根重叠时，点击状态栏的 **Kotlin/JS · 环境名** 或使用 **Tools → Select kjs Environment**。列表只列出有重叠的环境。成功同步后显示并记住选择，同时刷新平台全局对象、补全、诊断和库。未保存的 Kotlin 文档会保留。选择仅作用于 IDEA 分析，不改变 CLI 或 Vite 的构建目标。

环境测试会在临时工程让 `web` 和 `server` 共用源码，验证 `hostInfo.title` 与 `hostInfo.version` 的候选和诊断互换、DOM 库移除与恢复。运行 `KJS_TEST_SECONDARY=1 npm run test:idea:environments` 可检查主模块独立、重叠环境位于次级模块的情形。

## 当前边界

- 每次打开一个包含 `src` 的应用目录。npm 依赖可以位于 workspace 的上级 `node_modules`。目前不从 monorepo 顶层递归导入全部子项目。
- Kotlin 直接导入 JS/TS 具名值时，按环境读取源文件和 npm 清单。新增导入需要短暂的模型同步。TS 引用 Kotlin 时，`virtual:kotlin` 由 Vite 解析，TS 编辑器还需要模板中的 `paths` 映射。
- 首次导入、声明变化和 TS 保存后的同步需要运行 Node 与 KSP。Kotlin 编辑器可在反向声明生成前开始工作。编译错误可能导致反向声明暂时停留在上次成功版本。
- 依赖 IDEA 和 Kotlin 内部 API，插件限定 263 系列。应用构建、检查和热更新继续使用 npm 脚本。
