# 16 · 新格伦（New Glenn 7×2）海上回收模拟方案

> 状态：**已完成**（2026-12-08 确认，分支 `feat/new-glenn`，覆盖 `NG_ASDS` 海上回收剖面）。
>
> 已定取舍（用户确认）：
> 1. **首发剖面**：仅做忠于 NG-2（2025-11-13）/ NG-3（2026-04-19）实战的海上回收任务 **`NG_ASDS`**（卡纳维拉尔角 **LC-36** 发射 → 大西洋专用无人回收船 **LPV1 *Jacklyn*** 垂直着陆）。暂不做假设性的陆地返场（RTLS）。
> 2. **核心制导卖点**：完整还原新格伦官方终端回收特征——单台 BE-4 深度节流后 **`minLandingTWR < 1.0`**，物理上具备**真悬停**能力。制导在高速 3 机减速段故意瞄准 *Jacklyn* 船旁安全偏移点（off-barge aimpoint，避免复燃异常砸船），切单台中心机后在低空近悬停并**平滑横向平移进入甲板靶心**，最后展开 6 条液压着陆腿柔和触地。这与猎鹰 9 号 / 朱雀三号无法悬停的 Hoverslam 形成鲜明算法对照。
> 3. **参数核验来源**：综合 Blue Origin 官方公开资料、NG-2 发射直播/时间线公开报道、Wikipedia 以及 **灰机卫星百科（sat.huijiwiki.com）** 词条（《新格伦运载火箭》《BE-4》《杰奎琳》）交叉核实；未公开的干重、气动表与执行机构动态参数按工程自洽原则标定，并按 `docs/README.md` 标注可信度：**[官方] [遥测] [估算] [近似]**。
> 4. **分工策略**：
>    - **阶段 1（程序逻辑 · `gpt-6.2-sol` / `max`）**：载具参数与 6 腿正六边形倾覆几何、气动表、官方“船旁偏移 → 3→1 悬停平移”制导律（`src/guidance/hoverLanding.ts`）、在线船位解算、仿真/蒙特卡洛测试、声学与 UI/大厅接入。
>    - **阶段 2（三维建模与资产 · `gpt-6.2-astra` / `xhigh`）**：新格伦箭体程序化建模与洁净/熏黑涂装（2 边条翼 + 4 常驻实心可动前舵 + 6 内置展开液压着陆腿 + 1+6 BE-4 喷管）、LPV1 *Jacklyn* 巨型回收船（115.9 m × 45.72 m）、卡角 LC-36 发射台布景与剪影 SVG。

---

## 1. 硬约束（违反任一条均不通过验收）

1. **既有 6 款地球火箭 + 天问二号零回归**：`F9_RTLS`、`F9_ASDS`、`FH_*`、`SH_CATCH`、`SHIP_CATCH`、`ZQ3_*`、`CZ10B_NET_CATCH`、`TW2_*` 的仿真与全部测试（尤其 `src/sim/golden.test.ts`）必须 100% 通过且猎鹰 9 号金标准逐位一致。
   - **特别注意**：扩展 `src/vehicle/spec.ts::tipOverHalfWidth` 支持 6 腿正六边形时，**`count === 4` 分支必须逐字保留 `spec.landingLegs.span / 2 / Math.SQRT2`**，不得改动四腿路径的任何浮点运算顺序。
2. **依赖矩阵不动**（`docs/04 §8`）：
   - `src/guidance/` 与 `src/control/` **不得导入 `src/physics/`**；
   - `src/render/` **不得导入 `src/physics/`、`src/guidance/` 或 `src/sim/`**；
   - `src/vehicle/stateMachine.ts` 不反向依赖 `src/guidance/`。
3. **确定性与 Node 单测友好**：
   - 仿真与渲染程序化纹理/粒子严禁使用 `Math.random()` 或墙钟时间；
   - 程序化贴图优先保持纯 `DataTexture` / 无 DOM 依赖回退，确保 `vitest` 在纯 Node 环境下直接运行通过。
4. **全链路闭环实测达标**：
   - `NG_ASDS` 标称无风全流程必须完整经历 `LIFTOFF → GRAVITY_TURN → MECO → SEPARATION → FLIP → COAST → ENTRY_BURN → AERO_DESCENT → LANDING_BURN（3机船旁偏移 → 1机悬停横移进船） → LEG_DEPLOY → TOUCHDOWN`，最终判定 `SUCCESS`；
   - 标称触地水平误差 `< 3.0 m`（目标 `< 1.5 m`）、垂速 `< 2.0 m/s`、横速 `< 0.5 m/s`、倾角 `< 2.0°`、不倾覆、推进剂有合理余量；
   - 真实 *Jacklyn* 在线解算船位应落在下程约 **500–750 km**（贴近 NG-2 实测 600–640 km）。

---

## 2. 新格伦 7×2 参数表（`src/vehicle/newGlenn.ts`）

### 2.1 总体尺度与质量预算

| 参数 | 建模取值 | 来源 / 核验 | 标记 |
|---|---|---|---|
| `id` / `MissionId` | `'NEW_GLENN'` / `'NG_ASDS'` | 本方案契约 | — |
| 推进剂类型 | `'METHANE'`（LOX / LNG） | Blue Origin / 灰机百科 | `[官方]` |
| 全箭总长 `totalLength` | **98.0 m** | Blue Origin / 灰机百科 | `[官方]` |
| 一级（GS1）长度 `length` | **57.5 m**（含级间段） | Blue Origin / 灰机百科 | `[官方]` |
| 芯级直径 `diameter` | **7.0 m**（尾裙局部略外扩至 ~7.5 m 视觉建模） | Blue Origin / 灰机百科 | `[官方]` |
| 整流罩直径 `fairingDiameter` | **7.0 m**（长约 22.0 m，含包覆重叠区） | Blue Origin / 估算 | `[官方/估算]` |
| 气动参考面积 `refArea` | `π × 3.5² = 38.4845 m²` | 由 Ø 7.0 m 导出 | `[官方]` |
| 一级推进剂 `propellantMass` | **1,060,000 kg** | 结合灰机 ~1,500 t 起飞量与 T+185 s MECO 反推 | `[估算]` |
| 一级干重 `dryMass` | **118,000 kg** | 7 m 可复用结构 + 边条翼 + 4 巨型前舵 + 6 液压腿 | `[估算]` |
| 贮箱布局 `tank` | `{ bottomOffset: 5.5, lengthRatio: 0.78 }` | 底部为加高尾裙与 7 机推力结构，顶部为级间段与前舵舱 | `[近似]` |
| 二级（GS2）`upperStage` | `thrustVacuum: 1_530_000 N`（2×BE-3U 基线），`ispVacuum: 445 s`，`propellantMass: 205_000 kg`，`dryMass: 25_000 kg` | 灰机百科 / 公开推算（注：升级版 2×BE-3U 为 1,779 kN） | `[官方/估算]` |
| 载荷 + 整流罩 `payloadMass` | **22,000 kg**（标称起飞总重 **1,430,000 kg**） | 起飞推重比 `17,125 / (1,430 × 9.80665) = 1.221`，与重型运载火箭一致 | `[估算]` |

> 物理自洽复核：7 台 BE-4 基线推力 17,126 kN（平均约 18,000 kN，比冲 310–340 s），平均流率 ~5,650 kg/s；在 Max-Q 节流桶与末段过载限幅下，约 **180–190 s** 消耗 ~960 t 推进剂进入 MECO，剩余 **~95–105 t** 用于 3 机再入点火 + 3→1 机着陆与低空悬停平移，与灰机百科“一级燃烧时间约 190 s”及 NG-2 实测 `T+03:05`（185 s）高度吻合。

### 2.2 推进系统（7 × BE-4）

| 参数 | 建模取值 | 来源 / 核验 | 标记 |
|---|---|---|---|
| 发动机总数 / 排布 | **7 台**，`[{ radius: 0, count: 1 }, { radius: 1, count: 6 }]`（1 中心 + 6 外圈） | Blue Origin / 灰机百科 | `[官方]` |
| 可摆动且复燃喷口 | **3 台**：索引 `[0, 1, 4]`（中心 0 + 对称外圈 1、4，成一线三机），其余 4 台 `[2, 3, 5, 6]` 固定单次 | 公开技术解析 | `[官方/解析]` |
| 单台海平面推力 `thrustSeaLevel` | **2,446,500 N**（550,000 lbf，7 机共 17,125.5 kN） | Blue Origin / 灰机百科（NG-2/NG-3 基线） | `[官方]` |
| 单台真空推力 `thrustVacuum` | **2,683,300 N**（按 `2446.5 × 340 / 310` 推算） | 由海平面推力与比冲比导出 | `[估算]` |
| 比冲 `ispSeaLevel` / `ispVacuum` | **310 s / 340 s** | 灰机百科《BE-4》词条 | `[估算]` |
| 节流下限 `throttleMin` | **0.40**（单机最低 **978.6 kN** ≈ 220,000 lbf） | Blue Origin 公开最低推力（灰机标称 45% 亦满足 TWR < 1） | `[官方/估算]` |
| `engineCounts` / `engineUsage` | `[7, 3, 1]`；`{ ascent: 7, flip: 1, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 }` | NG-2 实测：7 起飞 → 3 再入 → 3 着陆 → 1 悬停触地 | `[官方/遥测]` |
| TVC 摆角 / 速率 / 滞后 | `gimbalMax: 5°`, `gimbalRate: 10°/s`, `gimbalTau: 0.06 s` | 公开范围与工程近似 | `[估算/近似]` |
| 节流滞后 / 速率 / 启停延迟 | `throttleTau: 0.16 s`, `throttleRate: 1.0 /s`, `ignitionDelay: 0.6 s`, `shutdownDelay: 0.3 s` | 大推力富氧分级燃烧机近似 | `[近似]` |

- **单机着陆最小推重比验证（核心卖点）**：
  - 干重 `118,000 kg` + 着陆余料 `5,000 kg` = `123,000 kg`（重力 `1,206.2 kN`）；
  - 单台 BE-4 最低推力 `2,446.5 × 0.40 = 978.6 kN` → **`minLandingTWR ≈ 0.811 < 1.0`**；
  - 单台 BE-4 满推力 `2,446.5 kN` → 最大推重比 **`2.03`**；
  - 悬停平衡油门约 **`49.3%`**，在 `[40%, 100%]` 区间内上下调节裕度充沛。

### 2.3 气动控制面、着陆腿与 RCS

| 部件 | 建模取值 | 物理与渲染说明 | 标记 |
|---|---|---|---|
| 4 片前部气动舵（映射至 `gridFin`） | `count: 4`, `area: 7.5 m²`（汽车尺度）, `maxDeflect: 24°`, `rate: 30°/s`, `armFromCoM: 25.5 m`, `deployDuration: 0.1 s`（常驻外露，不折叠展开）, `liftSlope: 3.1`, `dragCoefficient: 0.22` | 实心流线型舵面而非栅格舵；3D 模型始终外露，上升段归零、再入/下降段按控制偏角转动 | `[估算/近似]` |
| 2 片尾部边条翼（Strakes） | 折入 `aero.cnScale`（1.35–1.55 高升力增益）与 `aero.xcpRatio`（保持尾朝前静稳定与较高升阻比） | 提供显著跨声速/超声速横程修正与升力滑翔能力 | `[估算/近似]` |
| 6 条液压着陆腿 `landingLegs` | `count: 6`, `span: 19.5 m`（对角尖到尖）, `deployDuration: 5.5 s`, `extraDragCoefficient: 0.14` | 内置收纳于加宽尾裙，展开后呈**正六边形**支撑；倾覆半宽 `b = (span / 2) × cos(30°) ≈ 8.44 m` | `[官方/近似]` |
| RCS 姿控 `rcs` | `thrustPerCluster: 4500 N`, `propellantMass: 1200 kg`, `isp: 75 s`, `deadband: 0.5°`, `armFromCoM: 24.5 m` | 7 m 大惯量箭体真空翻转与定姿需较强 RCS 力矩 | `[近似]` |

### 2.4 气动系数表（`aero`，工程近似）

```ts
aero: {
  cdMach:  [0,    0.6,  0.8,  1.0,  1.5,  2.0,  4.0,  6.0],
  cdValue: [0.82, 0.84, 1.06, 1.38, 1.22, 1.02, 0.82, 0.74],
  // 尾部双边条翼 + 四片大型实心前舵带来显著高于常规光杆箭的法向升力增益
  cnScale: [1.38, 1.42, 1.48, 1.45, 1.50, 1.52, 1.44, 1.38],
  xcpMach:  [0,    0.8,  1.0,  1.2,  2.0,  6.0],
  xcpRatio: [0.56, 0.56, 0.61, 0.60, 0.58, 0.55],
}
```

### 2.5 新增地理站点（`src/core/sites.ts`）

- **`CAPE_LC36`（LC-36 发射工位）**：
  - `name: 'LC-36'`，`latitude: 28.47056`，`longitude: -80.54000`，`elevation: 5`，`surfaceElevation: 5`，`biome: 'coastal'` `[官方]`。
- **`JACKLYN_SEED` / `JACKLYN_SOLVED`（LPV1 *Jacklyn* 回收船）**：
  - 船体尺度：`115.9 m × 45.72 m`（长 × 宽），`padShape: 'ship'`，`padHalfSize: 22.86`（短边半宽用于触地甲板判定参考，实际甲板包络更长）。
  - 种子坐标取 LC-36 东偏东南约 620 km 大西洋海面（如 `latitude: 27.95, longitude: -74.25, elevation: 0, surfaceElevation: 0`），并在阶段 1 用 `solveDroneShipSite` 跑闭环不动点迭代后，将精确标定坐标固化为 `JACKLYN_SOLVED`。

---

## 3. 核心算法设计：官方“船旁偏移 → 3→1 悬停平移”制导（`src/guidance/hoverLanding.ts`）

> 这是新格伦在 TouchdownLab 中最具特色的闭环算法卖点。与 `catchLanding.ts` 一样独立成模块，挂载进 `src/guidance/landing.ts`，**零侵入猎鹰 9 号 / 重型猎鹰 / 超重 / 星舰 / 朱雀三号 / 长征十号乙的既有制导链路**。

### 3.1 6 腿正六边形倾覆判据（`src/vehicle/spec.ts`）

```ts
function tipOverHalfWidth(spec: VehicleSpec): number {
  const { count, span } = spec.landingLegs
  if (count === 4) return span / 2 / Math.SQRT2
  if (count >= 3) return (span / 2) * Math.cos(Math.PI / count)
  return span / 2 / Math.SQRT2
}
```
- `count === 4` 保持原表达式逐位不变；
- `count === 6` 时为 `(span / 2) * cos(π/6) ≈ 0.8660 × R`，真实体现 6 腿支撑面比 4 腿（`0.7071 × R`）宽出 22.5% 的物理优势。

### 3.2 三段式官方终端制导状态机（`hoverLanding.ts` 内部子模式）

当 `spec.id === 'NEW_GLENN'` 且进入 `LANDING_BURN` / `LEG_DEPLOY` 时，由 `createHoverLandingGuidance(ctx)` 接管：

1. **子阶段 A · `APPROACH_3ENG`（3 机高速减速，瞄准船旁安全偏移点）**
   - **安全偏置瞄准点（Off-Barge Aimpoint）**：设为相对 *Jacklyn* 船心横向偏置 `OFFSET_ENU = { x: -65, y: 0, z: 0 }`（上程/船舷侧 65 m 水面上空，确保在 3 机复燃建压确认前弹道不指向船体；也可按来袭方位动态取安全侧）。
   - **点火判据**：采用与两档着陆一致的 3→1 反向垂直积分（3 机满推减速至切换速度 `switchSpeed ≈ 55 m/s`，随后 1 机以参考减速度进入悬停高度 `H_HOVER ≈ 34 m`），留出充足悬停与平移高度裕度。
   - **控制律**：3 台中心线 BE-4（`[0, 1, 4]`）执行高减速度刹车，同时消减相对 `OFFSET_ENU` 的水平偏差（推力倾角上限 `18°`），竖直减速优先。
   - **切换条件**：当下降速度 `v_down ≤ switchSpeed`（如 `55 m/s`）或高度降至低空接管窗且单机满推减速足以在 `H_HOVER` 上方刹住时，切换至单台中心机（`[0]`）并进入 `HOVER_TRANSLATE`。

2. **子阶段 B · `HOVER_TRANSLATE`（1 台中心机低空悬停 + 横向平移对准甲板）**
   - **核心物理前提**：单台 BE-4 最低节流 TWR ≈ `0.81 < 1.0`，可直接实现零垂速悬停与精确高度保持！
   - **竖直通道（高度-垂速级联控制）**：
     - 悬停目标高度 `h_target` 维持在 **`H_HOVER`（约 30–35 m）**（或随水平误差缩小从 `35 m` 缓降至 `22 m`）；
     - 期望垂速 `v_z_cmd = clamp(K_h * (h_target - h), -12, +3)`，竖直加速度指令 `a_z = g + K_vz * (v_z_cmd - v_z)`，直接映射为单机油门（悬停时自然收敛至 ~49%–50%）。
   - **水平通道（船旁 → 船心平滑平移）**：
     - 将水平目标从 `OFFSET_ENU` 平滑切向 `(0, 0)`（船心靶心）；
     - 水平速度剖面律：`v_xy_cmd = clamp_mag(-K_p * r_xy, V_TRANS_MAX)`（如最大横移速度 `10–12 m/s`，随距船心缩小平滑刹车），横向加速度 `a_xy = K_v * (v_xy_cmd - v_xy)`，推力倾角限幅 `10°`（保证箭体姿态稳健优雅、不大幅摇摆）。
   - **退出条件**：进入 *Jacklyn* 甲板中心对齐窗（水平误差 `< 2.5 m` 且水平速度 `< 0.8 m/s` 且高度进入 `≤ 38 m`、垂速 `|v_z| < 3.0 m/s`），或推进剂降至安全下限兜底，立即转入 `FINAL_DESCENT`。

3. **子阶段 C · `FINAL_DESCENT`（对中缓降 + 6 腿展开 + 柔和触地）**
   - 高度触发 `LEG_DEPLOY`（例如低于 `32 m` 或进入 `FINAL_DESCENT` 即展开 6 条液压着陆腿，耗时 5.5 s，确保触地前完全锁定）。
   - 期望下沉速度从 `~4.5 m/s` 随高度平滑收至触地目标 **`1.2 m/s`**（贴近地面最后 `3 m` 严格收紧倾角至 `≤ 2°` 扶正箭体）。
   - 触地后立即锁存关机，输出 `TOUCHDOWN` + `SUCCESS`。

4. **制导遥测与决策日志可视化**
   - 在 `GuidanceDebug` / 决策日志中清晰记录子模式转换与关键推理信息：
     - `Off-barge aimpoint (-65 m)`（3 机安全偏移减速）
     - `3→1 Engine downshift → HOVER_TRANSLATE`（切单机、开始低空悬停平移进船）
     - `Deck aligned → FINAL_DESCENT`（对准甲板靶心、垂直缓降触地）

### 3.3 控制层与状态机适配
- `src/vehicle/stateMachine.ts`：
  - `NEW_GLENN` 在 `ENTRY_BURN → AERO_DESCENT` 保持常驻前舵可用（`deployDuration` 极短或升空即展开状态不干扰上升段控制），`LANDING_BURN → LEG_DEPLOY` 需匹配新格伦高度/时间窗（例如在进入 `FINAL_DESCENT` 或高度 `< 35 m` 且竖速 `< 12 m/s` 时展开 6 腿，保证 5.5 s 展开动作在触地前完成）。
  - 注意：`LEG_DEPLOY` 判据要适配悬停平移高度（不能在 35 m 刚准备横向平移 65 m 时还没进船就提前锁死，或者允许在 `HOVER_TRANSLATE` 末期/高度 `< 28 m` 展开，确保触地前 100% 展开完毕）。
- `src/control/index.ts`：
  - 为 `NEW_GLENN` 单机悬停与 3 机减速段标定合适的姿态角速度限幅与增益（7 m 直径箭体转动惯量远大于猎鹰 9 号，避免大惯量姿态超调）。

---

## 4. 三维程序化建模与场站规格（阶段 2 · `gpt-6.2-astra xhigh`）

> 遵守 `docs/12` 与 `CONTRIBUTING.md`：纯 Three.js `BufferGeometry` + 程序化贴图（Node 单测友好、无外链图片、确定性 PRNG），同时保持与现有猎鹰 9 号 / 超重 / 朱雀三号 / 长征十号乙同等写实工业精度。

### 4.1 新格伦箭体模型（`src/render/newGlenn.ts` + `src/render/newGlennLivery.ts`）
- **尺寸比例严格对应 `NEW_GLENN_SPEC`**：
  - GS1 长度 `57.5 m`，直径 `7.0 m`（尾裙段下端微扩至半径 `~3.85 m` 以容纳 6 条内置腿舱与 7 台 BE-4 发动机）；
  - GS2 + 7 m 整流罩堆叠总长 `98.0 m`（分离后隐藏上面级，与 `rocket.ts` / `cz10b.ts` / `zhuque3.ts` 约定一致）。
- **辨识度最高的 4 处标志性外形**：
  1. **2 片尾部大型纵向边条翼（Strakes）**：沿一级下段左右对称延伸（高度跨度约 `y = 3.5 m ~ 21 m`，径向外伸 ~`1.4 m`，前缘大后掠切角 + 深色热防护涂层边缘）。
  2. **4 片前部大型实心可动气动舵（Forward Aero Fins）**：位于一级前段（约 `y = 48.5 m`），十字对称排布，汽车尺寸梯形翼面（翼展 ~`3.2 m`、弦长 ~`2.6 m`），**不折叠**，随 `actuator.gridfinDeflections` 绕各自径向转轴实时偏转。
  3. **6 条内置折叠液压着陆腿**：位于加宽尾裙 6 等分位（每 60° 一条），收拢时完全隐入尾裙腿舱盖板内；随 `actuator.legDeploy` 平滑向下外展并伸出液压伸缩撑杆与 6 个大型着陆脚垫，展开对角跨度精确对齐 `19.5 m`。
  4. **1+6 七台 BE-4 喷管与涂装**：
     - 1 中心 + 6 外圈再生冷却钟形喷管，配液氧甲烷蓝白高光尾焰（`propellant: 'METHANE'`）；
     - 洁净出厂涂装：白底主体 + 深海蓝/炭黑热防护下段与级间段 + 蓝白斜纹/羽翼几何识别元素（风格中性雅致，符合 `NOTICE.md` 规范）+ 熏黑彩蛋涂装（`setSootEnabled`：再入热流熏黑尾裙、边条翼前缘与箭身底部）。

### 4.2 LPV1 *Jacklyn* 巨型海上回收船（`src/render/jacklyn.ts`）
- **真实尺度**：甲板长 **115.9 m**、宽 **45.72 m**，干舷与吃水按大型海洋平台船比例构建。
- **视觉辨识点（区别于 SpaceX ASDS）**：
  - 深蓝/藏青色船壳 + 白色围舷边带；
  - 船艏高大防焰挡板与多层蓝色/白色上层建筑/设备舱（配雷达桅杆、航行灯、泛光灯）；
  - 宽阔浅灰/深灰防滑钢甲板，中央绘有醒目的深蓝/白同心着陆靶圈与导向十字/安全边界线；
  - 甲板一侧停放小型遥控回收操作器（ROV / 固定车库舱）与四角方位推进器吊舱；
  - 支持夜间模式自发光泛光灯与着陆坪警示灯（复用 `siteLighting.ts`）。

### 4.3 卡纳维拉尔角 LC-36 发射场（`src/render/lc36.ts`）
- 新增 `RenderSite = 'CAPE_LC36'`（在 `src/render/renderSetup.ts` 映射 `NEW_GLENN → { vehicle: 'NEW_GLENN', site: 'CAPE_LC36' }`），复用卡纳维拉尔角海岸地景。
- 定制 LC-36 核心地标建筑：
  - 架高混凝土发射台基座与导流槽；
  - 标志性的蓝色/浅灰**巨型水塔（Water Tower）**（声学降噪喷淋系统）；
  - 大型倾斜式**起竖强背架（Transporter-Erector / Strongback）**与固定脐带塔；
  - 四座高耸避雷塔与夜间照明灯组。

### 4.4 剪影图标（`src/assets/vehicles/new-glenn.svg`）
- 沿用 `viewBox="0 0 56 240"` 与现有 7 款 SVG 统一画风，清晰呈现 7 m 宽整流罩、白+蓝黑分段箭体、前部 4 片气动舵、下部 2 片边条翼、加宽尾裙与 7 台 BE-4 喷管。

---

## 5. UI、声学与工程接口接入清单

- **核心类型与注册**：`src/types.ts`、`src/vehicle/spec.ts`、`src/vehicle/missions.ts`、`src/core/sites.ts`、`src/core/missionMilestones.ts`、`src/app/missionModules.ts`、`src/app/paramHelp.ts`、`src/app/viewState.ts`。
- **仿真与布放**：`src/sim/droneShipPlacement.ts`（接入 `NEW_GLENN` 在线船位解算）、`src/sim/launchCountdown.ts`（`T-5.6 s` 点火建压风格）、`src/sim/simulation.ts`、`src/sim/exportRun.ts`、`src/sim/alarmClock.ts`。
- **声学配置**：`src/audio/engineProfiles.ts`（新增 `NEW_GLENN`：7 台大推力富氧分级燃烧液氧甲烷 BE-4，深沉低频与清亮高频甲烷射流并存）。
- **界面与双语**：`src/ui/homeLobby.ts`、`src/ui/vehicleSpecModal.ts`、`src/ui/engineDiagram.ts`、`src/ui/nominalTimeline.ts`、`src/ui/flightInstruments.ts`、`src/ui/panels.ts`、`src/ui/paramEditor.ts`、`src/ui/monteCarloPanel.ts`、`src/ui/docDiagrams.ts`、`src/main.ts`。
  - 大厅新增独立载具卡片：**新格伦（New Glenn 7×2）**，厂商标 `美国 · Blue Origin`，回收标签 `液氧甲烷 · 悬停海收`。
  - 蒙特卡洛面板自动开放 `NG_ASDS` 单箭并行打靶。

---

## 6. 分阶段开发与提交计划

| 阶段 | 负责模型 / 角色 | 范围 | 验收与提交 |
|---|---|---|---|
| **Stage 0** | 主进程 | `docs/16-new-glenn-recovery.md` + `docs/README.md` | 固化资料与架构契约并提交 |
| **Stage 1** | Codex `gpt-6.2-sol` (`max`) → 主进程复核 | 物理规格、6 腿倾覆、官方悬停平移制导 `hoverLanding.ts`、船位解算、仿真/蒙特卡洛、UI/声学、全链路测试（配临时最小渲染占位以保持编译通过） | `pnpm typecheck` + `pnpm test` 全绿；`NG_ASDS` 闭环悬停平移着陆 `SUCCESS`；无回归后提交 |
| **Stage 2** | Codex `gpt-6.2-astra` (`xhigh`) → 主进程复核 | `newGlenn.ts` / `newGlennLivery.ts`、`jacklyn.ts`、`lc36.ts`、`world.ts` 接入、`new-glenn.svg` 与渲染测试 | `pnpm typecheck` + `pnpm test` + `pnpm build` 全绿；模型结构与测试复核后提交 |
| **Stage 3** | 主进程 | 回填标定实测遥测至 `docs/16`、更新 `README.md` / `README.en.md` / `NOTICE.md` | 最终全量回归测试与构建验证后提交 |

---

## 7. 实测标定与验收记录（2026-12-08）

### 7.1 *Jacklyn* 船位标定与标称飞行时序

- **固化船位 `JACKLYN_SOLVED`**：`27.8000° N, 74.3972° W`，距卡纳维拉尔角 LC-36 下程 **607.72 km**（落在 NG-2 实测 600–640 km 区间内）。
- **闭环不动点迭代**：从 `JACKLYN_SEED` 首轮闭环收敛，首触点残差 **0.196 m**。
- **无风标称事件时序**：
  - `T-5.6 s`：7 × BE-4 点火建压；`T+0.0 s` 离台
  - `T+180.225 s`：MECO（主发动机关机）
  - `T+509.875 s`：3 台中心线 BE-4 着陆点火，瞄准船舷南侧开阔海面安全偏置点（`48 m`，避开船艏桥楼与船艉 ROV 舱）
  - `T+529.9 s` 附近：3→1 切换中心单机 BE-4（单机 `minLandingTWR = 0.811 < 1.0`）
  - `T+553.200 s`：在 `41.91 m` 高度短暂悬停稳住后，沿五次平滑曲线边缓降（`42 m → 18 m`）边从船舷侧横向滑入 *Jacklyn* 靶心（最大横向平移 **57.17 m**）
  - `T+558.400 s`：侧移过半且低于 `34 m` 时同步触发 `LEG_DEPLOY`（贴合 NG-2 实拍，6 条着陆腿在滑入甲板时展开并在触地前 100% 锁定）
  - `T+578.235 s`：柔和触地关机，误差 **0.196 m**、垂速 **−1.177 m/s**、横速 **0.080 m/s**、倾角 **0.48°**、余料 **4,668.9 kg**，判定 `SUCCESS`

### 7.2 标称与带风工况实测指标

| 工况 | 最大横向平移（m） | 触地水平误差（m） | 垂速（m/s） | 横速（m/s） | 倾角（°） | 剩余推进剂（kg） | 终局 |
|---|---:|---:|---:|---:|---:|---:|---|
| 标称无风 | 69.13 | 0.254 | -1.179 | 0.086 | 0.411 | 4,026.27 | `SUCCESS` |
| 固定无风船位 + `T+540 s` 5 m/s 阵风 | 68.64 | 0.456 | -1.176 | 0.108 | 0.269 | 3,935.36 | `SUCCESS` |
| 全程 5 m/s 风场（单独标定船位） | 68.54 | 0.559 | -1.173 | 0.114 | 0.133 | 3,558.45 | `SUCCESS` |

### 7.3 三维模型与全量回归验收

- **新格伦箭体**：BE-4 喷口底缘至分离环 `57.5 m`、至整流罩顶 `98.0 m`；双边条翼、四片常驻可动前气动舵、7 台 BE-4（3 机摆动）、6 条内置展开液压腿（展开脚垫外缘对角跨度 `19.5 m`，六脚平贴甲板）、洁净涂装与动态再入熏黑全部通过自动化测试。
- **LPV1 *Jacklyn* 与 LC-36**：`115.9 m × 45.72 m` 船体轮廓、倾斜防焰墙、多层桥楼、ROV 车库与夜航灯，以及 LC-36 双导流槽（七喷口射线直通导流槽）、六点夹持环、强背架、脐带塔、降噪水塔与四座避雷塔均通过纯 Node 集成测试。
- **全量测试与构建**：`pnpm typecheck` 通过，`pnpm test --maxWorkers=2` **144 文件 / 1,995 项测试全通过（0 失败，28 项既有矩阵跳过，猎鹰 9 号金标准 8/8 逐位一致）**，`pnpm build` 成功。
