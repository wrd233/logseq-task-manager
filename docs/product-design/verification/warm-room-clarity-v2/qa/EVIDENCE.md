# 暖炭暗室精修 · 实测证据

2026-12-16，macOS arm64，Node 20.20.2，Logseq Desktop 0.10.15。全程使用合成内容、临时服务和独立配置。复跑见 [README](README.md)，完整截图校验值和各次运行记录见 [Index.json](Index.json)。截图与逐步记录收在单独交付的 Task-Copilot-Clarity-v2.zip；解压后先读 index.html。

- 基线：`1c0f0fb8f8c46ad5d9717b6d9adfafdedfe19545`。旧界面按问题分次取证，含真实失败和中断；不作为全绿验收。
- 产品代码：`21b7de1e27542b219988dc9e58539a807677f080`。归档与全量复测：`b44317a4163720316cd4d25ce3b923f76eed87fb`（仅多回归脚本和说明）。本次证据提交无产品修改。核对方式：`git diff --exit-code b44317a4 HEAD -- apps packages scripts package.json package-lock.json`。
- 按原锁安装的 Node 20 依赖通过 APFS 副本复用，逐个核对项目链接落在归档内；临时 HOME / TMPDIR，独立构建 kernel-console 后执行 npm run check。全仓 TAP 1,201/1,201，失败、取消、跳过、待定均为 0；包括 724 项插件、82 项 CLI、66 项节律、5 项隔离、12 项依赖边界。另有品味对照 6 项与回归 4 项通过，未激活候选。npm run verify:companion 真实看板整理 4 项、MCP 5 项全过，9 个 HTTP 200，无页面错误，子进程正常退出，临时服务状态清除。
- 首次归档在读面正则多余转义处被 ESLint 拦住，去掉字符类中多余反斜杠。随后两项日历自检失败：全局禁用开关同时屏蔽了自检显式传入的模拟成功与拒绝。清除全局开关，改在 macOS 系统隔离层拒绝执行真实 osascript，保留原测试与桩。两次失败的摘要、哈希和修正见包内 Recheck.json。
- 全仓从根构建，宿主从插件目录独立构建，esbuild 输出的模块路径随工作目录不同，故分别列哈希。终版实际加载的 index.js 与同一归档从插件目录独立构建的文件逐字节相同。核对命令：在归档的 apps/logseq-plugin 执行 `node scripts/build.mjs /全新外部目录`，比较两份 index.js。

## 八个决定怎么验

下表路径相对证据包；H = After/Host，R = After/Rhythms。两组均为完整版一次跑完，分别 58/58、38/38 项核验；共 81 张终版截图。点击流、计时与判断依据在各自的 actions.ndjson、checks.json 中。

| 问题 | 实际观察与反证 | 图例 |
|---|---|---|
| 去哪儿继续 | 同名无地址不能冒认；同项目但不同日项不能借锚。仅项目可开页而不启动计时；真实停点跨页回 UUID 尾号 96105，第二次暂停更新同一受控块。 | H/link-page、link-block-opened；R/morning-distinct |
| 下一笔 | 首建父块的两次原位偏移 19、4（第二例与标题末尾相同，必须看 UUID）；已有父块 22。每次再输入标记并读 Markdown。浮窗改写前后四个 id 完全相同。384 / 503 右栏下按按钮几何中心实点，后者坐标 (812.59,119.27)，原行偏移 12。 | H/first-19-next、first-4-next、existing-next、floating-open、breath-503 |
| 单项不连坐 | 单件暂缓不改同域其余三件。领域页先提示四个项目含主线，预览无写入；撤销、唤醒均恢复原主线。 | R/single、scope-preview、scope-restore |
| 撤回真对账 | 周计划 JSON、复盘 Markdown 目标各 1→0→1，对应原卡各 0→1→0。手改后取消不改两端；明确只拿回卡后文件不变，二投防重。另验 2027-01-03、32 条中只看目标一条、已排日期与时段。 | H/commit-undo、spark-changed、spark-prevent-duplicate；R/return-later、one-capture、placed-tomorrow |
| 明早第一件 | 先见三项安排和两段固定会议，改首项后重建次日引擎，三项依次为核对航标、对发货单、给东桥回电。 | R/dusk-choice、next-morning |
| 读面减负 | 首段上方可见控件共 16→7（含属性动作）；首段顶部 250.3→123.7 CSS px。十九项先露六行，剩余十三项按需展开。对照全文后再键入，仍在左侧原句。 | H/reader、writing-aside；R/children、children-more |
| 断档分流 | 155 个项目、50 条收件、无主线，近期约定与远期日期分开。展开后 77 个更新项目入口与 48 条普通记录不互相挤掉。七件旧计划预览、放回、撤销逐项核对。 | R/return-unlinked、updates、carry-preview、carry-applied |
| 决策依据 | 换项有事实依据，周末见周五 09:00–18:00 联调，季度编辑修改草稿后切出再进，生效版及草稿各自不变。 | R/alternative-1、weekend、quarter-edit |

## 不把多一步说成零阻力

冷开新图谱时，桌面端仍可能报告旧编辑标识，当前图谱中无此块、输入缓存为空、无挂载编辑框。产品没有擅自退出编辑，按提示点左侧正文、Esc、重试后才进入；三秒后仍保持正确编辑框。只写日记没有空白段时停在新增入口，按 Enter 后才真正建块。晚间手记核对了原生元数据外仅新增本人输入；伴随服务离线、重连、明确再试三阶段新增数 0→0→1。

这不是长期真人试用。隐藏窗口使用 CDP 焦点仿真，中文为输入通道插入。物理中文输入法组合、系统多窗口切换、用户主题和缩放、Apple 日历及 iCloud 实际权限仍需在用户可控的隔离环境另试。浏览器时钟和历史是合成数据；未动真实图谱或原服务。网页外部请求被拦截；桌面主进程可能执行版本查询，自动更新接口已禁用。
