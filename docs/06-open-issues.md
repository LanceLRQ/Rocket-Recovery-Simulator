# 06 · 当前进度与未清理事项

> **活文档**，随开发进度更新。最后更新：2026-08-19
>
> 这里记录的是**无法从代码本身读出来的**东西：为什么某处是错的、欠了什么账、
> 下一步该干什么。开新会话或接手时先读这一篇。

---

## 1. 进度快照

| 阶段 | 内容 | 状态 |
|---|---|---|
| 阶段 0 | 脚手架 + 接口契约 + 数学库 + 积分器 + 参数表 | ✅ 完成（`a80d941`） |
| 阶段 1A | physics/（坐标·大气·重力·气动·刚体） | ✅ 完成（`60c0f1c` `39ca1fb`） |
| 阶段 1A | vehicle/（发动机·栅格翼·RCS·作动器·状态机） | ✅ 完成（`60c0f1c`） |
| 阶段 1B | guidance/ + control/ | ✅ 完成（`60c0f1c`） |
| 阶段 1C | render/ | ✅ 完成（`60c0f1c`） |
| **阶段 2** | **sim/ + ui/ + main.ts 装配** | ❌ **未开始** |
| 阶段 3 | 集成调试与增益整定 | ❌ 未开始 |
| 阶段 4 | 质量门禁与验收 | ❌ 未开始 |

**当前规模**：实现 6,871 行 + 测试 3,996 行，328 项单元测试通过，`tsc` 零错误。

**当前能力边界**：
- ✅ 全部单元测试可跑；制导算法在理想环境下已验证到解析精度
- ✅ `src/render/demo.ts` + `demo.html` 可用假轨迹目视验证渲染
- ❌ **完整仿真跑不起来** —— 六层代码都在，但没有任何东西把它们串起来。
  `main.ts` 仍是阶段 0 的占位页。

---

## 2. 契约债务

按对仿真结果的实际影响排序。前两条会实质影响物理正确性，必须在阶段 2 解决。

### D1 上升段质量未计入二级与整流罩（高）

| | |
|---|---|
| **现象** | `physics/rigidbody.ts` 的 `massProperties(mProp, config)` 只建模一级干重 + 一级推进剂 |
| **影响** | MECO 前二级（4 t 干重 + 107.5 t 推进剂）与整流罩载荷（15 t）仍附着在箭上。全箭起飞应为 563.1 t，现在只算 436.6 t，**质量少算 22.5%，导致加速度偏大约 29%**，上升弹道整个跑偏，MECO 速度与高度都会偏离标称 |
| **根因** | `VehicleState` 没有字段承载"二级是否已分离"，`massProperties` 签名也拿不到 `phase` |
| **修法** | 给 `massProperties` 增加 `phase` 入参（或在 `VehicleState` 增加已分离标志），`SEPARATION` 之前叠加二级与载荷的质量、质心与惯量贡献。二级参数已在 `FALCON9.stage2` 与 `FALCON9.payloadMass` |
| **验证** | 起飞推重比应为 1.41（`falcon9.test.ts` 已有该断言，但它是直接用常量表相加算的，**没有走 `massProperties`**——修完要让集成测试也覆盖这条路径） |

### D2 控制层与刚体层的质量特性口径不一致（高）

| | |
|---|---|
| **现象** | `control/allocation.ts:53` 把 TVC 力臂固定取半箭长 `length/2 = 21.3 m`，惯量用 `estimateInertia()` 的细长杆/圆柱公式估算；而 `physics/rigidbody.ts` 用真实的 `massProps.comOffset` 与 `massProps.inertia` |
| **影响** | 质心随推进剂消耗在 **7~21 m 之间大幅变化**（见 D 注）。剩余 20% 时真实质心约 10.3 m，与控制器假设的 21.3 m 差一倍——**控制器算出的摆角，实际产生的力矩是它预期的两倍**，等效于姿态环增益翻倍，很可能振荡。这也是 docs/05 风险 R1 的实际来源之一 |
| **根因** | `Controller.compute(state, derived, cmd)` 与 `createController(config)` 都拿不到 `MassProperties`；`DerivedState` 也没暴露 `comOffset` / `inertia` |
| **修法** | 二选一：(a) 在 `DerivedState` 增加 `comOffset` 与 `inertia` 字段（推荐，派生量本就该由 `deriveState` 统一算好供各层消费）；(b) 给 `Controller` 接口增加 `MassProperties` 入参 |

> **D 注**：质心之所以大幅变化且非单调，是液面下降与干重占比上升两种效应此消彼长的真实结果，
> 详见 `physics/rigidbody.ts` 的 `massProperties` 注释。这不是建模缺陷，控制层必须跟上这个变化。

### D3 栅格翼缺少连续展开量（中）

| | |
|---|---|
| **现象** | `ActuatorState` 只有布尔 `gridfinDeployed`。`vehicle/gridfin.ts` 在偏角指令为 0 时会立即判定"已展开"（`caughtUp` 恒真） |
| **影响** | 火箭还在发射台上，`gridfinDeployed` 就是 `true`，**渲染层会把栅格翼画成已展开状态**。力矩计算不受影响（偏角为零，且气动有效性另由动压门控） |
| **根因** | 契约设计不对称——着陆腿给了 `legDeployRatio` 连续量，栅格翼只给了布尔；而 `updateActuator` 被要求为纯函数，无法用模块变量记录展开起始时刻 |
| **修法** | `ActuatorState` 增加 `gridfinDeployRatio: number`，`ActuatorCommand` 增加 `deployGridfins: boolean`，与着陆腿同构处理 |

### D4 制导预报器的 ENU 变换忽略地球自转（中）

| | |
|---|---|
| **现象** | `guidance/predictor.ts` 自己构造 ENU 基向量，只用站点经纬度，不含自转角 `ω·t` |
| **影响** | 回收全程约 8 分钟，地球转过约 2°，落点预报存在系统性偏差 |
| **根因** | 阶段 1 要求制导层不得 import `@/physics`（当时 physics 还是骨架），只能自己近似 |
| **修法** | physics 现已实现完毕，阶段 2 装配时把 `frames.ts` 的精确变换通过 `GuidanceContext` 注入 |

### D5 enginesFiring 与 engineCount 类型不一致（低）

`ActuatorState.enginesFiring` 是裸 `number`，而 `GuidanceCommand.engineCount` / `ActuatorCommand.engineCount` 是 `0|1|3|9` 联合类型。渲染层已做防御性收窄。建议统一。

### D6 轨迹点上限静默丢弃（低）

`render/trajectory.ts` 达到 40,000 点上限后静默 `return`。按 20 m 采样间隔覆盖约 800 km，ASDS 最远场景够用，但静默截断本身不理想，可补一条日志。

---

## 3. 剩余阶段计划

---

## 阶段 2 · 装配（下一步）

目标：**让完整仿真能从起飞跑到触地不崩溃**。这一阶段不要求着陆成功，只要求
全链路打通、数值不发散、面板能看到数据。着陆能否成功是阶段 3 的事。

### 2.1 sim 层

| 文件 | 内容 |
|---|---|
| `sim/simulation.ts` | 固定 5 ms 步长主循环；制导 10 Hz / 控制 100 Hz / 遥测 20 Hz 与物理步长解耦（见 [docs/04 §5](./04-architecture.md#5-主循环设计)）；阶段事件记录；每步 `isStateFinite` 守护，一旦出现 NaN 立即停机并报告发生在哪个阶段 |
| `sim/telemetry.ts` | 遥测环形缓冲（每图 2,000 点上限，超出降采样）+ 决策日志队列 |
| `main.ts` | 替换阶段 0 占位页，装配 simulation + renderer + ui |

**主循环的两个易错点**：

- 墙钟时间要按 `TIMING.maxFrameTime`（0.1 s）截断再乘 `timeScale`，否则切后台标签页回来会一次推进上千步
- 物理步长必须固定 5 ms 并用累加器消费，**不要**直接用帧间隔积分——否则掉帧会改变仿真结果，可复现性失效（`core/integrator.test.ts` 有一条可复现性断言守着这个前提）

### 2.2 顺带清理契约债务

装配层是唯一同时看得见物理层与控制层的地方，[D1](#d1-上升段质量未计入二级与整流罩高) 与 [D2](#d2-控制层与刚体层的质量特性口径不一致高) 必须在这里还清，否则阶段 3 调不出结果：

- **D1**：给 `massProperties` 加 `phase` 入参，`SEPARATION` 前叠加二级与载荷质量
- **D2**：在 `DerivedState` 增加 `comOffset` 与 `inertia`，让 `control/allocation.ts` 用真实值替换 `TVC_ARM_LENGTH` 与 `estimateInertia()`
- 顺手处理 [D3](#d3-栅格翼缺少连续展开量中)（加 `gridfinDeployRatio`）与 [D5](#d5-enginesfiring-与-enginecount-类型不一致低)（统一类型），改动都很小
- [D4](#d4-制导预报器的-enu-变换忽略地球自转中) 把 `frames.ts` 的精确变换经 `GuidanceContext` 注入

> 改 `types.ts` 会波及多层，建议一次性改完再统一跑全量测试，不要分批改。

### 2.3 待接线的注入点

阶段 1 各 Agent 按契约预留了这些口子，散落在四份交付报告里，务必逐个接上：

| 注入点 | 提供方 | 消费方 |
|---|---|---|
| `shouldIgniteLanding: () => boolean` | `GuidanceDebug.ignitionMargin` 由正穿零 | `vehicle/stateMachine.ts` |
| `mecoPropellantBudget: () => number` | `guidance/ascent.ts` 的 `computeMecoPropellantBudget` | `vehicle/stateMachine.ts` |
| 再入点火触发 | `guidance/entry.ts` 的 `shouldTriggerEntryBurn` | `vehicle/stateMachine.ts` |
| 预测轨迹 / 落点误差圈 | `guidance/predictor.ts` 输出 | `render` 的 `setPredictedPath` / `setImpactError` |

> 状态机对前三项都有保守的内部兜底估算，不接线也能跑，但精度不足以支撑阶段 3 的整定。
> `stateMachine.ts` **不应反向依赖 guidance**，接线必须在装配层完成。

### 2.4 UI 层

| 文件 | 内容 |
|---|---|
| `ui/panels.ts` | 遥测 / 姿态 / 发动机三大面板（字段清单见 [docs/04 §7.1](./04-architecture.md#71-面板布局)） |
| `ui/decisionLog.ts` | **算法决策日志**——逐周期展示 `t_go` / ZEM / ZEV / `ignitionMargin` / 饱和标记 / `reason`。这是项目的核心看点，也是阶段 3 定位问题的主要工具 |
| `ui/charts.ts` | 四联滚动图表（Canvas 2D 自绘）。**速度-高度图要叠加 suicide burn 边界曲线**，让点火唯一解可见 |
| `ui/paramEditor.ts` | 参数实时编辑；增益滑块支持飞行中调整——这是阶段 3 整定的主要手段，务必做出来 |

### 2.5 阶段 2 完成判据

- [ ] 仿真能从 `PRELAUNCH` 跑到 `TOUCHDOWN`（或明确的失败结局），全程无 NaN
- [ ] 状态机 14 个阶段按顺序推进，事件时间线可在面板查看
- [ ] 决策日志逐周期输出，`reason` 字段可读
- [ ] 四联图表正常滚动
- [ ] 参数编辑器可改增益并立即生效
- [ ] 全量测试仍全绿，`tsc` 零错误

---

## 阶段 3 · 集成调试与增益整定

这是最不可预测的阶段。**必须按下面的顺序逐段确认，不要一上来就调着陆段**——
上游任何一段不对，下游都无从判断问题出在自己还是继承来的。

### 3.1 调试顺序

| # | 目标 | 判据 | 对照 |
|---|---|---|---|
| 1 | 跑完不崩 | 全程无 NaN、角速度不发散 | — |
| 2 | 起飞与引力转弯 | 起飞推重比 ≈ 1.41；弹道平滑无突跳 | [docs/01](./01-falcon9-parameters.md) |
| 3 | **Max-Q** | T+60~85 s，动压 25~40 kPa | [docs/02 §2](./02-flight-profile.md#2-rtls-完整时间线) |
| 4 | **MECO** | 速度 1,900~2,400 m/s，高度 60~85 km | 同上 |
| 5 | 姿态环整定 | 全程无振荡，**跨音速段最危险**（压心前移 8% 箭长） | [docs/03 §6.2](./03-guidance-control-algorithms.md#62-增益调度) |
| 6 | 翻转机动 | 180° 无过冲，稳态误差 < 0.5° | — |
| 7 | Boostback 收敛 | 落点预报误差 < 500 m | [docs/03 §2](./03-guidance-control-algorithms.md#2-返场段guidanceboostbackts) |
| 8 | Entry burn | 出口速度 900~1,200 m/s | [docs/02](./02-flight-profile.md) |
| 9 | 气动下降 | 栅格翼能把落点误差收敛到百米级 | — |
| 10 | **动力下降** ★ | 触地垂直速度 < 2 m/s、水平偏差 < 5 m | [docs/05 §4.1](./05-implementation-plan.md#41-功能验收) |
| 11 | ASDS 模式 | 同上，且横向 divert > 10 km 仍收敛 | — |
| 12 | 鲁棒性 | 质量 ±5% / 推力 ±3% / 风扰 15 m/s 仍成功 | [docs/05 §4.2](./05-implementation-plan.md#42-鲁棒性验收) |

### 3.2 预期最难的两处

**姿态环跨音速振荡**（docs/05 风险 R1）
压心在 M≈1 附近前移约 8% 箭长，静稳定裕度剧变，固定增益必然出问题。手段：
面板增益滑块在线调、按 `q̄` 分段调度、必要时给角速度反馈加低通。
注意 D2 修完之前调这个是白费功夫——力臂口径不一致会掩盖真实的增益问题。

**Suicide burn 时序**（docs/05 风险 R2）
着陆时刻推重比恒 > 1，点火早晚各差一秒结果完全不同。建议：
1. 先用**纯一维竖直算例**验证判据（`guidance/landing.test.ts` 已有基础版本）
2. 再放到 3D 全流程里
3. 观察 `ignitionMargin` 穿零是否干净——若在零附近反复抖动，说明预报器步长或阻力模型有问题
4. 关注推力是否长时间贴在上界（`saturated` 含 `throttle_max`）——那是点火过晚的信号，几乎必然撞地

### 3.3 诊断手段

出问题时按这个顺序查，决策日志是主要工具：

| 现象 | 先看什么 |
|---|---|
| 姿态振荡 | 决策日志的 `saturated` 是否含 `gimbal_limit`；角速度是否周期性变号 |
| 落点收敛不了 | `impactPointError` 是否单调下降；`iterations` 是否顶到上限（割线法没收敛） |
| 着陆撞地 | `ignitionMargin` 穿零时刻 vs 实际点火时刻；`t_go` 是否有跳变 |
| 燃料提前耗尽 | MECO 时的 `mProp` vs `computeMecoPropellantBudget` 的预算；boostback Δv 是否超预期 |
| 数值发散 | 哪个阶段出现的；把 `timeScale` 调到 0.25 慢放复现 |
| 结果不可复现 | 检查是否引入了 `Math.random()` 或依赖墙钟时间的逻辑 |

### 3.4 阶段 3 完成判据

- [ ] RTLS 与 ASDS 双模式均能成功着陆
- [ ] 第 3.1 节 12 项全部达标
- [ ] 鲁棒性四项扰动下仍能着陆
- [ ] 相同配置两次运行结果完全一致

---

## 阶段 4 · 质量门禁

### 4.1 验收清单

完整清单见 [docs/05 §4](./05-implementation-plan.md#4-验收标准)，重点：

- [ ] `pnpm typecheck` 零 Error
- [ ] `pnpm build` 成功
- [ ] 全量单元测试通过
- [ ] 桌面浏览器 1× 倍速 ≥ 60 fps，4× 倍速 ≥ 30 fps
- [ ] 单个制导周期耗时 < 2 ms（含落点预报迭代）
- [ ] UI 验收：五种相机可切换、决策日志可读、速度-高度图叠加了点火边界曲线

### 4.2 文档同步

- [ ] 本文档的进度快照与债务清单更新到实际状态
- [ ] 阶段 3 整定出来的增益值回写 `defaultGains()`，并在注释说明整定依据
- [ ] 若阶段 2/3 又发现新的规格错误，补进第 4 节追溯表
- [ ] 根目录补一份 README（面向使用者：怎么跑起来、面板怎么看、能调什么）

### 4.3 二期可选项（不在当前范围）

见 [docs/05 §7](./05-implementation-plan.md#7-后续可选扩展二期不在本次范围)：G-FOLD 凸优化制导、蒙特卡洛打靶、整流罩回收、星舰剖面、物理层 Worker 化、遥测导出。

---

## 4. 已修正的规格错误（追溯记录）

这些都是**实现阶段反向证伪的文档/契约错误**，已修正入库。记录在此以免重蹈：

| # | 错误 | 后果 | 修正 |
|---|---|---|---|
| E1 | docs/03 §7 的 `w_rcs = 1 − max(w_tvc, w_gridfin)` | 动力下降段 `w_tvc=1` 把 RCS 权重锁死为 0。但 TVC 力臂沿纵轴，`τ = r×F` 的滚转分量恒为零，滚转会彻底失控 | RCS 改为终级无条件承接残差；文档补警告框 |
| E2 | docs/03 §5.3 的 `T_cmd = m×\|a_cmd + g_compensation\|` | ZEM 定义已预先扣除重力贡献，`a_cmd` 本身即推力加速度，再补一次是重复计算，推力系统性偏大 | 改为 `T_cmd = m×\|a_cmd\|`；注明终端模式不走 ZEM/ZEV，那里必须显式抵消重力 |
| E3 | `constants.ts` 把 `ATMOSPHERE.layers.baseAltitude` 标注为"几何高度" | US1976 分层实为**位势高度**。缺换算导致剖面在 71 km 处错位约 800 m，压强偏差 12% | 补 `geopotentialRadius` 常量与警告；`atmosphere.ts` 加 `H = r₀Z/(r₀+Z)` 换算 |
| E4 | docs/01 记 LZ-1 距发射场 "~9 km" | 按 `SITES` 中经纬度实算为 14,830 m（haversine 独立验证） | 三处文档与注释均已更正 |
| E5 | 派工要求"验证质心随推进剂消耗单调移动" | 该要求本身错误，导致实现用端点线性插值抹平真实曲线，质心行程从 13.5 m 压到 3.0 m | 恢复真实液面下降模型，测试改为验证"先降后升" |

---

## 5. 派工经验（供后续阶段参考）

本项目阶段 1 由 5 个 Agent 并行完成，主进程负责契约锁定与逐个复核。踩到的坑：

1. **单个 Agent 范围过大会零产出**。第一次派工给了一个 Agent 10 个文件、1000+ 行，它试图一次性输出全部代码，撞上 64K 输出上限被中断，**所有骨架函数原样未动**。拆成三分之一大小后正常。派工时应明确要求：逐文件完成、写完立刻跑测试、**报告禁止粘贴源码全文**。

2. **要警惕自证测试**。有一版大气测试写作 `atmosphereAt(layer.baseAltitude)` 对照 `layer.baseTemperature`——分层边界处 `dh=0`，公式必然退化成 base 值，误差恒为 0，这条断言无论实现对错都通过。复核时应问："这个测试在实现错误时会失败吗？"

3. **Agent 报告的数字要独立验算**。出现过报告把 20 km 处的偏差数字写成 71 km 处的（0.99% vs 实际 12.03%），结论方向虽对但数据不可信。

4. **Agent 提出的契约质疑往往是对的**。上表 E1~E4 全部由 Agent 在实现时发现并顶回来，经独立验算确认属实。收到"文档这里似乎有问题"的报告时，应先验算再判断，不要默认文档正确。

5. **并行前必须锁死契约**。`types.ts` 与 `core/math.ts` 先行锁定后，三组才能零冲突并行。跨组依赖（如制导需要重力/阻力）用注入接口（`EnvironmentModel`）解耦，让被依赖方未完成时下游仍可独立开发与测试。
