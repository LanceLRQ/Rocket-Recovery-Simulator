# 03 · 制导与控制算法设计

> 本文档是核心算法的实现规格，对应 `src/guidance/` 与 `src/control/`。
> 所有公式均给出可直接编码的形式，符号约定见第 0 节。

---

## 0. 符号约定与坐标系

### 坐标系

| 名称 | 定义 | 用途 |
|---|---|---|
| **ECI** 地心惯性系 | 原点地心，Z 轴指北极，X 轴指春分点 | 动力学积分的基准系 |
| **ECEF** 地心固连系 | 随地球自转 | 着陆点坐标定义 |
| **ENU** 站心系 | 原点着陆点，East-North-Up | 制导计算与面板显示 |
| **BODY** 体坐标系 | 原点质心，+X 沿箭体轴指向头部 | 气动力矩、执行机构 |

制导计算全部在 **ENU** 系进行（近程平面近似），动力学积分在 **ECI** 系，两者通过固定旋转矩阵 + 自转牵连速度转换。

### 符号

| 符号 | 含义 | 单位 |
|---|---|---|
| `r`, `v` | 位置、速度矢量 | m, m/s |
| `q` | 姿态四元数（BODY → ECI） | — |
| `ω` | 体系角速度 | rad/s |
| `m` | 当前总质量 | kg |
| `g` | 重力加速度矢量 | m/s² |
| `T` | 推力大小 | N |
| `Isp` | 比冲 | s |
| `q̄` | 动压 `½ρv²` | Pa |
| `t_go` | 剩余飞行时间 | s |
| `r_f`, `v_f` | 目标位置、目标速度 | m, m/s |

---

## 1. 上升段制导（`guidance/ascent.ts`）

### 1.1 垂直上升 + 俯仰程序

起飞后保持姿态锁定竖直，`h > 500 m` 后施加一个小的俯仰偏置：

```
θ_cmd = θ_vertical - Δθ_kick        // Δθ_kick ≈ 1.5°，朝向发射方位角
```

俯仰偏置只维持到速度矢量偏离竖直 `> 2°`，随后交给引力转弯。**这一步的目的是给引力转弯提供初始扰动**——完全垂直的火箭在理想模型中永远不会转弯。

### 1.2 引力转弯

核心思想：**推力始终沿速度矢量方向**，让重力自然地把弹道压弯，全程攻角 `α ≈ 0`，气动载荷最小。

```
q_cmd = quatFromVectors(BODY_X_AXIS, normalize(v_relative_to_air))
```

其中 `v_relative_to_air = v - v_wind - ω_earth × r`（扣除风与地球自转牵连）。

### 1.3 Max-Q 节流桶（throttle bucket）

```
预测峰值动压：以当前状态快速前向积分 20 s，取 q̄ 最大值 q̄_peak

if q̄ > 0.80 × q̄_peak:
    throttle = 0.70
else:
    throttle = 1.00
```

真实火箭使用预装订的时间程序，本项目采用闭环预测版本——**效果等价但更能体现算法性**，且在参数被用户改动后仍然自适应。

### 1.4 轴向过载限幅

```
a_axial = (T - D) / m
if a_axial > 4.0 g:
    throttle *= (4.0 g × m + D) / T
    throttle = clamp(throttle, throttleMin, 1.0)
```

### 1.5 MECO 判据 —— 回收燃料预算反向规划

**这是上升段与回收段的耦合点。** MECO 不能等燃料烧完，必须提前给回收留出预算：

```
m_budget = m_boostback + m_entry + m_landing + m_margin

其中（用齐奥尔科夫斯基公式反算）：
  m_boostback = m_after_sep × (1 - exp(-Δv_boostback / (Isp_vac × g0)))
  m_entry     = 同理，Δv_entry ≈ 500 ~ 800 m/s
  m_landing   = 同理，Δv_landing ≈ 350 ~ 500 m/s
  m_margin    = 5% 安全裕度

Δv_boostback 由落点预报器给出（RTLS 模式约 1,200~1,600 m/s；ASDS 模式为 0 或很小）

MECO 条件：mProp <= m_budget
```

仿真启动时执行一次**离线预算规划**，飞行中每个制导周期用实际状态**在线更新** `Δv_boostback`，使 MECO 时刻自适应。

---

## 2. 返场段（`guidance/boostback.ts`）

### 2.1 落点预报器

一个轻量的前向弹道积分器，只考虑重力与阻力，粗步长（0.5 s）以保证实时性：

```
function predictImpactPoint(state, maxTime = 600):
    s = clone(state)
    while s.h > 0 and s.t < maxTime:
        a = gravity(s.r) + drag(s.r, s.v) / s.m
        s = rk2Step(s, a, dt = 0.5)          // 预报器用 RK2 即可
    return s.r_horizontal                     // ENU 水平投影
```

### 2.2 燃烧参数反解（割线法）

需要求解的是二维问题：**燃烧时长 `t_burn`** 与 **推力方向俯仰角 `θ_bb`**，使预报落点收敛到目标点。

```
未知量：x = [t_burn, θ_bb]
残差：  F(x) = predictImpactPoint(propagateBurn(state, x)) - r_target

用割线法 / 有限差分牛顿法迭代：
  J ≈ [ (F(x + δ_1) - F(x)) / δ_1 , (F(x + δ_2) - F(x)) / δ_2 ]
  x ← x - J⁻¹ F(x)

收敛判据：|F(x)| < 500 m，或迭代 > 8 次（超时降级为上一周期解）
```

**实时性保障**：每个制导周期只做 1~2 次迭代（把迭代摊到多个周期上），因为状态在连续变化，本质上是一个**滚动优化**过程。

ASDS 模式下此模块被跳过，或仅执行很短的姿态调整燃烧。

---

## 3. 再入段（`guidance/entry.ts`）

再入点火的目标是**热防护**，不是制导。目标函数是"进入稠密大气时的速度"：

```
触发条件：
    h < 70 km  且  predictVelocityAt(h = 40 km) > v_limit    // v_limit ≈ 1,100 m/s

燃烧时长反解（一维，二分法）：
    求 t_burn 使得  predictVelocityAt(h = 40 km, after burn) = v_target

    v_target ≈ 1,000 m/s（RTLS）/ 1,100 m/s（ASDS，余量更紧）

发动机配置：3 台（中心机 + 对称两台），保证推力矢量过质心
姿态：箭底朝向速度矢量（retrograde），即翻转后的姿态保持
```

同时对**峰值动压**做保护：若预测 `q̄_peak > 70 kPa`，延长燃烧时长。

---

## 4. 气动下降段（`guidance/aeroDescent.ts`）

无动力段，唯一控制手段是 **4 片栅格翼**。

### 4.1 制导目标

产生一个横向气动力，把预测落点拉向目标点。控制量是**攻角 `α`** 与**倾侧角 `σ`**（bank angle）。

```
落点误差：  e = r_target - predictImpactPoint(state)

期望横向加速度（比例导引 + 阻尼）：
    a_lat_cmd = Kp_aero × e / t_go²  -  Kd_aero × v_lateral / t_go

能力上限（可产生的最大法向力）：
    a_lat_max = q̄ × S × CN_max / m,    CN_max ≈ 2.0 × sin(α_max)cos(α_max), α_max ≈ 20°

饱和处理：
    a_lat_cmd = clampMagnitude(a_lat_cmd, a_lat_max)

解算姿态指令：
    α_cmd = asin(clamp(|a_lat_cmd| × m / (q̄ × S × 2.0), -1, 1)) / 2      // 由 CN 反解
    σ_cmd = atan2(a_lat_cmd.east, a_lat_cmd.north)                        // 倾侧方向
    q_cmd = 由 retrograde 姿态绕速度矢量旋转 σ_cmd，再抬起 α_cmd 得到
```

### 4.2 栅格翼作动分配

4 片栅格翼编号 1~4 周向均布，偏角 `δ₁..δ₄`：

```
俯仰力矩：  δ_pitch = (δ₁ - δ₃) / 2
偏航力矩：  δ_yaw   = (δ₂ - δ₄) / 2
滚转力矩：  δ_roll  = (δ₁ + δ₂ + δ₃ + δ₄) / 4      // 同向偏转产生滚转

反解（由控制器输出的三轴力矩指令 τ 分配到 4 片）：
    δ₁ = δ_roll + δ_pitch
    δ₂ = δ_roll + δ_yaw
    δ₃ = δ_roll - δ_pitch
    δ₄ = δ_roll - δ_yaw

约束：|δᵢ| ≤ 20°，|δ̇ᵢ| ≤ 30 °/s
超限时按比例缩放全组（保持力矩方向不变，牺牲幅值）
```

### 4.3 有效性判据

栅格翼力矩正比于动压。当 `q̄ < 2 kPa` 时基本无效，此时姿态控制回落到冷气 RCS。控制分配模块按 `q̄` 做平滑加权，见第 7 节。

---

## 5. 动力下降段（核心算法）

> 实现文件：`guidance/landing.ts` ★ 本项目算法价值的集中体现

### 5.1 ZEM/ZEV 最优能量制导

**问题描述**：在剩余时间 `t_go` 内，从当前状态 `(r, v)` 到达目标状态 `(r_f, v_f = 0)`，使控制能量 `∫|a|²dt` 最小。

这是一个有闭式解的两点边值问题：

```
零控脱靶量（Zero-Effort-Miss）：
    ZEM = r_f - (r + v·t_go + ½·g·t_go²)

零控速度差（Zero-Effort-Velocity）：
    ZEV = v_f - (v + g·t_go)

最优反馈制导律：
    a_cmd = 6·ZEM / t_go²  -  2·ZEV / t_go
```

物理含义直白：`ZEM` 是"若从现在起完全不控制，会偏离目标点多远"，`ZEV` 是"触地时速度会差多少"。制导律就是这两个误差的加权反馈。

### 5.2 `t_go` 在线求解

最优 `t_go` 由代价函数 `J = ∫|a|²dt` 对 `t_go` 求极值得到。代入 `a_cmd` 展开后得到关于 `t_go` 的**四次方程**：

```
J(t_go) = (1/t_go³)·(12|ZEM|² - 12·ZEM·ZEV·t_go + 4|ZEV|²·t_go²)

令 dJ/dt_go = 0，整理得：
    t_go⁴·|g|²·... （完整展开见实现）

工程做法（更稳健）：
    用牛顿迭代直接对 dJ/dt_go = 0 求根
    初值：t_go_init = 2·|r - r_f| / |v|
    迭代 3~5 次，约束 t_go ∈ [0.5, 60] s
    若迭代发散 → 回退到上一周期的 t_go - dt
```

`t_go` 是面板上最值得展示的量之一：它会随着接近目标而单调下降到 0，任何跳变都意味着制导出现异常。

### 5.3 推力约束处理

ZEM/ZEV 给出的是**无约束最优解**，实际推力有上下界和方向限制：

```
1) 幅值约束
    T_cmd = m × |a_cmd|                    ← 不要再加重力补偿，理由见下
    T_cmd = clamp(T_cmd, T_min, T_max)
      T_min = engineCount × thrustSeaLevel × 0.40
      T_max = engineCount × thrustSeaLevel × 1.00

2) 方向锥约束（防止过大倾角导致气动失稳与着陆腿触地角超限）
    与竖直夹角 θ_tilt = acos(dot(normalize(a_cmd), UP))
    if θ_tilt > 20°:
        把 a_cmd 投影回 20° 锥面

3) 饱和标记
    任一约束生效时，在 debug.saturated 中记录，面板高亮显示
```

> **⚠️ `a_cmd` 的语义：它已经是推力加速度，不含重力。**
> ZEM 的定义 `r_f − (r + v·t_go + ½·g·t_go²)` 里已经预先扣除了重力在剩余时间内的贡献，
> 因此 `a_cmd` 求出的就是推力需要提供的那部分加速度。若再叠加一次重力补偿，等于重复计算，
> 会让推力系统性偏大。本节早期草稿写作 `m × |a_cmd + g_compensation|` 是错的，已更正。
>
> 注意终端修正模式（5.6 节）不走 ZEM/ZEV，而是直接的下沉率控制，那里**必须**自己显式
> 抵消重力（`a_z = g + Kp·(v_target − v_z)`）——两种模式的写法不同，但各自都是自洽的。

**约束饱和是判断制导健康度的关键信号**：正常着陆过程中推力应在 40%~100% 之间平滑变化；若长时间贴在上界，说明点火过晚，几乎必然撞地。

### 5.4 ★ 点火时刻求解（Suicide Burn）

这是本项目最值得看的部分。由于 `TWR_min > 1`（见 [01 文档 5.1](./01-falcon9-parameters.md#51-着陆无法悬停)），点火时刻有且仅有一个正确解。

**方法：一维反向能量积分 + 二分法在线迭代**

```
function predictTouchdownVelocity(state, throttleProfile):
    // 假设立刻点火，全程按给定节流策略减速，积分到 h = 0
    s = clone(state)
    while s.h > 0:
        T = engineCount × thrust × throttle
        D = drag(s.h, s.v)
        a = -T/s.m + g(s.h) + D/s.m          // 竖直方向，符号按向下为正
        s.v += a·dt;  s.h -= s.v·dt
        s.m -= T / (Isp × g0) · dt
        if s.m <= dryMass:  return +∞         // 燃料耗尽 → 判定失败
    return s.v                                 // 触地残余速度

每个制导周期计算：
    v_full  = predictTouchdownVelocity(state, throttle = 1.00)
    v_min   = predictTouchdownVelocity(state, throttle = 0.40)

判据：
    if v_full <= 0:
        → 已经错过窗口（即使全推力也会在空中停住再掉下来）→ 告警
    if v_min > 0 and v_full <= 0:
        → 当前处于可行窗口内
    点火时机 = v_full 由正穿零的时刻（即最晚可行点火点）

实际策略：留出 0.5 s 余量提前点火，之后交给 ZEM/ZEV 闭环吸收误差
```

**面板可视化**：绘制"当前高度 vs 预测触地速度"曲线，随着火箭下降，曲线整体下移，穿零瞬间就是点火点。这条曲线把 suicide burn 的唯一性直观地呈现出来。

### 5.5 发动机台数选择

```
if landingEngineCount == 3:
    // 3-1 模式：先 3 台减速，速度降到阈值后关掉 2 台
    if |v| > v_switch (≈ 60 m/s):  engineCount = 3
    else:                           engineCount = 1
else:
    engineCount = 1
```

切换瞬间推力突变，`t_go` 与 `a_cmd` 会跳变——这是真实存在的现象，控制器必须能吸收。**这个切换点是测试制导鲁棒性的好靶子。**

### 5.6 终端修正

`h < 50 m` 后切换到终端模式，抑制横向机动，专注垂直速度归零：

```
v_target_vertical = -min(2.0, 0.4 × sqrt(h))    // 高度越低目标下降率越小
```

避免 ZEM/ZEV 在 `t_go → 0` 时出现 `1/t_go²` 数值奇异。

---

## 6. 姿态控制（`control/attitude.ts`）

### 6.1 四元数误差反馈

```
误差四元数：  q_e = q_cmd⁻¹ ⊗ q_current

取最短路径：  if q_e.w < 0:  q_e = -q_e

控制力矩：    τ_cmd = -Kp × q_e.xyz  -  Kd × ω
```

使用四元数矢量部分作为误差量，避免欧拉角万向节死锁，且在大角度机动（180° 翻转）时依然有效。

### 6.2 增益调度

压心随马赫数前移（见 [01 文档气动系数节](./01-falcon9-parameters.md#气动系数工程近似)），静不稳定度变化剧烈，固定增益必然振荡：

| 阶段 | 主要执行机构 | Kp | Kd | 说明 |
|---|---|---|---|---|
| 上升 | TVC | 中 | 高 | 大动压，需强阻尼 |
| 真空滑行 | RCS | 低 | 中 | 无气动力，弱控制 |
| 翻转机动 | **TVC（单台机低节流点火）+ RCS 辅助** | 中 | 高 | 大角度，需限速；纯 RCS 转不动，见 6.3 |
| 气动下降 | 栅格翼 | 按 `q̄` 缩放 | 高 | 增益 ∝ 1/q̄，保持环路带宽恒定 |
| 动力下降 | TVC | 高 | 高 | 时间紧迫，需快速响应 |

增益表在参数面板中开放为滑块，支持飞行中实时调整——这是调试 6-DOF 姿态环最有效的手段。

### 6.3 角速度限幅

翻转机动使用梯形角速度剖面，避免 bang-bang 控制引起的燃料浪费与过冲：

```
ω_max     = 10 °/s（绝对上限）
ω_allowed = min(ω_max, √(2·α_avail·θ_err))     // 减速曲线
加速段 → 匀速段 → 减速段，减速点由 ω²/(2·α_avail) 反算
```

> ⚠️ **`α_avail` 必须是当前真实可用的角加速度，不能写成常量。**
>
> 它由调用方按「可用力矩 ÷ 实时横向惯量」算出（`control/index.ts` 的
> `availableAngularAccel`），并留 40% 减速余量。减速曲线的全部意义在于
> "以 α 刹车恰好走完剩余角度"，一旦 α 填得比真实能力大，这个前提就不成立：
> 控制器会一路全速转到很小的误差角才开始刹车，而执行机构根本刹不住。
>
> 阶段 3 实测过这个失效：该值曾写死 5 °/s²，而分离后纯 RCS 只有 0.12 °/s²，
> **高估 43 倍**，姿态误差在 10°~175° 之间反复振荡，翻转永远收敛不了。

> ⚠️ **翻转靠 TVC，不靠 RCS。**
>
> 冷气 RCS 在分离后的惯量（约 7.9×10⁶ kg·m²）下只有 0.12 °/s²，把 180° 转到位
> 需约 100 秒、消耗约 195 kg 氮气，而装载量仅 200 kg。因此 `FLIP` 阶段改为
> **单台机以节流下限点火**，借万向节力臂产生约 2.5 °/s² 的角加速度（RCS 的 21 倍），
> 翻转窗口从 50+ 秒压到约 19 秒。
>
> 这不只是省时间：箭体在翻转期间仍以一千多 m/s 的水平速度离场，**返场所需的 Δv
> 直接取决于这个窗口有多长**。代价是约 1.9 t 推进剂与少量速度增量（前半程加速、
> 后半程减速，净效果小）。真实猎鹰 9 号亦是分离后很快点火、靠 TVC 完成转向。

---

## 7. 控制分配（`control/allocation.ts`）

三套执行机构能力差异巨大，按当前物理条件加权分配：

```
权重计算（平滑过渡，避免切换抖动）：
    w_tvc      = (engineOn ? 1 : 0)
    w_gridfin  = smoothstep(1_000, 5_000, q̄)          // 1~5 kPa 之间线性过渡
    w_rcs      = 1                                     // 终级兜底，恒吃全部残差，理由见下

分配（优先级：TVC > 栅格翼 > RCS）：
    τ_tvc     = τ_cmd × w_tvc
    τ_residual = τ_cmd - τ_achieved_tvc
    τ_gridfin = τ_residual × w_gridfin
    τ_residual = τ_residual - τ_achieved_gridfin
    τ_rcs     = τ_residual × w_rcs

各执行机构反解：
    TVC:      gimbal_angle = asin(clamp(τ / (T × armLength), -1, 1))，限 ±5°
    栅格翼:   按 4.2 节公式反解 δ₁..δ₄
    RCS:      bang-bang + 0.5° 死区，消耗氮气
```

**每一级都要计算"实际达成的力矩"再传给下一级**，而不是简单按权重瓜分——因为 TVC 有 ±5° 硬限幅，饱和后的剩余力矩必须由后级补偿。

> **⚠️ TVC 结构上无法产生滚转力矩，RCS 不能被门控掉。**
> 万向节的力臂 `r` 沿箭体纵轴，推力矢量 `F` 偏转后产生的力矩为
> `τ = r × F = (r,0,0) × (Fx,Fy,Fz) = (0, −r·Fz, r·Fy)`，**滚转分量 τ_x 恒为 0**。
> 单台机着陆时没有差动推力可用，滚转通道只能靠 RCS（真空段）或栅格翼（有动压时）。
>
> 因此本节早期草稿的 `w_rcs = 1 − max(w_tvc, w_gridfin)` 是错的：动力下降段 `w_tvc = 1`
> 会把 `w_rcs` 锁死为 0，滚转彻底失控，还与本节自己强调的"残差必须由后级补偿"自相矛盾。
> 正确做法是让 RCS 作为**终级兜底**，无条件接收前两级留下的全部残差——正常工况下残差本就
> 接近零，RCS 不会明显介入；只有饱和或结构性缺口（如滚转）时才真正出力。

---

## 8. 发动机控制（`control/throttle.ts`）

### 8.1 节流指令生成

```
T_cmd = m × |a_cmd|                                    // 由制导给出
throttle_raw = T_cmd / (engineCount × thrust(altitude))
throttle = clamp(throttle_raw, 0.40, 1.00)
```

`thrust(altitude)` 需按大气压插值海平面推力与真空推力：

```
thrust(h) = T_vac - (T_vac - T_sl) × (p(h) / p_0)
```

### 8.2 执行机构动力学

真实发动机不能瞬间响应，建模为一阶滞后 + 速率限幅：

```
节流响应：    τ_throttle = 0.15 s   （一阶惯性）
              节流变化率上限 = 100 %/s

启动延迟：    从点火指令到达到 40% 推力 ≈ 0.5 s（斜坡上升）
关机延迟：    推力衰减到 0 ≈ 0.3 s

TVC 响应：    τ_gimbal = 0.05 s，速率限幅 5 °/s
```

**这些延迟不是装饰**——它们是 suicide burn 必须留 0.5 s 余量的直接原因，也是控制器可能振荡的来源之一。

### 8.3 推进剂消耗

```
ṁ = T / (Isp(h) × g₀)
Isp(h) = Isp_vac - (Isp_vac - Isp_sl) × (p(h) / p₀)
```

同时更新质量、质心位置与转动惯量张量（见 [04 文档](./04-architecture.md) 的 `rigidbody.ts` 设计）。

---

## 9. 算法决策日志规格

面板需要逐周期展示制导内部状态，`GuidanceCommand.debug` 字段定义：

| 字段 | 类型 | 含义 |
|---|---|---|
| `phase` | `Phase` | 当前飞行阶段 |
| `tGo` | `number` | 剩余飞行时间估计（仅动力下降段有效） |
| `zem` | `number` | 零控脱靶量幅值 (m) |
| `zev` | `number` | 零控速度差幅值 (m/s) |
| `ignitionMargin` | `number` | 当前若全推力点火，预测触地速度 (m/s)。**穿零即点火时刻** |
| `impactPointError` | `number` | 落点预报误差 (m)，boostback/aero 段有效 |
| `saturated` | `string[]` | 当前饱和的约束名，如 `["throttle_max", "gimbal_limit"]` |
| `iterations` | `number` | 本周期数值求解的迭代次数（监控实时性） |
| `reason` | `string` | 人类可读的决策理由，如 `"t_go=8.3s, 推力饱和于上界, 预测触地速度 +1.2 m/s"` |

`reason` 字段是面板的主角——把每个制导周期的"火箭为什么现在做这个动作"用一句话说清楚。

---

## 10. 数值稳定性要点

实现时必须处理的坑：

| 风险 | 位置 | 对策 |
|---|---|---|
| `t_go → 0` 时 `1/t_go²` 爆炸 | ZEM/ZEV | 终端模式切换（5.6 节），`t_go` 下限钳位 0.5 s |
| 四元数漂移 | 姿态积分 | 每步归一化 |
| 四元数双覆盖 | 姿态误差 | `q_e.w < 0` 时取反 |
| 牛顿迭代发散 | `t_go` 求解 | 限制迭代次数，失败回退上一周期解 |
| 落点预报耗时过长 | boostback/aero | 粗步长 0.5 s + 迭代摊到多周期 |
| 大动压下姿态环失稳 | 跨音速段 | 增益按 `q̄` 调度 + 速率限幅 |
| 变质量导致惯量突变 | 级间分离 | 分离瞬间做一次状态重置而非连续积分 |
| 积分步长过大 | 着陆末段 | 全程固定 5 ms 步长 RK4，不做自适应 |
