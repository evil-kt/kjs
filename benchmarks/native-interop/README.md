# 原生集合、表格与 Vite 实测

本轮使用 Kotlin 2.5.0、TS 6.0.3、Vue 3.5.44 和 Vite 8.4.4。以下为本地开发机的样本，毫秒数字只用于观察量级。构建和测试均未修改 KVUE 源码。

## Element Plus

[对照程序](run.mjs) 用 jsdom 26.1.0 挂载实际的 Element Plus 2.14.7 `ElTable` 和 `ElTableColumn`。每组重新创建 `ref(rows)`、组件树与同步的 `watchEffect`，读取行的 title。Kotlin 组使用 [Rows.kt](Rows.kt) 中的 data class 和 `arrayListOf`，JS 组使用对象字面量和普通 JS 数组。两边都从表格的实际单元格读取文本。

| 操作 | 通过代理修改后的单元格 | 代理路径新增通知 | 原值路径新增通知 |
| --- | --- | ---: | ---: |
| 写行属性 | edited | 1 | 0 |
| 追加 | edited、added | 1 | 0 |
| 替换首行 | replaced、added | 1 | 0 |
| 清空 | 空 | 1 | 0 |
| 再追加 | again | 1 | 0 |
| 给 ref 重新赋值 | first | 1 | 1 |

两种语言的每一步读数均一致。直接改原值时画面一直显示 first。重新赋值后两边都收到一次通知。此测试覆盖实际的 Vue 更新和 DOM 文本，不测布局或滚动性能。

原有 KVUE 导入器产生的 `ElTable.data` 参数类型仍是 `Array<Any>`，`rowKey` 为 `Any`，列的 `prop` 为 `String`，默认插槽里的 `row` 为 `dynamic`。这里直接让 Vue 使用 Kotlin 产物，检验运行时是否正常。Kotlin 中的 `ArrayList<T>` 与 `Array<Any>` 是不同类型，kjs 不会把旧绑定的入参或插槽签名改写成泛型。

在仓库根目录运行 `npm run build:cli`。第一个参数是已经安装 Vue 和 Element Plus 的 npm 工程，第二个参数是装有 jsdom 的测试工程。可以将两者安装到同一个临时目录。

```sh
npm install --prefix .kjs/table-test --ignore-scripts vue@3.5.44 element-plus@2.14.7 jsdom@26.1.0
node benchmarks/native-interop/run.mjs .kjs/table-test
```

## 原生 Map 与 Set 的书架体积

对照 `0.31.0-checks.1` 与 `0.32.0-collections.1` 的实际 npm 包。每种模式使用相同的 KVUE 书架源码、配置和第三方依赖，切换 kjs 版本以及与之配套的共享标准库。在临时工程中离线安装、运行 `npm run build`，统计 `dist/assets` 的所有 JS 文件。gzip 用 Node 23.11.0 的 `gzipSync` 逐文件压缩后相加。单位均为字节。

| 运行时与 Kotlin 输出 | 0.31 原始 | 0.32 原始 | 0.31 gzip | 0.32 gzip | gzip 减少 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 内联、按模块 | 184,411 | 171,868 | 55,903 | 52,766 | 5.61% |
| 共享、按模块 | 307,332 | 290,430 | 78,294 | 75,203 | 3.95% |
| 共享、按文件 | 306,468 | 289,571 | 78,205 | 75,209 | 3.83% |

这是两个版本在同一应用上的对照，结果包含两个版本之间的全部变化。JS 体积未计入 CSS、源映射、CLI 或编译器。其他应用引入的运行时代码可能不同。时间和体积测量相互独立。

复跑时保留旧版 CLI 和匹配的运行时两个本地压缩包。将旧产物放入 `.kjs/prior` 后，在仓库根目录执行以下命令。脚本检查每组输入摘要，把结果写入 `.kjs/collection-size.json`。

```sh
npm run pack:collections
npm run pack:stdlib
node benchmarks/native-interop/collection-size.mjs .kjs/prior/kjs-0.31.0-checks.1.tgz .kjs/prior/evil-kt-stdlib-2.5.0.tgz
```

见[复现脚本](collection-size.mjs)、[六个样本](collection-size.json)和[集合语义](../../docs/native-interop.md#原生-map-与-set)。

## 早期独立包和书架的体积

单位为 JS 字节，括号内为 gzip 字节。双包通过完整的 Kotlin 类型身份检查。书架中可以使用 Kotlin 整程序 DCE 的内联模式仍然更小。

| 构建 | 内联 | 共享，裁剪前 | 共享，Tree Shaking 后 |
| --- | ---: | ---: | ---: |
| records + lookup | 12,642 (3,502) | 536,453 (115,627) | 8,175 (3,056) |
| KVUE 书架 | 181,878 (55,178) | 685,809 (159,375) | 304,770 (77,556) |

复现命令为 `npm run bench:stdlib` 和 `npm run bench:shelf -- 4`。书架的按模块暖构建每组各 4 次，内联和共享的页头逻辑修改中位耗时分别为 67 和 78 ms，封面逻辑为 67 和 73.5 ms，纯文案为 12 和 11.5 ms。这些时间不含浏览器回程。

## 成员级 HMR

运行 `npm run bench:members:live -- 4`。启用共享运行时、按文件编译和直接导入 `.kt`。浏览器选择“在读”，搜索“海风”，打开进度输入框，填入 197 并保持焦点，回到终端开始。每次更新后 Vite 客户端等待 Vue 的 nextTick，再将 DOM 身份、挂载计数和草稿状态传回 Node。

[20 次实际回执](member-hmr.csv)包括每组预热 1 次和计入统计的 4 次。下表为中位数。四组均通过焦点、筛选、搜索、草稿和页面实例断言，浏览器没有报错。

| 修改 | 实际重新编译的文件 | Vue 重新挂载 | Worker | Vite 到回执 | 写文件到回执 |
| --- | --- | --- | ---: | ---: | ---: |
| title 方法体 | Presentation.kt | ShelfHeader | 38.5 ms | 49 ms | 61 ms |
| title 签名 | HeaderTitle.kt、Presentation.kt | ShelfHeader | 42 ms | 51 ms | 59 ms |
| 封面方法体 | Presentation.kt | BookCover | 34.5 ms | 43.5 ms | 55.5 ms |
| 公共方法 | Presentation.kt | ShelfHeader、BookCover | 36.5 ms | 45.5 ms | 57 ms |

### 链接顺序与重建边界

[BookStore 的 Vite 测试](../../integration/store-vite.test.mjs)检查 TS 与 Kotlin 共享同一个模块、直接导入 `Main.kt`、错误后保留上次有效输出，修复后复用 FIR 和 IR，仅替换 `Main.mjs`。测试开启 `KJS_VERIFY_FIR=1`，另起一次标准前端和链接流程，逐字节比较业务模块和声明文件。这个额外编译的时间不计入上表。

该对照曾发现含有本地类和多个导出函数的文件在热更新后改变了 ESM 依赖的首次使用顺序。[常驻链接器](../../compiler/dev/Resident.kt)现在按 KLIB 的显式导出队列先后读取顶层声明，再读取剩余项。核对时保留原始 import 顺序。

另用一个只导入 TS 类的 `Use.kt` 做对照。Vite 的 `@` 和 tsconfig 的 `@/*` 均指向 `src`。Kotlin 用 ``import `@/model`.default as Book`` 导入构造器，在 `Book("entry").title` 末尾加 `+ "!"`，单次样本仅重新编译 `Use.kt`，Worker 用时 57 ms。若从同一起点改为首次引用 `.uppercase()`，初始 IR 图缺少 `kotlin.text/uppercase`，上游内联、kjs 内联和 kjs 共享标准库三组都触发了重新初始化与整页刷新，耗时约 6.4～6.6 秒。示例 BookStore 的 `edit` 已在冷启动时引用过此函数，所以 `demo` 随后调用它可以走增量路径。
