# UI 清晰度与易用性审查、3D 渲染/仿真性能诊断与前端蒙特卡洛/遥测规划

> **审查日期**：2026-12-02  
> **参考方法论**：
> - `/router` 游戏开发技能路由：检测引擎为 **Three.js `^0.185.1`**（自定义 6-DOF 仿真 + Three.js 渲染架构；本地未安装独立 `threejs-*` / `game-ui-ux` 技能包，按路由 §7 结合项目源码与实机测量落地）。
> - `/design-taste-frontend` 应用界面规范（`references/app-screens.md`）+ 自动化审查工具 `lint.mjs --app` 与 `inspect.mjs --app`（实机 Chrome 1440px / 768px / 390px 截图与 DOM 测量）。

---

## 一、现状实测基线（Before）

### 1.1 自动化审查基线（`http://localhost:4173/` 生产构建）

| 检查工具 | 结果 | 关键失败项 / 告警项 |
| --- | --- | --- |
| `lint.mjs --app src/ui/` | **1 FAIL, 25 WARN** | `FAIL [gradient]`：`src/ui/readouts.css:209`（`repeating-linear-gradient` 节流限值带）；`WARN [mono]` 24 处（航天数字遥测可保留等宽数字，非代码标签收敛到 Barlow Semi Condensed） |
| `inspect.mjs --app` (1440 / 768 / 390) | **5 FAIL, 1 WARN** | 1. `[no-title]`：整页无 `<h1>` 标题<br>2. `[tiny-text]`：144 处文本字号 `< 11px`（9px/10px 密集出现）<br>3. `[micro-label]`：26 处超小全大写宽字距标签<br>4. `[covered-text]` @768px/390px：右侧胶囊读数被抽屉 100% 遮挡<br>5. `[edge-text]` @390px：`ALTITUDE`、`0.0`、`T+00:00:00` 贴边溢出（0px）<br>6. `WARN [heavy-borders]`：局部激活边框对比度过强 |

### 1.2 实机截图视觉与易用性问题清单

#### P0 — 严重影响可读性与基本操作

1. **底部弧形事件轴缺少半透明遮罩（`.ui-arcbar` / `src/ui/eventArc.css`）**
   - **现象**：弧线、阶段节点（`LIFTOFF` / `MECO` 等 10px 灰字）与 `T+00:00:00` 时钟直接叠在白天亮灰色混凝土发射台上，肉眼几乎不可辨认。
   - **方案**：为 `.ui-arcbar` 增加深灰半透明平底遮罩（如 `rgba(8, 10, 14, 0.72)`）+ 顶部 `1px` 细分割线，提高未到达/已到达标签与弧线对比度，字号提升至 `>= 11px`。

2. **顶栏、左浮层、底部胶囊读数均无背板遮罩（`src/ui/ui.css`, `src/ui/readouts.css`）**
   - **现象**：
     - 顶栏 `.ui-top` 的任务名与 `PHASE 1/19` / `阶段：待发射` 直接压在亮蓝天空和白色塔架桁架上，次级文字 `--ink-3 (#6e7a88)` 彻底融进背景；
     - 左浮层 `.ui-overlay-left`（`T_GO / ZEM / ZEV / 减速余量` 与 `高度 / 速度 / 推进剂` sparkline）透明飘在草地/天空上，难以辨认；
     - 底部四个胶囊 `.ui-capsule`（`SPEED / ALTITUDE / DESCENT / DOWNRANGE`）`background: transparent`，白字与灰字压在混凝土和阴影交界处对比度崩坏。
   - **方案**：
     - 顶栏统一为 `rgba(8, 10, 14, 0.78)` 半透明深色平底栏，任务名改为语义化 `<h1>`（`>= 15px`），次级文字提亮（`--ink-3` 从 `#6e7a88` 提升至 `#9aa6b5`）；
     - 左浮层与底部胶囊均补上深灰半透明平底遮罩（`rgba(8, 10, 14, 0.74)` + `1px` 细边），无发光无渐变无卡片阴影，符合平底终端风格。

3. **右侧工程抽屉底衬偏透且文字对比度不足（`src/ui/ui.css`, `src/ui/drawer.css`）**
   - **现象**：`--scrim: rgba(0, 0, 0, 0.62)` 叠加白天亮色球罐与塔架时，抽屉内图表标题、发动机状态文字与 RCS 读数明显发灰发糊。
   - **方案**：将 `--scrim` 提升至 `rgba(8, 10, 14, 0.86)`，并将抽屉内最小字号提高到 `11px`（消除全站 `< 11px` 的 9px/10px 微字）。

4. **缺少可见的抽屉 / 事件轴折叠按钮、快捷任务切换与导出入口（`src/ui/index.ts`, `src/ui/drawer.ts`）**
   - **现象**：
     - 抽屉（`E`）和底部事件轴（`S`）只能通过未标明的键盘快捷键折叠，用户无点击入口；
     - 切换任务（RTLS / ASDS / Starship / Super Heavy）藏在 `03 设置` Tab 中；
     - 遥测导出（JSON / Samples CSV / Decisions CSV）深埋在 `01 图表` 最底部的「算法决策日志 → 展开」弹层内。
   - **方案**：
     - 在顶栏右侧增加清晰的一级操作区：任务快捷切换器、抽屉收起/展开按钮（标注 `E`）、事件轴收起/展开按钮（标注 `S`）、快捷导出菜单/按钮、以及蒙特卡洛打靶入口（或在抽屉新增 `04 打靶` Tab + 顶栏一键跳转）。

5. **平板（768px）与窄屏/移动端（390px）布局重叠崩坏（`src/ui/ui.css`）**
   - **现象**：
     - 抽屉默认展开且在 `<= 1024px` 下未自动收起/改为覆盖层，导致 768px 下右侧胶囊读数钻到抽屉下方（`covered-text`），390px 下抽屉占 77% 屏幕宽度，左浮层、控制栏、时钟严重重叠与裁切（`edge-text`）。
   - **方案**：
     - 新增清晰响应式断点：`<= 1180px` 底部控制栏与胶囊读数自动上下堆叠或紧凑排列，避免横向碰撞；
     - `<= 900px` 默认将抽屉设为 `closed`（并可通过顶栏按钮呼出为覆盖层，不再挤压主视口），隐藏/折叠左浮层 sparkline 并收紧边距，确保 `390px` 和 `768px` 下零重叠、零溢出。

---

## 二、3D 渲染与仿真主循环性能诊断

### 2.1 当前热点分析

| 位置 | 问题现象与根因 | 影响 |
| --- | --- | --- |
| `src/main.ts:146` + `src/sim/simulation.ts:663-680` | **每帧无条件重算弹道预测路径**：`requestAnimationFrame` 每帧（60 Hz）调用 `simulation.predictedPathEnu()`，每次执行 100 步 `rk2BallisticStep` + 101 次 `V.clone`，随后 `toThreePoints` 重新分配 `THREE.Vector3[]` 并更新 `Line2` GPU 缓冲；即使在暂停态或两帧间仿真仅推进 1 步也全量重算。 | 高倍速（4×）与静止暂停态均白白消耗 CPU 与 GPU 缓冲上传，触发频繁 GC。 |
| `src/ui/drawer.ts:136-151` | **隐藏 Tab 每帧全量更新**：`drawerPanel.update(snapshot)` 每帧同时更新 `01 图表`（4 个 Canvas + 发动机图 + 决策日志）和 `02 参数`（遥测 + 姿态 + 执行机构），即使抽屉已收起或当前不在该 Tab！ | 抽屉关闭或切换 Tab 时仍维持大量 DOM 写入与 Canvas 重绘开销。 |
| `src/main.ts:135-154` | **仿真与渲染耦合在同一主线程 + 同步阻塞解算**：`simulation.advance(wallDt)` 与 Three.js 渲染共享主线程；`onSolveDroneShipPlacement()` 同步跑多轮全流程仿真阻塞主线程 1.5–4.5 s 导致页面假死；后续蒙特卡洛批量打靶（20–100 次全流程）若在主线程跑更是完全不可用。 | 4× 倍速或复杂制导周期掉帧；驳船解算/蒙特卡洛期间页面无响应。 |
| `src/render/index.ts:223-244` & `src/render/postprocessing.ts` | **渲染管线缺少画质/性能档位与暂停/高空按需优化**：高 DPI 屏（`dpr = 2`）下固定 `4× MSAA + HalfFloat + 5-mip UnrealBloomPass + 2048² PCF ShadowMap`；高空（> 2 km）阴影窗口内无地面接收物但仍每帧重画 2048² 阴影贴图；单帧缺少实测 FPS / 仿真耗时观测指标。 | 集成显卡 / 4K Retina / 分屏（双 composer）下 GPU 填充率压力大。 |

### 2.2 性能优化方案（阶段 2）

1. **零侵入热路径减负**：
   - `predictedPathEnu()` 按仿真时间节流（例如每 0.2 s 仿真时间或阶段切换/重置时重算，暂停时复用缓存），并避免无变化时重复上传 `Line2` 几何体。
   - `drawerPanel.update()` 按可见性短路：抽屉 `closed` 时跳过所有内部更新；展开时仅更新当前激活 Tab，切 Tab 或展开时补刷一次最新快照。
   - `render/index.ts` 高空阴影自动关闭（当高度 > 600 m 且非发射台/着陆区近景时暂停 `shadowMap` 更新），并在设置中提供轻量画质档位（标准 / 高画质，控制 DPR 上限与 Bloom/MSAA 采样），同时支持在状态栏或设置中查看实时 FPS 与帧耗时。
2. **专用 Web Worker 离线仿真引擎（`src/sim/simWorker.ts` + `src/sim/workerClient.ts`）**：
   - 将 **ASDS 驳船布放解算（`solveDroneShipSite`）**、**星舰 EI 解算（`solveEntryInterface`）** 以及 **蒙特卡洛批量打靶（`runMonteCarloBatch`）** 全部下沉至 Vite 原生 Module Web Worker，支持流式进度回报与随时取消（`Abort`），彻底消除主线程卡顿。
   - 同时封装可选的 Worker/主线程双模降级（在 jsdom/Node 单测或不支持 Worker 环境下自动回退同步/异步分片执行，不破坏现有 1,100+ 单元测试）。

---

## 三、前端蒙特卡洛打靶与遥测增强方案（阶段 3）

### 3.1 蒙特卡洛打靶模块（`src/sim/monteCarlo.ts` + Worker + UI 面板）

1. **纯仿真层确定性采样与执行器（`src/sim/monteCarlo.ts`）**：
   - 支持当前所有任务（`F9_RTLS`、`F9_ASDS`、`SH_CATCH`、`SHIP_CATCH`）。
   - 使用确定性 PRNG（如 Mulberry32 + Box-Muller 高斯采样），可配置 `seed`（保证同种子完全可复现）。
   - 支持可配偏差项（3σ 或均匀/正态标准差）：
     - 侧风风速 σ（m/s）与风向随机（0–360°）或固定风向；
     - 干重偏差 σ（%）；
     - 推力/比冲偏差 σ（%）；
     - 大气密度偏差 σ（%）；
     - 样本数 `N`（默认 20，可选 10 / 20 / 50 / 100）。
   - 输出每发结果（`index`, `seed`, `verdict`, `eastErrorM`, `northErrorM`, `radialErrorM`, `verticalSpeed`, `horizontalSpeed`, `tiltDeg`, `propellantRemainingKg`, `flightTimeS`）与聚合统计：
     - 成功率（`SUCCESS` / `CAUGHT` 占比）、各终局计数（`SUCCESS / HARD_LANDING / TIPPED_OVER / CRASH / MISSED_TARGET / CAUGHT`）；
     - **CEP50 / CEP90 / CEP95**（圆概率误差半径）；
     - **2D 协方差 1σ / 2σ / 3σ 误差椭圆**（均值中心 `μ_E, μ_N`、主轴长 `a, b`、主轴倾角 `θ`）；
     - 触地垂速/水平速/倾角 P50 & P95、剩余推进剂均值。
2. **前端可视化与交互（抽屉新增 `04 打靶` Tab，且支持顶栏一键打开）**：
   - 参数区：样本数、随机种子、风速 σ、干重 σ、大气密度 σ、「开始打靶 / 取消」按钮 + 实时进度条（`已完成 k / N`，基于 Web Worker 非阻塞执行）。
   - **Canvas 2D 落点散点图 + 误差椭圆**：
     - 以目标着陆点/捕获塔为原点画同心距离环（如 5 m / 10 m / 25 m / 50 m 或自适应尺度）+ 着陆坪/驳船轮廓；
     - 按终局状态着色绘制每发落点（`SUCCESS/CAUGHT` 亮白/青绿、`HARD_LANDING` 琥珀橙、失败红色叉号），叠加 **CEP50** 与 **95% 置信椭圆**；
     - 鼠标悬停落点显示该发详细指标，点击可直接将该发扰动参数加载回主仿真复现！
   - **统计摘要 + 导出**：一键导出蒙特卡洛汇总 **CSV** 与 **JSON**（含全部单发参数与统计指标）。

### 3.2 遥测导出与可视化易用性增强

- 将原本藏在决策日志弹层里的 **单次飞行导出（JSON / 采样 CSV / 决策 CSV）** 提升为顶栏/抽屉 `01 图表` 的显性快捷入口，实时显示已记录采样点数与决策条数，方便一键导出。

---

## 四、分阶段实施与验收计划

| 阶段 | 目标与范围 | 验收标准 | 提交策略 |
| --- | --- | --- | --- |
| **文档阶段** | 产出本审查与实施文档 `docs/14-ui-perf-montecarlo-audit.md` | 文档清晰覆盖 UI/性能/蒙特卡洛问题与方案 | 立即提交 |
| **阶段 1** | **UI 清晰度、布局与交互易用性优化**：暗色半透明遮罩、字号与对比度提升、`<h1>` 标题、可见折叠/任务/导出控件、768/390 响应式修复 | `pnpm typecheck`、`pnpm test`、`pnpm build` 全通过；`inspect.mjs --app` 0 FAIL（1440/768/390）；实拍截图人工复核清晰无遮挡 | 验收通过后自动提交 |
| **阶段 2** | **3D 渲染与仿真性能解耦**：预测轨迹缓存节流、抽屉隐藏 Tab 短路、高空阴影按需关闭、画质切换、Web Worker 离线解算（驳船/EI） | `pnpm typecheck`、`pnpm test`、`pnpm build` 全通过；单测验证 Worker 封装与节流缓存；实机 1×/4× 帧率与主线程阻塞显著改善 | 验收通过后自动提交 |
| **阶段 3** | **前端蒙特卡洛打靶与遥测导出增强**：`src/sim/monteCarlo.ts` + Worker 批跑 + Canvas 2D 散点图/CEP/误差椭圆 + 抽屉打靶 Tab + 单发复现 + CSV/JSON 导出 | 新增单测覆盖 PRNG/统计/椭圆/CSV 导出；`pnpm typecheck`、`pnpm test`、`pnpm build` 全通过；实机浏览器验证完整打靶流程与截图 | 验收通过后自动提交 |
