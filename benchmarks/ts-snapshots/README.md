# TS 6 文件快照复用

`npm run bench:snapshots` 在仓库根目录运行[基准程序](run.mjs)。对照其他版本时，先将可信的旧版 kjs npm 包解压到本仓库的 `.kjs/baseline/package`，使用相同的 TS 6 依赖。

```sh
npm run bench:snapshots -- .kjs/baseline/package
```

### 文件变更

相同工作线程中的不同检查器可以共享不可变的 `ScriptSnapshot`。以下场景加载 Vue 声明，依次写入 `model.d.ts`，每次新建 TS 语义上下文。检查器必须读到相应的返回类型。第一个检查器在后续轮次中始终返回 `String`。

| 声明 | 本次新建 | 复用旧文件 | 新检查器返回 |
| --- | ---: | ---: | --- |
| `type Entry = string` | 83 | 0 | `String` |
| `type Entry = number` | 1 | 82 | `Double` |
| 再次写入相同内容 | 0 | 83 | `Double` |

统计项是文本快照，包含加载的声明和配置，不含每个检查器独占的虚拟调用文件。文件数依赖 TS、Vue 和当前的依赖布局。此计数不代表复用了等量的 AST 或跳过了类型检查。工作线程退出后释放快照。

### 逐次回退开销

macOS arm64、Node 23.11.0、TypeScript 6.0.3、Vue 3.5.44。本地解压 `0.30.0-live.1` 与工作区的 `0.31.0-checks.1` 交替运行五轮。每组先预热 32 个输入，再发起 160 次不同的调用。表中为每组 160 次的总耗时中位数，逐条比较两版的推断结果。[原始数据](calls.csv)中的 `prior` 对应旧版，`current` 对应本轮实现。

| 输入 | 旧版 | 本轮 | 耗时下降 |
| --- | ---: | ---: | ---: |
| `signals`，对[映射类型 keys](../../integration/types.d.ts)依次传入不同键名 | 326.2 ms | 308.2 ms | 5.5% |
| [`jso`](../../examples/kvue-jso/src/Jso.kt)，固定 `name` 字段，逐次改变字符串值 | 380.8 ms | 363.5 ms | 4.5% |

旧版在一次推断服务内已缓存静态文件。这里测量的是 Node 侧逐次检查，包含虚拟文件更新。未计入 JVM 通信、IDEA 补全、Kotlin 编译或浏览器 HMR。五轮结果存在波动，两组均未合并请求。重跑输出在 `.kjs/snapshot-calls.csv`。

### 正确性检查

`npm run test:snapshots` 包含[工作线程测试](../../test/snapshots.test.mjs)和[常驻编译与 Vite 测试](../../integration/snapshots.test.mjs)。检查相同时间戳和长度的声明替换、用户源码、配置继承、锁文件、npm 入口变化和失败回滚。修改源码目录外的声明会在 Vite 报出对应的 Kotlin 行和属性路径。还原声明后收到恢复消息，最后一版有效 JS 保持可用。

