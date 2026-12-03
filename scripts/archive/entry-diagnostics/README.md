# 星舰再入离线诊断工具（归档）

本目录归档了星舰再入与捕获（`13-starship-tower-catch`）阶段用于 6-DOF 长程再入核对与时钟消融的离线诊断脚本及真值夹具。移出 `src/` 后不会在常规 `pnpm test` 中运行；后续需要复核或调整再入制导时可直接调用。

## 文件说明

- `entry-reference.ts`：离线固定倾侧 6-DOF 再入参考预报模块（不接入实时制导）
- `fixtures/entryReference.json`：完整 6-DOF 仿真冻结倾侧生成的交接真值夹具
- `entryReference.test.ts`：针对上述夹具的 Vitest 回归用例
- `check-entry-reference.mjs`：对真值夹具做因果预报与时钟消融的离线脚本
- `entry-replay.mjs`：只读探针式离线再入回放诊断脚本

## 运行方式

```bash
# 因果预报与时钟消融
node scripts/archive/entry-diagnostics/check-entry-reference.mjs [输出目录]

# 离线再入回放诊断
node scripts/archive/entry-diagnostics/entry-replay.mjs [输出目录] [干重kg ...]

# 单独运行 6-DOF 再入参考回归测试
pnpm exec vitest run --include "scripts/archive/entry-diagnostics/entryReference.test.ts"
```
