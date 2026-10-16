# 13 · 星舰 / 超重助推器塔臂回收方案

> 状态：**实施中**（2026-10-16 起草并确认，§13 待确认事项全部按默认值执行；主进程开发，每期结束停下汇报）。
>
> 已定的四个取舍（用户确认）：
>
> 1. **范围**：超重助推器从发射到塔臂捕获的完整剖面 + 星舰飞船**从再入界面起算**的塔臂捕获，**不模拟入轨**。
> 2. **二级按现有方式处理**：超重任务里飞船只作为上面级质量参与上升段动力学，热分离后沿用现在二级"分离后漂走"的外观处理，不参与动力学。两箭体同时仿真不做。
> 3. **参数取最新公开值**，不追求精确，每个参数注明取值时间（本文统一为 **2026-10** 查阅）。
> 4. 中性涂装沿用 docs/12 §2 第 7 条：不出现任何品牌 Logo、型号字样、舰名。
>
> 数据可信度标记沿用 docs/README：**[官方] [遥测] [估算] [近似]**。公开资料彼此矛盾的参数，表里同时列出两个值和取舍理由。

---

## 0. 名词

| 名词 | 含义 |
|---|---|
| 超重 / 助推器 | Super Heavy，星舰一级 |
| 飞船 | Starship，星舰二级（本文不叫"星舰"以免与整个系统混淆） |
| 塔 / 夹臂 / 筷子 | 发射塔（Mechazilla）与其上可升降、可开合的一对捕获臂（chopsticks） |
| 滑车 | 夹臂所在的升降托架（carriage），沿塔身上下移动 |
| 发射台 | 轨道发射台（OLM / OLP），助推器起飞时坐在它上面，捕获后被放回它上面 |
| 捕获销 | 箭体上供夹臂托住的硬点（catch pins），助推器在级间段两片栅格翼之间，飞船在前襟翼附近 |
| 捕获面 | 本方案引入的**虚拟着陆面**：捕获销落到夹臂顶面时箭底所在的高度平面（§7.6） |
| 热分离 | 助推器保留少数发动机推力时飞船点火分离（hot staging），替代猎鹰 9 号的冷分离 |
| 再入界面 (EI) | 本方案取 120 km 高度，飞船任务的仿真起点（§8.1） |

## 1. 目标与非目标

**目标**

1. 新增两个可选任务，与现有两个并列：
   - `猎鹰 9 · 返场着陆`（现有 RTLS）
   - `猎鹰 9 · 驳船着陆`（现有 ASDS）
   - `超重 · 塔臂捕获`：发射 → 热分离 → 翻转 → 返场 → 滑行 → 栅格翼气动下降 → 着陆点火（13 → 3 台）→ 夹臂捕获
   - `飞船 · 塔臂捕获`：再入界面 → 高超声速大攻角再入 → 亚声速腹部朝下下落 → 翻转点火 → 着陆点火 → 夹臂捕获
2. 星舰基地（Starbase）场站：发射台、发射塔与夹臂、岸线，夹臂开合和滑车升降由仿真事件驱动。
3. 超重与飞船的高精度模型，与 F3 渲染管线（docs/12）同一套贴图、材质和光照体系，含夜间模式。
4. 新的捕获判决体系，与现有触地判决并列。
5. 现有猎鹰 9 号两个剖面**行为逐位不变**（§5.4 的金标准回归）。

**非目标**

- 飞船入轨、在轨滑行、离轨点火（用户已定，从 EI 起算）。
- 助推器与飞船同时仿真、同一时间轴分屏（用户已定，二级按现有处理）。
- 热防护失效、结构载荷、推进剂晃动、发动机失效等故障注入（可作后续扩展，见 §11）。
- 复现某次真实飞行的逐秒遥测。参数都是公开估算，结果定位为**机理正确、量级可信的示意**，不是复现。

## 2. 现状与硬约束

### 2.1 现状（2026-10-16 只读探索结论）

| 约束 | 现状 | 对本方案的影响 |
|---|---|---|
| 箭型写死 | `FALCON9` 常量在 17 个非测试文件里被引用 74 次（控制、制导、物理、UI） | P0 必须先抽象成可注入的箭型参数 |
| 发动机台数写死 | 类型 `0 \| 1 \| 3 \| 9` 出现在 14 处；`ui/engineDiagram.ts` 按 9 台布局 | 超重 33 台（返场 13、着陆 13 → 3），飞船 3 台海平面机 |
| 栅格翼片数写死 | `GridFinAngles = [number, number, number, number]`，分配公式按 X 形 4 片硬写 | V3 超重只有 3 片栅格翼，分配要推广到 N 片 |
| 单箭体 | `Simulation` 只有一份状态向量；二级只是渲染上分离后漂走的模型（`render/rocket.ts:402`） | 与用户取舍一致，不改为多箭体 |
| 着陆用腿 | `evaluateTouchdown`（`vehicle/stateMachine.ts:152`）按腿跨度算脱靶上限、按四腿支撑多边形算倾覆 | 捕获判决另写一套 |
| 点火判据吃海拔 | 点火高度反向积分到海拔 0（`guidance/landing.ts:921`、`:1059`），点火锁存与终末段切频也按海拔（`sim/simulation.ts:408`、`:430`） | 捕获面高于地面，需要引入任务相关的终末高度口径（§7.6.2） |
| 法向力公式 | `normalForceCoefficient = 2·sinα·cosα`（细长体理论），**在 α = 90° 时归零** | 飞船腹部朝下下落时法向力为零，必须补横流项（§8.3） |
| 攻角折叠 | `angleOfAttackFromBodyAirflow` 把攻角折进 [0, π/2]，假设箭体轴对称 | 飞船只有一面贴隔热瓦、襟翼成对布置，攻角必须带迎风面符号（§8.3） |
| 大气上界 | US1976 分层到 86 km，以上按指数外推 | EI 120 km 可用，但 86~120 km 段密度误差可能达数十 %，作为再入初段的已知局限 |
| 渲染坐标 | 场景原点是目标站点的 ENU 切平面，1 单位 = 1 m，far = 5e6 m | 飞船 EI 距塔数千公里，float32 在 5e6 m 处精度约 0.5 m，近景追踪相机会抖，需要浮动原点（§6.6） |
| 场站 | 只有 LC-39A、LZ-1、驳船；岸线 `render/coastline.ts` 是卡纳维拉尔角专用 | 星舰基地要新建场站与岸线 |
| 阶段全集 | `PHASE_LABELS` / `PHASE_COLORS` / `render/demo.ts::PHASE_START` 是 `Record<Phase, …>` | 新增阶段时 TS 会强制补齐，属预期改动 |

### 2.2 硬约束（违反任何一条都不算完成）

1. **猎鹰 9 号逐位回归**：P0 完成后 RTLS、ASDS 默认配置的完整事件时间和触地数据**全精度逐位相同**（`toBe` 而非 `toBeCloseTo`），911 项现有测试全过。
2. **依赖矩阵不动**（docs/04 §8）：`render/` 只依赖 `core/` 与 `types`；`guidance/` 与 `control/` 不依赖 `physics/`；状态机不反向依赖 `guidance/`（判据一律在装配层注入，沿用 `StateMachineOptions` 的做法）。
3. **同一物理问题只有一处答案**（`vehicle/aeroModel.ts` 文件头的教训）：新箭型的气动力、力矩、控制面分配，正向模型与反解共用一份实现。
4. **帧率验收线不退**：真实 Chrome、`pnpm preview` 产物，1× ≥ 60 fps、4× ≥ 30 fps 且无截断（docs/06 §4.1 口径），三个视角都要测：塔下仰视、塔顶俯视、追踪。
5. **测试环境是 node**：程序化贴图只用 `DataTexture`；不用 `Math.random()`（docs/12 §2 第 4、5 条）。
6. **时间基**：夹臂、滑车动画吃仿真时间（暂停即冻结）。

## 3. 参数表

> 取值时间：**2026-10**。V3（Block 3）在 2026-05 的 Flight 12 首飞，到 Flight 14（2026-09-28）为止公开资料仍在变化。
> 下表凡标 [估算] 的都可在参数面板调节，P2/P3 的标称整定以本表为准。

### 3.1 Raptor 3（海平面型）

| 参数 | 取值 | 标记 | 说明 |
|---|---|---|---|
| 海平面推力 | 2,452 kN（250 tf） | [估算] | Wikipedia 信息框（2026-10）。SpaceX 2024-08 性能卡给的是 280 tf（2,746 kN），按 `thrustScale = 1.12` 覆盖为敏感性工况。取 250 tf 的理由：起飞推重比按 280 tf 算达 1.64，偏离公开估计的 1.4~1.5 |
| 海平面比冲 | 327 s | [估算] | Wikipedia 信息框；SpaceX 性能卡的 350 s 与其"真空比冲"一栏吻合，判断为海平面机的真空值 |
| 真空比冲 | 350 s | [估算] | 同上 |
| 真空推力 | 2,624 kN | [估算] | 由海平面推力 × 350/327 推得，与现有 `engineThrust` 的压强插值模型一致 |
| 质量流率 | 764.5 kg/s | 推得 | F / (Isp·g₀)，海平面工况 |
| 节流范围 | 40 % ~ 100 % | [估算] | Raptor 系列口径（Wikipedia），未见 Raptor 3 单独数据 |
| 万向节摆角 | ±15° | [近似] | 公开资料无确切值 |
| 点火延迟 / 关机衰减 | 0.8 s / 0.3 s | [近似] | 全流量分级燃烧启动比 Merlin 慢，取比猎鹰（0.5 s）大的值 |

Raptor 3 真空型（RVac）真空推力约 2,980 kN、比冲 380 s [估算]。飞船从 EI 起算后只用海平面机着陆，RVac 只建模外观。

### 3.2 超重助推器 V3（Block 3）

| 参数 | 取值 | 标记 | 说明 |
|---|---|---|---|
| 长度 | 72.3 m | [估算] | Block 1/2 为 71 m |
| 直径 | 9.0 m | [官方] | |
| 参考面积 | 63.6 m² | 推得 | π·4.5² |
| 推进剂 | 3,650 t | [估算] | V3 发布报道（2026-05）；Block 1/2 为 3,400 t（Wikipedia 另一页写 3,250 t，资料不一致） |
| 干重 | 250 t | [估算] | Block 1/2 为 275 t（Wikipedia）；V3 去掉发动机罩约每台减 1 t、栅格翼加大，取 250 t。**可调 200~300 t**，捕获推重比对它敏感（§3.6） |
| 发动机 | 33 台 Raptor 3：中心 3 / 中环 10 / 外环 20 | [官方] | 中心 13 台可摆，外环 20 台固定 [估算] |
| 返场点火 | 13 台（中心 3 + 中环 10） | [遥测] | Flight 5 起的一贯做法 |
| 着陆点火 | 13 台起、末段切到中心 3 台 | [遥测] | Flight 5：离地约 1 km 点 13 台，再切到中心 3 台 |
| 栅格翼 | **3 片**，比 V2 大 50 % | [官方] | V3 改动（2026）；单片面积取 20 m² [近似] |
| 栅格翼偏转 | ±25°，速率 20°/s | [近似] | |
| 捕获销高度 | 箭底以上 65 m | [近似] | 位于级间段两片栅格翼之间 |
| 热分离环 | 不抛 | [近似] | V2 在返场后抛环（Flight 5 时间线 T+3:43）；V3 资料不一致，按不抛处理，影响约 10 t 质量与外观 |
| RCS | 箱内气枕气体推力器 4 组，单组 4 kN | [近似] | |

### 3.3 飞船 V3（Block 3）

| 参数 | 取值 | 标记 | 说明 |
|---|---|---|---|
| 长度 | 52 m | [估算] | Flight 14 报道（Ship 41） |
| 直径 | 9.0 m | [官方] | |
| 满载推进剂 | 1,600 t | [估算] | 只在超重任务里作为上面级质量 |
| 干重 | 120 t | [估算] | 2021 年口径约 100 t；V3 加长、加入对接与推进剂转移硬件，取 120 t，**可调 100~150 t** |
| EI 时刻剩余着陆推进剂 | 20 t | [近似] | 存在头部贮箱；§3.6 推得着陆约需 11 t |
| 发动机 | 海平面 3 台（可摆）+ 真空 3 台（固定） | [官方] | |
| 襟翼 | 前 2 片 + 后 2 片 | [官方] | V3 改为单作动器三电机 |
| 襟翼面积 | 前单片 18 m²、后单片 35 m² | [近似] | |
| 襟翼偏转 | 0°（贴合箱体）~ 90°（垂直展开），速率 20°/s | [近似] | |
| 隔热瓦 | 迎风半周（约 180°）的六边形瓦面 | [官方] | 决定攻角符号约定（§8.3） |
| 捕获销高度 | 箭底以上 42 m（前襟翼下方） | [近似] | |
| RCS | 热气推力器 4 组，单组 3 kN | [近似] | |

### 3.4 塔、夹臂与发射台

| 参数 | 取值 | 标记 | 说明 |
|---|---|---|---|
| 塔高 | 146 m | [估算] | Starbase 发射塔（Wikipedia）；2 号台的塔按同级处理 |
| 塔截面 | 12 m × 12 m 桁架 | [近似] | |
| 夹臂长度 | 30 m | [近似] | |
| 夹臂张开 / 闭合间隙 | 内侧最大张开 26 m / 闭合 9.6 m | [近似] | 闭合间隙 = 直径 + 两侧各 0.3 m 缓冲 |
| 夹臂闭合时间 | 3.0 s（全开到全合） | [近似] | |
| 滑车速度 | 1.0 m/s | [近似] | 捕获后带箭体下放到发射台的速度 |
| 助推器捕获时夹臂高度 | 100 m（箭底约 35 m） | [近似] | 箭底高度 = 夹臂顶面 − 捕获销高度 |
| 飞船捕获时夹臂高度 | 77 m（箭底约 35 m） | [近似] | 同上 |
| 塔面到箭体轴线 | 22 m | [近似] | 箭体轴线 = 发射台中心 |
| 发射台台面高度 | 20 m | [近似] | 起飞时箭底所在高度；`padHold` 改按它钉位 |

### 3.5 场站

| 参数 | 取值 | 标记 | 说明 |
|---|---|---|---|
| 发射 / 捕获工位 | Starbase 2 号轨道发射台（OLP-2）：25.99677° N，97.15799° W，高程 2 m | [估算] | Launch Library 数据（经 GitHub PR 转述，2026）；不确定度约数百米，不影响仿真机理 |
| 岸线 | 发射台以东约 0.4 km 为墨西哥湾海岸，南约 3 km 为格兰德河口，西侧为潟湖 | [近似] | 只为渲染海陆掩码 |
| 发射方位角 | 97° | [近似] | 东偏南出湾，可在参数面板调 |
| 飞船进场方向 | 自西向东（航向 90°），经墨西哥上空 | [近似] | 公开资料没有确定的再入航迹，可调 |

### 3.6 关键约束推导

**起飞推重比**：上面级取飞船干重 120 t + 推进剂 1,600 t + 载荷 20 t = 1,740 t，起飞总质量 5,640 t。
推重比 = 33 × 2,452 kN / (5,640 t · g₀) = **1.46**。报道的起飞总质量约 5,300 t，这里偏高 6 %，原因同 docs/01 的惯例：各分项独立取值，不为凑总量反调分项。验收取 1.35~1.6。

**助推器捕获时刻的最小推重比**（中心 3 台、40 % 节流，推力 2,942 kN）：

| 干重 | 剩余推进剂 | 捕获质量 | TWR_min | 含义 |
|---|---|---|---|---|
| 220 t | 20 t | 240 t | 1.25 | 不能悬停，hoverslam 唯一解 |
| **250 t（标称）** | **20 t** | **270 t** | **1.11** | **不能悬停，但减速余量很小** |
| 275 t | 20 t | 295 t | 1.02 | 几乎悬停 |
| 275 t | 40 t | 315 t | 0.95 | **能悬停**，点火高度不再唯一 |

这是本方案**最重要的算法差异**：猎鹰 9 号单台机 TWR_min 恒大于 1，点火高度二分有唯一解（`guidance/landing.ts` 文件头）。超重落在 1 附近，参数稍一变化就跨过分界，制导必须两种情形都能处理（§7.6.3）。

**飞船着陆推重比**（着陆质量约 128 t，重力 1,255 kN）：

| 发动机 | 节流 | TWR | 含义 |
|---|---|---|---|
| 3 台 | 40 % | 2.34 | 翻转段用，操纵力矩充足 |
| 2 台 | 40 % | 1.56 | 不能悬停 |
| **1 台** | **40 %** | **0.78** | **能悬停**，末段可以悬停横移 |
| 1 台 | 100 % | 1.95 | |

飞船末段单台机能悬停，与猎鹰、超重都不同：末段可以先停到捕获点正上方再缓降，捕获的横向精度要求因此能做得更严。

**飞船腹部朝下终端速度**：质量 140 t、迎风投影面积约 468 m²（9 × 52）、横流阻力系数取 1.1，海平面终端速度 = √(2mg / (ρ·C_D·A)) ≈ **66 m/s**。验收量级取 60~90 m/s。

**飞船着陆推进剂**：翻转约 5 s，3 台、60 % 节流，约 6.9 t；末段单台约 10 s、55 % 节流，约 4.2 t；合计约 11 t。EI 时刻带 20 t，余量约 9 t。

**参考时间线**（[官方] 飞行计划，用作量级对照，不做逐秒验收）：

| 事件 | Flight 5（2024-10） | Flight 7（2025-01） |
|---|---|---|
| 助推器主关机 (MECO) | T+2:33 | T+2:32 |
| 热分离 | T+2:41 | T+2:40 |
| 返场点火 | T+2:48 ~ T+3:41 | T+2:44 ~ T+3:38 |
| 跨声速 | T+6:08 | — |
| 着陆点火 | T+6:33 | T+6:31 |
| 捕获 | T+6:56 | T+6:55 |
| 飞船再入 → 翻转 → 着陆点火 | T+48:03 → T+1:05:15 → T+1:05:20 | — |

由 Flight 5 推得：**飞船从 EI 到翻转约 17 分钟**，助推器着陆点火约 20~25 s。

## 4. 总体架构

### 4.1 任务 = 载具 + 回收方式

```ts
// types.ts
export type VehicleId = 'FALCON9' | 'SUPER_HEAVY' | 'STARSHIP'
export type RecoveryMode = 'RTLS' | 'ASDS' | 'TOWER_CATCH'

/** UI 只暴露这四个组合；其余组合在 SimConfig 构造处拒绝。 */
export type MissionId = 'F9_RTLS' | 'F9_ASDS' | 'SH_CATCH' | 'SHIP_CATCH'
```

`SimConfig` 新增 `vehicle: VehicleId`。`recoveryMode` 保留现有语义，新增 `TOWER_CATCH`。
`defaultSimConfig(mission = 'F9_RTLS')` 按任务给出整套默认值：箭型参数、站点、增益、初态。
不传参时与现在**逐字段相同**，这是 P0 逐位回归的前提。

飞船任务的起点不是发射台，由 `SimConfig.entryInterface`（§8.1）给出。`createInitialState` 按 `vehicle` 分派：

- 猎鹰 9 号、超重：坐在发射台上。
- 飞船：EI 状态。

### 4.2 箭型参数接口

```ts
// vehicle/spec.ts（新）
export interface EngineSpec {
  thrustSeaLevel: number; thrustVacuum: number
  ispSeaLevel: number; ispVacuum: number
  throttleMin: number; throttleMax: number
  throttleTau: number; throttleRate: number
  gimbalMax: number; gimbalRate: number; gimbalTau: number
  ignitionDelay: number; shutdownDelay: number
}

export interface VehicleSpec {
  id: VehicleId
  length: number; diameter: number; refArea: number
  propellantMass: number; dryMass: number
  /** 贮箱布局：质心/惯量模型的几何输入（现为 rigidbody.ts 里的常量） */
  tank: { bottomOffset: number; lengthRatio: number }
  engine: EngineSpec
  /** 合法的点火台数，按点火顺序列出，如超重 [33, 13, 3]，猎鹰 [9, 3, 1] */
  engineCounts: readonly number[]
  /** 渲染与示意图用的发动机排布：各环半径与台数 */
  engineLayout: readonly { radius: number; count: number; gimbaled: boolean }[]
  aero: AeroModelSpec            // 阻力 / 压心 / 法向力，见 §8.3
  controlSurfaces: GridFinSpec | FlapSpec
  rcs: RcsSpec
  recoveryHardware: LandingLegSpec | CatchPinSpec
  /** 上面级（二级 + 载荷或飞船）质量与堆叠跨度；飞船任务为 null */
  upperStack: { mass: number; span: number } | null
}
```

注入路径：

- `SimConfig.vehicle` → `vehicleSpec(id)`，纯查表。
- 物理层：通过 `makeDerivativeFn(actuator, cfg)` 拿到 spec。
- 制导：通过 `GuidanceContext.spec`。
- 控制：通过 `createController(cfg)`。
- 状态机：通过 `createStateMachine(cfg, …)`。

现有的模块级函数（`engineThrust`、`engineIsp`、`massFlowRate`、`dragCoefficient`、`minLandingTWR`、`tipsOver` …）改为显式接收 `spec`。

`render/` 不能依赖 `vehicle/`（硬约束 2），外形尺寸在渲染层另写常量并注明出处 `[docs/13 §3]`，沿用现在 `render/rocket.ts` 引用 `[docs/01]` 的做法。另加一条跨层对照测试，断言渲染常量与 spec 一致。若 docs/04 不允许测试文件跨层引用，就退回只用注释约束。

### 4.3 阶段扩展

```
猎鹰 9 号（不变）：
  PRELAUNCH → LIFTOFF → PITCH_KICK → GRAVITY_TURN → MECO → SEPARATION → FLIP
  → BOOSTBACK → COAST → ENTRY_BURN → AERO_DESCENT → LANDING_BURN → LEG_DEPLOY → TOUCHDOWN

超重：
  PRELAUNCH → LIFTOFF → PITCH_KICK → GRAVITY_TURN → MECO → HOT_STAGING → FLIP
  → BOOSTBACK → COAST → AERO_DESCENT → LANDING_BURN → CATCH

飞船：
  HYPERSONIC_ENTRY → BELLY_FLOP → LANDING_FLIP → LANDING_BURN → CATCH
```

新增阶段 5 个：`HOT_STAGING`、`HYPERSONIC_ENTRY`、`BELLY_FLOP`、`LANDING_FLIP`、`CATCH`。

- `CATCH` 是终局阶段，与 `TOUCHDOWN` 并列。捕获后箭体钉在滑车上，随滑车下放，期间仍在 `CATCH` 阶段。
- `LANDING_BURN` 三种箭型共用，13 → 3 台和 3 → 1 台的切换在阶段内部完成（现有 `landingEngineCount` 的"3-1 模式"已经是这个结构）。
- 状态机按 `vehicle` 选转移表：现在的 `switch` 只对猎鹰 9 号生效，新箭型走各自的转移函数，避免在一个 `switch` 里堆分支。
- UI 的 `PHASE_LABELS` / `PHASE_COLORS`、`render/demo.ts::PHASE_START`、事件弧（`ui/nominalTimeline.ts::arcPhasesFor`）按任务给出阶段集合。

### 4.4 判决扩展

```ts
export type CatchVerdict =
  | 'CAUGHT'        // 成功
  | 'HARD_CATCH'    // 捕获但下沉速度超出缓冲器能力
  | 'MISSED_ARMS'   // 穿过捕获面时不在捕获盒内，继续下落
  | 'ARM_STRIKE'    // 夹臂闭合前箭体撞到夹臂
  | 'TOWER_STRIKE'  // 撞塔
  | 'OUT_OF_FUEL'
export type FlightVerdict = TouchdownVerdict | CatchVerdict
```

`MISSED_ARMS` 之后仿真继续，箭体落到发射台或地面上，再给一次 `CRASH` 一类的终局判决，这样能看到"没夹住"的后果。判决标准见 §7.8。

### 4.5 模块变更总表

| 文件 | P0 | P1 | P2 | P3 |
|---|---|---|---|---|
| `types.ts` | `VehicleId` / `SimConfig.vehicle` / 发动机台数放开 | `CatchMechanismState` | `TOWER_CATCH`、新阶段、`CatchVerdict`、`DerivedState.terminalHeight` | `entryInterface` 配置 |
| `vehicle/spec.ts`（新） | 接口 + `FALCON9_SPEC` | | `SUPER_HEAVY_SPEC` | `STARSHIP_SPEC` |
| `vehicle/falcon9.ts` | 常量迁入 spec，函数改为吃 spec | | | |
| `vehicle/aeroModel.ts` | 吃 spec | | N 片栅格翼 | 带迎风面的攻角、横流项、襟翼力矩 |
| `vehicle/gridfin.ts` | 吃 spec（仍为 4 片元组） | | 推广到 N 片 | |
| `vehicle/flap.ts`（新） | | | | 襟翼作动器 |
| `vehicle/stateMachine.ts` | 吃 spec | | 超重转移表 + 捕获判决 | 飞船转移表 |
| `physics/rigidbody.ts` | `massProperties` 吃 spec | | | |
| `physics/aerodynamics.ts` | 吃 spec | | | 高超声速 / 亚声速气动 |
| `physics/heating.ts`（新） | | | | Sutton-Graves 驻点热流 |
| `guidance/landing.ts` | 吃 spec | | 捕获面、TWR_min ≤ 1 分支、末段偏置横移 | 单台机悬停横移 |
| `guidance/entryGuidance.ts`（新） | | | | 倾侧角预测-校正 |
| `guidance/bellyFlop.ts`（新） | | | | 下落段落点控制 |
| `guidance/landingFlip.ts`（新） | | | | 翻转剖面 + 翻转起始高度求解 |
| `control/allocation.ts` | 吃 spec | | N 片栅格翼 | 襟翼分配 |
| `sim/simulation.ts` | 吃 spec | 输出夹臂状态 | 捕获面口径、捕获后钉位 | EI 初态 |
| `sim/towerArms.ts`（新） | | 夹臂 / 滑车运动学 | 闭合触发逻辑 | |
| `sim/entryInterfacePlacement.ts`（新） | | | | EI 位置解算 |
| `render/starbase.ts`（新） | | 场站 + 塔 + 夹臂 | | |
| `render/superHeavy.ts`、`render/starship.ts`（新） | | 模型 | | 再入等离子辉光 |
| `render/coastline.ts` | | 星舰基地岸线 | | |
| `render/index.ts`、`render/cameras.ts` | | 按任务选布景与相机预设 | | 浮动原点 |
| `ui/paramEditor.ts`、`ui/engineDiagram.ts`、`ui/panels.ts`、`ui/nominalTimeline.ts` | | | 任务选择、33 台示意图、新阶段标签 | 热流 / 过载遥测 |

## 5. P0 · 箭型参数化重构

### 5.1 目标

把 `FALCON9` 抽成 `VehicleSpec`，让后续新箭型只加数据和少量专有模块，不改通用框架。**行为零变化**。

### 5.2 做法

1. **先写金标准测试**（`sim/golden.test.ts`，TDD 第一步）：在重构前跑默认配置的 RTLS、ASDS 两个剖面，把以下数据**全精度**写进测试夹具，用 `toBe` 断言：
   - 全部事件时间
   - 触地时刻的 `VehicleState` 全部字段
   - 触地判决
   - 每 10 s 一个状态采样点

   `ui/nominalTimeline.ts` 里两位小数的标称时间不够严，不能当回归基准。
2. 新建 `vehicle/spec.ts`，`FALCON9_SPEC` 的每个数值**原样搬运**，`FALCON9` 暂时保留为指向它的别名，便于分批迁移。
3. 按依赖从底向上逐文件把隐式的 `FALCON9.*` 换成 `spec.*`：

   ```
   vehicle → physics → control → guidance → sim → ui
   ```

   每迁一层跑一次全量测试。
4. 发动机台数类型从 `0 | 1 | 3 | 9` 放开为 `number`，在 `updateEngine` 入口校验 `spec.engineCounts`，非法台数直接抛错，不静默钳位。
5. 栅格翼在 P0 **保持 4 片元组**：N 片推广会改变浮点运算顺序，放在 P2 做，并要求 4 片情形与旧公式的差 < 1e-12。
6. 迁移完成后删掉 `FALCON9` 别名，避免两条访问路径长期并存。

### 5.3 逐位一致的注意事项

- **不改表达式结合顺序**：`a*b*c` 改成 `a*(b*c)` 就可能不逐位。搬运时只替换取值来源，不顺手整理公式。
- **常量折叠**：`FALCON9.stage1.refArea` 是写死的 10.52，不是由直径现算的 π·1.83²。搬运时保留写死值，新箭型才用公式算。
- `defaultSimConfig()` 的已知 1e-17 漂移（`Math.cos(π/2)`，见其注释）在 P0 前后同样存在，不受影响。

### 5.4 验收

| 项 | 标准 |
|---|---|
| 金标准 | RTLS、ASDS 全精度逐位相同 |
| 全量测试 | 911 项全过（P0 新增的金标准测试另计） |
| 类型检查与构建 | `tsc` 无错误，`pnpm build` 通过 |
| 残留 | `grep -rn "FALCON9" src` 只剩 `vehicle/spec.ts` 的定义与测试 |
| 依赖矩阵 | 不新增跨层引用 |

### 5.5 实施结果（2026-10-16 完成）

**验收**

| 项 | 结果 |
|---|---|
| 金标准 | 先于重构生成夹具 `src/sim/__golden__/falcon9.json`（RTLS T+547.61 s `SUCCESS`、ASDS T+568.89 s `HARD_LANDING`）。灵敏度自检：单台推力改动 1e-7 N 时 8 条断言全部失配。重构后 8 条全过 |
| 全量测试 | 921 项全过（原 911 + 金标准 8 + 台数校验 2） |
| `tsc` / `pnpm build` | 零错误 / 通过 |
| 残留 | `src` 内 `FALCON9` 只剩 `FALCON9_SPEC` 的定义、`VehicleId` 字面量与测试引用 |

**与 §4.2 草图的偏离**

1. **guidance 层不新增 `GuidanceContext.spec`**，用到的地方现查 `vehicleSpec(ctx.config.vehicle)`。
   理由：`GuidanceContext` 在几十处测试里手工构造，加字段要逐个补；查表是纯函数、零开销，两种写法等价。
2. **接口字段按猎鹰 9 号现有结构收拢**：`engine` 子对象，加 `gridFin` / `rcs` / `landingLegs` / `upperStage` / `aero` / `tank`，**不提前加** `controlSurfaces` / `recoveryHardware` 这类联合类型。
   这些在 P2/P3 接入新箭型时按实际需要扩展，避免 P0 引入还没有使用方的抽象。
3. **`FALCON9` 别名没有经过"保留再删除"的过渡**：迁移一次完成，直接删除。
4. **`DerivedState` 等接口未改**；发动机台数统一为 `EngineCount = number`，由 `updateEngine` 入口按 `spec.engineCounts` 校验，非法即抛错。
   - `control/throttle.ts` 的归一化同样按 spec 判定，非法时兜底为 0。这一点沿用原语义。
   - 渲染层 `plume.ts` / `panels.ts` 的 9 台布局映射暂不动，等 P1 / P2 按 `engineLayout` 改成数据驱动。

**遗留到后续期的已知项**

- `sim/exportRun.ts` 的导出文件名前缀写死 `falcon9-`，P2 接入任务选择时改为按任务命名。

## 6. P1 · 星舰基地场站与模型（纯渲染）

P1 不依赖 P2/P3 的物理。模型完成后先用一条**脚本驱动的演示轨迹**做外观验收，沿用 `render/demo.ts` 的做法。

### 6.1 星舰基地场站（`render/starbase.ts`）

| 对象 | 建模要点 |
|---|---|
| 地面与岸线 | `coastline.ts` 加星舰基地多边形：东侧海滩、南侧河口、西侧潟湖；海陆掩码复用 `ocean.ts` 与 `world.ts` 的海面着色 |
| 发射台 | 20 m 高的环形台面 + 6 根立柱 + 台下导流结构；台面一圈夹爪（20 个小块，InstancedMesh） |
| 发射塔 | 146 m 方形桁架：竖杆、横杆、斜撑全部 InstancedMesh，控制在 3~4 个 draw call；塔顶避雷针 |
| 夹臂 | 两根箱形梁（30 m），根部铰接在滑车上；顶面捕获轨道、端部缓冲块 |
| 滑车 | 沿塔身两侧导轨的托架，带滑轮组与吊索（细线几何） |
| 加注臂 | 塔中部伸向飞船的快速断开臂（QD arm），可摆动 |
| 罐区 | 远处一排卧式与立式储罐，复用 `launchComplex.ts` 的储罐几何 |
| 夜间照明 | 塔身航空障碍灯（红闪）+ 4 盏泛光灯照发射台，复用 `siteLighting.ts` 的 `nightLampMaterial` / `addFloodlight` |

**几何不变量**（按 docs/12 §2 第 1 条的口径写成断言）：

- 发射台台面 = 起飞时箭底 = 发射站点高程 + 台面高度。
- 夹臂顶面高度 = 滑车高度 + 常量，夹臂闭合内侧间隙 = 9.6 m。
- 塔与发射台的相对位置使"箭体轴线到塔面 = 22 m"。
- 布景所有网格底面不低于地面。

### 6.2 夹臂机构状态

```ts
// types.ts
export interface CatchMechanismState {
  /** 单臂张开角 (rad)：0 = 闭合，max = 全开 */
  armOpenAngle: number
  /** 滑车高度（夹臂顶面离地，m） */
  carriageHeight: number
  /** 加注臂摆角 (rad) */
  quickDisconnectAngle: number
}
```

由 `sim/towerArms.ts` 按仿真时间推进：一阶速率限幅，同 `vehicle/engine.ts::trackWithLagAndRate` 的写法。
渲染层只读这份状态，不自己推断夹臂该开该关，符合依赖矩阵，也保证暂停时冻结。

### 6.3 超重模型（`render/superHeavy.ts`）

- 9 m 不锈钢筒体：`paintedMetalTextures` 换成拉丝不锈钢参数（低粗糙度、各向异性条纹的法线扰动），环向焊缝约每 1.8 m 一道。
- 箱体外的管路长条（chine / 外部管线）和加强筋。
- 底部 33 台发动机按 3/10/20 三环排布；外环 20 台固定，喷管直接露在箭底。
- 3 片栅格翼按 120° 等分布置，可绕铰轴转动；V3 栅格翼不折叠，直接按展开态建模。
- 顶部热分离环：开孔的格栅环，挡板内壁积碳。
- 捕获销：两片栅格翼之间的一对短柱。
- 积碳：沿用 `rocket.ts` 的积碳 uniform，底部和外环附近重。

### 6.4 飞船模型（`render/starship.ts`）

- 9 m 筒体 + 卵形尖锥鼻锥（`latheShell` 现成）。
- 迎风半周的六边形隔热瓦：
  - `textures.ts` 新增 `hexTileTextures()`，包括六边形瓦缝的法线、瓦片间轻微色差、瓦缝更粗糙。
  - 背风半周是不锈钢。
  - 分界线按 §3.3 的迎风方位对齐，与 §8.3 的攻角符号约定一致。
- 4 片襟翼：铰轴在箱体侧面，绕铰轴转 0°~90°；前襟翼贴在鼻锥过渡段。
- 底部 3 台海平面机（中心）+ 3 台真空机（外圈，大喷管）。
- 捕获销：前襟翼下方。
- 再入等离子辉光：迎风面按热流 uniform 叠加橙红色自发光，并沿来流方向拖出一道加色辉光壳。
  - 只在 P3 接上真实热流后启用。
  - P1 用演示轨迹的速度和高度估一个值做外观验收。

### 6.5 尾焰与特效

- Raptor 是甲烷液氧发动机：尾焰比煤油机干净，几乎不带黑烟，偏蓝白；海平面有明显马赫环。
  `plume.ts` 加一组甲烷参数（颜色、核心长度、积碳率），与煤油参数并列。
- **33 台机的性能**：逐台着色器尾焰在近景开销过大，按距离做 LOD：
  - 近景逐台。
  - 中景按环合并成 3 个环带锥。
  - 远景合并成 1 个。

  §9 给出 draw call 预算。
- 热分离：飞船 6 台机在箭体相连时点火，尾焰从级间格栅环喷出。由超重任务的 `HOT_STAGING` 事件驱动；飞船随后沿现有二级漂离逻辑加速远去，加速度按 6 台推力 / 上面级质量取。
- 捕获时：助推器在夹臂上关机后，底部残余推进剂燃烧的小火苗与发射台周围的蒸汽（复用 `particles.ts` 的扬尘发射器参数换成白色水汽）。

### 6.6 相机与浮动原点

**新增相机预设**（`render/cameras.ts`）：

| 预设 | 位置 | 用途 |
|---|---|---|
| 塔顶俯视 | 塔顶向下看夹臂 | 捕获瞬间最直观的视角 |
| 塔下仰视 | 塔下侧方地面 | 看箭体压下来的体量 |
| 海滩远景 | 东侧海滩，约 2 km | 看整个下降段和夹臂闭合 |
| 再入追踪 | 飞船侧后方 | 看迎风面辉光与襟翼动作 |

**浮动原点**（P3 前置，P1 内完成）：

- 飞船 EI 距塔数千公里，场景原点在塔，float32 在 5e6 m 处精度约 0.5 m，追踪相机近看 52 m 的飞船会抖。
- 做法：每帧把相机位置当作原点，场景根节点整体平移 `−cameraWorldPosition`。
- 用世界坐标采样的着色器统一加一个 `uWorldOffset` uniform，用于把渲染坐标还原成世界坐标：云层、海面、陆地噪声、云影。
- 验收：
  - 在 5,000 km 外追踪相机下，箭体逐帧位置跳动 < 1 mm（像素采样或读回顶点）。
  - 猎鹰 9 号现有画面像素采样不变。

### 6.7 验收

| 项 | 标准 |
|---|---|
| 几何不变量 | §6.1 各条写成测试并通过 |
| 演示轨迹 | 起飞 → 热分离 → 下降 → 夹臂闭合 → 滑车下放全程无穿模；夹臂闭合时刻的箭体位置正好落在两臂之间 |
| 夜间模式 | 塔灯、泛光灯、发动机光照正确，切换不卡顿（灯数不变原则沿用 `siteLighting.ts`） |
| 帧率 | 硬约束 4，三个视角各测 1× 与 4× |
| draw call | 单视图 ≤ 450（现在 203~289），分屏 ≤ 900 |
| 中性涂装 | 无品牌 Logo、型号、编号字样 |

### 6.8 实施结果（2026-10-17 完成）

**验收**

| 项 | 结果 |
|---|---|
| 几何不变量 | `render/starbase.test.ts` 12 项：台面 20 m、塔顶 146 m、塔面到轴线 22 m、闭合间隙 9.6 m、全开间隙 > 25 m、夹臂顶面 = 滑车高度、夹爪半径、布景不低于地面、博卡奇卡岸线 |
| 机构运动学 | `sim/towerArms.test.ts` 5 项（速率限幅、间隙公式） |
| 箭体模型 | `render/vehicleModels.test.ts` 11 项：33 台排气挂点三环、3 片栅格翼 120°、捕获销高度、飞船隔热瓦在 +Z 半周、襟翼绕铰轴转动、分离后飞船隐藏与 `reset()` 复位 |
| 演示轨迹 | `demo.html?vehicle=SUPER_HEAVY` / `?vehicle=STARSHIP`，另有 `&t=` 起播时刻、`&speed=` 倍速、`&night=1` 夜间。实看：待发、起飞、热分离、塔顶捕获、追踪捕获；飞船再入、腹部朝下下落、翻转、塔臂捕获 |
| 夜间模式 | 塔顶机位像素采样：台外地面 (102,112,86) → (10,16,13)，台面受泛光灯照 (121,109,102)，障碍灯饱和 |
| 帧率 / draw call | 见下表 |
| 全量测试 / `tsc` | 61 文件 950 项全过 / 零错误 |

帧率与 draw call 实测条件：Chrome，1920×813，DPR 1，`pnpm dev`。演示页不在生产构建里，开发模式的帧率是偏保守的口径；draw call 与生产构建一致。

| 场景 | 帧率 | P95 帧时 | draw call / 帧（最大） |
|---|---|---|---|
| 超重 · 发射台待发 · 追踪 1× | 60.0 | 17.4 ms | 264 |
| 超重 · 上升 · 追踪 4× | 60.0 | 17.5 ms | 250 |
| 超重 · 捕获 · 塔顶 1×（日 / 夜） | 60.0 | 17.3~17.4 ms | 216 / 215 |
| 超重 · 捕获 · 追踪 4× | 59.4 | 17.4 ms | 291 |
| 超重 · 捕获 · 分屏 | 60.0 | 17.4 ms | 427 |
| 飞船 · 再入 · 追踪 4× | 60.0 | 17.4 ms | 92 |
| 飞船 · 捕获 · 塔顶 / 发射台机位（日 / 夜） | 60.0 | 17.2~17.3 ms | 100~105 |

单视图最大 291（预算 450），分屏 427（预算 900）。33 台逐台尾焰没有超预算，§6.5 的按距离 LOD **未做**，留待 P2 真实剖面下再测。

**与 §6.1~§6.7 草图的偏离**

1. **渲染层用 `RenderSetup` 选箭型和场站**，不直接读 `SimConfig.vehicle`。
   - `render/renderSetup.ts` 定义 `{vehicle, site}`，`renderSetupFor(config)` 目前只映射猎鹰 9 号。
   - 演示页通过 `createRenderer(container, config, { setup })` 覆盖。
   - 理由：P1 时 `VehicleId` 还只有 `FALCON9`，不能为了渲染提前往 sim 的类型里塞箭型。P2/P3 加入 `SUPER_HEAVY` / `STARSHIP` 后只改这个映射。
2. **襟翼实际角走可选字段 `ActuatorState.flapActual?`**。猎鹰 9 号不写它，没有就按收起处理。P3 接上襟翼作动器后改成必填。
3. **浮动原点推迟到 P3**。
   - 实测：超重全程离塔不到 100 km，追踪相机下没有可见抖动。
   - three.js 的标准材质在 CPU 侧用双精度算 modelView，抖动只出现在用世界坐标采样的着色器里。
   - 真正需要它的只有 P3 飞船 EI 段，届时连同 §6.6 的 `uWorldOffset` 一起做，并补 5,000 km 外的抖动验收。
4. **相机只加了塔顶俯视（`TOWER`）**。塔下仰视由现有 `PAD` 机位覆盖；海滩远景、再入追踪在 P2/P3 有真实剖面时按需补。没有塔的场站选 `TOWER` 会回落到 `PAD`。主界面的 `TOWER` 按钮在 P2 接入任务选择时开放。
5. **演示轨迹沿用现有 `Phase` 名称**（`COAST` / `LANDING_BURN` / `TOUCHDOWN` 等）。超重和飞船专属阶段在 P2/P3 加入状态机后再换。
6. **捕获时的残余火苗与水汽未做**：要靠 P2 的捕获事件驱动，演示轨迹里没有这个事件。
7. **地球贴图改成经度可平铺噪声**（`textures.ts::tileableFbm`，周期 2、种子 41）。
   - 原因：球体北极在场景原点，经度接缝在 −X 子午线，正好落在飞船自西进场的航迹上，会出现一条笔直的色块分界。猎鹰 9 号最远只飞到 600 km 外，这个问题以前没暴露。
   - 新增接缝回归测试。
   - 种子从 23 换成 41，是为了陆地占比（7% → 21%）和高地色重新出现。
8. **不锈钢材质不做各向异性**。实看时各向异性高光会拉出一道贯穿箭体的亮条，改成粗糙度 0.34 的普通 PBR。

**遗留**

- F3 云层瓦片在 70 km 以上高空呈规则行列（看板 misc #e2vz），飞船再入画面能看到。
- 演示轨迹热分离后助推器会短暂越过飞船：关键帧缓动造成的，属于演示数据，P2 换成真实仿真后不存在。

## 7. P2 · 超重助推器塔臂回收

### 7.1 剖面

```
发射台起飞（33 台）
  → 程序转弯 + 重力转弯（复用 guidance/ascent.ts）
  → MECO：30 台关机，中心 3 台保持低节流
  → HOT_STAGING：飞船点火，约 1 s 后上面级质量移除
  → FLIP：中心 3 台带推力 + 摆动快速翻转
  → BOOSTBACK：13 台，落点瞄准塔旁偏置点（复用 guidance/boostback.ts）
  → COAST：滑行到稠密大气（无再入点火）
  → AERO_DESCENT：3 片栅格翼气动下降（复用 guidance/aeroDescent.ts 的配平前馈）
  → LANDING_BURN：13 台点火 → 切中心 3 台 → 末段横移进夹臂
  → CATCH：夹臂闭合，捕获销落上夹臂，关机，滑车下放到发射台
```

### 7.2 上升与主关机

- 复用现有上升制导，发射方位角 97°，程序转弯偏置角按超重重新整定。
- 发射台压紧：`padHold` 的高度判据从"站点高程"改为"站点高程 + 台面高度"（猎鹰 9 号台面高度为 0，P0 逐位不变）。
- MECO 判据复用回收推进剂预算的反向规划（`computeMecoPropellantBudget`），只改箭型参数。
- 期望结果：MECO 约在 T+150 s、65~75 km、1.5~1.6 km/s（[遥测] 量级），剩余推进剂 8~12 %。

### 7.3 热分离与翻转

- `MECO` 阶段：外环 20 台加中环 10 台关机，中心 3 台保持 40 % 节流。
  - `engineCounts` 规定从 33 只能降到 13 或 3。
  - 这里直接降到 3。
- `HOT_STAGING`：持续 [近似] 2 s。
  - 前 1 s 上面级仍挂着，飞船推力不进入助推器动力学：二级按现有处理，只当作把上面级"推走"。
  - 第 1 s 末移除上面级质量。
  - 再加一段 [近似] 的飞船尾焰冲击扰动力矩，持续 1 s，幅值可调，默认 0。先保证标称剖面跑通，作为鲁棒性工况再开。
- `FLIP`：超重靠 3 台机带推力摆动翻转，比猎鹰的冷气翻转快得多，约 10~15 s。
  - 现有 `flipCommand` 的节流通道够用，姿态环增益按超重惯量重整。

### 7.4 返场、滑行、气动下降

- **返场**：13 台，复用落点反解；目标是"塔旁偏置点"（§7.6.4），不是发射台中心。
- **滑行到气动下降**：超重不打再入点火。
  - 状态机在 `COAST` 下降段动压超过阈值（[近似] 2 kPa）时直接进入 `AERO_DESCENT`。
  - 判据由装配层注入，沿用 `StateMachineOptions` 的模式。
- **3 片栅格翼**：
  - 分配公式推广到 N 片：片 i 的方位角 φᵢ、偏角 δᵢ 产生的力矩是 δ 的线性函数 `M = B·δ`。
  - 分配取最小范数解 `δ = Bᵀ(BBᵀ)⁻¹·M_cmd`，饱和时整组等比缩放，与现在的 `scaleToLimit` 同一原则。
  - 4 片 X 形的 B 矩阵代入后，要与旧公式的差 < 1e-12（测试）。
  - 3 片时 BBᵀ 依然满秩，三轴都可控。
- **气动表**：9 m 直径、长径比 8（猎鹰是 11.6），压心更靠前、静不稳定度不同。
  - `dragCoefficient`、`centerOfPressureRatio` 给超重单独一张表 [近似]，用细长体经验曲线按长径比修正。
  - 配平前馈与气动正向模型共用（硬约束 3），不单独整定前馈。

### 7.5 着陆点火：13 → 3 台

结构与猎鹰 9 号的"3-1 模式"同构：

- 点火 13 台。
- 竖速降到切换速度 v_sw 后切中心 3 台。

点火高度二分的竖直反向积分加一段切换：

```
从捕获面（v = 末速目标）向上反向积分：
  3 台段：从 v_target 积到 v_sw
  13 台段：从 v_sw 积到当前竖速
→ 两段高度之和 = 点火高度
```

v_sw 取 [近似] 60 m/s，可调。Flight 5 在离地约 1 km 点火的量级作为合理性对照。

### 7.6 捕获：虚拟着陆面

#### 7.6.1 捕获面

捕获面高度：

```
h_c = 夹臂顶面高度 − 捕获销距箭底高度 = 100 − 65 = 35 m（相对站点地面）
```

捕获任务的目标点取发射台中心、海拔为"站点高程 + h_c"。ZEM/ZEV、`t_go` 求解、方向锥约束都按 `derived.enuPosition`（相对目标点）计算，目标点抬高后自然以捕获面为零点，**这部分着陆制导不改**。

#### 7.6.2 口径审计：终末高度

着陆链里有一组判据和反向积分以**海拔** `derived.altitude` 为高度、积分到海拔 0 为止（2026-10-16 核对）：

- `guidance/landing.ts:921`、`:1059`：点火高度反向积分与终端模式的高度入口。
- `sim/simulation.ts:408`：终末段把制导提到物理步频率的高度门限。
- `sim/simulation.ts:430`：点火锁存。

猎鹰 9 号现在就是"落到海拔 0"，没有用站点高程（RTLS 的 LZ-1 高程 3 m 在着陆链里不起作用）。所以**不能**直接把这些位置换成 `enuPosition.z`，否则 RTLS 终点抬高 3 m，金标准失效。

做法：`DerivedState` 新增 `terminalHeight`（终末高度），由任务决定口径：

| 任务 | `terminalHeight` |
|---|---|
| 猎鹰 9 号 RTLS / ASDS | `= derived.altitude`（同一个数，逐位不变） |
| 超重 / 飞船捕获 | `= derived.altitude − 捕获面海拔` |

上述四处统一改吃 `terminalHeight`。不属于终末高度语义的引用保持海拔：

- `guidance/aeroDescent.ts:168` 按高度查风场。
- `vehicle/stateMachine.ts` 的撞地检测：真地面，`altitude <= 0`。捕获任务另加"穿过捕获面"的检测。

P2-3 第一步就是这次审计：逐处写测试，确认猎鹰金标准逐位不变。

#### 7.6.3 TWR_min 跨过 1

§3.6 表明超重的 TWR_min 在 1 附近：

- **TWR_min > 1**：沿用现有点火高度二分，唯一解。
- **TWR_min ≤ 1**（能悬停）：二分的单调性前提不成立。改为"**减速到捕获面上方 Δh_hover 处的悬停点，再以恒定下沉速度缓降**"：
  - 点火高度按"在 Δh_hover 处速度减到 v_creep"求解。此时仍是单调问题，有唯一解。
  - 缓降段节流闭环跟踪 v_creep。
  - Δh_hover 取 [近似] 10 m，v_creep 取 1 m/s。
- 判据在每个制导周期按当前质量实时计算，**不在任务开始时一次定死**：推进剂消耗会让 TWR_min 在着陆段里从 > 1 变到 < 1。
- 测试：在两种情形之间扫干重（§3.6 表的四行），每一行都要得到 `CAUGHT`。

#### 7.6.4 末段偏置横移

真实做法是先瞄准塔外侧的偏置点，确认状态健康后再横移进夹臂；万一失效，箭体落在塔外而不是砸塔。

- 目标点在 `t_go > t_divert`（[近似] 8 s）之前取"捕获点 + 偏置矢量"。
  - 偏置矢量背离塔面 [近似] 25 m。
  - 之后切回捕获点。
- ZEM/ZEV 本身支持目标点跳变，但切换瞬间加速度指令会阶跃。目标点在 2 s 内线性过渡，避免方向锥约束瞬间饱和。
- 参数 `catchDivertOffset` 可设 0 关掉，P2 先在 0 下跑通，再打开整定。

### 7.7 夹臂机构逻辑（`sim/towerArms.ts`）

```
OPEN（张开待命，滑车在捕获高度）
  → 箭体进入捕获盒上方 10 m 内、竖速 < 5 m/s、横向偏差在盒内 → CLOSING
  → 3 s 后闭合到位 → CLOSED
  → 捕获销下落到夹臂顶面：给出判决，进入 CATCH 阶段，箭体关机并钉在滑车上
  → LOWERING：滑车以 1 m/s 下放，箭底落到发射台台面
```

- **闭合时机**：真实系统靠塔上的测量提前开始闭合。闭合太早会撞上还在横移的箭体，太晚则捕获销已经落过夹臂高度。
  判据只用可观测量（箭体位置与速度），不读制导内部量。
- **钉位**：捕获后把箭体的 r、v 钉到滑车上，做法同 `padHold`。姿态继续积分但加大阻尼，模拟夹臂约束。

### 7.8 捕获判决

在**捕获销到达夹臂顶面**那一刻判定（参数均为 [近似]，可调）：

| 判决 | 条件 |
|---|---|
| `TOWER_STRIKE` | 任意时刻箭体圆柱与塔身包围盒相交 |
| `ARM_STRIKE` | 夹臂闭合过程中，箭体圆柱与夹臂梁相交 |
| `MISSED_ARMS` | 到达捕获面时夹臂未闭合到位，或捕获销不在夹臂顶面范围内：闭合轴方向偏差 > 1.5 m，或沿臂方向偏差 > 4 m |
| `OUT_OF_FUEL` | 到达捕获面前推进剂耗尽 |
| `HARD_CATCH` | 竖速 2~4 m/s，或横速 1~2 m/s，或倾角 3°~6° |
| `CAUGHT` | 竖速 < 2 m/s、横速 < 1 m/s、倾角 < 3°、偏差在捕获范围内、夹臂已闭合 |

超出 `HARD_CATCH` 上限（竖速 > 4 m/s、横速 > 2 m/s 或倾角 > 6°）视为夹臂托不住、箭体脱落，记 `MISSED_ARMS` 并继续下落。判定顺序按表从上到下，先命中的为准。

碰撞检测用"箭体圆柱 vs 塔 / 夹臂的轴对齐盒"，每个物理步一次，开销可忽略。

### 7.9 UI

- **参数面板**："回收剖面"下拉改为"**任务**"下拉（§4.1 的 4 项）。
  - 切任务等价于现在切 `recoveryMode`：仿真自行重置，布景重建。
  - 箭型相关参数（干重、节流下限、推力偏差）的范围随任务变化。
  - 超重专有：`v_sw`、偏置横移开关与距离、捕获面高度。
- **发动机示意图**：`ui/engineDiagram.ts` 按 `spec.engineLayout` 画同心环，33 台和 9 台都由数据驱动，不再写死 9 台。
- **事件弧**：超重任务的阶段集合；标称时间在 P2 整定完成后回填 `nominalTimeline.ts`，同现有两个剖面的做法。
- **决策日志**：新增捕获相关的决策理由，例如"切换 3 台""偏置横移开始""夹臂闭合触发"。
- **状态栏**：终局显示捕获判决与捕获偏差（闭合轴 / 沿臂两个分量）。

### 7.10 验收

| 项 | 标准 |
|---|---|
| 标称 | 默认配置 `SH_CATCH` 判决 `CAUGHT` |
| 时间线合理性 | MECO、热分离、着陆点火、捕获时刻与 §3.6 参考时间线相差在 ±20 % 内 |
| TWR_min 两侧 | §7.6.3 的干重扫描四行全部 `CAUGHT` |
| 鲁棒性 | 风 10 m/s 且装订倍率 0.8、推力 ±3 %、干重 ±5 % 的组合下：无 `TOWER_STRIKE` / `ARM_STRIKE`，`CAUGHT` + `HARD_CATCH` 占比 ≥ 80 % |
| 回归 | 猎鹰 9 号金标准逐位不变 |
| 性能 | 4× 倍速下单帧物理耗时不超过现有猎鹰 9 号的 1.5 倍 |

## 8. P3 · 飞船再入塔臂回收

### 8.1 起点：再入界面

| 参数 | 默认值 | 标记 |
|---|---|---|
| EI 高度 | 120 km | [近似] |
| 惯性速度 | 7.8 km/s（约 275 km 低轨离轨后的量级） | [近似] |
| 航迹角 | −1.0° | [近似] |
| 进场航向 | 90°（自西向东） | [近似] |
| 质量 | 140 t（干重 120 + 着陆推进剂 20） | [近似] |
| 初始姿态 | 攻角 70°，倾侧 0°，迎风面朝下 | [近似] |

**EI 位置解算**（`sim/entryInterfacePlacement.ts`）：给定 EI 高度、速度、航迹角、航向，沿进场航向向西反推 EI 的经纬度，使标称再入（标称倾侧剖面）的落点正好在塔上。

- 结构与 `sim/droneShipPlacement.ts` 的不动点迭代相同，那份实现里"残差地板"的教训（docs/06 E70）直接适用：
  - 迭代只解到制导可吸收的精度（[近似] 50 km）。
  - 剩余偏差交给再入制导的倾侧调制。
- 量级预估：EI 到塔的航程约 4,000~6,000 km [估算]，由解算给出。
- 与 ASDS 的 `droneShipSolved` 同理，默认配置预解一次存成常量，参数面板提供"重新解算"按钮。

### 8.2 剖面

```
HYPERSONIC_ENTRY（EI → 约 Mach 3）
  攻角按马赫数排程：70° → 约 60°；倾侧角调制控制航程，倾侧反转控制横程
  峰值热流出现在约 70 km
→ BELLY_FLOP（约 Mach 3 → 翻转起始高度）
  攻角拉到约 90°，腹部朝下；襟翼保持姿态，小幅俯仰偏置产生升力修正落点
  逐渐接近 60~90 m/s 的终端速度
→ LANDING_FLIP（约 1 km 以下）
  3 台海平面机点火，发动机摆动 + 襟翼 + RCS 把箭体从水平翻到竖直，约 5 s
→ LANDING_BURN
  关 2 台留 1 台，ZEM/ZEV 到捕获面；单台机能悬停（TWR_min 0.78），末段悬停横移进夹臂
→ CATCH（判决与超重相同，§7.8；捕获面 h_c = 77 − 42 = 35 m）
```

时间量级：EI 到翻转约 17 分钟（§3.6）。

### 8.3 气动模型

飞船的气动与猎鹰 9 号、超重有本质差别，单独建模：

**攻角符号**

飞船不是轴对称体：隔热瓦在一侧，襟翼成对左右布置。

- 定义机体系 +Z 为"迎风面法线"（隔热瓦中心方位）。
- 攻角 α 取来流在 X-Z 平面内的夹角，**不折叠**，范围 [0, π]。
- 侧滑角 β 为来流相对 X-Z 平面的偏离。

猎鹰 9 号与超重继续用现在的折叠攻角（P0 不动）。

**机身法向力：补横流项**

现有细长体公式 `2·sinα·cosα` 在 90° 归零，腹部朝下时法向力为零，物理上错误。飞船改用 Allen-Perkins 形式：

```
C_N(α) = sin(2α)·cos(α/2) + η·C_dc·(A_p / S_ref)·sin²α
```

- A_p 为侧投影面积（约 9 × 52 m²）。
- 横流阻力系数 C_dc 取 1.2，修正系数 η 取 0.65 [近似]。
- 高超声速段 C_dc 按改进牛顿流理论取驻点压力系数 C_p,max ≈ 1.84，并在 Mach 2~5 之间与亚声速值平滑过渡。

**升阻比合理性对照**：用 §3.3 的几何算出 60°~70° 攻角时的 L/D，验收区间为 0.3~0.5。

> 这个区间来自 NASASpaceflight 论坛的分析估算，不是官方数据，只用作量级检查。

**襟翼**：每片按平板处理。

- 法向力：

  ```
  F = q̄·S_f·C_Nf(α_f)
  ```

  - α_f 是襟翼平面相对来流的有效迎角，由箭体攻角和襟翼偏转合成。
  - 高超声速用牛顿流 `C_Nf = 2·sin²α_f`。
  - 亚声速用平板 `C_Nf ≈ 1.2·sin α_f`。
- 力作用在襟翼面积中心，对质心取矩。
- 前后襟翼差动 → 俯仰，左右差动 → 滚转，对角差动 → 偏航。
- 襟翼"收起"（贴合箱体）时迎风面积小，所以**偏转方向与力矩不是线性关系，且不能产生反向力**，只能"多露"或"少露"。

**襟翼分配**（`control/allocation.ts`）：

- 不能用栅格翼那种线性伪逆，因为每片偏角有 [0, 90°] 的硬边界，力只能单向增加。
- 做法：在当前配平偏角附近线性化，用带边界的最小二乘求解 4 片增量。4 个变量、3 个力矩，用投影梯度迭代十几步即可。
- 饱和残差交给 RCS，与现有"栅格翼饱和残差转 RCS"同一套路。

**同一处答案**：上述气动力与襟翼力矩只在 `vehicle/aeroModel.ts` 写一份，物理正向、控制分配、制导前馈共用（硬约束 3）。

### 8.4 再入制导（`guidance/entryGuidance.ts`）

- **纵程**：数值预测-校正。
  - 每个制导周期用 3 自由度质点模型，按当前倾侧角幅值 |σ| 积分到下落段交接条件（Mach 3 或 30 km）。
  - 比较预测落点与目标的纵程差，用割线法修正 |σ|。
  - 积分器复用 `guidance/predictor.ts` 的弹道预报设施，步长 1 s，单次预测约 600 步。按 10 Hz、3 次迭代算，开销可接受，P3 实测确认。
- **横程**：倾侧反转。横程误差超过随速度收窄的走廊边界时，倾侧角符号翻转。
- **攻角**：开环排程（70° → 60°）+ 襟翼闭环跟踪。
- **执行**：倾侧角指令由姿态环执行，内环靠襟翼与 RCS 产生滚转力矩。

### 8.5 热环境（`physics/heating.ts`）

- 驻点热流按 Sutton-Graves 公式：`q̇ = 1.7415e-4 · √(ρ / R_n) · v³`（W/m²）。等效驻点半径 R_n 取 [近似] 4.5 m（迎风面曲率半径）。
- 积分得总热载，作为遥测输出，并驱动 §6.4 的等离子辉光。
- **不作为失效判据**（非目标），只在 UI 上标出峰值。
- 合理性对照：峰值出现在 65~75 km，峰值过载 1.5~3 g [近似]。

### 8.6 腹部朝下下落段（`guidance/bellyFlop.ts`）

- 攻角保持 80°~90°，用 ±10° 的俯仰偏置和倾侧产生小升力，修正落点到偏置点（§7.6.4 同样的塔外偏置）。
- 落点预报复用 `predictor.ts`。
- 襟翼承担全部姿态控制；RCS 只补饱和残差。

### 8.7 翻转与点火（`guidance/landingFlip.ts`）

翻转是本方案非线性最强的一段：箭体从约 90° 攻角（水平）转到 0°（竖直、箭尾向下），同时 3 台机点火减速。

- **翻转剖面**：规定俯仰角随时间的平滑剖面（五次多项式，起止角速度与角加速度为零），时长 T_flip 取 [近似] 5 s。
  - 姿态环跟踪这条剖面，控制力来自发动机摆动、襟翼、RCS 三者合成。
  - 分配顺序：发动机摆动优先，襟翼其次，RCS 补残差。
- **翻转起始高度**：结构与点火高度二分相同，作为唯一解问题求解：
  - 在预报器里模拟"翻转剖面 + 点火 + 单台机着陆"，求使箭体到达捕获面时速度为末速目标的起始高度。
  - 翻转中的轨迹用 3 自由度近似（推力方向按剖面给定），预报精度不足的部分由着陆段 ZEM/ZEV 吸收。
- **关机切换**：翻转结束、姿态误差 < 5° 且竖速 < 切换速度时关 2 台，留中心 1 台。
  - 单台机没有滚转控制能力，滚转全部交给 RCS。
- **单台机悬停横移**：TWR_min 0.78 < 1，走 §7.6.3 的悬停分支：先停到捕获点外侧偏置点上方，再横移、缓降。

### 8.8 验收

| 项 | 标准 |
|---|---|
| 标称 | 默认配置 `SHIP_CATCH` 判决 `CAUGHT` |
| 时长 | EI 到翻转 17 分钟 ±20 % |
| 再入合理性 | L/D 0.3~0.5（60°~70° 攻角）；峰值热流在 65~75 km；峰值过载 1.5~3 g；下落段终端速度 60~90 m/s |
| 气动单测 | C_N 在 90° 攻角时不为零；攻角符号翻转（背风面朝下）时力矩符号正确；襟翼收起时力不反向 |
| EI 散布鲁棒性 | 航迹角 ±0.1°、速度 ±20 m/s、大气密度 ±10 % 的组合下，无撞塔，`CAUGHT` + `HARD_CATCH` ≥ 70 % |
| 回归 | 猎鹰 9 号金标准逐位不变；超重标称 `CAUGHT` 不变 |
| 渲染 | 浮动原点验收（§6.6）；4× 倍速跑完 17 分钟无截断 |

## 9. 性能预算

| 项 | 预算 | 说明 |
|---|---|---|
| 物理步 | 200 Hz 不变 | 飞船任务约 1,100 s，4× 倍速下每帧约 13 步 |
| 再入预测-校正 | 每制导周期 < 2 ms | 超出就把预测步长放到 2 s 或降为 5 Hz |
| 翻转起始高度二分 | 每制导周期 < 2 ms | 只在下落段末段启用 |
| draw call | 单视图 ≤ 450，分屏 ≤ 900 | 塔桁架 InstancedMesh；33 台尾焰 LOD |
| 三角形 | 单视图 ≤ 0.6 M | 现在 0.2 M |
| 贴图 | 新增 DataTexture 总量 ≤ 24 MB | 六边形瓦、不锈钢、桁架 |

## 10. 测试与验收总表

| 阶段 | 新增测试 | 关键断言 |
|---|---|---|
| P0 | `sim/golden.test.ts` | 猎鹰 9 号 RTLS / ASDS 全精度逐位 |
| P0 | `vehicle/spec.test.ts` | 三个 spec 的起飞推重比、TWR_min 表与 §3.6 一致 |
| P1 | `render/starbase.test.ts` | §6.1 几何不变量；夹臂闭合间隙；底面不低于地面 |
| P1 | `render/superHeavy.test.ts`、`render/starship.test.ts` | 箭底原点、捕获销高度、发动机挂点数量（33 / 6）、襟翼铰轴 |
| P1 | `sim/towerArms.test.ts` | 闭合时间、速率限幅、暂停冻结 |
| P2 | `vehicle/gridfin.test.ts` 扩展 | N 片分配：4 片与旧公式差 < 1e-12；3 片三轴满秩 |
| P2 | `guidance/landing.test.ts` 扩展 | 捕获面口径；TWR_min 两侧的点火解；13 → 3 切换的点火高度 |
| P2 | `vehicle/stateMachine.test.ts` 扩展 | 超重转移表；捕获判决表每一行 |
| P2 | `sim/superHeavyCatch.test.ts` | 端到端标称 `CAUGHT`；干重扫描；鲁棒性矩阵 |
| P3 | `vehicle/aeroModel.test.ts` 扩展 | 横流项、攻角符号、襟翼单向力、L/D 区间 |
| P3 | `physics/heating.test.ts` | Sutton-Graves 公式值与手算一致 |
| P3 | `guidance/entryGuidance.test.ts` | 预测-校正收敛；倾侧反转触发 |
| P3 | `sim/entryInterfacePlacement.test.ts` | 解算残差 < 50 km |
| P3 | `sim/shipCatch.test.ts` | 端到端标称 `CAUGHT`；EI 散布鲁棒性 |

端到端长测试（飞船约 1,100 s 仿真）若单条超过 vitest 默认超时，按 docs/12 里 `textures.test.ts` 的先例处理：缩小规模或单独标记，**不调大全局超时**。

## 11. 风险登记

| 编号 | 风险 | 影响 | 应对 |
|---|---|---|---|
| R1 | P0 重构破坏逐位一致 | 高：猎鹰 9 号已整定的结果全部作废 | 金标准测试先行；逐层迁移逐层跑；只换取值来源不整理公式 |
| R2 | 超重整定周期失控（参照 docs/06 共 75 条问题，大半是整定） | 高：P2 工期不可预估 | 先关掉偏置横移和尾焰扰动跑通标称；每次整定在 docs/06 记一条，按 E 编号续写 |
| R3 | TWR_min 跨 1 导致点火解切换时跳变 | 中：着陆段制导指令突变 | 两个分支在 TWR_min = 1 附近用同一个"悬停点高度 → 0"的连续过渡；单测扫 TWR_min 0.9~1.3 |
| R4 | 飞船翻转段预报精度不足 | 高：翻转起始高度解不准，末段推进剂不够 | 余量 9 t（§3.6）；ZEM/ZEV 吸收残差；必要时把翻转剖面时长作为第二个求解变量 |
| R5 | 襟翼单向力分配不收敛或频繁饱和 | 中：再入姿态失控 | 投影梯度带迭代上限；饱和残差转 RCS；RCS 推力留足余量 |
| R6 | 86~120 km 大气外推误差 | 低：EI 初段减速偏差 | EI 解算与倾侧调制会吸收；在 docs/06 列为已知局限 |
| R7 | 33 台尾焰与塔桁架拖垮帧率 | 中 | LOD + InstancedMesh；P1 先测预算再加细节 |
| R8 | 浮动原点改动影响现有着色器 | 中：猎鹰 9 号画面回归 | 所有世界坐标采样统一走 `uWorldOffset`；像素采样对比改前改后 |
| R9 | 公开参数在实施期间继续变化 | 低 | 参数集中在 spec，改数值不改结构；本文 §3 标注取值时间 |
| R10 | 真实捕获数据稀缺（飞船至今未做过塔臂捕获） | 低：判决阈值只能估 | 阈值全部可调，判决表标 [近似] |

## 12. 实施计划

整体是一个大型任务，P0 → P1 → P2 → P3 串行；P1 与 P0 之间没有代码依赖，可以在 P0 完成前先做外观部分。
每期结束都单独跑一次质量门禁并提交（提交须用户指示），在 docs/06 写进度快照。

```
任务列表：
  ● [已完成] P0-1 金标准测试（RTLS / ASDS 全精度） → 验证：新测试在重构前通过
  ● [已完成] P0-2 VehicleSpec 接口 + FALCON9_SPEC → 验证：数值与 falcon9.ts 逐项相同（测试）
  ● [已完成] P0-3 逐层迁移 vehicle → physics → control → guidance → sim → ui → 验证：每层迁完金标准逐位 + 全量测试
  ● [已完成] P0-4 发动机台数类型放开 + 非法台数校验 → 验证：tsc 无错；非法台数抛错的单测
  ● [已完成] P0-5 删除 FALCON9 别名 → 验证：grep 无残留；构建通过
  ● [已完成] P1-1 星舰基地岸线 + 发射台 + 塔 + 夹臂 + 滑车 → 验证：几何不变量测试；截图构图 + 像素采样
  ● [已完成] P1-2 towerArms 运动学 + CatchMechanismState 接入渲染 → 验证：单测；演示轨迹下夹臂开合正确
  ● [已完成] P1-3 超重模型 + 甲烷尾焰（33 台 LOD 未做，draw call 未超预算，见 §6.8） → 验证：挂点测试；帧率与 draw call 预算
  ● [已完成] P1-4 飞船模型 + 六边形瓦贴图 + 襟翼 + 等离子辉光（演示值） → 验证：挂点 / 铰轴测试；截图构图
  ◐ [部分完成] P1-5 塔顶相机已做；浮动原点推迟到 P3（见 §6.8） → 验证：5,000 km 外抖动 < 1 mm；猎鹰画面像素不变
  ● [已完成] P1-6 夜间模式接入星舰基地 → 验证：切换不重编译材质；像素采样
  ○ [待处理] P2-1 SUPER_HEAVY_SPEC + 气动表 + 3 片栅格翼 N 片分配 → 验证：spec 测试；4 片差 < 1e-12
  ○ [待处理] P2-2 任务选择 + 超重状态机转移表 + 热分离 → 验证：状态机单测；上升段跑到 BOOSTBACK
  ○ [待处理] P2-3 捕获面 + 高度口径审计 + 13 → 3 切换点火解 → 验证：landing 单测；猎鹰金标准不变
  ○ [待处理] P2-4 TWR_min ≤ 1 悬停分支 → 验证：干重扫描四行
  ○ [待处理] P2-5 towerArms 闭合逻辑 + 捕获判决 + 捕获后钉位 → 验证：判决表单测；端到端标称 CAUGHT
  ○ [待处理] P2-6 末段偏置横移 → 验证：偏置开关两种设置下都 CAUGHT
  ○ [待处理] P2-7 UI：任务下拉、33 台示意图、事件弧、标称时间回填 → 验证：UI 单测；浏览器实测
  ○ [待处理] P2-8 鲁棒性矩阵 + 帧率实测 + docs/06 进度快照 → 验证：§7.10 全部指标
  ○ [待处理] P3-1 STARSHIP_SPEC + 带迎风面的气动模型 + 襟翼 → 验证：§8.8 气动单测
  ○ [待处理] P3-2 热流模型 + 等离子辉光接真实热流 → 验证：heating 单测；峰值高度区间
  ○ [待处理] P3-3 EI 初态 + EI 位置解算 → 验证：解算残差 < 50 km
  ○ [待处理] P3-4 再入预测-校正 + 倾侧反转 → 验证：entryGuidance 单测；落点交接误差
  ○ [待处理] P3-5 下落段落点控制 → 验证：下落段终端速度区间；交接落点误差
  ○ [待处理] P3-6 翻转剖面 + 翻转起始高度求解 + 关机切换 → 验证：翻转段姿态误差；末段余料 > 0
  ○ [待处理] P3-7 端到端标称 + EI 散布鲁棒性 + 帧率 + 文档收尾 → 验证：§8.8 全部指标
```

**规模估计**（代码 + 测试，不含整定迭代）：

| 期 | 估计 |
|---|---|
| P0 | 约 800~1,200 行改动（大部分是机械替换） |
| P1 | 约 2,500 行 |
| P2 | 约 1,500 行 |
| P3 | 约 2,500 行 |

P2、P3 的整定迭代是工期的主要不确定项（R2）。

**看板**：方案确认后在 kanban-hub 新建特性容器 F4，按上面的 TODO 建任务。

## 13. 待确认事项

以下取值已按"最新公开参数、不必精确"的原则先定了默认值。如有偏好，在实施前改：

1. **Raptor 3 推力**：取 250 tf（飞行额定口径），280 tf 作为敏感性工况。若想按 SpaceX 性能卡取 280 tf，起飞推重比会到 1.64。
2. **超重干重 250 t**：直接决定捕获时 TWR_min 落在 1 的哪一侧（§3.6）。
3. **飞船进场方向**：默认自西向东经墨西哥上空。
4. **末段偏置横移**：P2 默认开启，还是只作为可选项？
5. **P1 的排序**：先做外观（可以较早看到星舰和塔），还是 P0 重构完再做？本文默认 P0 先行，P1 可并行插入。

## 附录 A · 参数来源（2026-10 查阅）

- [SpaceX Super Heavy — Wikipedia](https://en.wikipedia.org/wiki/SpaceX_Super_Heavy)：Block 1/2 与 Block 3 尺寸、推进剂、干重
- [SpaceX Starship (spacecraft) — Wikipedia](https://en.wikipedia.org/wiki/SpaceX_Starship_(spacecraft))：飞船干重历史口径
- [SpaceX Starship — Wikipedia](https://en.wikipedia.org/wiki/SpaceX_Starship)：系统概况、推进剂另一口径
- [SpaceX Raptor — Wikipedia](https://en.wikipedia.org/wiki/SpaceX_Raptor)：Raptor 3 推力、比冲、节流范围
- [SpaceX Reveals Raptor 3 Engine and Specifications — NextBigFuture (2024-08)](https://www.nextbigfuture.com/2024/08/spacex-reveals-raptor-3-engine-and-specifications.html)：SpaceX 性能卡 280 tf / 350 s / 1,525 kg
- [SpaceX Debuts Starship V3 — SatNews (2026-05-14)](https://satnews.com/2026/05/14/spacex-debuts-starship-v3-redefining-heavy-lift-launch-capability/)：V3 改动、Raptor 3 推力另一口径
- [Detailed Review of Starship V3 — NewSpaceEconomy (2026-04-16)](https://newspaceeconomy.ca/2026/04/16/detailed-review-of-starship-v3/)：V3 全高 124.4 m、起飞质量约 5,300 t、3 片栅格翼
- [SpaceX unveils sweeping Starship V3 upgrades — Teslarati](https://www.teslarati.com/spacex-unveils-sweeping-starship-v3-upgrades-ahead-may-19-launch/)：V3 襟翼作动器、后段改动
- [Starship flight test 7 — Wikipedia](https://en.wikipedia.org/wiki/Starship_flight_test_7)：助推器时间线
- [Starship/Super Heavy Flight 5 — Everyday Astronaut](https://everydayastronaut.com/starship-super-heavy-flight-5/)：Flight 5 计划时间线（含飞船再入与翻转时刻）
- [SpaceX Catches a Super Heavy Booster During a Milestone Flight 5 — NASASpaceFlight (2024-10)](https://www.nasaspaceflight.com/2024/10/starship-flight-5-catch/)：13 台点火、切 3 台、约 1 km 点火高度
- [How Mechazilla Caught SpaceX's Super Heavy Booster — iTechGuides](https://www.itechguides.com/how-spacexs-mechazilla-caught-the-super-heavy-booster-during-starship-flight-5/)：146 m 塔高、捕获销位置
- [SpaceX Targets First Starship Upper Stage Tower Catch for Flight 14 — SatNews (2026-07-25)](https://satnews.com/2026/07/25/spacex-targets-first-starship-upper-stage-tower-catch-for-flight-14/)、[Tesla Oracle (2026-09-03)](https://www.teslaoracle.com/2026/09/03/the-faa-approves-landing-catch-of-starship-in-flight-14/)：飞船塔臂捕获计划与推迟
- [Starship Flight 14 — Starship Wiki（非官方）](https://starship-spacex.fandom.com/wiki/Starship_Flight_14)：Flight 14（2026-09-28）入轨、Ship 41 长 52 m
- [Fix Starship OLP-2 trajectories — GitHub PR](https://github.com/hwpaige/launch-summary-api/pull/8)：OLP-2 坐标（Launch Library 数据）
- [Mission design for point-to-point passenger transport with reusable launch vehicles — CEAS Space Journal](https://link.springer.com/article/10.1007/s12567-023-00498-9)：再入初态 80 km / 7.4 km/s、70° 攻角
- [Performance and characteristics analysis on the Starship aerodynamic config — NASASpaceflight 论坛](https://forum.nasaspaceflight.com/index.php?topic=56619.0)：60°~70° 攻角 L/D 0.3~0.5（非官方估算）
- [3DoF simulation model … Starship-like atmospheric reentry vehicle — EUCASS 2019](https://www.researchgate.net/publication/334611503_3DoF_simulation_model_and_specific_aerodynamic_control_capabilities_for_a_SpaceX's_Starship-like_atmospheric_reentry_vehicle)：襟翼可支持到 90° 攻角稳定飞行

实施开始时把以上条目登记进 docs/07，并按 docs/07 的惯例补核验状态。
