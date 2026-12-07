# 贡献指南 / Contributing Guide

感谢你关注并愿意参与本项目的建设！在提交 Issue 或 Pull Request 之前，请先阅读以下工程约定与贡献授权说明。  
Thank you for your interest in contributing! Please review the engineering guidelines and contribution licensing terms below before opening an Issue or Pull Request.

---

## 一、中文指南

### 1. 欢迎的贡献方向
- 修复物理、制导导航控制（GNC）、三维渲染或 UI 交互中的缺陷
- 改进算法精度与鲁棒性、补充蒙特卡洛与边界场景测试用例
- 新增航天器型号、着陆/回收任务剖面或三维程序化模型与视觉效果
- 完善中英文技术文档、参数溯源标注与国际化文案

### 2. 开发环境与提交前检查
- 环境要求：Node.js ≥ 20，**pnpm ≥ 10**（项目已锁定 `packageManager` 为 `pnpm`，请勿使用 `npm` 或 `yarn` 生成冲突的 lockfile）。
- 发起 Pull Request 前，请确保本地以下命令全部通过：
  ```bash
  pnpm install
  pnpm typecheck
  pnpm test
  pnpm build
  ```

### 3. 核心工程红线
1. **严格单向分层依赖**（详见 [docs/04-architecture.md](./docs/04-architecture.md)）：
   - `src/guidance/` 与 `src/control/` **不得依赖 `src/physics/`**（制导只能使用自身预报模型，禁止偷看物理真值）；
   - `src/render/` **不得依赖 `src/physics/`、`src/guidance/` 或 `src/sim/`**；
   - 状态机不得反向依赖制导层。
2. **确定性与金标准无回归**：
   - 仿真内核、物理积分与粒子/扰动逻辑**禁止使用 `Math.random()` 或依赖墙钟时间**，确保相同配置两次运行逐位一致；
   - 既有任务与金标准回归测试（尤其是 `src/sim/golden.test.ts`）必须保持 100% 通过。
3. **Node 单测友好**：
   - 新增程序化贴图与几何工具请尽量保持无 DOM 依赖（如使用 `THREE.DataTexture`），确保 `vitest` 在纯 Node 环境下可直接测试。
4. **参数可信度与第三方资产合规**：
   - 新增航天器、天体或任务参数请在文档中按 `[官方]` / `[遥测]` / `[估算]` / `[近似]` 分级标明来源；
   - 任何引入的第三方代码、字体、贴图、3D 网格或科学数据，必须确认其原始许可与本仓库兼容，并在 [NOTICE.md](./NOTICE.md) 第五节如实标注来源与协议；**带有“禁止商用（Non-Commercial）”限制的第三方数据或受版权保护的原始官方影像不得直接提交进本仓库**。

### 4. Pull Request 流程
1. Fork 本仓库并从目标主干创建清晰的语义化分支（如 `feat/xxx`、`fix/xxx`、`docs/xxx`）；
2. 保持提交聚焦、避免无关格式化改动；
3. 在 PR 描述中简要说明改动动机、涉及模块及本地 `typecheck` / `test` 验证结果。

### 5. 贡献授权说明（Contribution Licensing）
向本仓库提交 Pull Request 或其他代码/文档贡献，即表示您确认自己有权提交该内容，并同意您的贡献：
1. 依据 [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) 开源发布；
2. 同步适用 [NOTICE.md](./NOTICE.md) 第二节所述的 **GPL-3.0 第 7 条附加许可（未修改嵌入与展示例外）**；
3. 授权项目版权持有人（LanceLRQ）依据 [NOTICE.md](./NOTICE.md) 第二节所述的政策，面向**高校教学/科研团队、公益科技馆/科普展厅及正规航天研发与商业航天机构**同步签发免费的书面非 GPL 专项授权。

---

## II. English Guide

### 1. What to Contribute
- Bug fixes in 6-DOF physics, GNC algorithms, Three.js rendering, or UI interactions
- Guidance/control improvements and expanded unit or Monte Carlo test coverage
- New vehicles, landing/recovery mission profiles, or procedural 3D models and visuals
- Documentation improvements, parameter sourcing, and bilingual (ZH/EN) refinements

### 2. Environment & Pre-PR Checks
- Requirements: Node.js ≥ 20 and **pnpm ≥ 10** (`packageManager` is locked to `pnpm`; please do not commit `npm` or `yarn` lockfiles).
- Ensure all checks pass before opening a Pull Request:
  ```bash
  pnpm install
  pnpm typecheck
  pnpm test
  pnpm build
  ```

### 3. Architectural & Compliance Rules
1. **Strict Layered Dependencies** (see [docs/04-architecture.md](./docs/04-architecture.md)):
   - `src/guidance/` and `src/control/` **must not import `src/physics/`**;
   - `src/render/` **must not import `src/physics/`, `src/guidance/`, or `src/sim/`**;
   - State machines must not reverse-depend on guidance modules.
2. **Determinism & Zero Regression**:
   - No `Math.random()` or wall-clock dependencies in simulation, physics, or deterministic effects—identical inputs must remain bit-for-bit reproducible;
   - Existing mission tests and golden baselines (including `src/sim/golden.test.ts`) must pass without regression.
3. **Node Testability**:
   - Keep procedural textures and geometry builders DOM-free where possible (e.g., `THREE.DataTexture`) so `vitest` stays runnable in Node.
4. **Third-Party Assets & Data Licensing**:
   - Any third-party code, fonts, textures, 3D meshes, or scientific datasets must be license-compatible and attributed in Section 5 of [NOTICE.md](./NOTICE.md);
   - **Do not commit non-commercial (NC) datasets or proprietary third-party imagery/videos directly into this repository.**

### 4. Pull Request Workflow
1. Fork the repository and create a focused branch (e.g., `feat/xxx`, `fix/xxx`, `docs/xxx`).
2. Keep diffs surgical and avoid unrelated reformatting.
3. Summarize the motivation, scope, and local `typecheck` / `test` verification results in your PR description.

### 5. Contribution Licensing
By submitting a Pull Request or other contribution to this repository, you confirm that you have the right to submit it and agree that your contribution:
1. is licensed under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE);
2. is subject to the **GPL-3.0 Section 7 Additional Permission (Unmodified Embedding & Display Exception)** stated in Section 2 of [NOTICE.md](./NOTICE.md); and
3. may be additionally licensed by the copyright holder (`LanceLRQ`) under the free written non-GPL special-licensing policy for **universities, non-profit science museums/exhibitions, and aerospace or commercial spaceflight organizations** set out in Section 2 of [NOTICE.md](./NOTICE.md).
