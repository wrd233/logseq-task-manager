# 暖炭暗室精修 · 交互回归

这组脚本的验收对象是下一次键入、实际文件、真实界面和焦点，不是屏幕上的一句“已保存”。在 macOS 的**独立检出**中按以下顺序执行。需要 Node 20、项目原锁对应依赖、Logseq Desktop 0.10.15、Chrome、命令行 cwebp；Playwright 1.66.0 在仓外安装。不新增项目依赖，不指定真实图谱、用户资料或正在运行的服务。

## 复跑

```sh
export PATH=/opt/homebrew/opt/node@20/bin:$PATH
export QA_PW=/你的仓外目录/node_modules/playwright/index.mjs
QA=docs/product-design/verification/warm-room-clarity-v2/qa

# 浏览器：真实 stage-runtime 打包，全合成输入。
TZ=Asia/Shanghai node --import tsx "$QA/stage.mjs"

# 终端 A：准备隔离副本，运行期间保留终端，等它给出 QA_LAB。
npm run build -w @task-copilot/logseq-plugin
node --import tsx "$QA/host.mjs"

# 终端 B：同样设置 PATH、QA 和 QA_PW；仅复制 A 刚输出的路径。
export QA_LAB=/private/tmp/tc06-host-XXXXXX
node "$QA/native.mjs"
node "$QA/native.mjs" --stop
```

脚本每次输出新目录，包括 `result.json`、可逐行查看的 `actions.ndjson` 与 `screens/*.webp`。任何失败或未完成的流程以进程退出码为准，非零不可视为通过；发生中断仍须执行停止命令。重跑时创建全新宿主，避免重复使用已写过的样本。不要把整个临时宿主打包：其中包含私有测试状态、应用副本、临时鉴权和完整图谱，均非正式交付物。

## 验证口径

- **宿主。** 基于仓内 `scripts/logseq-sandbox.mjs`，校验独立 HOME、配置、图谱、进程和应用位置后，只连接该副本的回环调试端口。禁用外网、系统快捷键、外部模型、真实日历和真实 DSH 操作。隐藏窗口以避免抢走用户输入，开启 CDP 的窗口焦点仿真。真实插件、原生编辑框、真实本地 Companion 均运行；截图是浏览器画面，不是设计稿。Ctrl+. 与 Enter 为按键事件，中文由浏览器输入通道插入，不是物理键盘、输入法选词或系统级拖拽。
- **设计压力。** Chromium 页面运行由 esbuild 构建的生产组件；日期固定为 2026-12-16，日程、工作目录、断档、承诺均为合成数据。引擎真实处理动作。页面跳转由适配器记录目标，不能代替真实 Logseq 的 UUID 和偏移检查，因而还需跑上一项。DSH 只核入口和寻址，不启动外部会话。
- **对照。** 保持 QA 脚本绝对路径不变，在单独检出的 `1c0f0fb8` 根目录执行，给 stage/native 增加 `--before` 标记。旧版不具备的准则会保留为反例，不把反例数当成回归通过数。可用 `--only=routes,scope,shift,rhythm` 或 `--only=first,existing,float,draft,switch,breath,ledger,journal,offline,linked` 排查单段；float 依赖 existing，完整验收不要传过滤参数。
- **全仓。** 使用仅含候选提交的 Git 归档、按同一原锁安装的 Node 20 依赖与独立的 HOME、TMPDIR。先构建 kernel-console 以提供其测试页面，再执行 `npm run check`。最后从归档根目录运行下方既有脚本，它会实际启动 `npm run verify:companion`、按下两组检查、核对 HTTP 与清理结果，不以“端口在监听”视为通过。

```sh
PW_MODULE="$QA_PW" CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
node docs/product-design/verification/warm-room/companion.mjs
```

在全新配置首次选图谱时，Desktop 偶尔还报告欢迎页的编辑状态。测试会记录 SDK 是否仍有编辑框、块与输入缓存。只有在当前图谱没有该块、缓存明确为空、界面也没有编辑框，且产品明确给出处理办法时，才模拟用户点击左侧已知的合成日记正文、Esc、重试一次；这算一次真实拦截，不是“首次点击直达”。重试仍须在 3 秒后保持编辑状态，并通过下一笔写入核验。

晨间另有同名反例：项目与标题完全相同，但日期项并非当时计时的那一条，只能开项目，不能借另一次计时的停点。正例先创建日期项，再明确在该条目上计时、留停处；两例都检查实际跳转对象，而不只认按钮名字。
