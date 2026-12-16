# 实施 Goal 05：全流程信任修复与「暖炭暗室 × 多节律注意力工作台」演进（持续 Agent 推进包）

> 状态：已定稿可实施规格（2026-12-16，综合实机体验审计 `024303a9`、多节律注意力研究与审美密度校准）。
> 适用对象：能够持续多轮推进的自主开发 Agent（如 `/goal`、Codex、Claude Code 等长周期执行器）。
> 核心设计总纲：[03-暖炭暗室与多节律注意力工作台设计.md](../../03-暖炭暗室与多节律注意力工作台设计.md)（`D-69 ~ D-73`）
> 承接基线：[02-全天动线与产品表现设计.md](../../02-全天动线与产品表现设计.md) 与 [DECISION-REGISTER.md](../../DECISION-REGISTER.md)（`D-50 ~ D-73`）
> 离线视觉与交互唯一基准原型：[warm-dark-attention-workbench-prototype.html](../../prototypes/warm-dark-attention-workbench-prototype.html)

---

## 1. 开工前环境与基线自检（硬门禁，不可跳过）

在修改任何一行业务代码之前，先完成以下核验：

1. **Node 与依赖核对**：`package.json` 要求 `node >= 20.19 < 21`（`npm@10.8.2`），严禁修改 `engines` 迁就环境。
2. **Git 基线与工作分支隔离**：
   - 运行 `git status --short --branch`、`git log -n 5 --oneline`。
   - 从当前最新基线（如 `feat/gentle-paper-polish-v1`）**新建独立特性分支**（建议 `feat/warm-dark-attention-v2`），绝不在旧脏工作树上混杂无关未跟踪文件。
   - **提交铁律**：严禁 `git add .` / `git add -A`；每次 commit 只显式 `git add` 自己新增或修改的精确文件路径；禁止 `--no-verify`、禁止 `git push --force`；未经明确要求不向远端 push。
3. **健康基线确认**：
   ```sh
   node -v
   npm run typecheck
   npm run build
   ```
   若开工前即存在报错，先记录真实报错根因再推进，不擅自删测试或改锁文件。

---

## 2. 不可退让的六条系统红线

1. **Formal Kernel 绝对冻结**：严禁修改 `apps/kernel-service`、`packages/domain`、`packages/sqlite` 的 schema 或正式状态机。
2. **绝不破坏已验证的四项护城河**：
   - 右栏对照读项目 + 左栏保留日记；
   - `Ctrl+.` 句中盲写后**精确回到原块原字符偏移**（且落盘为项目页「自由随记」原生子块）；
   - 晚间手记 **100% 仅把用户亲手写下的文字逐字写入当日 Journal**，绝不把系统脚印、提问或 AI 结论写入日记；
   - 唯一受控停点块原地更新，不堆叠交接日志。
3. **零「假成功」铁律**：离线不得报「已放入/已保存」、导航未达原块不得返回 `true`、重启无快照不得报「已恢复专注前现场」、日历不可用不得渲染为「固定日程 空 / 约 Xh 可用」。
4. **「短文隐壳，长文雕刻」铁律**：短信息（≤1 行）绝不套显眼卡片边框与多按钮墙；长信息（多行/多段）采用暖炭浮纸 + 三色限额（`<= 3` 处）关键词雕刻；单屏最多 1 张主角浮纸卡。
5. **严禁继续膨胀 208KB 单体 `renderer.ts`**：视觉 Token、关键词雕刻器、底部 Amie 悬浮胶囊与各时刻视图必须拆分为独立模块再由 `renderer.ts` 组合。
6. **零焦虑与中文 IME 安全**：零红点、零倒计时、零 emoji、零说教副标题；中文输入法 `composing` 期间严禁抢焦点或强行 `editBlock`。

---

## 3. 五阶段顺序实施地图（`M0 -> M4`，每阶段必须过门禁并独立提交）

> **为什么不能一把梭哈？**
> 先在 `M0` 彻底修补信任底线与真实回执（不动大布局），再在 `M1` 做动作解耦和去负债墙，再在 `M2` 拆分单体渲染器并换上暖炭暗室新视觉，再到 `M3` 打通五大时刻面板，最后 `M4` 做全链路压力验证。每一阶段都能独立编译、单测、验收并回滚，最大程度避免持续 Agent 改崩全流程。

---

### Milestone 0（P0/P1 止血）：信任底线与「假成功」清零

**目标**：在不做视觉大改的前提下，一次性彻底根治实机审计暴露的 P0/P1 信任与导航断链。

- **精准代码入口**：
  - `apps/logseq-plugin/src/features/stage/overlay.ts`
  - `apps/logseq-plugin/src/features/stage/focus-anchor.ts`
  - `apps/logseq-plugin/src/features/stage/focus-capsule.ts`
  - `apps/logseq-plugin/src/features/stage/free-notes.ts`
  - `apps/logseq-plugin/src/index.ts`
  - `packages/stage-runtime/src/time-types.ts`、`time-engine.ts`、`renderer.ts`
  - `apps/task-copilot-cli/src/apple-calendar.ts` & `time-hub.ts`
- **必须完成的 8 项修复**：
  1. **P0 · 离线绝不假保存（`overlay.ts`）**：Companion 不可达时保留**最后一次已确认的可信只读快照**（标明上次同步时间与离线状态，绝不把不可用渲染为 0 条），且恢复定时轻量重连探测（不得在本地态永久关闭重连）。对于需要 Companion 持久化的写动作（排期/移位/划掉等），不可达时严禁返回成功，明确提示「伴随服务未连接，未保存」并**完整保留可复制的用户输入文本**与重试按钮。
  2. **P1 · 分级真实定位回执（`focus-anchor.ts`）**：将 `jumpToBlockWithBeacon` / `returnToAnchor` / `openTarget` 改为结构化结果（如 `{ status: "edited" | "located" | "page-only" | "missing" | "aborted", reason?: string }` 或严格布尔语义），`editBlock` 抛错不得返回 `edited`/成功；`openTarget` 不得吞掉内层结果一律返 `true`；校验 Graph 一致性、请求序号（取消迟到结果）与 IME 组合态。
  3. **P1 · 候选项目启动必带结构化 `workRef`（`renderer.ts` / `time-engine.ts` / `index.ts`）**：周→日装入保留结构化 `workRef`，缺失时按同图谱目录解析；`navigateFocusWork` 缺少有效目标时不得静默返回 `true` 假装已到达（无目标则明示「留在此页」或提供选原文入口）。
  4. **P1 · 跨页「继续」先切容器再回锚（`focus-capsule.ts` / `index.ts`）**：`data-fc-resume` 在目标块未挂载于当前页时，先调用 `openFocusWork` / `openTarget` 切回目标 Page/Block 容器，再等挂载回锚；若目标块已删则明确提示「原段没找到，已打开原页」。
  5. **P1 · 「写作」保护顶部属性块（`index.ts` / `focus-anchor.ts`）**：打开项目进入写作时，优先级为 `停点锚块 -> 最近正文块 -> 跳过顶部 PARA/Areas/state 等属性块的首个正文块 -> 明确追加新段`，绝不默认落入属性块末尾。
  6. **P1 · 跨重启不谎报现场恢复（`focus-capsule.ts` / `index.ts`）**：`restorePreFocusScene()` 返回 `Promise<boolean>`（仅在 `preFocusScene` 真实存在且完成还原时为 `true`）；无快照时回执只报「专注已结束」，绝不拼接「，已恢复专注前现场」。
  7. **P1 · 盲写外点保留草稿（`free-notes.ts`）**：外点 `pointerdown` 或 `Esc` 遇非空文本时收起并按 `graphId + sourceUuid` 暂存为可恢复草稿（标「未提交」），再次在同一上下文打开时恢复，跨项目/跨图谱不回填，绝不自动提交。
  8. **P1 · 绝对日期回执 + 日历诚实态（`apple-calendar.ts` / `time-types.ts` / `renderer.ts`）**：
     - 顺延/冲突按钮、提示与回执统一输出具体月日、星期与时段（如 `顺延到 12 月 16 日（周三）上午`）；
     - 日历状态显式建模 `availability: "ok" | "unconnected" | "denied" | "error"`，非 `ok` 时显示「日历未连接 / 未授权」，严禁显示「固定日程 空」或推算「约 Xh 可用」。
- **M0 门禁验收**：为以上 8 项补齐单元与回归测试（含 `focus-anchor` 抛错/跨页/IME 探针测试、离线只读快照与不丢文本测试、跨日绝对日期测试），运行 `npm run typecheck && npm run lint && npm test && npm run build && npm run check:boundaries` 全部绿灯后提交。

---

### Milestone 1：动作解耦、消解负债墙与洁净停点

**目标**：落实 `D-70` 与 `D-73`，把每天被迫做的无效选择和工具维护工作砍掉一半。

- **重点改动文件**：
  - `apps/logseq-plugin/src/features/stage/focus-capsule.ts`
  - `apps/logseq-plugin/src/features/stage/focus-anchor.ts`
  - `packages/stage-runtime/src/renderer.ts`、`time-engine.ts`、`reflection-view.ts`
- **核心改动**：
  1. **拆开「继续原段」与「开始计时」**：晨间/安排主按钮改为具体动词与对象（如 `继续《某页》第 X 段`），仅执行精准导航；「开始计时」与「继续并计时」作为清晰次动作，停止计时不自动关闭日项/项目。
  2. **拆开「抬头换气」与「清待办」**：`focus-capsule` 换气纸条空态默认允许休息（不自动弹出待办数与 3 条列表）；提供「看一件」按钮按需抽取 1 条，划掉后不自动连补下一条。
  3. **默认收起 `292px` 常驻收件栏 + 折叠昨日遗留**：收件栏默认折起（仅按需展开，避免挤扁主列）；早于今天的普通未完项折入「先前安排」单行可展开入口；仅将**外部硬承诺**单列最近 1 件 +「查看其余承诺」。
  4. **文案与状态语义对齐**：
     - 「办完划掉」改为「从清单划掉」，回执写明「已记入台账，日记原文保留」；
     - 多状态完成回执只说真实改变的层（如「本次专注已结束，日计划尚未勾选」）；
     - 清理页眉中与 `02 §4.2` 冲突的「收尾」残余文案；
     - 暂停输入改为顶栏/视口中上部就近纸条（不再跳右下角），阅读面与默认呈现折叠隐藏 `tc-stop-anchor:: <uuid>` 技术属性；
     - 缩写「今上 / 今下 / 今晚」展开为「今上午 / 今下午 / 今晚」，避免窄窗逐字竖排与无悬停设备不可达问题。
- **M1 门禁验收**：补齐单测，跑通 `typecheck + lint + test + build + check:boundaries`，干净提交。

---

### Milestone 2：拆解单体 `renderer.ts` + 落地「暖炭夜读 × Amie 轻律暗室」与「短文隐壳、长文雕刻」

**目标**：落实 `D-71` 与 `D-72`，对照 [warm-dark-attention-workbench-prototype.html](../../prototypes/warm-dark-attention-workbench-prototype.html) 完成视觉底座重构与代码模块化瘦身。

- **重点新增与改动文件**：
  - 新增 `packages/stage-runtime/src/theme-tokens.ts`（暖炭暗室 `#191816` 主推 + 暖白浅纸 `#FAF8F3` 双套语义 Token，含 4 档字阶、8px 网格、Amie 暗室柔雾色块变量与 WCAG `>= 4.5:1` 对比度校对注释）
  - 新增 `packages/stage-runtime/src/keyword-sculpt.ts`（长信息「三色限额关键词雕刻」纯函数：`kw-focus` 亮象牙加粗、`kw-blocker` 暖琥珀柔雾限 1 处、`kw-anchor` 雾蓝细底线，单段硬控 `<= 3` 处且保留安全转义，绝不破坏原文）
  - 新增 `packages/stage-runtime/src/cadence-dock.ts`（Amie 式底部圆角悬浮胶囊导航组件：固定顺序 `晨间定调 · 傍晚收工 · 晚间手记 · 周末装盒 · 季度定向`，键盘左右/回车可达、永不自动重排）
  - 拆分 `packages/stage-runtime/src/renderer.ts` 中的样式常量与辅助组件至上述模块
  - `apps/logseq-plugin/src/features/stage/flow-mode.ts`（**废除 `opacity: 0.32` 整棵大纲淡化**，改为次级可读色差且保住祖先父块清晰可读；解耦「开启专注」与「强制淡化」；提供 `prefers-reduced-motion` 无位移降级）
  - `apps/logseq-plugin/src/features/stage/overlay.ts`（浮层默认按用户暗色主题启用暖炭暗室，并支持浅纸与宿主主题切换）
- **M2 门禁验收**：单测覆盖 `keyword-sculpt`（`<= 3` 限额、XSS 转义、无匹配原文保真）、`cadence-dock` 顺序与键盘切换、`flow-mode` 无 `0.32` 透明度回归；跑通 `typecheck + lint + test + build + check:boundaries`，干净提交。

---

### Milestone 3：五大时刻面板精修与全流程串通

**目标**：按 [03-暖炭暗室与多节律注意力工作台设计.md](../../03-暖炭暗室与多节律注意力工作台设计.md) §3 与离线原型，完成五个核心时刻面板的最终编排与串通。

- **重点改动文件**：
  - `packages/stage-runtime/src/views/`（建议按时刻拆出 `morning-view.ts`、`shutdown-view.ts`、`weekend-view.ts`、`quarter-view.ts` 并复用 `reflection-view.ts`）
  - `packages/stage-runtime/src/renderer.ts`、`restart-deck.ts`、`pulse.ts`
- **五大面板验收要点**：
  1. **晨间定调**：上方 2–3 行**隐壳短信息**（下一硬约束 + 至多 1 条顺手事）+ 中央 **1 张暖炭浮纸雕刻主卡**（停点/长上下文雕刻 + `继续《某页》原段` / `继续并计时` / `换一件` / `只写日记`）；久别 3–7 天不再强制弹窗拦路，将返原段前置、「看变化」按需展开。
  2. **傍晚收工**：顶部隐壳外部硬承诺条（带绝对日期与「看原话」）+ 中央明早第一步编辑卡 + 底部明早首条硬约束与极淡单行随口记钩子；「留到明早」带绝对日期回执，「到此」安静收起绝不串进手记。
  3. **晚间手记**：首次打开先铺暖炭空白书写区，移走工作导航与新想法表单；底行按需拉开「看看今天」（包含今日客观脚印与**今日项目自由随记的只读引用**，点击可跳原处但不重复复制）；「给 1 句轻提问」与对照区固定位置防点击位移；保存校验 Graph 与打开时冻结日期，100% 仅写入本人原话。
  4. **周末装盒**：上周可核查事实（若仅见文件变更不伪称“已交稿”）+ **Amie 式 5 日柔雾占用条**（未知日历不画空闲，允许显式标「留白」）+ 最多先露 2 条雕刻候选 +「放入下周 / 先空着」。
  5. **季度定向**：本季唯一主线（带验收口径）vs 明确不做（反目标）双栏暖炭卡 + 底部松绿生活/工作最低维护底线条；归类支持人工一键改生活/暂放且保留可解释依据；确认前同屏写清置换影响。
- **M3 门禁验收**：覆盖全部 5 个面板渲染、状态切换与空态/异常态单测，跑通 `typecheck + lint + test + build + check:boundaries`，干净提交。

---

### Milestone 4：全流程压力回归、沙箱/UI 实机核验与诚实交付报告

**目标**：用可复现的自动化压力脚本 + 全仓门禁 + 隔离 UI/沙箱检查，证明全流程优化真实成立、没有隐性回归。

- **必须补齐并跑通的 5 条端到端压力回归脚本**（落入对应 test 文件中，可在 CI/本地一键复跑）：
  1. **导航与回锚压力**：已有停点 / 无来源 / 块被删 / 切 Graph / 中文 IME `composing` 时迟到导航——验证无隐式计时、无错库、无误写、无假到达。
  2. **离线断连重启压力**：在线录入 → 断开 Companion → 尝试离线写入（明确未保存且输入文本保留）→ 重启恢复 → 二次断连重连——验证永不吞字、永不假保存、永不把离线报成 0 条。
  3. **断档与高负载压力**：断档 3 天 + 单工作 7 天 + 7 条旧安排 + 50 条收件（含 2 条硬承诺）——验证无强制翻页墙、无 21 个首屏按钮墙、硬承诺单列防漏约。
  4. **跨零点手记压力**：23:59 打开晚间手记，00:05 离线提交，切图谱再恢复——验证目标日期冻结、错误图谱零写入、空白退出无空条目、短问不入正文。
  5. **全仓门禁与 UI 自检**：
     ```sh
     npm run check
     npm run verify:companion
     ```
     如本机可运行 `npm run sandbox:prepare` / 独立页面预览，采集暖炭暗室 5 个时刻的真实截图核对排版、对比度与短文隐壳效果。

---

## 4. 最终交付物要求（缺一不可）

持续 Agent 全部完成后，必须向用户提交一份简洁、可核查的最终报告：
1. 新分支名、基线 SHA、`M0 ~ M4` 每个 Milestone 的 commit SHA 与变更文件清单；
2. `npm run check`、`npm run verify:companion` 与 5 条压力测试的真实执行结果（含通过用例数与耗时）；
3. `renderer.ts` 拆解前后的行数/体积变化；
4. 视觉与交互核对证据（若生成截图则附路径）；
5. **诚实边界清单**：明确列出受限于当前运行环境、仍需用户在真机 macOS 上人工手测的项（如物理中文输入法组合态、真实 Apple Calendar JXA 权限与事件、真实 iCloud 手机随口记同步、主观审美微调）。

---

## 5. 一键发给持续工作 Agent 的完整开工提示词

> 将下方代码块完整复制发给持续工作 Agent（例如 `/goal`、Codex、Claude Code 等）即可启动全流程优化。

```text
请作为持续推进的主开发代理，严格按分阶段门禁完成 Task Copilot 的全流程信任修复与「暖炭暗室 × 多节律注意力工作台（v2）」演进。

一、先读设计基线与视觉原型（不得跳过）：
1. docs/product-design/03-暖炭暗室与多节律注意力工作台设计.md（本次核心规范，D-69 ~ D-73）
2. docs/product-design/planning/goals/05-全流程信任修复与暖炭多节律工作台-持续Agent实施Goal.md（M0 -> M4 精确实施地图与门禁）
3. docs/product-design/prototypes/warm-dark-attention-workbench-prototype.html（暖炭暗室色值、短文隐壳、长文三色限额雕刻、Amie 底部悬浮胶囊与 5 时刻面板的唯一视觉基准）
4. docs/product-design/DECISION-REGISTER.md（核对 D-50 ~ D-73 边界）

二、开工自检与分支隔离：
- 核对 node -v 满足 >=20.19 <21（不改 package.json engines）。
- 检查 git status 与 git log -n 5，从当前基线新建独立特性分支 feat/warm-dark-attention-v2（不触碰无关未跟踪文件）。
- 先跑 npm run typecheck 与 npm run build 确认基线健康。

三、严格按 M0 -> M1 -> M2 -> M3 -> M4 顺序推进（禁止跳过阶段或一把重写）：
- M0：清零全部 P0/P1 假成功（离线只读快照与保留输入、focus-anchor 真实分级回执、候选 workRef 解析、跨页先切容器再回锚、写作保护顶部属性块、跨重启不谎报现场恢复、盲写外点同上下文留草稿、绝对日期回执、日历 unavailable 诚实态）。
- M1：动作解耦与去负债墙（拆开继续与计时、拆开换气与清待办、默认收起 292px 收件栏、昨日遗留折进先前安排并单列硬承诺、改「从清单划掉」、暂停就近输入并隐藏读面 tc-stop-anchor、清理收尾文案冲突）。
- M2：先拆解 208KB 单体 packages/stage-runtime/src/renderer.ts（抽离 theme-tokens.ts、keyword-sculpt.ts、cadence-dock.ts），落地暖炭暗室（#191816）+ 暖白浅纸双套 WCAG >=4.5:1 主题、废除 flow-mode 的 0.32 透明度改用可读次级色差、落地「短文隐壳（零卡片）+ 长文三色限额雕刻（<=3 处）+ 底部 Amie 悬浮胶囊」。
- M3：按 03 文档与原型精修并串通五大时刻面板（晨间定调 / 傍晚收工 / 晚间纯自我手记含项目随记只读引用 / 周末 5 日柔雾装盒 / 季度主线与反目标定向）。
- M4：补齐并跑通 5 条压力回归测试，运行全仓 npm run check 与 npm run verify:companion，如有隔离沙箱条件则截图自查，最后按 Goal 05 第 4 节输出完整验收与诚实边界报告。

四、不可违背的硬红线：
1. 严禁修改 apps/kernel-service、packages/domain、packages/sqlite。
2. 严禁破坏既有四项护城河：右栏读项目+左栏留日记、Ctrl+. 句中盲写精确回原字符偏移、晚间手记 100% 仅把用户原话写入 Journal、受控停点块唯一原地更新。
3. 严禁使用 git add . / git add -A / --no-verify / git push --force；每个 Milestone 必须在 typecheck + lint + test + build + check:boundaries 全绿后，用显式路径做一次干净 commit 再进入下一阶段。
4. 绝不伪造已通过的真机 Mac 验证；未实机测试的物理 IME、Apple 日历权限、iCloud 同步必须诚实列入待人工复核清单。

请先完成文档阅读与环境基线核查，输出简短开工核查摘要，随后持续自主推进 M0 至 M4 直到全部门禁绿灯。
```
