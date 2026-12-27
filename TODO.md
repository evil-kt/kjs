# kjs 开发 TODO

以 [0.0.4 正式版](https://github.com/evil-kt/kjs/releases/tag/v0.0.4) 为起点。[技术路线](ROADMAP.md)说明要做的选择，本文记录任务、依赖和验收条件。[历史验收与专题索引](#已验收能力与专题索引)保留原编号、结论和复验入口。

**范围只覆盖 kjs。** KVUE 保持 Kotlin Multiplatform，继续面向 Maven / KMP 和 npm / kjs。使用现有产物、独立样例或临时副本评估，不改动原 KVUE 工程、组件声明、导入器、处理器或发布流程。

## 从哪里开始

**本轮并行推进 JavaScript 实际互操作与 KVUE 双栈。** 先让开发者能用原有的 `jso`、组件和表格 API 写业务代码，再根据可复现的差异修复类型、调用或数据表示。双栈先以 KVUE 0.0.2 和 kjs 0.0.4 的真实构件为准。独立 JS 后端及其原型都放到 P100。

| 顺序 | [JavaScript 实际互操作](#javascript-实际互操作) | [KVUE 双栈](#kvue-双栈) |
| --- | --- | --- |
| 先做 | JSI-01 已在标注后的 KVUE 副本验证。下一步用相同方式评估表格签名 | KVUE-01 固化同源组件、同一批 KLIB 的双端回归 |
| 接着做 | JSI-02 验证表格行、列、插槽和写回。JS-06 核对缺键与可空值 | KVUE-02 明确 Maven 与 npm 的构件分工。WS-03 直接消费本地 KMP 输出 |
| 联合验收 | JSI-03 把事件、异步回调和错误带回真实调用方 | PLUG-01 核对生成和编辑器契约。KVUE-03 验证两类工程并存 |

先用[现有实测](ROADMAP.md#已做的双端对照)缩小问题，优先交付可重复运行的独立样例。通用 KMP 交叉矩阵、完整符号图和服务拆分均不阻塞这两项首批任务。此处的顺序不绑定发布版本。

### 优先级

| 等级 | 含义 | 未完成 | 当前范围 |
| --- | --- | ---: | --- |
| P0 | 立刻修正 | 0 | 已发布功能的阻塞问题 |
| P1 | 优先完善 | 8 | 真实 JS 调用、KVUE 双端消费、插件契约与本地产物 |
| P2 | 随演示版本逐步修正 | 12 | 跨语言语义与导航、通用 KMP 验证、增量更新和推断服务 |
| P3 | 演示阶段稳定后开始逐步考虑 | 21 | 现有后端局部优化、语言表示、编译服务、深层重构与多工程 |
| P10 | 正式版之前准备 | 3 | 工具链、双渠道发布约定、配套工具范围 |
| P100 | 未来路线 | 8 | 公共核心、其他语言服务、反射与远期后端研究 |

共 **216** 项，已验收 **164** 项，待办 **52** 项。表中只统计未勾选项。已验收任务沿用原编号和验收时的优先级，包含 11 项未单独标优先级的 BIND 和 VERIFY 用例。

### 怎样判断完成

- 每个编号只设一个复选框。实验要交付可复现输入、产物、正反例和取舍。证据支持停止实验时可以勾选评估项，后续实现仍须单独验收。
- 涉及编译结果的改动需对照独立冷编译。涉及 IDE 的改动需覆盖未保存编辑、错误与撤销。涉及互操作的改动同时验证 Kotlin 与 JS 调用方，保留语言逻辑、真实引用和错误位置。
- 共同回归入口见[0.0.4 验收基线](#004-验收基线)。沿用 TypeScript 6、原版 K2 和已发布的 JS 后端。候选路径先隔离验证，不改变现有工程的默认行为。

## JavaScript 实际互操作

[使用场景与判断依据](ROADMAP.md#javascript-实际互操作) · [KVUE jso 示例](examples/kvue-jso/README.md) · [表格实测](benchmarks/native-interop/README.md)

- [x] **JSI-01 · P1** [#86 独立注解包](packages/annotations/README.md)在 KVUE v0.0.2 副本验证通过。直接导入已标注的 `jso` 后，CLI 与 IDEA 从业务 KLIB 读取契约。嵌套读写、错键、别名、跨函数泛型传递和 `.d.mts` 均通过。普通 KMP、未标注的原包和同名重载保持原语义。动态键和不透明的单次展开保留动态结果。[回归测试](integration/annotations.test.mjs) · [旧包转发示例](examples/kvue-jso/src/Jso.kt)
- [ ] **JSI-02 · P1** [泛型插槽与列名](docs/binding-plugins.md#重载和组件契约)已在 KVUE 副本的泛型 Vue 组件中验证，`jso` 行通过原生 `ArrayList` 传入真实 ElTable，追加和点击回传通过。继续覆盖原始绑定以及三种行表示。用真实 Element Plus 表格分别输入 Kotlin 行、`jso` 行和纯 JS 行。让 `data` 的元素类型传至列名、`rowKey`、插槽和事件，拒绝不存在的字段、跨表误用与只读写入。区分原始 KVUE 签名、可由适配器补充的类型信息、实际可传的容器。比较原值与 Vue 代理下的编辑、追加、替换、清空、重新赋值和 DOM 结果。禁止靠隐藏复制或强制刷新通过。
- [ ] **JS-06 · P1** 在 TS-10 的类型区分之外，检查运行时缺键、显式 `undefined`、`null` 与省略实参的往返。对照默认值、`Object.hasOwn`、赋值、JSON 和泛型传递，记录无法无损区分的情形。以选填 Prop、默认回调与 JS 对象写入为首批场景，核对两端的实参数量、属性存在性和读回值。
- [ ] **JSI-03 · P1** 用 TS 调用 Kotlin 公开方法，再由 Kotlin 调用 JS / Vue 回调。覆盖同步返回、同步抛错、Promise 成功与拒绝、`suspend`、`Unit?` 和接收者身份。对照纯 JS 行为、[回调矩阵](#cor-05-回调验收矩阵)和 TS 声明，确认参数只求值一次，JS 回调不收到额外的 Continuation，忽略 Promise 的宿主有明确拒绝处理策略。

## KVUE 双栈

[构件分工](ROADMAP.md#推荐的-kvue-双栈方案) · [双端对照结果](ROADMAP.md#已做的双端对照) · [现有制包入口](packages/kvue/pack.mjs)

- [ ] **KVUE-01 · P1** 已在隔离副本用 `RowPicker<T>` 做成双消费端样例。两个渠道的运行库、KVUI、处理器与插件摘要一致，KSP 输出一致，两端的 jsdom 挂载、事件、泛型作用域插槽与卸载通过，kjs 侧另在 Chrome 验证了 Vue 和 Kotlin 热更新。仍需固化上游交付和传统构建的浏览器回归。Gradle 解析 Maven 产物，kjs 使用本地 npm 归档，各自编译同一份组件，记录实际 KLIB、插件和处理器摘要。回归 Prop、Emit、`jso`、缺少必填参数及事件类型错误。增加浏览器挂载、双向绑定、插槽和卸载，分别核对 DOM、事件次数与清理。kjs 应用不调用 Gradle。
- [ ] **KVUE-02 · P1** 依赖 KVUE-01。用同一批构件生成 Maven 坐标到 npm 包内文件的清单，记录来源、摘要、库生产版本、目标 Kotlin / KSP 组合、编译器插件变体和必要的传递依赖。验证 DOM KLIB、Vue 和共享运行时各自在同一应用内只加载一份。模拟缺失、冲突和不支持的版本，构建前定位到具体构件。先本地制包，不向外部仓库发布。
- [ ] **WS-03 · P1** 支持在 kjs 消费侧引用已有的本地 KMP JS 产物。声明或 KLIB 更新后通知相应环境、IDEA 和 Vite。无需改动 KVUE 或要求重新发布依赖。依赖 KL-04、INC-05。用替换成功、替换失败、恢复三步检查下游看到的类型和运行时代码是否同版。以 KVUE 的本地构件目录为首个消费样例，保留现有 npm 包路径作为对照。
- [ ] **PLUG-01 · P1** 以 [BookCard.vue](examples/vue-bindings/src/components/BookCard.vue) 和 [KVUE 适配器](examples/kvue-editor) 对照 npm 入口、平台声明、KLIB、KSP、编译器插件、TS 类型规则、Kotlin 绑定、IDEA 投影与 Vite HMR。列出各能力的提供者、版本、信任要求、来源和更新范围。验证未安装、禁用、不兼容和重装后的诊断与恢复。重点对照两端对默认 Prop、事件别名、`v-model` 及插槽的识别。未保存时的提示与保存后的构建检查要能逐项解释。
- [ ] **KVUE-03 · P1** 依赖 PLUG-01。在隔离 IDEA 配置先分别打开 Gradle / KMP 和 kjs 目录，再检查两个插件同时安装时的声明归属。覆盖首次导入、重新打开、未保存编辑、导航和撤销。每个组件只能有一个有效声明提供者。无法隔离时明确提示冲突并保留独立配置方案，不改用户全局设置。

**双栈的阶段目标。** 一个共享组件源码样例、两条消费路径、每个运行库模块一份经过核验的 JS KLIB。分别记录能共享的能力和需要显式适配的行为。通用库作者的双渠道发布规范留给 REL-01。

## KSymbol 与跨语言语义

[来源模型与反例](ROADMAP.md#ksymbol-与跨语言语义) · [既有重构能力](#6-idea-开发体验) · [跨包契约](#2-跨模块与-klib)

- [ ] **KS-01 · P2** 从 [Book 与 Album](examples/idea-references/src/Book.kt) 建立最小 `KSymbol` 记录。关联逻辑声明、实际声明位置、`TsSymbol`、Kotlin 绑定和视图。记录工程、模块、容器、重载、文档版本与范围。证明同形类型和同名属性不会合并，别名与重导出仍可还原来源。
- [ ] **KS-02 · P2** 依赖 KS-01。跟踪 `Pick<Book, "title">`、`Book["title"]`、有限的 `keyof` 与泛型实参，在 TS、Vue 虚拟文档和返回 Kotlin 的投影中恢复字段来源。标记直接、别名、固定外部名、派生、未知及只读位置，分别输出导航、引用、可写与失效依据。
- [ ] **KS-03 · P2** 依赖 KS-02。用 [跨语言引用示例](examples/idea-references) 将 `Book.title` 改为 `name`，从 Kotlin 声明和可确定的 JS、TS、Vue 引用各发起一次。验证派生类型键与使用方一起改变，`Album.title`、无关字符串、局部别名和固定 `@JsName` 不变。预览冲突、版本过期和整体撤销均需覆盖。
- [ ] **IDE-05b · P2** [第一部分 #59](https://github.com/evil-kt/kjs/issues/59) 已支持从 Kotlin 跳到 npm 最终声明或映射源码，区分别名与原始声明并保留多个重载候选。剩余 KLIB 来源、投影成员和组件派生事件的导航。复用 KS-02，对只有二进制声明、多个候选或缺少源映射的情况显示实际可达目标。
- [ ] **IDE-07e · P2** 在 IDE-07c 的基础上扩展实时导出对继承、嵌套类型、复杂约束、`jsinfer` 和跨环境类型的覆盖。检查更多 TS 工程解析路径，并缩短首次同步期间等待正式声明的时间。用同一组编辑分别比较草稿补全、保存后的 `.d.mts` 与 TS 6 诊断，记录首次可用时间。
- [ ] **INC-01 · P2** 记录跨语言符号依赖。能从 TS 导出追到 Kotlin 调用者，也能从 Kotlin 公开签名追到 TS 使用方。区分声明变化与纯实现变化。复用 KS-01 的身份，分别记录已命中和未命中的查找、作用域以及读取的类型契约。用新增重载和仅改函数体对照实际失效集合。
- [ ] **IDE-07d · P3** 扩展 Kotlin 声明的重构范围，覆盖方法、类型、顶层函数、跨环境来源、虚拟文档上的派生名称以及保存与预览并发时的冲突处理。沿用 KS-03 的冲突与撤销规则，缺少唯一可逆映射时只提供导航或冲突提示。

## KMP 双栈与工作区

KVUE-01、KVUE-02 和 WS-03 见[近期双栈任务](#kvue-双栈)。以下为通用库的扩展验证。

[双向验证矩阵](ROADMAP.md#kmp-双栈与工作区) · [已有 KLIB 验收](#2-跨模块与-klib) · [已有工作区支持](#10-工作区与本地协作)

- [ ] **KMP-01 · P2** 用独立小型 KMP 库和 kjs 库各生产一次 JS KLIB，固定 Kotlin 2.5.0。每份归档记录 SHA-256，分别由传统 Kotlin/JS 与 kjs 直接消费。对照无插件的函数、类、泛型和集合，记录四种组合的解析、链接与运行结果，禁止在消费前重编上游。
- [ ] **KMP-02 · P2** 依赖 KMP-01。在矩阵中加入 `inline` 工厂、集合继承、`is`、`suspend`、`@JsView`、插件生成代码与运行时初始化。区分标准库 ABI、元数据、插件和 JS 链接问题。标明可直接复用、附条件复用或必须分开构建的范围，给出最小失败样例及诊断。用已有 KVUE 产物复核适用部分。
- [ ] **INC-02 · P3** 从完整 KLIB 内容失效逐步细化到 ABI。普通内部实现改动尽量只重链接，公开签名、inline 函数体、常量和 friend 可见成员要正确影响下游。依赖 INC-01、KL-04。用 KMP-02 的实际样例核对下游重新分析和重链接范围。
- [ ] **WS-01 · P3** 从 monorepo 根目录发现多个含 `kotlin.json` 的应用和库。定义项目边界、同名环境的全限定标识、共享源码归属及循环依赖诊断。CLI 和 IDEA 展示相同项目图。
- [ ] **WS-04 · P3** 从工作区根目录一次导入多个应用，按需启动与释放对应服务。切换应用时隔离平台、版本、生成源码和未保存编辑。依赖 WS-01、IDE-02。
- [ ] **WS-05 · P3** 把本地链接、工程内 `dependsOn` 和 npm 包的类型来源统一到解析图。不同来源指向同一份 JS 实现时保持单例身份，冲突时显示完整来源链。对照 WS-03 的本地产物和已安装的 npm 依赖，验证重复入口与版本冲突。

## 编译服务与增量更新

[共享与隔离边界](ROADMAP.md#编译服务与增量更新) · [已验收的常驻编译](#8-编译服务与增量编译) · [现有 HMR](#7-vite-与热更新)

### 近期的进程与失效范围

- [ ] **SVC-04 · P2** 在声明快照就绪时延迟启动 TS Worker。合并相同的并发查询，支持取消、超时和服务重启。常见调用可本地完成时不建立查询连接。依赖 TS-04、TS-05。分开记录声明预处理和首次在线求值。按声明去重，比较本地命中与 TS 回退的结果和诊断。离线命中的样例不产生查询，取消与重启后不得提交过期结果。
- [ ] **INC-03 · P2** 继续处理星号导入、继承与重写、构造器、投影形状变化。普通函数和显式 import 见 VITE-09，源文件见 VITE-05，普通类成员见 INC-07。结合 INC-01 做增量与全量对照，记录漏编和过度失效的文件。
- [ ] **INC-04 · P2** 跟踪 KSP 输入与生成文件的归属。支持精确依赖的处理器按受影响输入更新，聚合型或依赖未知的处理器保留安全的全量路径。以生成物新增、移动和删除验证归属，失败时保留上一版可用结果。
- [ ] **VITE-11 · P2** 继续验证复杂的重新导出与循环依赖。细化共享 TS 模块的更新范围，减少根组件重载。使用 INC-01 的语义依赖和 Vite 模块图分别判断是否重编、是否热替换。覆盖共享依赖、状态保留、错误和撤销。

### 演示稳定后再评估共享成本

- [ ] **INC-06 · P3** 在 [现有 HMR 测量](benchmarks/README.md) 的基础上分开记录首次准备、JVM 命中、TS 回退、KSP、FIR、IR、链接和 DOM 回执耗时。把编辑器补全延迟与构建耗时分别呈现。
- [ ] **SVC-02 · P3** 合并独立的 TS 回退请求，按依赖分层处理嵌套调用，保留 Lambda 输入与输出两轮推断。每条诊断仍能映射回正确的 Kotlin 参数。依赖 SVC-01。
- [ ] **SVC-03 · P3** 分离精确调用缓存与结果结构复用。`jso("name" to "Ada")` 和 `jso("name" to "Bob")` 可共用同一字段结构，依赖字面量的 `signals("save")` 与 `signals("delete")` 不能被错误合并。
- [ ] **SVC-05 · P3** 先共享 Node 侧依赖图、导出索引和只读快照，再评估 JVM 编译器进程池。按工程、环境、版本和插件组合隔离可变状态。IDEA 自身的 FIR Session 留在 IDE 内。
- [ ] **SVC-06 · P3** 依赖 SVC-04、SVC-05、INC-06。用同一工程的 CLI 检查、Vite 开发和 IDEA 查询比较现有会话与可选 `kjs daemon` 原型。记录启动时间、重复解析次数、峰值内存、失效命中和崩溃恢复。验证多版本、未保存草稿隔离及服务退出后独立构建仍可用。没有明确收益时保留现有进程布局。
- [ ] **INC-08 · P3** [首次引用新依赖符号](benchmarks/native-interop/README.md#链接顺序与重建边界)时尝试按需装载缺失的 IR。用 `uppercase()` 首次出现的单文件修改对照按模块和按文件输出，核对导入顺序、初始化副作用、输出字节与浏览器状态。依赖无法安全补入时仍走完整重建。
- [ ] **VITE-13 · P3** 在可证明安全时扩大成员筛选范围，覆盖保存的实例、跨文件返回对象和共享状态。需要验证构造器身份与实例生命周期。用保存的实例和共享对象验证保守重载路径，不能只据模块名缩小更新范围。

## 插件与宿主

PLUG-01 先在 [KVUE 双栈](#kvue-双栈)中验收，再考虑其他框架。

[扩展边界](ROADMAP.md#插件与宿主) · [已有绑定能力](#绑定插件) · [独立 IDEA 插件](idea/README.md)

- [ ] **PLUG-02 · P3** 依赖 PLUG-01、KS-02。用独立 npm 包和第二个非 KVUE 上下文验证同一契约。先测普通 JS 库，按需要再选 React 或 SolidJS。检查变量和泛型传递、跨 KLIB 调用、运行时求值顺序、补全、导航和失效范围。核心不得根据框架名分支。

## 现代 JavaScript 代码生成

[路线与判断条件](ROADMAP.md#现代-javascript-代码生成) · [已有对象行为](#阶段三-kotlin-原生对象表示) · [已有集合与运行时](#4-集合与运行时)

本节全部为 P3。演示阶段稳定且已有互操作用例能说明收益后，再比较现有后端的生成成本。

### 先确定生成成本来自哪里

- [ ] **JS-01 · P3** 固定一个含 `Book`、属性读写、集合遍历与 `suspend` 导出的最小工程。保留 0.0.4 单文件和整模块输出、对应手写 ESM、`.d.mts` 与相同的调用断言。区分业务代码、运行时、导入和初始化，分别记录未打包与 Vite 打包后字节数、gzip、冷编译与热更新耗时。注明手写版本省掉的 Kotlin 语义。
- [ ] **JS-02 · P3** 依赖 JS-01。选一个真实的额外包装、访问器或方法调用，复用现有 [JS 阶段](compiler/backend/JsPipeline.kt) 做一次局部转换。核对参数只求值一次、公开属性和 `@JsName`、构造器身份、源码映射及 TS 签名。提交改动前后差异，指出能否只靠现有后端解决。

### 按语义逐项试验

以下实验以 JS-01 为对照。缺失值与省略参数的 JS-06 已移至[近期互操作](#javascript-实际互操作)。

- [ ] **JS-03 · P3** 在 OBJ-09、OBJ-10 的评估上试验纯记录表示。对照普通 data class、显式 `@JsObject` 候选及 JS 字面量。逐项检查构造与校验、访问器、`copy`、解构、相等与哈希、`is`、枚举和 JSON。没有运行时身份依据的对象不能直接通过 Kotlin 类检查。
- [ ] **JS-04 · P3** 对照 sealed 层次与 TS 可辨识联合。让 TS 穷尽处理已知分支，检查泛型载荷、标签冲突和未知分支输入。Kotlin `when` 与 JS 侧判别结果应一致。
- [ ] **JS-05 · P3** 试验向 JS 暴露枚举的字符串或数字字面量。验证正反映射、未知值、重复值、声明输出，以及 Kotlin 的 `entries`、`name` 和实例身份。
- [ ] **JS-07 · P3** 基于 COR-01 至 COR-07 对照现有挂起桥接和原生 `async/await`。核对同步执行段、微任务顺序、`Unit` 与 `Unit?`、嵌套 Promise、异常、取消和回调实参数量。标出仍需状态机的调用，不能破坏 Kotlin 内部挂起约定。
- [ ] **JS-08 · P3** 在 ARR、COL 已验收行为上，挑选数组、Map 或 Set 的高频操作试用原生 JS 方法。用越界、稀疏数组、对象键、只读视图、惰性迭代和 Vue 代理反例筛掉不等价转换。比较实际调用成本和最终包体积。
- [ ] **RT-05 · P3** 演示阶段稳定后再评估如何利用 Kotlin 编译器生成更便于 JS 打包器裁剪的 `@evil-kt/stdlib`。保留 JS/TS 可直接使用的公开导出、跨模块类型身份和初始化语义。由最终打包器根据应用依赖图决定保留哪些代码。

## 暂缓范围

### P10 正式版之前准备

- [ ] **ENV-06 · P10** 让工具链版本扩展独立于应用升级，保留精确版本与校验摘要。首次安装、禁用脚本、重装、离线和 workspace 提升场景共用初始化规则，不覆盖用户配置。
- [ ] **REL-01 · P10** 明确库作者的制包和发布约定，涵盖 Kotlin Multiplatform 的 Maven 与 npm 双渠道发布、依赖版本对应关系以及兼容性说明。KVUE 继续作为评估对象，由原项目管理其构建和发布。以 KMP-02 的验证结果决定单一 KLIB、兼容子集或分开的构件，给出消费者选择规则和升级例子。
- [ ] **REL-02 · P10** 正式版前确认调试器与断点、测试框架接入和上线部署的支持范围。暂不细分实现任务。

### P100 未来路线

- [ ] **FUT-01 · P100** 结合 kjs、kgo 和 KSharp 的实际需求，评估[evil-kt 公共核心](docs/evil-kt-core.md)的提取和其他宿主适配。
- [ ] **FUT-02 · P100** 评估 TypeScript 7、ts-go 及其他语言服务的接入，保留 TypeScript 6 的互操作用例作对照。
- [ ] **FUT-03 · P100** 评估独立 LSP 的能力范围和跨语言来源追踪，保持 IntelliJ 平台内的原生开发体验。
- [ ] **FUT-04 · P100** 评估基于 KModuleMetadata 的 Kotlin 反射体系，区分运行时元数据和编译期类型契约。单独核对注解、默认参数、可调用成员、多库注册和裁剪成本，避免把编辑器索引带入运行时。
- [ ] **FUT-05 · P100** 按 OBJ-07、OBJ-10 和 COL-08 的评估结果，继续研究完整 `@JsObject` 与基础值的全局隐式转换。JS-03 先验证有限记录，完整能力和默认隐式转换仍待决策。
- [ ] **FUT-06 · P100** 在现有迭代协议基础上，评估生成器的自定义 `next` 输入、完成值与 `throw` 转发。参见 COL-06 和 COR-08。

#### 独立后端（远期，不排期）

只有多组真实互操作用例长期受阻，且局部修复和显式适配均无法满足需求时，才重审以下两项。当前不做独立生成原型。

- [ ] **JS-09 · P100** 仅当 JS-02 给出上游生成阶段的具体限制时，试做从有限 Kotlin IR 到 ESM 的独立生成原型。复用 K2 与 KLIB，覆盖类、函数、模块导入导出及源码映射。对不支持的输入明确诊断或按整模块退回。与原驱动核对 ABI、初始化顺序、声明和增量结果，记录维护成本。
- [ ] **FUT-07 · P100** 根据 JS-09 和 KMP-02 的证据决定是否维护独立的现代 JS 后端。比较 IR 覆盖、KLIB 兼容、运行时身份、源码映射、HMR、性能和随 Kotlin 升级的成本。保留原版后端的方案也要记录结论。

## 0.0.4 验收基线

- [正式发行](https://github.com/evil-kt/kjs/releases/tag/v0.0.4)由[同一次工作流](https://github.com/evil-kt/kjs/actions/runs/51966627903)发布三个 npm 包及 IDEA 插件 ZIP。CLI、Vite、IDEA 和标准库制包使用[原版编译器类](docs/stock-compiler.md)。版本与包校验见[发布说明](docs/npm-release.md)。
- 仓外书架安装 `@evil-kt/kjs@0.0.4`，使用本地 KVUE 0.0.2 归档与编辑器适配器。IDEA 直接打开目录后，`select` 只补全选中字段，未保存的必填属性变动触发诊断，Vite 浮层点击后定位到 Kotlin 文件、行和列。
- 在 macOS arm64、Node.js 23.11.0、Vite 8.4.4 的独立工程中，四类编辑各进行 6 轮修改和撤销。48 次更新每次仅改写一个 JS 实现文件，未整页刷新，筛选、搜索与未提交页码均保留。这是一次观察，不能作为跨机器的固定时延门槛。

| 仓外书架修改 | 编译中位数 | 写入源码到浏览器检测到变化的中位数 |
| --- | ---: | ---: |
| 组件文字 | 15 ms | 94.5 ms |
| 组件逻辑 | 54 ms | 152 ms |
| 普通 Kotlin 函数 | 28.5 ms | 86 ms |
| TS 直接导入的 Kotlin 模块 | 30 ms | 95 ms |

| 变更涉及 | 复验入口 |
| --- | --- |
| 基础行为与编译链 | `npm test`、`npm run test:integration`、`npm run test:store:stock` |
| 类型、跨包与协程 | `npm run test:vue`、`npm run test:interop`、`npm run test:coroutines` |
| 安装、编辑器和重构 | `npm run test:idea:installed`、`npm run test:idea:references`、`npm run test:idea:live` |
| 常驻编译与 Vite | `npm run test:files:verify`、`npm run test:fir`、`npm run test:ir`、[书架测量方法](benchmarks/kvue-esm/README.md) |

## 历史记录说明

从 `0.12.0-jso.1` 起积累的验收按原专题和编号保留。历史表中的版本、工期估计和性能数字只适用于当时的样例。已完成的评估不表示对应功能默认开启。当前待办统一见[工作方向](#从哪里开始)，历史问题见[排查记录](docs/interop-findings.md)。

## 首个 Preview 的三组工作

四项 P0 和十八项 P1 均已完成。下文按三组记录开发验证与候选构件验收。

### 第一组 工程与构建正确性

- [x] **ENV-07 · P0** [默认工程能直接加入首个 TS 文件](https://github.com/evil-kt/kjs/issues/1)。安装钩子与 `kjs init` 默认写入 `["kotlin", "es"]`。[安装回归](integration/install.test.mjs)覆盖纯 Kotlin、TS 和 JS 调用 `Book.kt` 以及错误属性诊断。[配置测试](test/environments.test.mjs)验证显式平台、旧工程和已有配置的行为保持不变。关联 ENV-01、ENV-03。
- [x] **INC-09 · P0** [INC-09 验收](https://github.com/evil-kt/kjs/issues/2)通过。按实际编译结果核验完整产物清单，缺失或损坏时重建受影响的环境。[离线回归](integration/cache.test.mjs)验证入口可执行、输出目录恢复和多环境隔离。
- [x] **WS-06 · P0** [WS-06 验收](https://github.com/evil-kt/kjs/issues/3)通过。从提升后的 ESM 入口核对运行时。子应用和工作区通过托管链接共享同一个 `Pair`。[工作区测试](integration/workspace.test.mjs)覆盖重建和冲突。
- [x] **CLI-01 · P1** [CLI-01 验收](https://github.com/evil-kt/kjs/issues/5)通过。`check` 仅写内部缓存，独立构建在所有目标检查通过后才复制产物。[命令回归](integration/outputs.test.mjs)核验文件内容和时间戳。
- [x] **ENV-01 · P1** [ENV-01 验收](https://github.com/evil-kt/kjs/issues/6)通过。统一 CLI 和 IDEA 的环境设置，补齐 Schema、TS 类型和帮助说明。[导入对照](integration/settings.test.mjs)覆盖初始化、继承、路径归属及错误配置。
- [x] **ENV-04 · P1** [ENV-04 验收](https://github.com/evil-kt/kjs/issues/7)通过。保留旧工程的信任范围，Node 插件在加载前检查投影依赖。[筛选矩阵](test/packages.test.mjs)及 [IDEA 对照](integration/settings.test.mjs)验证四类角色及禁用行为。
- [x] **ENV-05 · P1** [ENV-05 验收](https://github.com/evil-kt/kjs/issues/8)通过。补齐版本、JRE、镜像认证和缓存校验诊断。[工具链回归](integration/preflight.test.mjs)与[镜像回归](integration/registry.test.mjs)验证故障及恢复。保留 `env` 和 `setup` 两个排错入口。
- [x] **INC-05 · P1** [INC-05 验收](https://github.com/evil-kt/kjs/issues/9)通过。补齐锁文件、npm 声明和配置输入监听，排除生成目录。[监听回归](integration/watch.test.mjs)和[快照回归](integration/snapshots.test.mjs)验证故障恢复和精确撤销。
- [x] **VITE-04 · P1** [VITE-04 验收](https://github.com/evil-kt/kjs/issues/10)通过。监听 `vite.config.kt` 和配置环境依赖，修复后重载 Vite，复用应用编译会话。[服务测试](integration/vite-config.test.mjs)核对响应头与编译次数。
- [x] **VITE-06 · P1** [VITE-06 验收](https://github.com/evil-kt/kjs/issues/11)通过。原生 Vite 和 `kjs vite` 只注册一次插件，独立编译消除 Vite 专属地址。[三种入口对照](integration/hosts.test.mjs)核对声明、调用和构造器身份。

### 第二组 TypeScript 与 IDEA 开发体验

- [x] **TS-23 · P0** [TS-23 验收](https://github.com/evil-kt/kjs/issues/4)通过。新增 `kjs types`，在内部隔离准备声明并打印合并选项。[独立 tsc 测试](integration/tsc.test.mjs)覆盖直接和虚拟导入、旧声明失效及空缓存 Vite 构建。
- [x] **IDE-02 · P1** [IDE-02 验收](https://github.com/evil-kt/kjs/issues/12)通过。IDEA 按版本提交引用和声明。[实时编辑测试](idea/live-test/src/ShelfStarter.kt)验证旧结果失效、未保存编辑、撤销和保存后的 CLI 诊断。
- [x] **IDE-03b · P1** [IDE-03b 验收](https://github.com/evil-kt/kjs/issues/13)通过。IDEA 按环境提供 npm 表达式候选、来源和自动导入。[真实补全测试](idea/test/NpmCompletionTest.kt)验证 Vue、别名、重选和同名 Kotlin 声明。
- [x] **IDE-04 · P1** [IDE-04 验收](https://github.com/evil-kt/kjs/issues/14)通过。补齐导入函数的参数提示、直接可判定的重载筛选、字面量键和快速文档。[IDEA 实测](idea/test/CallHintsTest.kt)覆盖 `select`、`ref` 与 `watch`。
- [x] **IDE-08 · P1** [IDE-08 验收](https://github.com/evil-kt/kjs/issues/15)通过。IDEA 提供可复制的安装建议与手动同步。[依赖测试](test/advice.test.mjs)核对五种包管理器，真实书架工程验证缺少 Vue、关闭通知和恢复后重新补全。

### 第三组 真实消费端验收

使用[发布流程](docs/npm-release.md)产出的同一组三个 npm 构件，在仓库外的临时工程中验证。[候选包验收记录](docs/preview.md)列出构件版本与摘要、环境、复验命令和结果。

- [x] **PRE-01 · P1** [PRE-01 验收](https://github.com/evil-kt/kjs/issues/16)通过。空工程的自动和手动初始化、混编、Node 执行及错误恢复均通过。
- [x] **PRE-02 · P1** [PRE-02 验收](https://github.com/evil-kt/kjs/issues/17)通过。验证 Vue 应用、独立 tsc、虚拟与直接入口、共享状态、配置重载和恢复。
- [x] **PRE-03 · P1** [PRE-03 验收](https://github.com/evil-kt/kjs/issues/18)通过。KVUE 两种入口共 90 次目标组件更新通过，错误浮层能跳转至 IDEA，修复和撤销保留草稿及焦点。
- [x] **PRE-04 · P1** [PRE-04 验收](https://github.com/evil-kt/kjs/issues/19)通过。纯 KLIB 和纯 TS 消费、普通和提升安装的 Pair 身份、挂起回调和 Unit 语义通过。
- [x] **PRE-05 · P1** [PRE-05 验收](https://github.com/evil-kt/kjs/issues/20)通过。五种管理器通过本机认证镜像获取标准库和协程。校验失败可诊断，离线复用未访问镜像。
- [x] **PRE-06 · P1** [PRE-06 验收](https://github.com/evil-kt/kjs/issues/21)通过。IDEA 2026.3 原生工程导入、Vue 编辑辅助、跨语言重命名和 TS 实时编辑通过。
- [x] **PRE-07 · P1** [PRE-07 验收](https://github.com/evil-kt/kjs/issues/22)通过。重装、离线命中、运行时故障诊断、缺失模块自动重建和配置撤销均通过。[恢复测试](integration/preview/recovery.test.mjs)验证用户文件保护。

## 已验收能力与专题索引

此前已完成跨模块与语言互操作 9 项、标准库与运行时 5 项。详见[示例、约束和测量结果](docs/interop-round.md)。运行 `npm run test:interop` 检查跨包消费、双向引用、Vue 绑定和运行时行为。`npm run bench:members` 复现共享标准库的体积对照。RT-04 和 COL-08 是评估任务，结论为保留共享类成员和显式值转换。

[协程与 JavaScript 异步互操作](#11-协程与-javascript-异步互操作)覆盖 COR-01 至 COR-08。运行 `npm run demo:coroutines` 体验[异步书架](examples/async-books)，或阅读[安装说明、测试数据和编译器边界](docs/coroutines.md)。

[COL-05 原生 Map 与 Set](docs/native-interop.md#原生-map-与-set)已实现，可运行 `npm run demo:collections` 体验[双向调用](examples/native-collections)。COL-01、IDE-01 与 SVC-01 的专项入口分别是 `npm run test:array`、`npm run test:diagnostics` 配合 `npm run test:idea:diagnostics`、`npm run test:snapshots`。库作者发布工具与调试等暂缓事项见[暂缓范围](#暂缓范围)。

[第二轮 JavaScript 原生互操作](#第二轮-javascript-原生互操作)的实现包括原生数组、公开属性、命名类型和 JS 类，详见[书架容器](examples/native-store)与[实测结果](benchmarks/native-interop/README.md)。第一轮已验证的 [IDEA 跨语言引用与重构](#6-idea-开发体验)继续作为回归基线。

[已有能力](ROADMAP.md#目前能用到哪里)单独记录。当前优先级见[从哪里开始](#从哪里开始)。同一优先级内，依赖已经满足的任务可以并行推进。

| 已验证的方向 | 相关任务 | 可见成果 |
| --- | --- | --- |
| 前端类型推断（已验证） | TS-01 → (TS-02 + TS-05) → TS-03 → TS-04，TS-02 后可做 TS-08 | `identity`、`keyof`、`T[K]` 和静态键 `jso` 在 JVM 本地求解，错误字段仍然标红，读写权限不丢失 |
| 跨模块类型（已验证） | KL-01 与 KL-02 → KL-03 | 删除上游源码后，下游能重新包装并写回 `preset().meta.rank` |
| IDEA 跨语言协作 | IDE-05a → IDE-07a → IDE-07b → IDE-07c（已验证） | 从 Kotlin、JS、TS、Vue 发起 `Book.title` 的跨文件重命名并整体撤销。Kotlin 未保存时，TS 也能看到导出变化 |
| 第二轮运行时（已验证） | ARR-01 → STD-01 至 STD-04 → ArrayList 与对象保名 | JS 直接读写 `books[0].title`，Kotlin `clear()` 后 JS 持有的数组引用仍有效 |
| 第二轮类型系统（已验证） | SYM-01 → 命名类型 → class 完整投影 | Kotlin 可以直接导入 `Book` 和 `Store<T>`，IDEA 与 CLI 对成员和构造参数给出一致的判断 |
| 数组传参 | COL-01 | 保留定长数组的元素写入和行引用，拒绝把已保存的数组交给允许改变长度的 TS 参数 |
| 协程与异步回调 | COR-01 至 COR-08 | JS 等待 Kotlin 挂起结果，Kotlin 等待 TS Promise。回调按实际挂起点选择调用方式，任务取消和异步迭代由可选包提供 |
| 编辑响应 | SVC-01 和 IDE-01 | 复用未变化的文件快照，外部声明变化触发检查，错误定位到业务字段 |

| 工作清单 | 需要解决的问题 |
| --- | --- |
| [首个 Preview 的三组工作](#首个-preview-的三组工作) | 工程与构建、TypeScript 与 IDEA、真实消费端验收 |
| [第二轮 JavaScript 原生互操作](#第二轮-javascript-原生互操作) | 两条实施路线、六个阶段及联合验收 |
| [1 TypeScript 类型系统](#1-typescript-类型系统) | 本地求值、延迟展开、回退与类型精度 |
| [2 跨模块与 KLIB](#2-跨模块与-klib) | 类型契约的归属、复用与失效 |
| [3 对象与类](#3-对象与类) | 字段名、原型、结构赋值和模块导出 |
| [4 集合与运行时](#4-集合与运行时) | 原生数组、Map、Set、迭代器与基础语义 |
| [5 JS 和 TS 透明导入](#5-js-和-ts-透明导入) | 从 Kotlin import 到真实 JS 符号 |
| [6 IDEA 开发体验](#6-idea-开发体验) | 源码导航、跨语言重构、自动导入、补全、诊断与文档 |
| [7 Vite 与热更新](#7-vite-与热更新) | 直接导入 Kotlin 源码、模块身份和状态保留 |
| [8 编译服务与增量编译](#8-编译服务与增量编译) | 推断成本、进程复用和精确失效 |
| [9 工程配置与依赖](#9-工程配置与依赖) | 环境、平台、工具链、插件与诊断 |
| [10 工作区与本地协作](#10-工作区与本地协作) | 多包工程、本地 KMP 产物与环境隔离 |
| [11 协程与 JavaScript 异步互操作](#11-协程与-javascript-异步互操作) | `suspend` 导出、Promise 投影、回调推断、取消与异步迭代 |

## 第二轮 JavaScript 原生互操作

**第二轮 57 项已完成验收。** 本轮覆盖 Kotlin 对象进入 JS 后的原生表示，以及 Kotlin 对 JS / TS 声明的直接消费。运行时路径、适用版本和升级步骤见[原生集合与对象](docs/native-interop.md)。命名类型和类的适用范围见[前端检查与跨包契约](docs/named-types.md)。OBJ-08、OBJ-10 的交付为设计评估，普通方法继续沿用 Kotlin 命名，`@JsObject` 暂缓。

### 设计约束

- **Kotlin 逻辑语义优先。** 维护语言和公共标准库已定义的契约，包括静态类型、泛型、返回值、状态变化、相等性和约定的异常。`Int` 始终具有 32 位有符号整数语义。底层存储、对象原型及具体算法可以随宿主变化。
- **优先原生表示。** Kotlin 和 JS 操作同一对象，各自遵循调用语言的规则。允许有限修改 FIR、IR、JS 后端和标准库。容器的运行时身份由创建方式决定，经过 `Any`、`T` 或 TS `any` 也应保持。禁止依赖调用点猜测并自动转换 `ArrayList`，用户无需改用另一种集合工厂。
- **类型统一。** 导入的 TS 类型和 class 统一用 `TsType` 表达。FIR 负责推断、候选、子类型和赋值检查，IR 可擦除类型，保留构造、调用、属性访问等必要操作。CLI、Vite 和 IDEA 使用同一套规则。
- **兼容边界。** 维护 kjs 自身的 KLIB、ABI 和运行时一致性。允许与传统 Kotlin/JS KLIB 有限不兼容，明确诊断已知冲突。保留[公共核心的设计边界](docs/evil-kt-core.md)，只在 kjs 内实施本轮任务。

### 顺序与工作量

运行时方向覆盖阶段一至三，类型系统方向覆盖阶段四和五，两条线可以并行。阶段六使用两条线的实际产物联合验收。下表保留开工前的单人初估，合计 16～30 个开发日。ARR-01 证明原生数组子类可由现有后端生成。命名类型使用 typealias 和 TsView，新增的维护成本集中在 K2 版本适配。

| 阶段 | 工作项 | 主要交付 | 开发日 |
| --- | --- | --- | ---: |
| [一 独立标准库](#阶段一-独立标准库) | STD-01 至 STD-07 | 配套的标准库 KLIB 和 JS 运行时 | 2～4 |
| [二 ArrayList 原生化](#阶段二-arraylist-原生化) | ARR-01 至 ARR-10 | 普通 Kotlin 工厂直接创建 JS 数组子类 | 4～7 |
| [三 Kotlin 原生对象表示](#阶段三-kotlin-原生对象表示) | OBJ-01 至 OBJ-10 | JS 直接使用公开业务属性 | 2～4 |
| [四 TypeScript 声明导入](#阶段四-typescript-声明导入) | SYM-01 至 SYM-07、TYPE-01 至 TYPE-08 | 统一导出身份，支持 Kotlin 显式类型 | 3～5 |
| [五 JavaScript class 完整投影](#阶段五-javascript-class-完整投影) | CLS-01 至 CLS-09 | 静态与实例成员、泛型构造、原生 `new` | 3～6 |
| [六 综合验证](#阶段六-综合验证) | VERIFY-01 至 VERIFY-06 | 独立 TS 模块、跨包消费和 KVUE 评估 | 2～4 |

### 阶段一 独立标准库

[kjs 标准库](docs/shared-stdlib.md)支持共享和 Tree Shaking，ESM 默认按文件输出并复用 kjs 从 npm 获取的运行时。[打包器](packages/stdlib/pack.mjs)使用从锁定源码重建的 kjs KLIB。

- [x] **STD-01 · P0** 锁定上游 Kotlin 标准库源码版本，分开维护 kjs 补丁，记录可复现的应用与升级步骤。
- [x] **STD-02 · P0** 根据 ARR-01 的结果，验证在编译标准库时替换指定 JS `actual` 实现，保留公共 `expect` 契约，避免同名声明重复进入依赖图。
- [x] **STD-03 · P0** 由修改后的源码生成标准库 KLIB，再由同一份 KLIB 生成相匹配的 JS 运行时。校验产物版本与摘要。
- [x] **STD-04 · P0** 统一 CLI、IDEA、Vite 及常驻 FIR / IR 的标准库选择。切换实现时使旧的库会话、编译缓存和链接结果失效。
- [x] **STD-05 · P1** 为 kjs 标准库定义独立于 Kotlin 编译器版本的 ABI 标识。让生产者记录所需 ABI，消费端在链接前核对。
- [x] **STD-06 · P1** 回归共享运行时、按模块和按文件输出、Tree Shaking 与 HMR。核对同一共享运行时的构造器身份、初始化顺序和生产包体积。
- [x] **STD-07 · P1** 使用传统 KLIB 验证接口调用、直接成员、继承、类型判断及已展开的 `inline` 调用。重点记录对旧父类 `AbstractMutableList` 的依赖，诊断包含来源包和不兼容原因，避免静默切换运行时。

### 阶段二 ArrayList 原生化

**已从 ARR-01 独立实验切换到标准库的 `actual ArrayList`。** 官方实现的 `asJsArrayView()` 暴露当前底层数组。已在本地 2.5.0 运行时复现 `clear()` 更换底层数组后，JS 旧引用仍保留旧值。将此场景作为回归用例。

- [x] **ARR-01 · P0** 独立验证 `NativeArrayList<E> : JsArray<E>(), MutableList<E>, RandomAccess`。检查实际 JS 输出、原型链、接口元数据和类型判断。记录需要复用的集合算法、标准库改动范围及是否需要后端补丁。
- [x] **ARR-02 · P0** 接入 STD-02，实现无参、预留容量和集合构造器及原生下标存储。`ArrayList<Int>(100)` 初始 `size` 与 JS `length` 都是 0。
- [x] **ARR-03 · P0** 实现 Kotlin 的 `get`、`set`、`add`、`removeAt`、`clear` 和批量操作，核对越界异常与返回值。`clear()` 原地清空，`asJsArrayView()` 返回自身。
- [x] **ARR-04 · P0** 补齐迭代器、双向迭代器、`subList`、结构相等和哈希。验证子列表与父列表的联动及 Kotlin 侧的结构修改检查。
- [x] **ARR-05 · P0** 处理同名方法冲突，保留 JS Array 原生 API。用两个内容相等的 data class 实例对照 Kotlin `contains`、`indexOf` 与 JS `includes`、`indexOf`，分别检查 `add` 和 `push` 返回值。
- [x] **ARR-06 · P0** JS 侧通过 `Array.isArray` 和 `instanceof Array`。Kotlin 侧保留 `ArrayList`、`MutableList`、`List` 的类型身份，与 `Array<*>` 区分。验证经 `Any`、泛型和接口传递后的判断与引用身份。
- [x] **ARR-07 · P0** 接入 `arrayListOf`、`mutableListOf` 及相关内部工厂，覆盖空列表、单元素与 vararg。只有实际使用原生数组存储的实现才能提供对应保证，不假设所有 `List` 都是 JS 数组。
- [x] **ARR-08 · P1** 明确只读接口、`buildList` 与外部写入的边界。记录 JS 直接赋值、变更 `length`、`splice`、`delete` 对稀疏数组、迭代和修改计数的影响。
- [x] **ARR-09 · P1** 确定 `Symbol.species` 和原型方法规则，验证 JS `map`、`filter`、`slice` 等返回普通数组，不误用 Kotlin 的容量构造器。
- [x] **ARR-10 · P1** 验证跨 npm 包和 Vue 代理传递。JS 保留引用后，Kotlin `add → clear → add` 与 JS `push` 都能在同一容器读回。按[同路径对照](docs/interop-findings.md#同路径响应式对照)核对通知次数。

### 阶段三 Kotlin 原生对象表示

基于[属性命名实验](docs/interop-findings.md#属性命名与模块导出)，先覆盖本地普通 class 和 data class。JS 可通过实例操作业务属性，模块公开 API 仍由导出规则控制。

- [x] **OBJ-01 · P0** 默认保留公开实例属性的源码名称。验证普通属性和主构造器属性，JS 可直接读取 `book.title` 并写回 `var`。
- [x] **OBJ-02 · P0** 明确 getter、setter 与 backing field 的映射，保留访问器副作用和读写限制，避免暴露内部存储字段。
- [x] **OBJ-03 · P0** 显式 `@JsName` 优先。FIR、IDEA 引用与重命名、生成的 JS 和 TS 声明使用一致的外部名称。
- [x] **OBJ-04 · P1** 处理继承、覆盖、委托属性及名称冲突。诊断指出冲突双方，避免泄露委托字段或改写第三方 KLIB。
- [x] **OBJ-05 · P0** 核对普通存储属性的 `Object.keys`、属性枚举和 JSON 输出，区分原型访问器与实例自有字段，覆盖开发构建和生产 DCE。
- [x] **OBJ-06 · P0** 验证 data class 的 `copy`、解构、结构相等和哈希。JS 写回后 Kotlin 应读取同一实例的新值。
- [x] **OBJ-07 · P0** 将属性保名与 `@JsExport` 分开。通过导出函数返回实例时，未导出的构造器和其他声明仍留在模块内部。
- [x] **OBJ-08 · P1** 评估普通方法默认保名，处理重载、保留字、继承冲突、显式别名和运行时原生方法。
- [x] **OBJ-09 · P1** 定义结构化 JS 对象与 Kotlin 类双向赋值的安全边界。保留构造校验、私有状态和原型方法的约束，分别验证只读传入和可写回传。
- [x] **OBJ-10 · P2** 评估纯记录是否仍需 `@JsObject`，记录 `is`、复制、相等性、序列化及反向赋值的取舍。完整实现留待后续。

### 阶段四 TypeScript 声明导入

#### 统一 TsSymbol

- [x] **SYM-01 · P0** 普通模块和[绑定插件](docs/binding-plugins.md)共用 `TsSymbol`。分别记录 `SymbolId`、`DeclarationId`、来源、类型、运行时值、命名空间和 `KotlinBinding`。两个同形组件保留独立来源。
- [x] **SYM-02 · P0** 按使用位置解析类型空间、值空间和命名空间。同一 class 同时提供实例类型与构造器值。纯类型引用不生成运行时 import。
- [x] **SYM-03 · P0** 支持默认导出与具名导出，覆盖本地 JS / TS 和 npm 的函数、对象和类，保留现有 Vue 默认导出行为。
- [x] **SYM-04 · P0** 跟踪别名、重导出和原始声明，区分源码导航目标与实际加载入口。Kotlin `as` 不改变符号身份，运行时模块只初始化一次。
- [x] **SYM-05 · P1** 支持 namespace 导出和声明合并，区分命名空间对象与 Kotlin 星号导入。
- [x] **SYM-06 · P1** 对齐 Vite 别名与 tsconfig 路径映射。核对声明位置和运行时入口，解析不一致时给出来源诊断。
- [x] **SYM-07 · P0** CLI 和 IDEA 共用符号发现结果。补全区分类型与值，支持未保存的 import，并能通过别名和重导出跳到原始声明。

#### 在 Kotlin 中显式使用 TS 类型

- [x] **TYPE-01 · P0** 导入 TS `interface`，允许在 Kotlin 的参数、返回值、局部变量和容器元素位置使用 `Book`。
- [x] **TYPE-02 · P0** 导入 TS `type alias`。`BookSummary = Pick<Book, "id" | "title">` 只提示所选字段，访问 `author` 应在对应位置报错。
- [x] **TYPE-03 · P0** 在 FIR 中保留命名类型与声明来源，沿用 `TsView` 的结构和调用能力。验证类型别名展开、诊断显示和不同模块同名类型的导航。
- [x] **TYPE-04 · P0** 保留泛型声明、约束、默认类型参数和实参替换。`Page<Book>` 与 `Page<Author>` 分别推断元素成员，验证 `Ref<Book>` 的读写。
- [x] **TYPE-05 · P1** 对递归声明和大型对象按需展开，保留未展开的引用和求值预算，避免因一次补全遍历整个依赖图。
- [x] **TYPE-06 · P0** 统一显式赋值与调用点的结构子类型检查。验证可选、只读、写入类型、缺失字段和不兼容泛型，保留明确错误。
- [x] **TYPE-07 · P1** 扩展 KL-02、KL-03 的 KLIB 类型契约，跨进程恢复命名声明、依赖引用、实参与调用能力。
- [x] **TYPE-08 · P1** 在 `.d.mts` 中恢复可公开引用的原始 TS 类型、泛型和别名。用独立 TS 6 消费端验证推导、错误检查和无内部标记泄漏。

[原版编译器](docs/stock-compiler.md)已成为默认路径，在 Kotlin 2.5.0 上用 `native-store` 验证 FIR 视图、JS 链接、KLIB 消费与增量更新。[#63](https://github.com/evil-kt/kjs/issues/63) 已经移除标准库制包的编译器覆盖层。[#64](https://github.com/evil-kt/kjs/issues/64) 覆盖跨 KLIB 类属性、嵌套集合存储和数组扩容边界。[#65](https://github.com/evil-kt/kjs/issues/65) 统一 JS 后端阶段。[#66](https://github.com/evil-kt/kjs/issues/66) 统一按入口模块隔离自动导出。[#67](https://github.com/evil-kt/kjs/issues/67) 将协程互操作迁入共用 IR 转换。[#68](https://github.com/evil-kt/kjs/issues/68) 通过 IR 和原生 JS AST 内联生成对象字面量。[#69](https://github.com/evil-kt/kjs/issues/69) 删除前端覆盖层，统一 CLI、Vite 和 IDEA 的 FIR 视图，保留 2.4.21 独立编译和 2.5.0 常驻编译的版本适配。

### 阶段五 JavaScript class 完整投影

**用户导入的 JS / TS class 全部走 `TsType`。** 不按复杂度分流到 `external class`。ARR-01 使用的 `JsArray` 属于标准库的平台实现。运行时保留真实构造器和实例，IR 无需维护独立 TS 类型身份。

- [x] **CLS-01 · P0** 分开描述实例类型与构造器值，后者可同时携带构造签名、调用签名和静态成员。依赖 SYM-01、SYM-02。
- [x] **CLS-02 · P0** FIR 根据构造签名提供候选，校验实参并推断实例类型，构造参数错误定位到 Kotlin 调用处。
- [x] **CLS-03 · P0** 按接收者区分静态与实例成员。验证 `Store.create(book)` 与 `store.get("title")` 的候选、返回类型和误用诊断。
- [x] **CLS-04 · P0** 支持泛型构造、方法重载及关联的 `keyof T`、`T[K]` 推断。验证 `Store<Book>(book)` 和 `Store.create(book)` 都能让 `get("title")` 推断为 `String`，拒绝未知键和错误参数。
- [x] **CLS-05 · P0** 由 FIR 选择的操作驱动 IR，原生构造生成 `new`，区分调用、读和写。保持接收者、参数的求值次数与顺序。
- [x] **CLS-06 · P1** 同一 JS 值同时支持普通调用和构造时，明确调用方式、候选优先级与歧义诊断。
- [x] **CLS-07 · P1** 处理继承和私有、受保护成员的声明来源约束，避免错误合并形状相同的不同类。
- [x] **CLS-08 · P1** class 作为值经过变量、别名、泛型函数及容器后，保留构造能力、静态成员和原始运行时身份。
- [x] **CLS-09 · P1** 规定 Kotlin `is` 与 JS `instanceof` 的适用范围。验证真实构造器和继承链，拒绝对纯类型声明生成无依据的运行时检查。

### 阶段六 综合验证

以下是验收样例的最小形式。完整工程见 [native-store](examples/native-store)，支持 `npm run demo:store` 和 `npm run test:idea:store`。独立 TS 模块 `store.ts` 提供只读数组入口，Kotlin 侧使用同名本地 data class 验证结构兼容。

```ts
export interface Book {
    readonly id: number
    title: string
}

export default class BookStore {
    constructor(private readonly books: readonly Book[]) {}

    find(id: number): Book {
        const book = this.books.find(item => item.id === id)
        if (!book) throw new Error("Unknown book")
        return book
    }
}
```

```kotlin
import local.store.default as BookStore

data class Book(val id: Int, var title: String)

val books = arrayListOf(Book(1, "Kotlin"), Book(2, "JavaScript"))
val store = BookStore(books)
val title: String = store.find(1.0).title
```

- [x] **VERIFY-01** 编译并运行样例。核对 `Int` 到 JS `number` 的传入、`title` 推断、原生构造和行对象身份。分别为错误构造参数、缺失成员及非法写入建立反例。
- [x] **VERIFY-02** 将同一个列表经 `Any`、`List<Book>`、`identity<T>`、TS `any` 和联合参数传递。用 JS `===` 校验身份，验证 `add → clear → add` 后旧引用仍读到新行，且没有逐行复制或调用点包装。
- [x] **VERIFY-03** 区分容器只读和行属性可写。TS 修改 `title` 应写回 Kotlin。另用可变 `Book[]` 尝试插入普通 JS 对象，验证不会把未经证明的对象当作 Kotlin 类实例。
- [x] **VERIFY-04** 在 IDEA 和 CLI 核对导入、泛型构造、补全与错误位置。回归已有 [Book.title 跨语言重构](examples/idea-references)、未保存编辑和整体撤销。
- [x] **VERIFY-05** 对照纯 JS 与 Kotlin 在 Vue 原值和代理上的字段写入、追加、替换、清空和重新赋值。使用现有 KVUE 书架和 ElTable 评估，单独记录现有绑定造成的类型擦除。
- [x] **VERIFY-06** 使用两个独立 npm 包验证 KLIB、`.d.mts`、共享运行时与类型身份。回归 Vite 增量编译、HMR、失败恢复和生产 Tree Shaking，记录重编范围、耗时与体积变化。

### 第二轮验证记录

验证版本为 kjs `0.29.0-native.1`、Kotlin 2.5.0、TS 6.0.3、IDEA 2026.3，另用 Kotlin 2.4.21 回归已有工程。

| 检查 | 实际结果 |
| --- | --- |
| `npm test`、`npm run test:integration` | 92 项单元测试与 75 项集成测试通过，无跳过 |
| `npm run test:vue` | [136 个 Vue 代表调用](benchmarks/vue-types/README.md)的结果和基线逐项一致。125 个能断开 TS 服务编译，联机时 127 个通过。另有 73 个预期错误全部被拒绝 |
| TS 类型对照 | 147 个指定用例与 TS 6 无分歧。660 个组合里 539 个本地决定，121 个保留给后续求值 |
| `KJS_VERIFY_FIR=1` | 分文件、跨文件 ABI、源码树共 13 项通过独立 K2JS 对照。BookStore 的逐字节检查已纳入集成测试 |
| IDEA 隔离实例 | BookStore、书架、Vue 组件、重命名、Vite 错误跳转、命名与结构类型、KLIB、多环境和 `jso` 均通过。检查了 Vue 组件反向声明与 `App.kt` 类型入口 |
| 归档独立安装 | BookStore 在仓库外用新的 kjs 缓存，只预置受管 JRE 和编译器所需的 8 份二进制文件。用已有的 npm 下载缓存安装，示例运行、类型检查与 `kjs idea --prepare` 均通过。Kotlin 和 TS 消费端归档各自在新目录执行 `npm ci` 和 `npm run demo`，均读到 `Ada/4 KJS/7` |

- [标准库与集合](docs/native-interop.md)覆盖配套 KLIB 和共享 ESM、自有 ABI、旧 KLIB 对照及普通工厂的数组身份。
- [命名类型与构造器](docs/named-types.md)覆盖 TS 6 声明、泛型、可写性、继承、回退、KLIB 与原始 npm 类型引用。
- [真实浏览器与表格](benchmarks/native-interop/README.md)记录 Vite 生产包体积、20 次成员热更新以及 Element Plus 的代理与原值对照。
- [IDEA 测试](idea/test/ShelfStarter.kt)验证导入、补全、错误和重导出导航。[既有重命名用例](idea/test/SourceReferencesTest.kt)继续核对跨语言查找用法、行内重命名及撤销。

本轮的原生数组保证限于使用新标准库的 `ArrayList` 及实际走该实现的工厂。原有 KVUE 的 `ElTable.data` 和插槽类型未变化。共享运行时下书架的生产 JS 仍比内联版大，评估结果见 RT-04，后续研究见 RT-05。首次引用缺失的外部 IR 符号会触发完整重建，后续跟踪见 INC-08。

## 1 TypeScript 类型系统

独立 TypeScript 工具的声明接入见[第二组 TS-23](#第二组-typescript-与-idea-开发体验)。

**已在 0.17 接入共享类型。** [正式实现](docs/type-system.md)覆盖 CLI、Vite 和 IDEA。`TsType` 统一了原来的类型树，`TsView` 参与 K2 的泛型传递、结构检查、成员解析和可空合并。勾选范围限于列出的验收场景。[136 项迁移对照](benchmarks/vue-types/README.md)未发现逐项差异。

实现入口为 [TS 预处理](tool/type-ir.mjs)、[FIR 调用细化](compiler/fir/QueryRegistrar.kt)、[候选选择](compiler/fir/TypeCalls.kt)、[JVM 求值](compiler/fir/TypeOperations.kt)、[TS 回退](tool/infer.mjs)、[类型投影](compiler/fir/TypeProjection.kt)和 [IR 擦除](compiler/fir/LowerJsMembers.kt)。

### 本地求值的最小范围

- [x] **TS-01 · P0** 统一 npm 声明、本地 TS/JS、`@JsSignature` 与 `jsinfer` 的调用描述。携带环境、声明身份、类型实参、参数和源码位置。同一签名从不同入口进入应得到相同类型与诊断。
- [x] **TS-02 · P0** 用 TS 6 预处理声明。固定结果直接保存，依赖实参的部分保留为版本化类型 IR。首批节点覆盖标量、字面量、对象、泛型参数、函数、数组、元组、联合和声明引用。保留来源与读写属性。依赖 TS-01。
- [x] **TS-03 · P0** 在 JVM 实现类型替换、有限键集、属性查找、`keyof`、`T[K]` 和唯一可确定的泛型调用。`identity(x)` 保留输入类型，`get(x, "missing")` 能定位到错误参数。依赖 TS-02、TS-05。
- [x] **TS-04 · P0** 支持有限映射类型、`P[number]`、元组索引和键重映射。用同一套操作处理 `Pick`、`Record`、静态键 `jso` 和用户自定义等价签名。换函数名仍可本地求解。依赖 TS-03。
- [x] **TS-05 · P0** 区分 `Resolved`、`Invalid`、`Unsupported`。只有本地无法确定的结果进入回退。已证实的错误始终报告，TS 服务超时、取消、声明损坏单独处理。依赖 TS-01。
- [x] **TS-06 · P1** 将 `typescript.fallback` 接入配置、Schema、CLI 与 IDEA。默认 `typescript` 调用 TS Checker，`dynamic` 只放宽无法求解的局部类型，`error` 给出缺失能力与位置。依赖 TS-05。回退配置先按环境生效，按包细分留待评估。
- [x] **TS-07 · P1** 按成员延迟展开。补全 `app.` 只需候选与简短描述，访问 `app.name` 不解析无关的递归对象或复杂方法。循环引用与求值预算耗尽时保留可继续求解的类型引用。
- [x] **TS-08 · P0** 统一读类型、写类型和只读标记。`echo<T>(x: T): T` 往返不丢 `var`，可写 `ref.value` 能赋值，只读 `computed.value` 拒绝赋值。修复普通 TS 调用与注解调用采用不同写权限的问题。依赖 TS-02。

### 扩展类型覆盖

- [x] **TS-09 · P1** 支持泛型约束、可选与剩余参数、重载候选和回调双向推断。先求 Lambda 参数，再用 Kotlin 推出的返回值完成调用。出现歧义交给 TS。覆盖 `select` 和 `ref → computed → watch`。
- [x] **TS-10 · P1** 区分缺失属性、显式 `undefined`、`null` 和默认参数，分别处理 `any`、`unknown`、`never`。保留 Kotlin 整数来源，普通 JS `number` 不擅自缩窄。
- [x] **TS-11 · P1** 让对象构造读取期望类型。能提示嵌套候选键，定位漏填、错拼和错误值。明确重复键、动态键、非标识符键和内联对象数组的处理规则。
- [x] **TS-12 · P1** 定义异形记录的公共成员。`[{name, age}, {name}]` 仍可读 `name`，`age` 需收窄，写入必须对所有候选安全。逐步覆盖交叉类型、判别联合和 Kotlin 分支中的类型收窄。
- [x] **TS-13 · P1** 将 `Omit`、`Readonly`、`Partial`、`Required`、`NonNullable`、`ReturnType` 和 `Parameters` 归约到基础操作。再按真实调用频率扩展条件类型、`infer`、模板字面量、`Extract` 与 `Exclude`。
- [x] **TS-14 · P1** K2 在共享 `jsinfer` 的 `TsView` 上完成推断、成员与赋值检查。IR 将成员读写、运算符和调用转成原生 JS 操作。历史双轮 KLIB 对照和本次单轮迁移均已验证。
- [x] **TS-15 · P2** 评估原生 `jsinfer` 关键字、显式 TS 类型表达式和按包回退策略。本版保留标记接口、签名注解和环境级策略。等新的消费场景证明需要更细控制或语法支持时再评估。
- [x] **TS-16 · P0** 先保留可证明的简单泛型，再按实际访问展开复杂成员。复用声明身份、默认类型参数、继承、唯一符号和 getter / setter。用[独立泛型库](integration/generics/models.ts)及 Vue 验证同一套规则。对象字段、浅层包装、数组元素的行为分别与运行时核对。
- [x] **TS-17 · P1** 在 K2 中把前一个 Lambda 的返回变量传给后续回调，保留立即执行时旧值的 `undefined` 来源。覆盖内联 getter、已保存的函数、同型多来源和错误成员。IDEA 验证真实补全和赋值诊断。
- [x] **TS-18 · P1** 分开统计 JVM、预计算、逐次 TS 请求和动态字段。对每个 Vue 主入口函数测试一个调用，关闭 TS 服务重编本地子集，并用 TS 6 对照泛型的正确及错误输入。
- [x] **TS-19 · P0** 将声明检查、联合短路、无参和同返回重载、已知投影错误合入正式求值器。只有实际输入检查通过后才能取用固定结果。运行 `npm run test:vue` 验证实验中新增的全部 42 个离线调用和 73 个错误输入。
- [x] **TS-20 · P1** 为同一声明以及共享泛型实参的不同声明保留来源，支持按需重建方法接收者。用渲染器和独立类型库检查实参传递与错误调用。
- [x] **TS-21 · P1** 让可调用对象同时拥有具名属性和调用签名。验证 `effect`、`stop`、监听句柄、带字面量约束的事件、可选参数、剩余参数及 spread 的实际 JS 行为。
- [x] **TS-22 · P1** 字符串索引、只读和具名字段约束、`noUncheckedIndexedAccess`、递归元组交叉类型的具名部分及有限反向映射已通过 CLI 和 IDEA 回归。

**测量结果。** [四个工程的首轮 FIR 调用](docs/type-system.md#真实示例的调用分布) 去重后共 81 项，72 项本地计算，9 项读取预计算结果。逐次 TS 查询 0 次，额外成员展开 0 次。[Vue 按导出名等权统计](benchmarks/vue-types/README.md)有 125/136 个代表调用可在关闭 TS 进程后编译，6 个在本地报告投影失败，5 个发起 TS 查询。[定向与组合对照](integration/TypeOracle.kt)检查返回视图、错误类别和位置。`npm run bench:types` 测量求值耗时，`npm run bench:coverage` 统计工程分布。

**保留的边界。** 收窄目前依赖 TS 辅助函数和 Kotlin 判空，直接判断标签值不会改变 Kotlin 的成员集合。混合标量联合及元组解构仍需要专门设计。大对象和递归结构有求值与传输上限。跨模块复用进入第二节。后续新增规则先用真实调用和 TS 对照证明收益。

## 2 跨模块与 KLIB

[正式实现与验证](docs/klib-projections.md) 已使用两个独立 npm 包运行。每个包同时提供 Kotlin 与 TypeScript 入口。Kotlin 下游只需要 KLIB 和包清单，TS 下游只需要 JS、声明和包清单。

- [x] **KL-01 · P0** 由 kjs 按 Kotlin 版本和源码摘要缓存公共标记 KLIB。两个上游同时引用时，链接图内只有一份 `JsSignature` 和 `jsinfer`。
- [x] **KL-02 · P0** KLIB 资源保存版本、模块、符号、类型、声明摘要和依赖引用。具体结构按可达性保存，泛型保存签名和已解析的规则。标准库别名引用在规则内部重定位。
- [x] **KL-03 · P0** 全新 Node 和 JVM 仅靠依赖产物恢复结构。`preset().meta.rank` 和 `record("profile" to preset()).profile.meta.rank` 都保留 `Int` 和写入能力。已验证单轮编译、断开推断服务、再导出以及移开 TS 声明后的 CLI 和 IDEA。
- [x] **KL-04 · P1** CLI、IDEA 和增量编译使用同一份[投影索引](tool/klib.mjs)。合并重复归档，复用同形记录，独立保留来源和身份。监听 KLIB 变动，诊断冲突模块、缺失声明、深层过期引用及对应符号。
- [x] **KL-05 · P1** [跨包用例](integration/named-klib.test.mjs)移除上游源码与类型声明后可解析递归引用、方法重载、外部类型和品牌。定义表按模块重定位。无法恢复的私有规则明确报告缺失。
- [x] **KL-06 · P1** [生成公开 `.d.mts`](docs/typescript-exports.md)。支持 ESM 显式导出的顶层函数。按参数和返回值恢复结构及可写性，保留 `@JsSignature` 的原始泛型规则。两个包的声明无 `jsinfer`、内部表项或隐式 `any`。显式 `dynamic` 仍可保留。
- [x] **KL-07 · P1** [导出测试](integration/interop.test.mjs)覆盖顶层属性、类的访问器和泛型方法、同名结构重载、ESM 与 CommonJS 剩余参数。优先保留公开 npm 类型，在本地解析可恢复的延迟字段，保留品牌。

## 3 对象与类

实际对象传递与行类型见[JavaScript 实际互操作](#javascript-实际互操作)。表示研究见[现代 JavaScript 代码生成](#现代-javascript-代码生成)。

本轮任务统一在[阶段三](#阶段三-kotlin-原生对象表示)勾选。原 OBJ-01、OBJ-02 拆分到 OBJ-01 至 OBJ-05 和 OBJ-07，原 OBJ-03、OBJ-06、OBJ-07 分别移至 OBJ-08、OBJ-09、OBJ-10。以下两项已在跨模块与语言互操作中验收。

- [x] **OBJ-11 · P1** [默认导出](docs/typescript-exports.md#默认导出与主动隐藏)覆盖本模块可导出的公共声明。`@JsIgnore` 隐藏单个声明或整个文件，`@JsName` 处理重名。验证了跨 KLIB 隔离、IDEA 未保存编辑和 Vite 更新。
- [x] **OBJ-12 · P1** [内置 jsObject](tool/JsSignature.kt) 的静态键构造直接生成无原型对象字面量。重复键仍逐项求值，特殊键和动态键使用安全的下标写入。其他对象工厂保持原语义。

## 4 集合与运行时

标准库输出研究 RT-05 与候选语言表示见[现代 JavaScript 代码生成](#现代-javascript-代码生成)。

共享和裁剪的现有成果见 RT-01 至 RT-03a。替换平台实现与新运行时的验证见[阶段一](#阶段一-独立标准库)和[阶段二](#阶段二-arraylist-原生化)。

- [x] **RT-01 · P0** [独立共享标准库](docs/shared-stdlib.md)。两个单独链接的 ES 模块通过 npm peer 复用同一运行时，验证 Kotlin 类、接口、异常与单例身份。默认按文件输出，最终裁剪交给 JS 构建工具。
- [x] **RT-02 · P1** [共享标准库的 Tree Shaking](docs/shared-stdlib.md#tree-shaking)。保留 Kotlin 2.5.0 的跨模块符号和初始化顺序。用 `npm run bench:stdlib` 对比标准库 ESM 整理前后的打包体积与类型身份，另测同版本多实例。
- [x] **RT-03a · P1** [KVUE 书架共享运行时](benchmarks/kvue-stdlib.md)。验证生产包大小、常驻 FIR/IR、热更新后的筛选、搜索和未保存草稿。
- [x] **RT-03b · P1** 共享模块检查实际路径、版本和身份。覆盖[模块替换及重复安装](test/stdlib-hmr.test.mjs)、[会话重建与损坏回滚](integration/collection-vite.test.mjs)和宿主卸载。
- [x] **RT-04 · P1** [书架实测](docs/interop-round.md#共享标准库与成员裁剪)覆盖集合、数值转换和正则。共享版比内联版多 21,704 gzip 字节。动态键和其他消费者可能使用同一原型，本轮保留完整共享 ABI。

原 COL-02 的存储方案已选定为原生数组子类，实施见 ARR-01 至 ARR-07。原 COL-03 的增删、下标和迭代规则见 ARR-03 至 ARR-05、ARR-08。原 COL-04 的行对象与 Vue 对照见 ARR-10 和[阶段六](#阶段六-综合验证)。

- [x] **COL-01 · P0** 补齐[已保存数组的传参边界](docs/native-interop.md#静态数组类型)。定长 `Array<T>` 可传给 `readonly T[]`，保留 Kotlin 写入和对象引用。可变数组要求已知的可变长度来源及安全的元素写回。[回归](integration/array-boundary.test.mjs)覆盖泛型、别名、重载、属性、分支、可空值和 TS 回退。
- [x] **COL-05 · P1** [原生 Map 与 Set](docs/native-interop.md#原生-map-与-set)。四个哈希集合实现使用 JS 原生存储，Kotlin 结构键查找与 JS 身份查找分开。覆盖哈希冲突、JS 重复结构键、NaN、正负零、缺键、`undefined`、视图和迭代。验证 Kotlin 与 TS 双向传参、只读限制、跨 KLIB、Vue 代理、Vite 和未保存的 IDEA 编辑。见[集合示例](examples/native-collections)。
- [x] **COL-06 · P1** [同步迭代](tool/Interop.kt)接通 Iterator、Iterable、IterableIterator、Sequence 和 Symbol.iterator。验证惰性读取、提前退出、异常和单次关闭。普通 Kotlin for 提前终止时需要显式管理资源。
- [x] **COL-07 · P1** [KMP 对照](integration/stdlib-abi.test.mjs)验证双向集合传递，分开处理原生实例、用户委托实现、普通 JS 容器和 ABI 冲突。提供原生存储与 Kotlin 接口双向探针。
- [x] **COL-08 · P2** [五组转换评估](docs/interop-round.md#基础值的转换决策)覆盖 Pair、Regex、Throwable、KClass 和 Long。保留原类型，并记录 JS 表示、整数溢出、匹配与身份差异。

## 5 JS 和 TS 透明导入

已从[书架配置](examples/kvue-vite/kotlin.json)移除 `typescript.api` 和 `typescript.npm`。CLI、Vite 和 IDEA 共用[导入规则](docs/transparent-imports.md)，显式配置继续支持已有工程。

原 MOD-03 的导出分类、重导出和命名空间已拆入[阶段四](#阶段四-typescript-声明导入)。原 MOD-05 的接口、类型别名和类分别在 TYPE 与 [CLS](#阶段五-javascript-class-完整投影) 中跟踪。

- [x] **MOD-01 · P1** 按环境记录模块路径、导出名、Kotlin 导入位置与运行入口。支持 `npm.*`、`local.*`、`node.*`、反引号、scope、子路径和别名。检查本地路径歧义与包筛选。
- [x] **MOD-02 · P1** 根据 Kotlin import 按需发现本地 TS/JS、npm 具名值及 `node:` 模块。书架直接引用两个本地模块与 Vue，独立示例覆盖同名导出和 Node 运行。
- [x] **MOD-04 · P1** 按 Node、Bun 和浏览器选择 npm 条件与导入方式。若同一环境的不同宿主选择不同 JS 入口，报告对应路径。验证 Node、Bun 实际运行。
- [x] **MOD-05 · P1** 统一变量、非 const 枚举、可调用对象、字符串索引和按需导入的全局对象。检查品牌不兼容、未知属性和错误索引写入。
- [x] **MOD-06 · P1** 只为导入的具名值生成 external 供 K2 解析和链接，FIR 按原始符号查找模块的 TsType 规则。IDEA 导入候选单独查询，无需生成所有成员。
- [x] **MOD-07 · P1** [双向引用](docs/interop-round.md#kotlin-与本地-ts-互相引用)在独立 TS 声明中保留 Kotlin 类的身份。覆盖直接引用 .kt 和 virtual:kotlin、别名、签名复查及失败回滚。

### 绑定插件

- [x] **BIND-01** 按环境发现 npm `kjs.plugins` 入口，支持独立筛选、来源和契约分离。用[本地 Vue 组件](examples/vue-bindings)与普通 JS 对象验证。
- [x] **BIND-02** [KotlinBinding 与 TsView](docs/binding-plugins.md) 支持单个具名参数 `invoke` 签名、回调和上下文。覆盖赋值、泛型容器、函数返回、可空调用及不兼容分支。
- [x] **BIND-03** IR 使用实际接收者与调用处的作用域，保留省略参数及求值顺序。验证 KLIB 和 npm ESM 分别提供类型与运行时，缺少转换插件时报告错误。
- [x] **BIND-04** 真实 IDEA 的默认导出、调用参数、事件字段补全和错误诊断。模板变化复用 Kotlin 输出，契约变化重新检查。
- [x] **BIND-05** [插件重载和泛型 SFC](docs/binding-plugins.md)覆盖类型参数、Slots、Expose、v-model、真实文件别名与插件虚拟入口。K2 选择重载，IR 保留实际接收者和属性键。

## 6 IDEA 开发体验

IDE-02、IDE-03b、IDE-04 与 IDE-08 见[第二组](#第二组-typescript-与-idea-开发体验)。实际 IDEA 工程的复验见[第三组 PRE-06](#第三组-真实消费端验收)。后续导航、实时导出与重构任务见 [KSymbol 与跨语言语义](#ksymbol-与跨语言语义)。

已有[原生工程导入](idea/README.md)、分环境分析和 [jso 补全](examples/kvue-jso/README.md)。先以[跨语言重构示例](examples/idea-references)验证 IDE 所需的声明来源、引用、编辑快照和事务。公共层提取以另一个宿主也有实际用例为前提。

- [x] **IDE-01 · P0** [投影诊断](docs/type-system.md#投影错误如何定位)显示原始变量、路径、期望和实际结构。`user.address.postal.email` 只标记 `email`，宽对象可指出摘要之外的已知差异。CLI 用 Kotlin 2.4.21 和 2.5.0 核对各自原生范围，[IDEA](idea/test/ProjectionDiagnosticsTest.kt) 验证七处未保存错误和纠错恢复。
- [x] **IDE-03a · P1** 在 import 位置按环境提示模块和具名值，支持未保存的新导入、别名和撤销。真实书架测试覆盖 Vue 与未参与编译的本地 JS。
- [x] **IDE-05a · P0** 在当前模块中，从 Kotlin 具名导入跳过生成的 external，定位到本地 TS 源声明。JS、TS 及 Vue 模板从静态属性访问跳到真实的 Kotlin 属性。支持 `virtual:kotlin` 和分文件的 `./Book.kt`。
- [x] **IDE-06 · P2** [#57](https://github.com/evil-kt/kjs/issues/57) [状态栏和 Tools 菜单](idea/README.md#多环境工程)切换重叠源码的分析环境，验证未保存的草稿、平台全局对象、K2 补全、诊断、DOM 依赖与连续切换。
- [x] **IDE-07a · P0** Kotlin 导出类的属性接入原生引用搜索与重命名。覆盖 JS、TS、Vue、解构、字面量键、固定 `@JsName`、未保存修改、歧义拦截与撤销重做。由 `npm run test:idea:references` 验证。
- [x] **IDE-07b · P0** 在 JS、TS、Vue 脚本和模板里从静态引用发起 Kotlin 导出属性的重命名。由 IDEA 选择目标，复用 Kotlin 原生对话框和重构事务。仅处理声明归属 Kotlin 的符号，外部声明的重命名继续交给对应语言插件。
- [x] **IDE-07c · P0** [未保存的 Kotlin 导出实时更新 TS](docs/live-typescript.md)。K2 FIR 按受影响的导出和查找依赖增量读取类型，IDEA TS 服务和跨语言引用索引共用内存声明。`Book` 的属性、方法、顶层函数、跨文件推断、两端草稿、连续编辑和错误恢复通过验证。慢刷新或服务不可用时提供状态与恢复入口。见[延迟记录](benchmarks/idea-live/README.md)。
- [x] **IDE-09 · P0** [修复 Linux 上 TS 引用服务初始化失败](https://github.com/evil-kt/kjs/issues/45)。[引用测试](test/idea-references.test.mjs)覆盖区分与不区分文件名大小写的两种系统，均能索引 `Book.title`。
- [x] **IDE-10 · P2** [#78](https://github.com/evil-kt/kjs/issues/78) 独立安装 IDEA 插件，自动发现项目本地 CLI，验证版本、协议、KLIB、KSP 和编译器插件。用仓外书架回归类型投影、跳转和依赖替换后的自动恢复。 [#90](https://github.com/evil-kt/kjs/issues/90) 补充[按项目隔离的 JVM 语言实现](idea/README.md#版本与兼容性)，用相同源码、同一宿主验证不同项目补全、重装、回滚和错误恢复。

## 7 Vite 与热更新

VITE-04 与 VITE-06 见[第一组](#第一组-工程与构建正确性)。循环依赖和共享 TS 模块的后续工作见[编译服务与增量更新](#编译服务与增量更新)。

- [x] **VITE-12 · P1** [无状态类的成员级 HMR](docs/member-hmr.md)。根据 Kotlin 方法变化和 K2 查找选择直接调用方，随后由 Vite 沿 ESM 向上传播。核对正反向隔离、类内转调、封面 DOM 身份和 Vue 挂载计数。

- [x] **VITE-10 · P1** [Vite 原生错误浮层](docs/vite-diagnostics.md)。首次 Kotlin 编译失败仍能启动开发服务，显示编译器给出的文件、位置和源码，点击可跳到当前 kjs IDEA 项目。验证修复、直接撤销、状态保留和生产构建失败。

- [x] **VITE-07 · P1** [按文件生成 ESM](docs/per-file.md)。接入 `-Xir-per-file`、共享标准库、常驻单文件输出和 Vite 组件级热替换。验证书架文案、页头与封面逻辑修改、错误恢复和草稿保留。
- [x] **VITE-08 · P1** [普通 Kotlin 函数与跨语言热更新](docs/kt-imports.md)。支持单文件函数体、常见推断返回类型的复核、多个组件共享函数，以及 Kotlin → TS → Kotlin 的更新传播。
- [x] **VITE-09 · P1** [跨文件 ABI 与 ESM 增量链接](docs/abi-invalidation.md)。普通顶层函数、显式导入和现有导出文件的简单签名变化按 K2 查找记录失效。复用未重编文件的 JS 片段更新导出，在一批 Vite HMR 中发布。

[现有插件](tool/vite.mjs)已支持直接注册、`virtual:kotlin`、具名环境和组件 HMR。`vite.config.kt` 继续由 `kjs vite` 在 Vite 载入配置前引导。

- [x] **VITE-01 · P1** 分文件模式允许 TS 直接 `import { bookshelf } from "./App.kt"`。按源码归属和公开声明解析导出，多环境重叠时要求明确选择。
- [x] **VITE-02 · P1** 文件路径、具名入口和 `virtual:kotlin` 统一到同一环境的同一运行时模块。验证同一函数与计数状态，使用 `rootDirs` 与逐文件声明支持 TS 工具。
- [x] **VITE-03 · P1** 分文件模式下 TS 实现改动走 Vite 的模块更新，签名未变时复用 Kotlin 输出。确认书架同时重载根组件与书卡时使用了最新逻辑，后续细化共享模块影响范围见 VITE-11。
- [x] **VITE-05 · P1** [源码文件增删与移动](docs/source-tree.md)。普通源文件在同一环境下更新模块图、公开入口和逐文件声明，删除旧导出。失败时保留上一版，修复后恢复更新。组件定义增删仍通过 KSP 重建处理，后续局部更新见 INC-04。

## 8 编译服务与增量编译

新任务集中在[编译服务与增量更新](#编译服务与增量更新)和[跨语言依赖 INC-01](#ksymbol-与跨语言语义)。

### 推断服务

- [x] **SVC-01 · P0** 按版本复用 [TS 文件快照](docs/type-system.md#typescript-文件版本)。虚拟调用独立更新，源码、声明、配置和锁文件按内容替换。新旧语义上下文隔离，替换失败保留上次可用版本。[Vite 验证](integration/snapshots.test.mjs)包括首次失败和外部声明修复。[实测](benchmarks/ts-snapshots/README.md)单份声明变动时复用 82/83 份文本快照。

### 增量失效

缓存完整性 INC-09 和配置变更 INC-05 见[第一组](#第一组-工程与构建正确性)。

- [x] **INC-07 · P1** [普通类的成员级失效](docs/source-tree.md)。按所属类型与成员名记录方法和属性引用，验证重载、默认参数、属性类型变化、同名成员隔离和调用方出错后的恢复。
- [x] **INC-10 · P2** [#51](https://github.com/evil-kt/kjs/issues/51) 按环境解析结果及依赖 KLIB 计算缓存，Vite 只替换受影响环境的会话。多环境[真实回归](integration/environment-invalidation.test.mjs)覆盖共享配置、覆盖项、错误撤销和保留常驻后端。

## 9 工程配置与依赖

工具链版本扩展 ENV-06 见 [P10 正式版之前准备](#p10-正式版之前准备)。

[kotlin.json](schemas/kotlin.schema.json)、[平台定义](schemas/platform.schema.json)、npm 安装初始化、`kjs env` 和 `kjs deps` 已有实现。默认初始化 ENV-07、命令行为 CLI-01 和 ENV-01、ENV-04、ENV-05 见[第一组](#第一组-工程与构建正确性)。

- [x] **ENV-02 · P2** [#49](https://github.com/evil-kt/kjs/issues/49) `env --explain` 与 `deps --explain` 记录配置覆盖、平台和依赖角色，`why` 追溯单包、声明、KLIB 与处理器。见[查询回归](test/explain.test.mjs)。
- [x] **ENV-03 · P2** [#47](https://github.com/evil-kt/kjs/issues/47) 平台按真实文件去重，重名、隐式模块别名冲突和循环有定位信息。`kjs env` 显示覆盖记录。缺少基础声明时保留原始错误并提示可选修复。见[配置用例](test/environments.test.mjs)与[编译回归](integration/environments.test.mjs)。

## 10 工作区与本地协作

提升依赖的标准库解析见[第一组 WS-06](#第一组-工程与构建正确性)。本地 KMP 产物优先见 [WS-03](#kvue-双栈)，多工程计划见 [KMP 双栈与工作区](#kmp-双栈与工作区)。

- [x] **WS-02 · P2** [#55](https://github.com/evil-kt/kjs/issues/55) 在 npm 提升、pnpm 与 Bun 隔离安装中验证[工作区共享运行时](integration/workspace.test.mjs)。按真实路径解析嵌套依赖和链接，分别保留多个版本的来源，检查同名 KLIB 和 JVM 服务实现冲突。

## 11 协程与 JavaScript 异步互操作

**8 项均已实现并验收。** [异步书架](examples/async-books)验证 JS 等待 Kotlin 结果、Kotlin 显式等待 Promise 和两种回调。基础路径只使用 Kotlin/JS 标准库和 kjs 自带 KLIB。作用域、取消与 Flow 由 `kotlin.json` 的 `coroutines: true` 按环境启用。[托管依赖测试](integration/coroutine-managed.test.mjs)验证跨模块链接和 IDEA 模型。详见[运行说明和限制](docs/coroutines.md)。

### 已验收的导出、导入与回调

[跨包验证](integration/coroutine-exports.test.mjs)覆盖独立 KLIB 与 ESM 消费端。[回调和等待](integration/coroutine-inputs.test.mjs)、[Vite](integration/coroutine-vite.test.mjs)以及 IDEA 的 [Kotlin](idea/test/ShelfStarter.kt) 和 [TS](idea/live-test/src/ShelfStarter.kt) 用例分别验证类型检查、运行时行为和编辑器更新。

- [x] **COR-01 · P0** 统一 `suspend` 的公开签名。在 [KLIB 索引](compiler/fir/KlibIndex.kt)中区分挂起标记与 Kotlin 返回类型，在[声明生成](tool/declarations.mjs)中增强 Promise 内的结果。覆盖 `jsinfer`、`@JsSignature`、可空值、嵌套 Map / Set 和只读视图。对泛型 `suspend fun <T> echo(x: T): T` 验证 `Promise<Awaited<T>>`，传入 Promise 时不能多包一层。保留普通函数显式返回的 Promise。用 KLIB 恢复跨包挂起调用规则。
- [x] **COR-02 · P0** 将 Promise 纳入 `TsType`。按 TS 声明身份识别内建 `Promise<T>`，区分同名用户类型与结构化 `PromiseLike<T>`。打通[声明预处理](tool/type-ir.mjs)、[JVM 求值](compiler/fir/TypeOperations.kt)、[回退](tool/type-wire.mjs)和 FIR。覆盖 `Awaited<T>`、`then`、`catch`、`finally`，区分 `Promise<T?>` 与 `Promise<T>?`。常用泛型关闭逐调用回退仍能求值，复杂 thenable 按已有策略回退。
- [x] **COR-03 · P0** 提供显式 `Promise<T>.await()`。保留原生 Promise，允许先发起两个请求再分别等待。验证成功、拒绝、非 Error 拒绝原因、空值与并发，结果只恢复一次。`fetchBook(id).await()` 保留 `TsView`、嵌套字段和只读约束。普通非挂起上下文调用应报错。基础实现与可选的 `kotlinx.coroutines` 扩展不能产生重载歧义。
- [x] **COR-04 · P0** 对齐 CLI、IDEA 和 Vite。让 [IDEA 实时导出](idea/src/FirExports.kt)与磁盘 `.d.mts` 使用相同规则。未保存地增删 `suspend`、修改结果字段及回调签名时，TS 补全和诊断随之更新，撤销后恢复。Kotlin 侧检查 `await()`、Lambda 参数和错误位置。覆盖 `virtual:kotlin`、直接导入 `.kt`、签名失效及编译失败回滚。记录增量分析范围和编辑延迟。
- [x] **COR-05 · P0** 在 JS/TS 绑定处自适应选择同步或挂起回调。让[绑定生成](tool/api.mjs)、[FIR 调用细化](compiler/fir/QueryRegistrar.kt)和[候选求值](compiler/fir/TypeCalls.kt)共享回调契约。K2 延迟分析保留尾随 Lambda 的参数补全，同时支持函数引用和已定型的挂起 Lambda。仅在确需挂起时使用异步调用约定。保留同步抛错和原始 Promise，普通 Kotlin API 继续遵守 K2 规则。按[回调矩阵](#cor-05-回调验收矩阵)逐项验收。

### COR-05 回调验收矩阵

判断依据是**回调参数自身的签名**。注册函数返回 `void` 不能说明回调的结果可以忽略。分别记录返回值约束、宿主是否等待和谁负责处理拒绝。后两项无法从类型判断时保留未知状态。

| TS 回调签名 | Kotlin 调用点与 JS 行为 |
| --- | --- |
| `(x: T) => void` | 接受同步函数、返回任意结果的挂起引用和已定型的挂起 Lambda。同步调用保持同步，挂起调用向宿主返回 Promise，不能给调用方隐式加上等待 |
| `(x: T) => Promise<R>` | 接受返回兼容 Promise 的普通函数和结果兼容的挂起函数，检查解包后的 `R` |
| `(x: T) => R \| Promise<R>` | 分别检查两种返回路径。`void \| Promise<void>` 不能沿用纯 `void` 的忽略规则放行 `Promise<string>` |
| `(x: T) => boolean`、`number` 或 `undefined` | 同步消费返回值时拒绝 Promise，诊断指向实际回调 |
| `(x: T) => R`，`R` 为自由泛型 | 按实际 JS 返回值推断。JS `map` 接收结果为 `Book` 的挂起回调时，推断 `R = Promise<Book>`，整体得到 `Array<Promise<Book>>` |
| `(x: T) => any` 或 `unknown` | 保留实参的调用方式，不能推断宿主会等待、忽略返回值或接管异常 |

最小用例采用 TS 声明 `declare function onBook(handler: (book: Book) => void): void`。假设 `save` 是返回 `String` 的挂起函数，`log` 是普通同步函数。以下写法均可用。

```kotlin
val savedHandler: suspend (Book) -> String = ::save
onBook(::save)
onBook(savedHandler)
onBook { save(it) }
onBook { log(it) }
```

1. 前三种写法向 JS 返回 Promise，第四种保持同步返回和同步抛错。检查首次挂起前的执行顺序和挂起后的拒绝，避免统一转换成 `launch` 后丢失返回值。
2. 让两个宿主分别忽略结果、接收 Promise 并捕获拒绝。前者验证未处理拒绝的风险提示，后者验证只报告一次。用同一份已保存的回调先注册再移除，确认之后不再触发。
3. 在 Lambda 内补全 `it.title`，拒绝 `it.email`。普通类型错误不能触发挂起转换。若仍有重载歧义，提示显式指定回调类型，不能静默改变调用方式。

### 已验收的运行时扩展

[运行时测试](integration/coroutine-runtime.test.mjs)使用实际 npm 归档。两份业务 KLIB 在同一链接图中共享调度器。按文件模式的最小 Vite 示例在未安装和安装后未调用时 gzip 分别为 10,631 和 10,632 字节，调用 `delay` 后为 59,404 字节。Vue 卸载和 Vite 模块替换分别释放所属任务。COR-08 仅覆盖异步拉取，COL-06 的同步迭代协议仍独立跟踪。

- [x] **COR-06 · P1** 由 kjs 按需获取 `@evil-kt/coroutines` 中的 `kotlinx.coroutines` JS KLIB 和预编译适配层，保留旧版 npm 归档兼容测试。验证 `CoroutineScope`、`Job`、`launch`、`async`、`Deferred` 与 Promise 的转换、共享实例和裁剪。未安装时 COR-01 至 COR-05 仍能工作。
- [x] **COR-07 · P1** 建立显式取消与生命周期约定。区分取消等待、取消 Kotlin 任务和中止底层 JS 操作。验证已中止及执行中的 `AbortSignal`、`Job` 取消、完成竞态、监听器清理、组件卸载和 HMR。通过 `KotlinBinding` 为宿主预留作用域与错误处理入口。仅取消当前作用域拥有的任务，KVUE 只作对照。依赖 COR-06。
- [x] **COR-08 · P2** 结合 COL-06 与 COR-07 评估 `Flow<T>` 和 `AsyncIterable<T>` 双向转换。验证按需拉取、背压、异常、正常结束、`for await…of` 提前退出及 `return()` 释放资源。

### 协程联合验收记录

Kotlin 2.4.21 和 2.5.0 已验证[协程调用边界](docs/coroutines.md#js-传入挂起回调)。挂起函数返回非空 `Unit` 时，协程[直接完成原始 Promise](docs/coroutines.md#unit-的完成时序)，JS 等待得到 `undefined`。JS 挂起回调只收到声明的参数。真实 IDEA 在不保存和不启动 Vite 的情况下更新声明。Vue 136 个代表调用的离线集合不变，73 个反例全部拒绝，[对照清单](benchmarks/vue-types/README.md)记录了 `nextTick` 等三项视图改进。

1. 用独立 npm 生产者与消费端验证同一份导出。Kotlin 消费端只读 KLIB，TS 消费端只读 JS 与 `.d.mts`。对照内联、共享及按文件输出，检查普通函数、挂起函数和双向挂起回调。公开签名不能泄漏 `Continuation`，用 JS 剩余参数核对零参、单参和双参调用，并验证 `createCoroutine` 延迟执行及 `startCoroutine` 接收者。
2. 用 `Book` 对照 CLI、TS 6 和真实 IDEA。`(await findBook(id))?.title` 应通过，`findBook(id).title`、访问 `email` 和写入只读字段应报错。IDEA 无需保存或启动 Vite，错误修复后旧诊断消失。
3. 用 Node 核对同步返回、Promise、异常及并发顺序。Vite 验证签名变化、普通函数体修改和错误恢复。复跑现有 Vue 136 个调用与 73 个反例，记录新增的 TS 回退及原因。
