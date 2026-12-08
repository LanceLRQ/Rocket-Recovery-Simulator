# 17 · 新谢泼德（New Shepard）亚轨道双体回收与通用降落伞方案

> 状态：**已完成**（2026-12-08 交付，基于分支 `feat/new-glenn` 合并推进，覆盖 `NS_SUBORBITAL` 亚轨道推进模块垂直回收 + 载人舱降落伞双体伴飞）。
>
> 已定取舍（用户确认）：
> 1. **双体伴飞 + 可复用降落伞（方案 B）**：推进模块（Propulsion Module）为主控 6-DOF 载具，完成亚轨道 VTVL（全程尾朝下、无翻转、无返场/再入点火、环形翼 + 8 片气动减速板 + 4 片可动尾翼 + 单台 BE-3PM 深度节流软着陆）；分离后的**载人舱（Crew Capsule）**作为伴随体独立积分并采用**通用可复用降落伞引擎 `src/physics/parachute.ts`**（2 具减速伞 + 3 具主伞 + 落地前反推气垫）软着陆西德州沙漠。该降落伞模块按行星无关接口设计，后续可直接复用于 `MARS_EDL` 火星着陆任务。
> 2. **导演视角与双体聚焦**：仿照重型猎鹰（`docs/15`）的 `DIRECTOR` 导播机位（主画面 + 可点击互换画中画 PiP + 精简双目标切换条）。推进模块先于 T+7:25 着陆后仿真不中断，约 5 s 后导播自动切主画面追拍载人舱开伞飘降与触地反推气垫扬尘，直至双体全部着陆。
> 3. **末端着陆动作**：单台 BE-3PM 深度节流（18% 下限，`minLandingTWR < 1.0`）直接连续减速对中软着陆（紧凑利落，最后几米收至 ~2 m/s 落坪，不刻意长悬停）。
> 4. **分工策略**：
>    - **阶段 1（程序逻辑 · `gpt-6.2-sol` / `max`）**：通用降落伞物理引擎（`src/physics/parachute.ts`）、氢氧推进剂类型扩展、新谢泼德规格与气动减速板物理、亚轨道状态机/上升/末端着陆制导、载人舱伴随仿真与回放、导播视角逻辑、声学与 UI/大厅接入、全量单元测试与闭环校准。
>    - **阶段 2（三维建模与资产 · `gpt-6.2-astra` / `xhigh`）**：液氧液氢（`HYDROGEN`）尾焰与起飞白雾、新谢泼德推进模块程序化建模（环形翼 + 8 片外翻减速板 + 4 楔形翼 + 4 可动尾翼 + 4 内置展开腿 + BE-3PM 喷口）、可复用降落伞伞衣/伞绳网格与大窗载人舱、西德州 Launch Site One（Corn Ranch）发射台与羽毛着陆坪、矢量剪影 SVG。

---

## 1. 硬约束（违反任一条均不通过验收）

1. **既有 7 款地球火箭 + 天问二号零回归**：`F9_RTLS`、`F9_ASDS`、`FH_*`、`SH_CATCH`、`SHIP_CATCH`、`ZQ3_*`、`CZ10B_NET_CATCH`、`NG_ASDS`、`TW2_*` 的仿真与全部测试（尤其 `src/sim/golden.test.ts`）必须 100% 通过，猎鹰 9 号金标准逐位不变，重型猎鹰三体与导播逻辑不得退化。
2. **依赖矩阵不动**（`docs/04 §8`）：
   - `src/guidance/` 与 `src/control/` **不得导入 `src/physics/`**；
   - `src/render/` **不得导入 `src/physics/`、`src/guidance/` 或 `src/sim/`**；
   - `src/vehicle/stateMachine.ts` 不反向依赖 `src/guidance/`；
   - `src/physics/parachute.ts` 仅依赖 `@/types` 与 `@/core/`，不导入任何具体箭型或地球专属常量，保证火星 `MARS_EDL` 零改动复用。
3. **确定性与 Node 单测友好**：
   - 仿真、降落伞动力学与渲染程序化纹理/粒子严禁使用 `Math.random()` 或墙钟时间；
   - 程序化贴图保持纯 `DataTexture` / 无 DOM 依赖回退，`vitest` 在纯 Node 环境下全部直接通过。
4. **双体全链路闭环实测达标**：
   - **推进模块**完整经历 `PRELAUNCH → LIFTOFF → PITCH_KICK → GRAVITY_TURN → MECO → SEPARATION → COAST（Apogee 100–112 km）→ AERO_DESCENT（8 片减速板展开）→ LANDING_BURN → LEG_DEPLOY → TOUCHDOWN`，最终判定 `SUCCESS`；
   - 推进模块标称无风触地指标：水平误差 `< 2.5 m`（目标 `< 1.0 m`）、垂速 `< 2.5 m/s`、横速 `< 0.5 m/s`、倾角 `< 2.0°`、不倾覆、着陆后有合理推进剂余量；
   - **载人舱**同步伴飞完整经历 `ATTACHED → COASTING → DROGUE_DESCENT → MAIN_CHUTE_DESCENT → RETRO_CUSHION → TOUCHDOWN`，最终判定 `SUCCESS`，主伞稳态垂速 `~6–8 m/s`，反推气垫触发后触地垂速 `< 2.0 m/s`，最终总任务时长约 `~600–660 s`（约 10–11 分钟）。

---

## 2. 新谢泼德参数表（`src/vehicle/newShepard.ts`）

### 2.1 总体尺度与质量预算

> 勘误说明：公开网络常见将 `~75,000 lb（≈ 34 t）` 误抄为 `75,000 kg` 的错误数据；单台 BE-3PM 满推力 490 kN（49.96 tf）若托举 75 t 起飞推重比仅 0.66，物理上不可离地。以下参数严格以 Blue Origin 官方 BE-3PM 推力、2013 年 FAA 西德州补充环评（Supplemental EA：推进模块空重 `20,000–30,000 lb = 9.1–13.6 t`、LOX `30,000–45,000 lb` + LH₂ `7,000–15,000 lb` 合计推进剂 `16.8–27.2 t`）、灰机卫星百科与齐奥尔科夫斯基火箭方程闭环反演校核得出。

| 参数 | 建模取值 | 来源 / 核验 | 标记 |
|---|---|---|---|
| `id` / `MissionId` | `'NEW_SHEPARD'` / `'NS_SUBORBITAL'` | 本方案契约 | — |
| 推进剂类型 | `'HYDROGEN'`（LOX / LH₂） | Blue Origin 官方 / 灰机百科 | `[官方]` |
| 全箭总长 `totalLength` | **18.5 m** | Blue Origin / 公开测绘（约 18–19.2 m） | `[官方/估算]` |
| 推进模块长度 `length` | **14.5 m** | 扣减载人舱 ~4.0 m | `[估算]` |
| 推进模块直径 `diameter` | **3.7 m**（顶部环形翼外径 ~4.2 m） | Blue Origin / 灰机百科 | `[官方/估算]` |
| 载人舱底径 `fairingDiameter` | **3.8 m**（容积 `15 m³`） | Blue Origin 官方 | `[官方]` |
| 气动参考面积 `refArea` | `π × 1.85² = 10.7521 m²` | 由 Ø 3.7 m 导出 | `[官方]` |
| 推进模块推进剂 `propellantMass` | **23,500 kg** | 落于 FAA 2013 EA 区间 `16.8–27.2 t` 中央 | `[估算]` |
| 推进模块干重 `dryMass` | **9,500 kg** | 落于 FAA 2013 EA 区间 `9.1–13.6 t` 且保证 88 kN 下 `minLandingTWR < 1` | `[估算]` |
| 贮箱布局 `tank` | `{ bottomOffset: 2.0, lengthRatio: 0.68 }` | 底部为 BE-3PM 与着陆腿舱，顶部为环形翼与级间适配环 | `[近似]` |
| 载人舱（分离级）`upperStage` | `{ thrustVacuum: 0, ispVacuum: 0, propellantMass: 0, dryMass: 4_500 }` | 分离后无主推进，转为伴随载人舱独立动力学 | `[估算]` |
| 附加净载荷 `payloadMass` | **0 kg**（已计入载人舱干重；起飞总重 **37,500 kg**） | 起飞推重比 `490 / (37.5 × 9.80665) = 1.332` | `[估算]` |

> 物理自洽复核：满推力 490 kN、SL 比冲 315 s 时满流率 ~158.6 kg/s；在 3g 载人过载限幅下平均节流 ~90%，约 **140 s** 消耗 ~21.2 t 推进剂进入 MECO（剩 ~2.3 t 着陆燃料），MECO 高度 ~55–60 km、速度 ~1,000 m/s（Mach 3+），惯性滑行最高点 **Apogee ~105–108 km**，完全吻合 NS 真实遥测。

### 2.2 推进系统（1 × BE-3PM）

| 参数 | 建模取值 | 来源 / 核验 | 标记 |
|---|---|---|---|
| 发动机总数 / 排布 | **1 台**，`[{ radius: 0, count: 1 }]`（中心单机） | Blue Origin 官方 | `[官方]` |
| 可摆动且复燃喷口 | **1 台**（索引 `[0]`） | Blue Origin 官方 | `[官方]` |
| 单台海平面推力 `thrustSeaLevel` | **490,000 N**（110,000 lbf） | Blue Origin 官方 / 灰机百科 | `[官方]` |
| 单台真空推力 `thrustVacuum` | **580,000 N**（按低面积比海平面喷管估算） | 工程推算 | `[估算]` |
| 比冲 `ispSeaLevel` / `ispVacuum` | **315 s / 385 s** | 氢氧抽气循环海平面机估算（低于真空型 BE-3U 的 445 s） | `[估算]` |
| 节流下限 `throttleMin` | **0.18**（最低 **88.2 kN** ≈ 20,000 lbf，5.5:1 深度节流） | Blue Origin 官方 | `[官方]` |
| `engineCounts` / `engineUsage` | `[1]`；`{ ascent: 1, flip: 1, boostback: 1, entry: 1, landingLow: 1, landingHigh: 1 }` | 单机全程起飞与着陆 | `[官方]` |
| TVC 摆角 / 速率 / 滞后 | `gimbalMax: 6°`, `gimbalRate: 14°/s`, `gimbalTau: 0.05 s` | 紧凑箭体敏捷摆动近似 | `[近似]` |
| 节流滞后 / 速率 / 启停延迟 | `throttleTau: 0.10 s`, `throttleRate: 1.5 /s`, `ignitionDelay: 0.45 s`, `shutdownDelay: 0.25 s` | 深度节流抽气循环机近似 | `[近似]` |

- **单机着陆最小推重比验证**：
  - 干重 `9,500 kg` + 着陆余料 `600 kg` = `10,100 kg`（重力 `99.05 kN`）；
  - 单台 BE-3PM 最低推力 `490 × 0.18 = 88.2 kN` → **`minLandingTWR ≈ 0.890 < 1.0`**；
  - 悬停平衡油门约 **`20.2%`**，可直接平滑刹停、微调对中并以 ~2 m/s 触地。

### 2.3 气动控制面、减速板、着陆腿与 RCS

| 部件 | 建模取值 | 物理与渲染说明 | 标记 |
|---|---|---|---|
| 底部 4 片可动尾翼舵面（映射至 `gridFin`） | `count: 4`, `area: 1.35 m²`, `maxDeflect: 20°`, `rate: 35°/s`, `armFromCoM: 5.2 m`, `deployDuration: 0.1 s`（常驻外露）, `liftSlope: 2.8`, `dragCoefficient: 0.15` | 穿越高空侧风并把推进模块精确引导至着陆坪正上方 1,500 m 窗口 | `[估算/近似]` |
| 顶部环形翼 + 8 片气动减速板（`dragBrakes`） | `count: 8`, `extraDragCoefficient: 1.45`, `deployDuration: 2.5 s` | 环形翼使尾朝下再入压心明显位于质心上方（`xcpRatio ≈ 0.64–0.68`），实现羽毛球式被动静稳定；再入下降穿越 `~20 km AGL` / 动压回升后 8 片减速板外翻展开，轴向阻力翻倍以上，终速砍半至 `~130–160 m/s` | `[官方/近似]` |
| 4 条液压着陆腿 `landingLegs` | `count: 4`, `span: 7.8 m`, `deployDuration: 3.5 s`, `extraDragCoefficient: 0.12` | 内藏于推进模块底部，着陆末段由舱门弹出展开；4 腿沿用标准 `span / 2 / Math.SQRT2` 倾覆半宽 | `[官方/近似]` |
| RCS 姿控 `rcs` | `thrustPerCluster: 450 N`, `propellantMass: 120 kg`, `isp: 75 s`, `deadband: 0.5°`, `armFromCoM: 6.5 m` | 高空稀薄大气中保持垂直姿态，无 180° 大翻转，消耗极低 | `[近似]` |

### 2.4 气动系数表（`aero`，工程近似）

```ts
aero: {
  cdMach:  [0,    0.6,  0.8,  1.0,  1.5,  2.0,  3.5,  5.0],
  cdValue: [0.95, 0.98, 1.18, 1.48, 1.32, 1.12, 0.95, 0.88],
  cnScale: [1.30, 1.32, 1.36, 1.34, 1.38, 1.36, 1.30, 1.25],
  xcpMach:  [0,    0.8,  1.0,  1.2,  2.0,  5.0],
  // 顶部大型环形翼 + 上部楔形翼将压心高高拉向箭体前段（距底 64%~68%），尾朝下再入天然静稳定
  xcpRatio: [0.65, 0.65, 0.68, 0.67, 0.65, 0.63],
}
```

### 2.5 新增地理站点（`src/core/sites.ts`）

- **`CORN_RANCH_LP`（Launch Site One 发射台）**：
  - `name: 'Corn Ranch LP'`，`latitude: 31.4229`，`longitude: -104.7571`，`elevation: 1120`，`surfaceElevation: 1120`，`biome: 'west_texas_desert'` `[官方/卫星图]`。
- **`CORN_RANCH_LZ`（Booster 着陆坪，发射台正北约 3.21 km / 2 miles）**：
  - `name: 'Corn Ranch LZ'`，`latitude: 31.4518`，`longitude: -104.7571`，`elevation: 1120`，`surfaceElevation: 1120`，`biome: 'west_texas_desert'`，`padShape: 'circle'`（默认圆形坪，半径 22 m） `[官方/卫星图]`。

---

## 3. 通用可复用降落伞物理引擎（`src/physics/parachute.ts`）

> 设计目标：同时服务于**新谢泼德载人舱（地球双级伞 + 反推气垫）**与未来 **`MARS_EDL` 火星着陆任务（单级超音速 DGB 伞）**，保持纯函数、确定性、零箭型/零行星硬编码。

### 3.1 通用规格与状态接口

```ts
export type ParachuteStageStatus = 'STOWED' | 'DEPLOYING' | 'INFLATED' | 'CUT'

export interface ParachuteStageSpec {
  readonly id: string
  /** 伞具数量（如 2 具减速伞、3 具主伞、火星 1 具超音速 DGB 伞） */
  readonly canopyCount: number
  /** 单伞参考投影面积 (m²) */
  readonly referenceArea: number
  /** 名义阻力系数 C_D */
  readonly dragCoefficient: number
  /** 充气展开时长 (s)，使用平滑 S 曲线过渡避免数值冲击 */
  readonly inflationDuration: number
  /** 仅在下降段（vz < 0）触发：高度 AGL 上限 (m) */
  readonly deployAltitudeAgl: number
  /** 触发允许的最大马赫数（如火星 DGB 伞 ~2.1，地球亚音速伞 ~0.8） */
  readonly maxDeployMach: number
  /** 触发允许的最大动压 (Pa) */
  readonly maxDeployDynamicPressure: number
  /** 下一级开伞时是否自动切断本级（如主伞拉出时切减速伞） */
  readonly cutOnNextStage?: boolean
  /** 开伞动载峰值因子（火星超音速开伞 ~1.25–1.5，地球亚音速 ~1.1） */
  readonly openingLoadFactor?: number
}

export interface RetroCushionSpec {
  /** 触发高度 AGL (m)，如 1.8 m */
  readonly triggerAltitudeAgl: number
  /** 反推推力 (N) */
  readonly thrust: number
  /** 最大持续时间 (s) */
  readonly duration: number
  /** 期望刹停到的目标垂速上限 (m/s)，提前达标可截断 */
  readonly targetTouchdownSpeed: number
}

export interface ParachuteSystemSpec {
  readonly stages: readonly ParachuteStageSpec[]
  readonly retroCushion?: RetroCushionSpec
}
```

### 3.2 物理模型要点

1. **展开触发与平滑充气**：
   - 当载具处于下降状态（`verticalSpeed < -1`）且同时满足 `altitudeAgl <= deployAltitudeAgl`、`mach <= maxDeployMach`、`dynamicPressure <= maxDeployDynamicPressure` 时，对应伞级进入 `DEPLOYING`；
   - 充气进度 `progress = clamp(elapsed / inflationDuration, 0, 1)`，有效面积因子采用平滑过渡 `f(p) = p² · (3 - 2p)`，叠加轻微开伞动载峰 `1 + (openingLoadFactor - 1) · sin²(πp)`，杜绝瞬间无穷大加速度导致 RK4 数值抖动；
   - 当后一级开始 `DEPLOYING` 且前一级配置 `cutOnNextStage: true` 时，前一级标记为 `CUT`，不再产生阻力。
2. **阻力矢量与风场飘移**：
   - 计算载具相对空气的速度 `vAir = v - vWind`（由调用方传入当前行星的大气密度 `rho`、声速 `soundSpeed` 与风速矢量，确保火星大气直接可用）；
   - 等效阻力面积 `cdArea = Σ (canopyCount · referenceArea · dragCoefficient · inflationFactor(stage))`；
   - 伞具阻力 `F_chute = -0.5 · rho · |vAir| · cdArea · vAir`（沿相对气流反向，天然随高空/地面风场水平飘移）。
3. **触地反推气垫（Retro-Thrust Cushion）**：
   - 当主伞已展开且 `altitudeAgl <= triggerAltitudeAgl`、`verticalSpeed < -targetTouchdownSpeed` 时，点爆底部反推气垫，提供竖直向上推力 `thrust`（最长 `duration` 秒），在触地前瞬间将 ~7 m/s 的主伞稳态下落速度柔和刹停至 `< 1.5 m/s`，并向渲染层输出 `retroActive: boolean` 以喷发环形沙尘粒子。

### 3.3 新谢泼德载人舱默认伞系配置（`NEW_SHEPARD_CAPSULE_CHUTES`）

- 载人舱质量 `4,500 kg`，本体钝体阻力面积 `refArea = 11.34 m²`（Ø 3.8 m），本体 `C_D = 1.15`；
- **第 1 级 · 减速伞（`drogue`）**：`canopyCount: 2`，单伞 `referenceArea: 5.5 m²`（Ø ~2.65 m），`dragCoefficient: 0.72`，`inflationDuration: 1.8 s`，`deployAltitudeAgl: 2_600 m`，`maxDeployMach: 0.85`，`maxDeployDynamicPressure: 18_000 Pa`，`cutOnNextStage: true`，稳态减速至 ~35–42 m/s；
- **第 2 级 · 主伞群（`main`）**：`canopyCount: 3`，单伞 `referenceArea: 105 m²`（Ø ~11.6 m），`dragCoefficient: 0.85`，`inflationDuration: 4.5 s`，`deployAltitudeAgl: 1_200 m`，`maxDeployMach: 0.35`，`maxDeployDynamicPressure: 3_500 Pa`，海平面/1,120 m 海拔稳态下沉速度 `v_t = √(2mg / (ρ·CdA)) ≈ 6.8–7.4 m/s`；
- **触地反推气垫（`retroCushion`）**：`triggerAltitudeAgl: 2.2 m`，`thrust: 135_000 N`（约 3.0 g 缓冲），`duration: 0.35 s`，`targetTouchdownSpeed: 1.0 m/s`。

---

## 4. 亚轨道推进模块制导与双体伴随仿真

### 4.1 推进模块亚轨道飞行剖面与状态机

- **阶段序列**：`PRELAUNCH → LIFTOFF → PITCH_KICK → GRAVITY_TURN → MECO → SEPARATION → COAST → AERO_DESCENT → LANDING_BURN → LEG_DEPLOY → TOUCHDOWN`（**跳过 `FLIP`、`BOOSTBACK`、`ENTRY_BURN`**）。
- **上升段制导（`src/guidance/ascent.ts` 新增亚轨道分支）**：
  - 发射台在着陆坪正南 `3.21 km`。上升段执行极小向北俯仰偏置（默认 `pitchKickAngle ≈ 2.4°` 指向目标着陆坪方位，而非向东大角度引力转弯），轴向过载限幅 `3.0 g`（载人舒适度）；
  - **MECO 判据**：当预测惯性滑行最高点（弹道能量估算 `h_apogee = h + vz² / (2g)`，含气动阻损修正）达到目标卡门线高度 `~106 km`，或推进剂余量触及着陆预留油量（约 `2,400 kg`）时触发 MECO。
- **分离与滑行（`SEPARATION → COAST → AERO_DESCENT`）**：
  - MECO 后延时 ~8–12 s 分离载人舱（给伴随载人舱施加沿箭轴向上的 `+1.2 m/s` 分离相对速度）；
  - 推进模块全程保持尾朝下姿态（`bodyXAxis` 沿当地垂线/逆气流），无需 180° 翻转；越过最高点开始下降并进入稠密大气（`vz < -50 m/s` 且 `dynamicPressure >= 1_500 Pa` 或 `altitudeAgl <= 35 km`）时直接切入 `AERO_DESCENT`。
- **气动下降与 8 片减速板展开（`AERO_DESCENT`）**：
  - 下降穿越 `altitudeAgl <= 22 km`（或 `mach <= 1.8`）时下发 `deployDragBrakes = true`，8 片减速板在 `2.5 s` 内外翻展开，轴向阻力系数叠加 `+1.45`，迅速将下落终速从 `~300 m/s` 压低至 `~130–160 m/s`；
  - 底部 4 片可动尾翼舵面通过既有 `aeroDescent` 弹道预报与配平前馈，在降落过程中持续修正侧风与微偏置，把落点对准着陆坪正上方 `~1,400 m` 进近窗口。
- **单机深度节流着陆制导（`src/guidance/suborbitalLanding.ts`）**：
  - 单台 BE-3PM 具备 `0.18–1.0` 宽幅节流能力（`minLandingTWR ≈ 0.89 < 1.0`）；
  - **着陆点火判据**：反推停车高度（含点火延迟、最大可用减速度安全裕度与最终 15 m 缓降段），在距着陆坪约 `1,000–1,400 m` 触发 `LANDING_BURN`；
  - **连续减速直接落坪**：高位段利用 65%–95% 推力快速杀去垂速并同步消除水平残差（最大倾角 `14°`），高度进入 `18 m` 以下平滑收速至 `2.0 m/s` 垂直对中落坪（不刻意悬停拖延），触地前 `h < 35 m` 且 `|vz| < 25 m/s` 进入 `LEG_DEPLOY` 展开 4 条着陆腿。

### 4.2 载人舱伴随仿真（`src/sim/companionCapsule.ts`）

- 与推进模块共享同一物理步长（`dt = 0.005 s`）、同一地球引力场、大气模型与风场；
- 分离前 `phase = 'ATTACHED'`，位姿刚性锁定在推进模块顶部（`length = 14.5 m` 处）；
- 分离时刻激活独立 3-DOF 动力学积分（位置 `r`、速度 `v`、迎风稳定姿态 `q`），调用 `src/physics/parachute.ts` 推进减速伞、主伞、反推气垫，直至触及地面高程（`elevation = 1120 m`）触发 `TOUCHDOWN` 并给出载人舱着陆结局；
- 仿真循环停机规则：当 `companion !== null` 时，推进模块着陆后保持停机静置（`touchdownSettle`），仿真继续推进直至载人舱也 `TOUCHDOWN`（或超安全上限时间）才进入整任务完成。`Simulation` 的关键帧快照同步保存与恢复 `companion` 状态，完整支持时间轴拖拽回放。

### 4.3 导播视角与 UI 交互

- 新谢泼德默认相机模式为 **`DIRECTOR`（导播）**，同时支持 `CHASE` / `ONBOARD` / `PAD` / `ORBIT` / `SPLIT`；
- 新增可选 UI 双目标切换条（`推进模块 · Booster` / `载人舱 · Capsule`，复用 `ui-booster-bar` 样式），实时显示推进模块与载人舱各自阶段和高度，点击即可手动切换主焦点；
- `DIRECTOR` 模式自动分镜策略（桌面宽屏带可点击互换 PiP，窄屏自动单路）：
  1. `PRELAUNCH → SEPARATION`：主画面跟拍整箭上升；
  2. `SEPARATION → 推进模块 AERO_DESCENT`：主画面跟拍推进模块滑行过卡门线，PiP 跟拍载人舱失重伴飞；
  3. `推进模块 AERO_DESCENT → TOUCHDOWN + 5 s`：主画面跟拍推进模块开减速板 → 氢氧着陆点火 → 软着陆羽毛着陆坪（距坪 `< 600 m` 自动切坪面长焦），PiP 跟拍高空下降/开伞的载人舱；
  4. `推进模块 TOUCHDOWN + 5 s → 载人舱 TOUCHDOWN`：主画面自动平滑切至**载人舱**跟拍三主伞飘降与触地反推气垫扬尘软着陆，PiP 保留着陆坪上已落稳的推进模块。

---

## 5. 三维建模与视觉方案（阶段 2 · `gpt-6.2-astra` / `xhigh`）

1. **氢氧推进剂尾焰与起飞白雾（`src/render/plume.ts` & `src/render/particles.ts`）**：
   - 新增 `'HYDROGEN'` 配色：海平面核心呈**高通透淡蓝白芯 `(0.86, 0.94, 1.0)`**、主体**极淡暖琥珀/橙粉 `(0.98, 0.72, 0.48)`**、边缘**清透浅橙紫 `(0.92, 0.56, 0.42)`**，整体强度略低于煤油以体现氢氧羽流的半透明感，高空趋近极淡透明蓝紫；起飞导流槽产生更浓密的纯白色水蒸气羽流。
2. **新谢泼德推进模块（`src/render/newShepard.ts` & `src/render/newShepardLivery.ts`）**：
   - 标志性洁白圆柱箭体（Ø 3.7 m × 14.5 m），带蓝色起源蓝白羽毛标徽、纵排 `BLUE ORIGIN` 字样与底部黑/深灰防热裙；
   - 顶部外圈大型**环形翼（Ring Fin）**与 **8 片可动气动减速板（Drag Brakes）**（随 `dragBrakeDeploy: 0 → 1` 向外平滑翻开约 75°）；
   - 上部 4 片**楔形翼（Wedge Fins）**、底部 4 片**可动尾翼舵面（Aft Fins）**（绑定 `gridfinDeflections` 实时偏转）；
   - 底部 4 扇着陆腿舱门与 4 条内藏式液压着陆腿（随 `legDeployRatio` 伸展落地）；单台中心 BE-3PM 喷口（绑定 TVC 摆动）。
3. **可复用降落伞与大窗载人舱（`src/render/capsuleChute.ts`）**：
   - 导出通用程序化伞具生成器 `createParachuteCluster(...)`（支持任意伞数、环带纹理、伞绳几何与 `inflation ∈ [0, 1]` 动态舒张展开 + 迎风微摆），供未来火星 EDL 复用；
   - 钟形大窗载人舱（Ø 3.8 m × 4.0 m，6 面标志性超大观景窗、顶部固体逃逸帽与开伞舱盖、深色防热底壳），按 `companion.chuteState` 实时展示 2 具减速伞与 3 具蓝/红/白经典条纹主伞，以及触地瞬间 `retroActive` 触发的环形西德州尘土羽流。
4. **西德州 Launch Site One / Corn Ranch 场地（`src/render/cornRanch.ts` & `src/render/world.ts`）**：
   - 西德州奇瓦瓦沙漠半干旱红褐/沙黄地貌（海拔 1,120 m）；
   - 简洁低矮的方形钢制发射台、地下导流沟与小型工艺塔架（高度约与箭体齐平，还原 Corn Ranch 极简外观）；
   - 正北 3.21 km 处的圆形混凝土着陆坪，表面绘制蓝色起源羽毛徽标与安全警戒圈。
5. **大厅剪影**：`src/assets/vehicles/new-shepard.svg`（标明钟形载人舱 + 顶部环形翼 + 底部尾翼的标志性轮廓）。

---

## 6. 分阶段施工与验收清单

- **阶段 0（本文档）**：固化参数、通用降落伞接口、双体伴随架构与验收指标，提交文档。
- **阶段 1（程序逻辑 · `gpt-6.2-sol` / `max`）**：
  - `src/physics/parachute.ts` + `src/physics/parachute.test.ts`（覆盖地球双级伞、反推气垫与火星超音速伞配置验证）；
  - `src/types.ts`、`src/core/sites.ts`、`src/core/missionMilestones.ts`、`src/vehicle/spec.ts`、`src/vehicle/newShepard.ts`、`src/vehicle/missions.ts`、`src/vehicle/aeroModel.ts`、`src/vehicle/stateMachine.ts`、`src/vehicle/actuators.ts`；
  - `src/guidance/ascent.ts`、`src/guidance/suborbitalLanding.ts`、`src/guidance/suborbitalLanding.test.ts`、`src/guidance/landing.ts`、`src/guidance/index.ts`；
  - `src/sim/companionCapsule.ts`、`src/sim/companionCapsule.test.ts`、`src/sim/simulation.ts`、`src/sim/newShepard.test.ts`、`src/sim/autoWarp.ts`、`src/sim/launchCountdown.ts`；
  - `src/audio/engineProfiles.ts`、`src/i18n.ts`、`src/app/*`、`src/ui/*`、`src/main.ts`、`src/render/cameras.ts`（双体导播逻辑）、最小可编译渲染占位（`renderSetup.ts` / `vehicleLoader.ts` / `world.ts` / `plume.ts`）。
  - 验证：`pnpm typecheck` + 全部新增单测 + `golden.test.ts` + `pnpm build`。
- **阶段 2（三维建模与资产 · `gpt-6.2-astra` / `xhigh`）**：
  - `src/render/plume.ts`（`HYDROGEN` 氢氧尾焰）、`src/render/particles.ts`（氢氧白雾 & 反推尘土）、`src/render/newShepard.ts`、`src/render/newShepardLivery.ts`、`src/render/capsuleChute.ts`、`src/render/cornRanch.ts`、`src/render/world.ts`、`src/render/index.ts`、`src/assets/vehicles/new-shepard.svg`、`src/render/newShepard.test.ts`。
  - 验证：`pnpm typecheck` + 渲染层全量测试 + 离线多视角模型渲染巡检 + 浏览器端实测 + `pnpm build`。
- **阶段 3（收尾与全量验收）**：回填本方案第 7 节实测验收指标，更新 `README.md` / `README.en.md` / `NOTICE.md`，运行全量测试并分阶段提交。

---

## 7. 实测验收记录（已闭环校准）

### 7.1 标称无风闭环实测（`src/sim/newShepard.test.ts`）

| 阶段 / 事件 | T+ (s) | 实测指标 |
|---|---:|---|
| 主机关机 MECO | `136.605` | 海拔 `47.107 km`，地速 `1,066.96 m/s`，惯性速度 `1,140.83 m/s`，余料 `2,573.25 kg` |
| 推进模块最高点 Apogee | `248.710` | 海拔 **`106.834 km`**，上升段峰值轴向过载 **`2.986 g`**（≤ 3.0 g 达标） |
| 8 片减速板开始展开 | `382.300` | 离地 `21.919 km`，下沉 `1,095.05 m/s` |
| 减速板完全展开（75°） | `384.795` | 离地 `19.309 km`，下沉 `972.93 m/s`（6 km AGL 时已压至 `130.07 m/s`） |
| 推进模块着陆点火 | `476.470` | 离地 `999.46 m`，下沉 `96.46 m/s`，距坪心 `12.89 m` |
| **推进模块触地** | **`498.745`** | **`SUCCESS`**，误差 **`0.119 m`**，垂速 **`1.754 m/s`**，横速 **`0.019 m/s`**，倾角 **`0.112°`**，余料 **`1,676.24 kg`**，4 腿完全展开未倾覆 |
| 载人舱 2 具减速伞展开 | `482.440` | 离地 `2,599.26 m`，下沉 `91.53 m/s`，距推进模块着陆坪 `186.48 m` |
| 切减速伞并展开 3 具主伞 | `514.315` | 离地 `1,199.72 m`，下沉 `38.81 m/s`（满伞稳态下沉 **`7.70 m/s`**） |
| 触地反推气垫触发 | `659.090` | 离地 `1.09 m`，下沉 `7.52 m/s` |
| **载人舱触地（任务完结）** | **`659.345`** | **`SUCCESS`**，垂速 **`1.441 m/s`**，距推进模块着陆坪 `190.26 m` |

> 参数标定说明：按 4.5 t 舱体在海拔 1,120 m 空气密度下达到 6–8 m/s 主伞稳态下沉速度反算，预设 `NEW_SHEPARD_CAPSULE_CHUTES` 将减速伞/主伞单伞等效阻力面积分别标定为 `33 m²` / `530 m²`，反推气垫触发门限标定为 `1.16 m AGL`。

### 7.2 风场鲁棒性、回放与火星复用验证

- **5 m/s 地面参考风场**：双体均判定 **`SUCCESS`**，推进模块落坪误差 **`1.81 m`**，载人舱触地垂速 **`0.994 m/s`**；
- **关键帧回放一致性**：从分离前、推进模块着陆静置后及载人舱反推阶段恢复快照，均精确复现双体结局；
- **火星 EDL 伞系复用**：`src/physics/parachute.test.ts` 已纳入火星低密度大气单级超音速 DGB 伞（Mach < 2.1 触发）用例，验证 `src/physics/parachute.ts` 零行星硬编码、可直接复用。
