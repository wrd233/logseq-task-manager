# 并行任务书 Goal 07-B：全链路延迟、大数据图谱流畅度与宿主交互响应攻坚

> 状态：2026-12-16 定稿（与 [Goal 07-A](07A-左右双栏桌布与闭合心安感-交互跳转重构-Goal.md) **完全并行执行**）。
> 共同基线：`604db7fe`（`feat/warm-room-clarity-v2` / `try/warm-room-clarity-v2`）。
> 建议独立分支：`feat/runtime-latency-smoothness`
> 一句话北极星：**无论面对 17 页轻图谱还是 2,356 页 / 985 篇日记的真实重型图谱，打开工作台、切换页面、敲字、盲写与回锚都要像原生桌面应用一样瞬时跟手——彻底消灭卡顿、主线程冻结、日历阻塞和无效扫描风暴。**

---

## 1. 实机观测到的真实性能与延迟症状（先量测、再手术、再用数据证伪）

用户在真实重型图谱（`2,356` 页 / `985` 篇日记）与本机 Companion 实机体验中明确反馈 **“现在感觉有点卡”**；我们实测已抓到两条明确线索，但请你在开工前做一次完整的端到端 Profiling，把隐藏热点全部挖出来：

1. **线索一：Apple 日历 JXA 阻塞与超时拖尾**
   - 实测 `stage-check` 与冷启动读取 Apple 日历时出现 JXA `osascript` 超时（单次拖慢 **10–13 秒**）。
   - 检查 `apps/task-copilot-cli/src/apple-calendar.ts` 与 `time-hub.ts`：冷启动或缓存过期时，`coldBudgetMs` / `startRefresh` 是否仍在同步阻塞首屏请求？连续超时后是否有指数退避/熔断机制，避免每隔几十秒反复拉起卡死的 `osascript` 子进程？
2. **线索二：大数据图谱（2,000+ 页 / 1,000 篇日记）下的插件侧扫描、IPC 与重绘开销**
   - 检查 `apps/logseq-plugin/src/features/agent-workspace/catalog-publisher.ts`、`catalog-local.ts`、`journal-inbox.ts`、`source-change-observer.ts`：
     - `getAllPages()` / DataScript 查询 / `getBlock` 串行循环（例如 `work-catalog.ts` 里逐块向上追溯 `parent` 的 `await input.getBlock(id)` 串行 IPC！）在几百个工作对象时是否造成数百次串行 Electron IPC 往返？
     - 心跳定时器与编辑变更监听器是否在用户打字或切换页面时触发高频重扫与大包 `JSON.stringify` POST？
3. **线索三：工作台首开延迟与交互过程卡顿（`overlay.ts`、`focus-capsule.ts`、`flow-mode.ts`、`free-notes.ts`、`focus-anchor.ts`、`index.ts`）**
   - **首开即显（Instant Open / SWR）**：点开工作台时，是否必须等 `fetchSnapshot` 完整网络往返回来才挂载画面？能否先用内存里最近一次可信快照（带新鲜度标记，不违背离线诚实底线）**1 帧内（< 16ms）瞬时渲染**，同时后台静默刷新并在有实质变化时无闪烁更新？
   - **轮询与 SSE / 签名比对开销**：检查 `overlay.ts` 的 `pollTimer` 和 `stageRenderSignature` 是否在无变化时也高频做大对象序列化或触发无效 DOM 替换；
   - **跨页跳转、回锚与 `Ctrl+.` 盲写延迟**：检查 `focus-anchor.ts`、`focus-navigation.ts`、`host/native-editor.ts`、`free-notes.ts` 中是否有不必要的固定 `setTimeout` 硬等待、重复 `getCurrentGraph / getPage / getBlock` IPC 查询，以及 CSS `:has()` / `MutationObserver` / 全局 `keydown` 监听器在长页面上的布局抖动（Layout Thrashing）。
4. **线索四：Companion 服务端热路径 IO 与快照构造（`stage-hub.ts`、`stage-inbox-store.ts`、`icloud-inbox.ts`、`workspace-server.ts`）**
   - 检查每次 `/stage/state` 或 `/stage/action` 是否重复全量读盘、重复执行正则分类/目录聚合、或频繁触发 `structuredClone` 与同步广播风暴；
   - 检查 `stage-hub.ts` 对 iCloud 目录、Personal Inbox 与 `work-catalog.json` 的缓存与按变更失效策略。

---

## 2. 性能与流畅度优化目标（用硬指标说话）

请先在当前基线 `604db7fe` 跑出一份**可复现的性能基准（含 2,500 页合成大库负载）**，优化后再跑同一份基准给出前后对比：
1. **工作台热打开首帧渲染**：`< 30ms`（不因为等网络或日历白屏卡顿）；
2. **Companion `/stage/state` 热响应 P95**：`< 15ms`；冷启动绝不因 Apple 日历 `osascript` 卡住超过极短非阻塞预算（理想情况下首开直接异步后台预热日历，主链路 0 阻塞）；
3. **2,500 页 / 1,000 日记合成大库下的目录采集与发布**：消除 `N+1` 串行 `getBlock` IPC 瀑布、引入增量/去重/空闲分片调度与变化指纹跳过，主线程单次同步阻塞大幅压低，用户打字与切页零掉帧感；
4. **`Ctrl+.` 盲写呼出与提交回原位、跨页「继续」**：消除多余固定等待和重复宿主查询，呼出瞬时（`< 30ms`），回锚迅捷且绝不牺牲上一轮已验证的焦点/光标稳定性；
5. **绝对不牺牲可靠性换速度**：不得破坏离线诚实态、不得吞错、不得在中文 IME `composing` 时抢焦点、不得出现缓存脏数据覆盖用户最新写入。

---

## 3. 并行协作边界（严格遵守，确保与 Goal 07-A 零合并冲突）

为了与同步重塑左右双栏桌布的 **Goal 07-A** 无缝并行、零冲突合并，请严格守住以下文件所有权：
- **你的独占修改域**：
  - `apps/task-copilot-cli/src/**` 与 `apps/task-copilot-cli/tests/**`（日历非阻塞预热与熔断、StageHub/TimeHub/Inbox 缓存与快照复用、服务端 IO 瘦身）
  - `apps/logseq-plugin/src/**`（目录采集去 N+1 / 增量节流、`overlay.ts` SWR 首帧瞬开与零闪烁更新、`focus-anchor` / `free-notes` / `flow-mode` / `focus-capsule` / `native-editor` 响应加速与 DOM 减负）
  - `apps/logseq-plugin/tests/**`（**避开** `attention-workbench.test.ts` 与 `evening-room.test.ts`，留给 Goal 07-A；你可以新增专属性能与延迟回归测试文件，例如 `apps/logseq-plugin/tests/latency-budget.test.ts`、`apps/task-copilot-cli/tests/stage-perf.test.ts`）
  - 可新增独立可复现基准脚本（如 `scripts/bench-warm-room-latency.mjs`）
- **禁止修改（留给 Goal 07-A 独占）**：
  - `packages/stage-runtime/src/**` 与 `packages/stage-runtime/tests/**`（不要改动任何 UI 视图布局、CSS、Token 或 `renderer.ts`！）
- **全局冻结红线**：严禁修改 `apps/kernel-service`、`packages/domain`、`packages/sqlite`；严禁污染本机真实图谱（`/Users/wangrundong/logseq/Logseq_File.master-sync`）与真实 `~/.task-copilot-workspace`（所有压测均使用合成临时目录）。

---

## 4. 验证与交付要求
1. 使用 Node 20（`/opt/homebrew/opt/node@20/bin`），从 `604db7fe` 新建独立分支 `feat/runtime-latency-smoothness`，小步干净提交（禁用 `git add .` / `--no-verify` / 擅自 `git push`）。
2. 提供一份**可复现的前后性能对比表**（`604db7fe` 基线 vs 你的分支终版），覆盖：
   - 2,500 页大库目录扫描 IPC 次数与总耗时；
   - Apple 日历慢响应/超时模拟下的 `/stage/state` 首屏 P50/P95 耗时；
   - 工作台首开渲染延迟、连续交互动作延迟与无效重绘次数；
   - 离线/重连、盲写首建父块回原位、跨页回锚等既有信任测试 100% 保持绿灯。
3. 跑通全仓 `npm run check` 与 `npm run verify:companion`，并交付清晰的瓶颈诊断笔记与架构取舍说明。
