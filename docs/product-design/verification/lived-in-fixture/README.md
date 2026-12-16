# Lived-In Showcase Fixture（脱敏三周运行态夹具）

用于隔离测试「已经良好运行三周」的 Task Copilot 工作台（零真实隐私数据）：
- `graph/`：17 篇页面（5 个 PARA 领域 + 10 个带确定性 `id::` UUID 的项目页 + 1 份周复盘）、10 篇近三周日记、`graph-config/`（复制到临时目录后重命名为 `logseq/`）以及 `mock-icloud-inbox/`（7 条模拟 iPhone 语音随口记）。
- `state-template/`：配套的 6 份 Companion 状态模板。

## 快速在临时目录实例化（可自由编辑测试）
```sh
rm -rf /tmp/tc-demo-graph /tmp/tc-demo-state
cp -R docs/product-design/verification/lived-in-fixture/graph /tmp/tc-demo-graph
mv /tmp/tc-demo-graph/graph-config /tmp/tc-demo-graph/logseq
mkdir -p /tmp/tc-demo-state
for f in docs/product-design/verification/lived-in-fixture/state-template/*.json; do
  sed 's|__GRAPH_PATH__|/tmp/tc-demo-graph|g' "$f" > "/tmp/tc-demo-state/$(basename "$f")"
done
```
启动隔离 Companion 时指定 `--state-dir /tmp/tc-demo-state` 与 `TASK_COPILOT_ICLOUD_INBOX_DIR=/tmp/tc-demo-graph/mock-icloud-inbox`。
