# 15 · 重型猎鹰（Falcon Heavy）多助推器回收模拟方案

> 状态：**已完成**（2026-12-07 确认，分支 `feat/falcon-heavy`，覆盖 4 种任务剖面）。
>
> 已定取舍（用户确认）：
> 1. **首发构型**：经典三箭全回收——左助推器 RTLS (`LZ-1`) + 右助推器 RTLS (`LZ-2`) + 中心芯级 ASDS（远海驳船）。架构预留后续扩展构型（双侧 RTLS + 芯级弃用、三箭全海上 ASDS 等）。
> 2. **首页入口**：独立载具卡片（第 6 款火箭：重型猎鹰 / Falcon Heavy），展示台直接呈现 27 机三芯捆绑全栈（中性涂装，沿用 `docs/12` 约定，不印任何品牌 Logo / 舰名）。
> 3. **上升段物理**：完整真实 27 机捆绑动力学（独立三箱推进剂、中心芯级主动降节流、三筒并联惯量张量、BECO 气动推杆横向分离脉冲）。
> 4. **双侧着陆节奏**：通过真实物理/分离时机微差实现约 **0.8–1.2 s** 自然错峰着陆 + 双连音爆，不作假、全程 6-DOF 闭环。
> 5. **中心芯级定位**：默认标称配置三箭全部 `SUCCESS` 软着陆，同时保留中心芯级真实的高速再入（~2.8–3.0 km/s）与远海（~750–967 km）低容错挑战特性。
> 6. **镜头体系**：全面支持 `DIRECTOR`（智能导播 + 画中画 PiP）、`TWIN_PAD`（双坪地面广角）、`TRI_SPLIT`（三路分屏，含「1 主 + 2 副」与「三等宽竖栏」双子布局切换）、单屏经典机位 + 焦点切换。`TRI_SPLIT` 经性能门禁保护：仅在高画质（`high`）+ 宽屏（`>= 1024px`）开放，切换低画质或窄屏时自动回退至受支持机位。
> 7. **并行计算**：实时三箭仿真走主线程多体编排 + 相位交错调度（`tick % 20 === 0 / 7 / 14`）；离线蒙特卡洛升级为 **多 Worker 线程池并行**（加速全部 5 款单箭任务；重型猎鹰多体蒙特卡洛暂未开放，后续另立专题实现）。
>
> 本地调研资料见 `docs/references-zh/falcon-heavy-research-notes.md`（已加入 `.gitignore`，不随仓库分发）。数据可信度标记沿用 `docs/README.md`：**[官方] [遥测] [估算] [近似]**。

---

## 1. 硬约束（违反任一条均不通过验收）

1. **既有 5 款箭型逐位无回归**：`F9_RTLS`、`F9_ASDS`、`SH_CATCH`、`SHIP_CATCH`、`ZQ3_DOWNRANGE`、`ZQ3_RTLS`、`CZ10B_NET_CATCH` 的仿真与单测（尤其 `src/sim/golden.test.ts`）必须 100% 保持原样通过。
2. **依赖矩阵不动**（`docs/04 §8`）：`render/` 只依赖 `core/` 与 `types`；`guidance/` 与 `control/` 不依赖 `physics/`；状态机不反向依赖 `guidance/`。
3. **Node 单测友好**：程序化贴图仅用 `DataTexture`，伪随机统一确定性 PRNG，无 `Math.random()` 污染仿真与粒子。
4. **帧率与画质门禁**：真实 Chrome 生产构建下 `DIRECTOR`+PiP `1× ≥ 60 fps`、`4× ≥ 30 fps`；`TRI_SPLIT` 在 `high` 画质 + 宽屏下开放，切到 `balanced` 画质或窄屏自动强制回退。

---

## 2. 重型猎鹰参数表（`src/vehicle/falconHeavy.ts`）

| 参数 | 侧助推器（×2） | 中心芯级（×1） | 捆绑总成 | 标记 |
| --- | --- | --- | --- | --- |
| 箭体长度 | 42.6 m（筒体）+ 3.8 m 鼻锥 | 42.6 m（含级间段） | 全高 70.0 m / 总宽 12.2 m | [官方/估算] |
| 直径 / 中心距 | Ø 3.66 m | Ø 3.66 m | 中心距 **4.27 m**（外壁净距 0.61 m） | [官方/推算] |
| 干质量 | 25,600 kg | **27,800 kg**（强化结构） | 一级总干重 79,000 kg | [估算] |
| 主推进剂 | 411,000 kg | 411,000 kg | 一级总推进剂 1,233,000 kg | [估算] |
| 上面级 + 载荷 | — | 二级 111,500 kg + 载荷 **34,000 kg**（经典三回收，其余构型见 §8） | 起飞总质量 ~1,457,500 kg | [官方/估算] |
| 发动机 | 9 × Merlin 1D | 9 × Merlin 1D | 27 × Merlin 1D（海平面 22,815 kN） | [官方] |
| 气动 / 执行机构 | 复用 `FALCON9_SPEC` 气动表、4 钛合金栅格翼、4 着陆腿、RCS | 同左（弃芯构型移除栅格翼与着陆腿） | 捆绑参考面积 `3 × 10.52 = 31.56 m²` | [估算/近似] |
| 中心芯级降节流 | — | 默认 `coreBucketThrottle = 0.80`（弃芯构型 `0.72`） | T+25 s → T+40 s 平滑降至设定值，BECO 后拉满 100% | [遥测/近似] |
| 气动推杆分离脉冲 | 横向 `Δv = ±3.0 m/s`，外偏 `ω = ±3.5 °/s` | 反冲微动守恒 | 右侧解锁微差 `+0.25 s` 以产生自然着陆错峰 | [近似] |

### 2.1 新增站点（`src/core/constants.ts` & `src/core/sites.ts`）

- **`SITES.landingZone2`（LZ-2）**：位于 LZ-1 西北约 310 m 处，`latitude: 28.48825`, `longitude: -80.54615`, `elevation: 3`, `surfaceElevation: 0`, `legacyPredictionDatum: true`, `biome: 'coastal'`, `padShape: 'circle'`, `padHalfSize: 43`。
- **`SITES.fhDroneShipSolved`**：由 `solveDroneShipSite` 对重型猎鹰经典标称配置解算后固化的大西洋驳船坐标（预期下程 ~750–967 km），支持面板重新解算。

---

## 3. 多体仿真编排与并行计算架构

### 3.1 离线多 Worker 线程池（P0）

- 升级 `src/sim/workerClient.ts` 与 `src/sim/monteCarlo.ts`：
  - `WorkerClient` 支持针对 `runMonteCarlo` 启用 **WorkerPool**，并发数 `Math.min(samples, Math.max(2, (navigator.hardwareConcurrency || 4) - 1), 8)`。
  - `simWorker.ts` 支持 `runMonteCarloSlice`（执行给定样本切片），每完成一发立即流式上报 `MonteCarloRunResult`。
  - 主线程按原始 `index` 聚合排序，**保证与单线程版本同种子逐位一致**；取消时一次性 `terminate()` 全部 Worker；无 Worker 环境自动降级单线程。

### 3.2 实时多体编排（P1 · `src/sim/multiSimulation.ts`）

- 保留既有单箭 `createSimulation()`（`src/sim/simulation.ts`）不改主干。
- 新增 `createMultiVehicleSimulation(config)`，实现与 `Simulation` 兼容的统一运行控制接口，同时暴露多箭视图：
  - `isMultiVehicle: true`
  - `boosters: Record<BoosterId, BoosterRuntimeSnapshot>`（`BoosterId = 'core' | 'sideLeft' | 'sideRight'`）
  - `focusTarget: FocusTarget`（`'core' | 'sideLeft' | 'sideRight' | 'twin'`）
  - `coupled: boolean`（是否仍处于 27 机捆绑上升期）
  - `worldOriginSite: GeodeticSite`（LZ-1 / LZ-2 几何中点，供渲染统一坐标）
  - `multiOutcome: MultiFlightOutcome | null`（三箭全部停机后的聚合终局）
- **捆绑上升段物理（`coupled === true`）**：
  - 独立追踪 3 箱推进剂（`sideLeftProp`, `sideRightProp`, `coreProp`）与 3 组推力/节流状态（中心芯级按节流曲线降节流，双侧满推并在 Max-Q 叠加限幅）。
  - 质量特性采用三筒并联 + 平行轴定理（中心距 `d = 4.27 m`）。
  - 在线按侧助推器 RTLS 预算触发 `BECO`，4 s 后派生左/右助推器（右侧晚 `0.25 s` 或带极小分离微差以自然实现 `0.8–1.2 s` 错峰着陆）与中心芯级，进入 3 独立 6-DOF 闭环。
- **相位交错调度**：分离后 3 枚助推器的 10 Hz 制导周期分别错开在 `tick % 20 === 0`（`sideLeft`）、`7`（`core`）、`14`（`sideRight`），消除同步峰值毛刺。
- **跨分离点回退（`rewindTo`）**：每 200 ticks 记录三箭联合关键帧（含捆绑态与分离后三箭完整快照 + 遥测计数），支持跨 BECO 任意向前回退。

---

## 4. 统一世界坐标、多场站与多箭 3D 渲染（P2）

1. **坐标解耦与浮动原点**：
   - 每枚助推器内部制导仍以自身 `targetSite`（`LZ-1` / `LZ-2` / `OCISLY`）计算局部 ENU。
   - 渲染同步层统一以 `worldOriginSite`（LZ-1 与 LZ-2 几何中点）通过 `eciToEnu` 映射三箭的世界位置与姿态，并强制对 `FALCON_HEAVY` 启用 `FloatingOrigin`（per-camera 平移，消除 900 km 跨度下的 Float32 抖动）。
2. **多场站共存（`src/render/world.ts`）**：
   - 扩展 `WorldSceneryConfig` 支持 `extraTargets` / 重型猎鹰多场站模式：同场构建 `LC-39A`、`LZ-1`、`LZ-2`（共用卡角陆地补丁）及远海 `OCISLY` 驳船 + 局部 `sea-surface` 补丁，同步完善 `surfaceHeightAt(x, z)`。
3. **重型猎鹰模型与特效（`src/render/falconHeavy.ts`）**：
   - 组合 3 份猎鹰一级几何（芯级带黑色级间段 + 二级整流罩；两侧助推器换装白色气动鼻锥 + 捆绑期连接横梁，BECO 分离隐藏横梁）。
   - 3 套独立 `PlumeSystem`（27 喷口）、多发射源单池 `ParticleSystem`（容量 7000）、3 条 `TrajectoryTrail`（捆绑合 1 条，分离后分 3 条且非焦点箭降透明度）、逐视口聚焦 `ShadowRig`（高空视口关阴影）。

---

## 5. 多火箭镜头演示体系与画质门禁（P3）

### 5.1 新增机位与焦点

- `CameraMode` 新增：`'DIRECTOR' | 'TWIN_PAD' | 'TRI_SPLIT'`。
- `TriSplitLayout = 'hero-two' | 'triple-col'`：
  - `hero-two`（默认）：左 65% 主视口 + 右上/右下各 35%×50% 副视口。
  - `triple-col`：三等宽竖栏（左助推 | 中心芯级 | 右助推）。
- `FocusTarget = 'core' | 'sideLeft' | 'sideRight' | 'twin'`：`'twin'` 为双侧编队虚拟焦点（中点 + 基于间距的平滑动态距离 Group Framing）。

### 5.2 智能导播（`DIRECTOR`）切镜逻辑

1. `PRELAUNCH ~ BECO`：全屏展示 27 机起飞与上升，关闭 PiP。
2. `BECO ~ 分离后 25 s`：主画面中心芯级广角回望（看双侧向外脱离 + 芯级满推冲刺），右下角 PiP 追踪双侧返场点火。
3. `MECO ~ 侧助推器进入再入前`：主画面 `twin` 双侧编队跟随，PiP 追踪中心芯级。
4. `侧助推器再入 → 双着陆停稳 +6 s`：主画面切至 `twin CHASE` → 末段自动切 `TWIN_PAD` 双坪广角（机位在 LZ-1/LZ-2 中垂线 ~440 m 外，自适应 FOV 框住双坪与双箭齐降）；PiP 持续追踪远海芯级。
5. `双侧停稳 +6 s → 芯级终局`：主画面切至中心芯级（`CHASE` → 末段驳船 `PAD` 机位），PiP 展示已驻坪双箭或自动收起。
6. 用户点击 PiP 可一键互换主/副焦点并切入手动锁定，随时可一键恢复自动导播。

### 5.3 多视口 GPU 保护与画质门禁

- `ViewportComposer` 支持轻量化副视口配置（PiP 与 `TRI_SPLIT` 副格关 Bloom、降为 `2× MSAA`）。
- `TRI_SPLIT` 门禁：`renderQuality === 'high'` 且视口宽度 `>= 1024 px`。当画质切至 `balanced` 或窗口变窄 `< 1024 px` 时强制回退至 `DIRECTOR`（移动端窄屏 `< 768 px` 收起 PiP 回落至单屏 `CHASE`）。

---

## 6. UI、大厅、27 机仪表与空间音频（P4）

- **首页大厅**：新增独立第 6 张载具卡片（重型猎鹰 / Falcon Heavy）与 `src/assets/vehicles/falcon-heavy.svg`，展示台呈现 27 机全栈。
- **三箭状态切换条**：仅在多箭任务下显示紧凑的 3 箭胶囊（`左 · LZ-1` | `芯 · OCISLY` | `右 · LZ-2` + `双侧编队`），主仪表/遥测/抽屉始终追踪当前焦点箭；捆绑上升期引擎图切换为 27 机三芯联排视图。
- **三箭终局汇总**：三枚助推器全部停机后在终局弹窗汇总展示 3 箭独立判决与关键落点指标。
- **多箭空间音频**：主视口听者混合近场多箭推力声，每箭独立判定跨音速并触发真实的双连音爆（间隔 ~0.8–1.2 s）。

---

## 7. 实施阶段与验收清单

- **P0**：`docs/15` 落盘 + 多 Worker 线程池蒙特卡洛并行升级（单测 + 同种子逐位一致）
- **P1**：重型猎鹰物理、27 机捆绑动力学、多体编排器、芯级驳船解算与默认三箭全 `SUCCESS` 标定
- **P2**：多场站世界（LC-39A + LZ-1 + LZ-2 + OCISLY）与三芯 3D 模型/尾焰/粒子/轨迹/浮动原点
- **P3**：多火箭镜头系统（`twin`、`TWIN_PAD`、`DIRECTOR`+PiP、`TRI_SPLIT` 双布局与画质门禁回退）
- **P4**：首页卡片、3 箭切换条、27 机引擎图、终局汇总、多箭空间音频与双连音爆
- **P5**：全流程实机浏览器 QA（桌面/移动端 + 帧率压测 + 关键帧截图复核）

## 8. E4 任务构型与整备选择

下表为当前仿真标定值。再入参数依次为点火高度、目标速度和最长燃烧时间。

| 任务 | 回收场站与 3D 模型 | 标称配置 |
| --- | --- | --- |
| `FH_TRIPLE` | 双侧返回 LZ-1 / LZ-2，芯级在 OCISLY 着陆。 | 载荷 34 t，芯级节流系数 0.80。 |
| `FH_EXPENDABLE_CORE` | 双侧返回 LZ-1 / LZ-2。中心芯级移除栅格翼、翼座和着陆腿，场景中无芯级驳船。 | 载荷 46 t，芯级干质量 25.5 t，芯级节流系数 0.72，回收推进剂预留 0。 |
| `FH_TRIPLE_ASDS` | 三枚一级各自降落在独立驳船上，共用同一世界坐标系。 | 载荷 42 t，芯级节流系数 0.80。双侧每枚预留 50 t，再入参数 92 km / 400 m/s / 50 s。芯级预留 66.5 t，再入参数 114.5 km / 335 m/s / 74 s。 |
| `FH_DUAL_ASDS_EXPENDABLE` | 左侧降落 ASOG，右侧降落 JRTI。中心芯级移除栅格翼和着陆腿。 | 载荷 54 t，芯级干质量 25.5 t，节流系数 0.72，回收预留 0。双侧每枚预留 50 t，再入参数 92 km / 400 m/s / 50 s。 |

三船任务的无风预置坐标（纬度、经度）为左侧 ASOG（28.105545°, −71.798888°）、右侧 JRTI（28.186998°, −71.835037°）和芯级 OCISLY（27.925913°, −69.797351°）。整备页显示本构型的芯级坐标和预置解标记。经典构型 `FH_TRIPLE` 解算一艘芯级驳船，三船构型同时解算三艘。

双船任务的标称无风船位为 ASOG（28.243644°, −73.234642°）和 JRTI（28.313463°, −73.267599°）。整备页显示 ASOG 坐标。解算器最多进行两次零升力开环布放，再闭环测量两枚侧箭首次接触各自甲板时的偏差，返回较大值。此次标称复飞中，ASOG 和 JRTI 的偏差分别为 0.47 m 和 0.44 m，两侧均判定 `SUCCESS`。

双船剖面的侧箭可能在 40 km 再入参考面以上就减速到停止下降。此时结束再入点火，转入气动下降，保留推进剂供着陆使用。芯级在 T+176.335 s 耗尽推进剂，分离后被动滑行。JRTI 和 ASOG 分别在 T+655.07 s 和 T+656.34 s 触地。两侧停稳后芯级记为 `EXPENDED`，任务结束。导演主屏留在 ASOG，画中画留在 JRTI，均使用各船的甲板机位。

大厅卡片显示「多任务剖面」。整备页的 Option B 选择器支持下表全部组合，每次选择只改变一组。

| 双侧回收方式 | 芯级海上 ASDS | 芯级一次性弃用 |
| --- | --- | --- |
| 陆地 RTLS | `FH_TRIPLE` | `FH_EXPENDABLE_CORE` |
| 海上 ASDS | `FH_TRIPLE_ASDS` | `FH_DUAL_ASDS_EXPENDABLE` |
