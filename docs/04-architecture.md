# 04 · 技术架构与模块设计

> 本文档定义代码组织、模块职责与接口契约。`src/types.ts` 是所有模块的公共协议，**必须在任何实现代码之前锁定**。

---

## 1. 技术选型

| 维度 | 选择 | 理由 |
|---|---|---|
| 包管理器 | **pnpm** | 项目统一使用，`packageManager` 字段与 `engines` 已锁定；**不要用 npm / yarn 安装**，会产生冲突的 lockfile |
| 构建工具 | **Vite** | 零配置 TS 支持、HMR 快，调参迭代效率高 |
| 语言 | **TypeScript** | 矢量/四元数运算类型密集，`Vec3` 与 `Quat` 混用是最容易犯的错，编译期拦截 |
| 3D 渲染 | **Three.js** | 生态成熟，`logarithmicDepthBuffer` 直接解决大尺度场景问题 |
| 图表 | **Canvas 2D 自绘** | 滚动折线图需求简单，引第三方库反而增加体积与耦合 |
| 状态管理 | **无框架，纯 TS 类** | 仿真是命令式的固定步长循环，响应式框架反成累赘 |
| 数学库 | **自实现 Vec3 / Quat** | 依赖 Three.js 的数学类会让物理层耦合渲染层；且需要 `Float64` 精度 |

> **关于精度**：Three.js 的 `Vector3` 内部是 `number`（双精度），够用；但为避免物理层依赖渲染库，仍在 `core/math.ts` 中独立实现，渲染时再转换到 Three.js 类型。

---

## 2. 分层架构

```
┌─────────────────────────────────────────────────┐
│  UI 层     panels / charts / decisionLog        │  只读遥测，写参数
│            paramEditor                          │
├─────────────────────────────────────────────────┤
│  渲染层    scene / rocket / plume / world       │  只读状态
│            trajectory / cameras                 │
├─────────────────────────────────────────────────┤
│  仿真层    simulation（固定步长主循环）           │  编排
│            telemetry（环形缓冲）                 │
├──────────────┬──────────────────────────────────┤
│  制导层      │  控制层                           │
│  guidance/   │  control/                        │  算法核心
│  5 段制导律   │  姿态 PD / 分配 / 节流            │
├──────────────┴──────────────────────────────────┤
│  载具层    falcon9（参数）/ engine / gridfin     │  执行机构模型
│            rcs / stateMachine                   │
├─────────────────────────────────────────────────┤
│  物理层    rigidbody / atmosphere / gravity      │  纯函数，无状态
│            aerodynamics                         │
├─────────────────────────────────────────────────┤
│  基础层    math / constants / integrator        │  无依赖
└─────────────────────────────────────────────────┘
```

**依赖方向严格自上而下**，禁止反向依赖。物理层与基础层必须是纯函数（相同输入必得相同输出），这是仿真可复现的前提。

---

## 3. 目录结构

```
landing-simulate/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── docs/                          ← 本目录
└── src/
    ├── main.ts                    入口：装配仿真 + 渲染 + UI，启动主循环
    ├── types.ts                   ★ 全局接口契约
    │
    ├── core/
    │   ├── math.ts                Vec3 / Quat / Mat3 + 数值方法
    │   ├── constants.ts           地球与物理常数
    │   └── integrator.ts          RK4 定步长积分器
    │
    ├── physics/
    │   ├── atmosphere.ts          US Standard Atmosphere 1976
    │   ├── gravity.ts             平方反比 + J2 + 自转牵连
    │   ├── aerodynamics.ts        Cd(Mach) / CN(α) / Xcp(Mach)
    │   └── rigidbody.ts           6-DOF 状态推进 + 变质量惯量
    │
    ├── vehicle/
    │   ├── falcon9.ts             ★ 参数表（对应 01 文档）
    │   ├── engine.ts              Merlin：节流滞后、启停延迟、TVC 限幅
    │   ├── gridfin.ts             栅格翼力/力矩 + 作动器模型
    │   ├── rcs.ts                 冷气推力器 bang-bang + 氮气余量
    │   └── stateMachine.ts        飞行阶段状态机（对应 02 文档）
    │
    ├── guidance/
    │   ├── ascent.ts              引力转弯 + Max-Q 节流桶 + g 限幅 + MECO 预算
    │   ├── boostback.ts           落点预报 + 割线法反解
    │   ├── entry.ts               再入减速目标反解
    │   ├── aeroDescent.ts         栅格翼制导
    │   ├── landing.ts             ★ ZEM/ZEV + t_go + suicide burn 判据
    │   ├── predictor.ts           共用的弹道预报器（粗步长 RK2）
    │   └── index.ts               制导调度器
    │
    ├── control/
    │   ├── attitude.ts            四元数误差 PD + 增益调度
    │   ├── allocation.ts          TVC / 栅格翼 / RCS 分级分配
    │   └── throttle.ts            推力→节流 + 发动机台数选择
    │
    ├── sim/
    │   ├── simulation.ts          固定 5 ms 步进，事件记录
    │   └── telemetry.ts           遥测环形缓冲 + 决策日志队列
    │
    ├── render/
    │   ├── scene.ts               场景、光照、后处理
    │   ├── rocket.ts              箭体：一级/二级/栅格翼/着陆腿/9 喷管
    │   ├── plume.ts               羽流：随节流与大气密度变化
    │   ├── sky.ts                 大气天空穹（随高度渐变）+ 地球边缘辉光
    │   ├── world.ts               地球曲面 / 发射场建筑群 + 支座 / 驳船 + 海面
    │   ├── adapters.ts            ENU↔Three 坐标变换、大地坐标精确 ECEF 差分
    │   ├── trajectory.ts          轨迹拖尾（Line2 像素线宽）+ 预测线 + 地面投影
    │   └── cameras.ts             追踪 / 箭体固连 / 着陆区 / 自由轨道
    │
    └── ui/
        ├── panels.ts              遥测 / 姿态 / 发动机三大面板
        ├── charts.ts              滚动折线图（Canvas 2D）
        ├── decisionLog.ts         算法决策日志
        ├── paramEditor.ts         参数实时编辑
        └── styles.css
```

---

## 4. 核心接口契约（`src/types.ts`）

> ⚠️ **以 `src/types.ts` 的实际代码为准。** 本节是设计意图的说明版本，实现阶段在此基础上做了增补（见节末「实现增补」）。二者若有出入，以源码为准，并回来更新本节。

```ts
// ---------- 基础数学类型 ----------
export interface Vec3 { x: number; y: number; z: number }
export interface Quat { w: number; x: number; y: number; z: number }

// ---------- 飞行阶段 ----------
export type Phase =
  | 'PRELAUNCH' | 'LIFTOFF' | 'PITCH_KICK' | 'GRAVITY_TURN'
  | 'MECO' | 'SEPARATION' | 'FLIP' | 'BOOSTBACK' | 'COAST'
  | 'ENTRY_BURN' | 'AERO_DESCENT' | 'LANDING_BURN'
  | 'LEG_DEPLOY' | 'TOUCHDOWN' | 'FAILED'

export type RecoveryMode = 'RTLS' | 'ASDS'

// ---------- 载具状态（积分状态向量） ----------
export interface VehicleState {
  t: number          // 任务时间 (s)
  r: Vec3            // ECI 位置 (m)
  v: Vec3            // ECI 速度 (m/s)
  q: Quat            // 姿态四元数 BODY → ECI
  w: Vec3            // 体系角速度 (rad/s)
  mProp: number      // 主推进剂余量 (kg)
  mRcs: number       // 氮气余量 (kg)
  phase: Phase
}

// ---------- 派生量（每步计算，供 UI 与制导使用） ----------
export interface DerivedState {
  altitude: number       // 海拔 (m)
  downrange: number      // 地面航程 (m)
  speed: number          // 惯性速度 (m/s)
  groundSpeed: number    // 地面相对速度 (m/s)
  verticalSpeed: number  // 垂直速度，向上为正 (m/s)
  mach: number
  dynamicPressure: number  // q̄ (Pa)
  axialAccel: number       // 轴向过载 (g)
  aoa: number              // 攻角 (rad)
  mass: number             // 当前总质量 (kg)
  pitch: number; yaw: number; roll: number   // 姿态角 (rad)
  enuPosition: Vec3        // 相对着陆点的 ENU 位置
  enuVelocity: Vec3
}

// ---------- 制导输出 ----------
export interface GuidanceCommand {
  phase: Phase
  aCmd: Vec3                  // 期望加速度（ENU）
  qCmd: Quat                  // 期望姿态
  engineCount: 0 | 1 | 3 | 9
  throttle: number            // 0.40 ~ 1.00（0 表示关机）
  gridfinCmd?: [number, number, number, number]   // 4 片偏角 (rad)
  debug: GuidanceDebug
}

export interface GuidanceDebug {
  tGo: number
  zem: number
  zev: number
  ignitionMargin: number      // ★ 当前若点火，预测触地速度 (m/s)，穿零即点火时刻
  impactPointError: number    // 落点预报误差 (m)
  saturated: string[]         // 饱和约束名
  iterations: number          // 本周期数值迭代次数
  reason: string              // 人类可读决策理由
}

// ---------- 控制输出（实际作用于动力学的量） ----------
export interface ActuatorState {
  throttleActual: number              // 经一阶滞后后的实际节流
  enginesFiring: number               // 实际点火台数
  gimbalPitch: number                 // TVC 摆角 (rad)，限 ±5°
  gimbalYaw: number
  gridfinActual: [number, number, number, number]
  rcsTorque: Vec3                     // 本步 RCS 产生的力矩
  rcsFiring: boolean
  legDeployRatio: number              // 0 ~ 1
}

// ---------- 力与力矩（物理层输出） ----------
export interface ForceMoment {
  force: Vec3      // ECI 系合力 (N)
  moment: Vec3     // 体系合力矩 (N·m)
}

// ---------- 质量特性 ----------
export interface MassProperties {
  mass: number         // kg
  comOffset: number    // 质心距箭底距离 (m)
  inertia: Vec3        // 主惯量 Ixx(滚转) / Iyy / Izz (kg·m²)
}

// ---------- 仿真配置（面板可调） ----------
export interface SimConfig {
  recoveryMode: RecoveryMode
  landingEngineCount: 1 | 3
  throttleMin: number          // 0.40 或 0.57
  dryMass: number
  windEnabled: boolean
  windSpeed: number
  j2Enabled: boolean
  gains: ControlGains
  timeScale: number            // 仿真倍速 0.25 ~ 4
}

export interface ControlGains {
  attitudeKp: Record<Phase | 'default', number>
  attitudeKd: Record<Phase | 'default', number>
  aeroKp: number; aeroKd: number
}

// ---------- 遥测记录 ----------
export interface TelemetrySample {
  t: number
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  debug: GuidanceDebug
}

export interface FlightEvent {
  t: number
  phase: Phase
  label: string
  snapshot: Pick<DerivedState, 'altitude' | 'speed' | 'mach' | 'dynamicPressure'> & { mass: number }
}
```

### 实现增补

阶段 0 落地时相对上述初稿做了以下调整，`src/types.ts` 中已生效：

| 增补 | 原因 |
|---|---|
| `Mat3` 接口 | 惯量张量与坐标变换需要矩阵类型 |
| `PHASES` 常量数组 | UI 时间线与增益表需要遍历全部阶段 |
| `TouchdownVerdict` / `FlightOutcome` | 触地判定有 6 种结局（[02 文档第 6 节](./02-flight-profile.md#6-触地判定标准)），需要结构化表达而非布尔值 |
| `ActuatorCommand`（区别于 `ActuatorState`） | 控制器输出的**指令**与经一阶滞后后的**实际状态**是两个不同的量，混用会让作动器动力学无处安放 |
| `AtmosphereState` | 大气模型的四个输出（密度/压强/温度/声速）需要成组返回 |
| `DerivedState` 增加 `airDensity` | 羽流渲染与气动计算都要用，避免各自重算 |
| `ControlGains` 改为 `Partial<Record<Phase, number>> & { default: number }` | 原 `Record<Phase \| 'default', number>` 要求列全 15 个阶段，但多数阶段用兜底值即可 |
| `SimConfig` 增加 `thrustScale` | 鲁棒性验收要求推力偏差 ±3%（[05 文档 4.2](./05-implementation-plan.md#42-鲁棒性验收)） |
| `GuidanceCommand` 增加 `qCmd` 的坐标系注释 | 明确为 BODY → ECI，避免各模块理解不一 |

---

## 5. 主循环设计

**物理步长与渲染帧率必须解耦**，否则掉帧会直接改变仿真结果。

```ts
const PHYSICS_DT = 0.005      // 5 ms 固定步长
const GUIDANCE_HZ = 10        // 制导 10 Hz
const CONTROL_HZ = 100        // 控制 100 Hz

let accumulator = 0

function frame(now: number) {
  const wallDt = Math.min((now - last) / 1000, 0.1)   // 上限 0.1 s 防止卡顿后暴走
  accumulator += wallDt * config.timeScale

  while (accumulator >= PHYSICS_DT) {
    simulation.step(PHYSICS_DT)     // 内部按计数器决定是否跑制导/控制
    accumulator -= PHYSICS_DT
  }

  renderer.update(simulation.state, simulation.derived)
  ui.update(simulation.telemetry)
  requestAnimationFrame(frame)
}
```

`simulation.step()` 内部：

```ts
step(dt: number) {
  this.tick++

  if (this.tick % (1 / (GUIDANCE_HZ * dt)) === 0) {
    this.command = guidance.compute(this.state, this.derived, this.config)
  }
  if (this.tick % (1 / (CONTROL_HZ * dt)) === 0) {
    this.actuatorCmd = control.compute(this.state, this.command, this.config)
  }

  this.actuator = actuatorDynamics.update(this.actuatorCmd, dt)   // 一阶滞后 + 限幅
  const fm = physics.computeForceMoment(this.state, this.actuator)
  this.state = integrator.rk4(this.state, fm, dt)
  this.derived = deriveState(this.state)

  this.stateMachine.update(this.state, this.derived)
  this.telemetry.record(...)
}
```

> **关于 Web Worker**：初版不引入。6-DOF + RK4 在 5 ms 步长下的单步开销约几微秒，200 Hz 完全在预算内。若后续加入 G-FOLD 凸优化求解器，再把仿真整体搬到 Worker。

---

## 6. 渲染层要点

### 6.1 大尺度场景处理

场景跨度 0 ~ 140 km，直接建模会导致深度缓冲精度崩溃：

```ts
renderer = new THREE.WebGLRenderer({ logarithmicDepthBuffer: true })
camera.near = 0.1
camera.far  = 5_000_000
```

配合**场景单位缩放**：1 Three.js 单位 = 1 m，箭体 42.6 单位。相机跟随时动态调整 `near/far`。

### 6.2 箭体模型

不追求外观精细，追求**动作可读**：

| 部件 | 建模方式 | 动画驱动 |
|---|---|---|
| 一级箭体 | `CylinderGeometry` 3.66 × 42.6 | — |
| 9 台喷管 | `ConeGeometry` × 9，八边形 + 中心布局 | 中心机随 `gimbalPitch/Yaw` 摆动 |
| 栅格翼 | 4 片 `BoxGeometry` + 网格纹理 | 展开动画 + 随 `gridfinActual` 转动 |
| 着陆腿 | 4 组铰接 `CylinderGeometry` | 随 `legDeployRatio` 展开 |
| 二级 | 简化圆柱 + 整流罩锥 | 分离后独立运动 |
| 羽流 | `ConeGeometry` + 加法混合 + 辉光 | 长度 ∝ `throttle`，扩张角 ∝ `1/ρ` |

**羽流随大气密度扩张**是个有质感的细节：真空中 Merlin 羽流呈巨大的球状扩散，海平面则是紧凑的锥形。用 `ρ(h)` 驱动喷管出口后的扩张角即可。

### 6.3 相机模式

| 模式 | 行为 |
|---|---|
| `CHASE` | 跟随箭体，保持固定相对位置 + 阻尼平滑 |
| `ONBOARD` | 箭体固连，模拟机载摄像头（看栅格翼动作最直观） |
| `PAD` | 固定在着陆点，长焦跟踪（复现直播视角） |
| `ORBIT` | 自由轨道相机，`OrbitControls` |
| `SPLIT` | 分屏：左 CHASE + 右 PAD |

### 6.4 轨迹显示

- **历史轨迹**：`BufferGeometry` 动态追加顶点，按阶段着色（上升橙 / 滑行灰 / 再入红 / 着陆绿）
- **预测轨迹**：调用 `guidance/predictor.ts` 前向积分 30 s，虚线显示
- **目标点**：着陆区标记 + 落点预报误差圈

---

## 7. UI 层设计

### 7.1 面板布局

```
┌────────────────────────────────────────────────┐
│  阶段状态条   剖面   [待发射/已暂停]  终局横幅   │
├────────────────────────────────────────────────┤
│  [▶ 开始] [单步 +0.5s] [重跑]   倍速 .25 1 2 4 │
├────────────────────────┬──────────────────────┤
│                        │  ▸ 遥测面板           │
│                        │    T+ / h / v / Mach │
│                        │    q̄ / g / 质量      │
│      3D 视口           ├──────────────────────┤
│                        │  ▸ 姿态面板           │
│                        │    俯仰/偏航/滚转     │
│                        │    角速度 / 攻角      │
│                        ├──────────────────────┤
│                        │  ▸ 发动机面板         │
│                        │    9 台开关矩阵       │
├────────────────────────┤    节流 / TVC 摆角    │
│  ▸ 算法决策日志         │    栅格翼 4 片偏角    │
│    滚动文本流           ├──────────────────────┤
├────────────────────────┤  ▸ 参数编辑器         │
│  ▸ 图表区（4 联）       │    模式 / 增益 / 风场 │
│    h-t / v-h / 节流-t  │    [按弹道解算驳船]   │
│    q̄-t                 │                      │
└────────────────────────┴──────────────────────┘
```

**飞行控制栏**（`ui/controlBar.ts`）：页面加载后仿真停在"待发射"，不自动起跑。

| 控件 | 行为 |
|---|---|
| 主按钮 | 三态：未起跑 `▶ 开始` / 已暂停 `▶ 继续` / 运行中 `⏸ 暂停`；停机后禁用并写"已结束" |
| 单步 | 按**仿真时间**推进 0.5 s（`Simulation.stepBy`）——不看 paused、不乘倍速、不碰 advance 的累加器。仅暂停时可用 |
| 重跑 | 复位并回到"待发射"，与首次加载同一起点 |
| 倍速 | 0.25 / 1 / 2 / 4×，当前档位高亮；配置值不在档位上时一个都不高亮 |

⚠️ **每个控件在整个界面里只出现一处**。这些控件原先散在参数编辑器底部、与编辑器里
的倍速滑块并存，两处各持一份状态很容易分叉；控制栏本身不持有状态，三态完全由每帧
传入的 `ControlBarStatus` 决定。"尚未起跑"也是派生量（`phase === 'PRELAUNCH' && t === 0`），
不在仿真层新增状态位——多一个状态位就多一处可能与真值分叉的地方。

"不自动起跑"这个策略放在**装配层**（`main.ts` 构造后立即 `setPaused(true)`），
不放进 `Simulation`：仿真层的 `paused` 默认值是"构造出来就能推进"，测试与整定驱动器
都依赖这一点；界面要不要自动播放，不该反过来改变仿真层的默认语义。

### 7.2 决策日志格式

每个制导周期输出一行，颜色按阶段区分：

```
T+ 447.2  [LANDING_BURN]  t_go=8.31s  ZEM=42.7m  ZEV=118.3m/s
          节流 87% (未饱和)  TVC 2.1°  预测触地速度 +0.4 m/s
          → 保持当前推力剖面，横向误差收敛中
```

### 7.3 图表

Canvas 2D 自绘滚动折线，每图最多保留 2,000 点（超出降采样）：

| 图 | X 轴 | Y 轴 | 标注 |
|---|---|---|---|
| 高度剖面 | 时间 | 高度 | 阶段切换竖线 |
| 速度-高度 | 高度 | **对地**速度 | **叠加 suicide burn 边界曲线**（关键） |
| 节流历史 | 时间 | 节流 % | 40% / 100% 上下界横线 |
| 动压 | 时间 | q̄ | Max-Q 峰值标记 |

> **速度-高度图叠加点火边界**是最有信息量的一张图：画出"在每个高度上，全推力减速恰好触地速度为零所需的速度"这条曲线，火箭的实际轨迹会从上方逼近它并与之相切。
>
> ⚠️ 两处必须写准，否则这张图会被读错（实测见 docs/06 E54）：
>
> 1. **纵轴必须是对地速度，不能是 ECI 惯性速度**。边界解的是 `v = sqrt(2·a·h)`，
>    一个以地面为零点的当地量；ECI 速度含地球自转牵连（卡角约 409 m/s），
>    箭体停在发射台上时它就是 408.6 m/s。混用则边界永远够不着弹道。
> 2. **切点不等于点火时刻**。这条边界是无阻力、等质量的；真实点火判据带阻力。
>    在稠密大气里阻力减速度可达 4.5 g（大于单台梅林的推力加速度），所以真实点火
>    必然发生在边界上方，实测高出 179.6 m/s；等到 h≈1 km 阻力衰减殆尽，弹道才
>    落到边界上——切点比点火晚 7.9 s。这句话对真空着陆器成立，对一级返场不成立。

---

## 8. 模块依赖矩阵

用于并发开发时判断谁能并行、谁必须等待：

| 模块 | 依赖 | 可否并行开发 |
|---|---|---|
| `core/*` | 无 | ★ 必须最先完成 |
| `types.ts` | 无 | ★ 必须最先完成 |
| `physics/*` | core, types | ✅ 与 guidance/render 并行 |
| `vehicle/*` | core, types, physics | ✅ 与 guidance/render 并行 |
| `guidance/*` | core, types（**仅接口**） | ✅ 与 physics/render 并行 |
| `control/*` | core, types（**仅接口**） | ✅ 与 physics/render 并行 |
| `render/*` | core, types（**仅接口**） | ✅ 与 physics/guidance 并行 |
| `sim/*` | 全部 | ❌ 必须最后 |
| `ui/*` | types, sim | ❌ 需 sim 接口就绪 |

**关键结论**：只要 `types.ts` 与 `core/math.ts` 先锁定，physics+vehicle / guidance+control / render 三组可以完全并行开发，互不阻塞。这直接决定了 [05 文档](./05-implementation-plan.md) 的派工方案。
