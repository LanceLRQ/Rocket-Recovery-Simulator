# 20 · 嫦娥四号 100 km 环月轨道全流程降轨与统一广播级 UI 重构方案

> 状态：**已完成**（2026-12-12 在分支 `feat/change4-lunar-hda` 完成 Stage A + Stage B + 真实浏览器视觉验收与精修）
>
> 分工策略：由 Codex（`gpt-6.3-astra` / `xhigh`）分两阶段实施：
> - **Stage A（轨道全流程力学、四剖面入口、统一 AlarmClock/AutoWarp 与 3D 完整月球/Floating Origin 渲染）**
> - **Stage B（嫦娥四号 HUD、大厅、仪表、弧形事件轴、避障监视小窗、4-Tab 工程抽屉、飞行图表、结果卡片、参数说明书与快捷键全面对齐火箭/小行星 UI）**

---

## 1. 改造动机与硬约束

### 1.1 要解决的两个核心痛点
1. **降落过程缺少“从环月轨道开始”的完整体验，且默认直接落入短程悬停避障**：
   - 将嫦娥四号的完整流程扩展至 **100 km 环月圆轨 → 远月点降轨点火切入 100 km × 15 km 椭圆准备轨道 → 椭圆轨半圈月背飞越 → 15 km 近月点 7500 N 主减速点火 → 快速调整 → 2 km 光学粗避障 → 100 m 激光三维精避障 → 避障平移 → 4 m 关机四腿软着陆**；
   - 将完整轨道流程（`CE4_ORBITAL_DESCENT`）设为**默认剖面**，同时为用户提供 **4 个可选起飞节点剖面**，想看完整环月降轨或直接玩 200 m 避障都可一键切换。
2. **月球 UI 未复用火箭回收与天问二号小行星的统一广播级 UI 体系**：
   - 彻底废弃当前简陋的独立 `lunarHud.ts` / `lunarHud.css`（原生 `<select>` / `<input type="range">` / `<details>` 硬编码色块）；
   - 全面复用项目共享样式、Token 与模块（`ui-top ui-topbar`、`ui-broadcast-footer`、`ui-overlay-bottom`、`ui-arcbar`、`eventArcGeometry.ts` + `eventArc.css`、`createHudVisibility`、`createAutoWarpToggle`、`createAlarmToast`、`createAlarmPanel`、`ui-overlay-left`、`ui-controlhud`、`ui-drawer`、`ui-corner-hud`、`ui-clean-controls`、`createInfoModal`、`KeybindingStore`），实现与地球火箭、天问二号小行星完全一致的指控台视觉与交互语言。

### 1.2 铁律与零回归约束
1. **零回归**：
   - `CE4_HOVER_HDA`（200 m 悬停避障）与 `CE4_FULL_DESCENT`（15 km 动力下降）的既有路由、核心轨迹物理、400 发多策略基准及自定义障碍物功能 100% 保持通过；
   - 既有 8 款地球火箭（含 `src/sim/golden.test.ts`）与天问二号小行星任务零回归。
2. **依赖矩阵红线（`docs/04 §8`）**：
   - `src/guidance/lunar/` **严禁导入 `src/physics/`**；
   - `src/render/lunar/` **严禁导入 `src/physics/`、`src/guidance/` 或 `src/sim/`**；
   - `src/vehicle/lunarStateMachine.ts` 不反向依赖 `src/guidance/`。
3. **确定性与纯 Node 友好**：严禁 `Math.random()` 或墙钟时间；所有新物理、渲染与 UI 模块均须支持纯 Node `vitest` 测试。

---

## 2. 四剖面统一入口与完整轨道下降力学（Stage A）

### 2.1 四大可选任务剖面（`LUNAR_PROFILES`）

| 顺序 | Profile ID | 中文 / 英文名称 | 起始高度与轨道节点 | 标称起始推进剂（可调范围） | 标称全程时长 | 定位 |
|---|---|---|---|---|---|---|
| **1（默认）** | `CE4_ORBITAL_DESCENT` | 100 km 环月降轨 / 100 km Orbital Descent | **100 km 环月圆轨**（远月点前 45 s）→ 远月点降轨点火 → 100×15 km 椭圆轨半圈滑行 → 15 km PDI 主减速 → 软着陆 | **1,390 kg** (`1,300 – 1,520 kg`) | ~4,070 s（~68 min） | 完整环月降轨到软着陆（默认主流程） |
| **2** | `CE4_ELLIPTICAL_APPROACH` | 椭圆轨末段进近 / Elliptical Approach | **100×15 km 椭圆准备轨道**近月点前 **240 s**（高度 ~20–24 km，上游弧距 ~850 km）→ 轨道滑行与调姿 → 15 km PDI → 软着陆 | **1,372 kg** (`1,280 – 1,500 kg`) | ~900 s（~15 min） | 快速体验轨道进近、调姿建立与近月点点火 |
| **3** | `CE4_FULL_DESCENT` | 15 km 动力下降 / 15 km Powered Descent | **15 km 近月点**直接启动主减速点火 → 6 km 快速调整 → 2 km 光学粗避障 → 100 m 激光精避障 → 软着陆 | **1,370 kg** (`1,280 – 1,500 kg`) | ~657 s（~11 min） | 经典“黑色 700 秒”动力下降（100% 兼容既有路由与测试） |
| **4** | `CE4_HOVER_HDA` | 200 m 悬停避障 / 200 m Hover HDA | **200 m 靶区上空**直接切入 100 m 悬停激光避障 → 4 m 关机四腿软着陆 | **120 kg** (`35 – 200 kg`) | ~55–70 s | 快速测试自定义布放障碍与 4 种避障算法对比 |

> 路由支持：`#/home/<profile>` 与 `#/mission/<profile>` 全面覆盖上述 4 个 Profile ID；切入月球域默认选择 `CE4_ORBITAL_DESCENT`（[change4.ts](../src/vehicle/change4.ts) 与 [main.ts](../src/main.ts) 同步更新）。

### 2.2 新增轨道阶段（扩展 `LunarPhase`）

完整阶段序列：
```
ORBIT_COAST (100 km 环月圆轨滑行)
  → DEORBIT_BURN (远月点降轨点火, Δv ≈ 19.3 m/s, ~7 s)
  → TRANSFER_COAST (100×15 km 椭圆轨滑行 + 近月点前 45 s 建立刹车姿态)
  → MAIN_BRAKING (15 km 近月点主减速点火)
  → PITCH_UP (快速调整)
  → COARSE_AVOIDANCE (接近与 2 km 光学粗避障)
  → APPROACH_DESCENT (200 m → 100 m)
  → HOVER_SCAN (100 m 悬停激光扫描)
  → AVOIDANCE_TRANSLATE (自主避障平移)
  → SLOW_DESCENT (垂直缓降)
  → FREE_FALL_TOUCHDOWN (4 m γ 关机与四腿缓冲)
  → TOUCHDOWN / FAILED
```

### 2.3 球面月心轨道精确衔接与高性能积分

1. **同一轨道平面反向构造（保证 100% 闭环抵达 15 km 近月点）**：
   - 先用 `createFullDescentPlan(pdiPropellantKg)` 确定 15 km 近月点精确入轨点 `entry`（月心矢径 $\mathbf{r}_p = \mathbf{p}_0 - \mathbf{c}_{\text{moon}}$，切向速度 $\mathbf{v}_p$，满足 $r_p = R_{\text{moon}} + 15,000\text{ m}$，$v_p = \sqrt{\mu(2/r_p - 1/a)} = 1,692.5\text{ m/s}$，$r_a = R_{\text{moon}} + 100,000\text{ m}$）；
   - 由 $(\mathbf{r}_p, \mathbf{v}_p)$ 定义精确轨道平面正交基 $(\hat{\mathbf{e}}_p, \hat{\mathbf{e}}_q)$：$\hat{\mathbf{e}}_p = \mathbf{r}_p / r_p$，$\hat{\mathbf{e}}_q = \mathbf{v}_p / v_p$；
   - **100×15 km 椭圆转移轨**：半长轴 $a = (r_p + r_a)/2 = 1,794,900\text{ m}$，偏心率 $e = (r_a - r_p)/(r_a + r_p) \approx 0.023678$，半周期 $T_{\text{half}} = \pi \sqrt{a^3 / \mu} \approx 3,365\text{ s}$；
   - **远月点降轨参数**：100 km 圆轨速度 $v_{\text{circ}} = \sqrt{\mu / r_a} \approx 1,633.5\text{ m/s}$，椭圆远月点目标速度 $v_a = \sqrt{\mu (2/r_a - 1/a)} \approx 1,614.2\text{ m/s}$，降轨脉冲 $\Delta v_{\text{deorbit}} = v_{\text{circ}} - v_a \approx 19.3\text{ m/s}$；
   - **`CE4_ORBITAL_DESCENT` 初态**：在远月点（真近点角 $-\pi$）上游 45 s 处的 100 km 圆轨位置启动，姿态指向反向切向；到达远月点点火窗口触发 `DEORBIT_BURN`（7500 N 反推，采用比能量/半长轴闭环截止：当瞬时近月点高度 $r_{p,\text{inst}} \le R_{\text{moon}} + 15,000\text{ m}$ 时精准关机，精确考虑有限燃烧弧角提前量 $\Delta \theta_{\text{burn}}/2$，使关机后 100×15 km 椭圆轨道的真实近月点严格落在 `entry` 附近）；
   - **`CE4_ELLIPTICAL_APPROACH` 初态**：沿开普勒方程从近月点（$M = 0$）精确回推 $\Delta t = 240\text{ s}$ 得到椭圆轨上 $(\mathbf{r}_0, \mathbf{v}_0)$，初始姿态沿当地航迹方向滑行，最后 45 s 提前转向 `MAIN_BRAKING` 点火刹车姿态；
   - **近月点无缝交棒 `MAIN_BRAKING`**：当探测器在 `TRANSFER_COAST` 经过近月点（径向速度 $v_r = \mathbf{v} \cdot \hat{\mathbf{u}}_r$ 由负过零转正或轨道角抵达近月点门限）时，以**实际剩余推进剂与当前近月点时刻 `brakingStartTimeS`**重锚 `createFullDescentPlan`（将 `referenceAt(nav.t - brakingStartTimeS)` 的轨道平面大圆角对齐到当前近月点状态，消除远月点有限燃烧带来的任何微小相位差），确保后续主减速 → 快速调整 → 2 km 光学粗避障 → 100 m 激光精避障 100% 稳定安全软着陆！
2. **无动力轨道段自适应物理子步**：
   - 在 `ORBIT_COAST` 与 `TRANSFER_COAST` 且高度 $> 10\text{ km}$、距下次点火 $> 10\text{ s}$、主发关闭且无接触时，物理积分采用 **RK4 球面中心引力 0.2 s 步长**（`ORBIT_COAST_DT = 0.2 s`，100×15 km 轨道半圈能量误差 $< 10^{-4}\text{ m}$），并保持姿态四元数平稳跟踪指令；
   - 在点火窗口前 10 s、所有点火阶段与低空阶段自动切回 **200 Hz（`0.005 s`）** 刚体动力学积分。
   - 以 `64×`、60 FPS 播放时，每帧推进约 1.07 秒仿真时间，远离点火窗口的滑行段只需约 6 次 RK4 积分。
3. **统一时间线闹钟与 Auto-Warp（对齐火箭/小行星）**：
   - 废弃简陋的单闹钟包装 `lunarWarp.ts` 限制，直接在 `lunarMission.ts` 中使用项目统一的 `AlarmClock` + `AutoWarp`（[alarmClock.ts](../src/sim/alarmClock.ts)、[autoWarp.ts](../src/sim/autoWarp.ts)），支持用户在工程抽屉 Tab 4（`createAlarmPanel`）中查看/开关/增删闹钟节点、调整最高倍速/观察倍速/停留时长，以及底部 `createAlarmToast` 提示与「立即加速 / 跳过观察」交互；
   - **月球及后续火星 EDL 等行星着陆任务统一以 `64×` 为加速上限**。手动播放和 Auto-Warp 均受此限制，各剖面可设更低上限。
   - 四个剖面均在 T+0 设置「任务开始 / Mission start」。自动挡启动或回退至零秒时以 `1×` 观察至少 15 秒，暂停不计时，可点「立即加速 / Skip wait」提前结束观察。默认中间节点观察 6 秒（15 秒 × 0.4），终段保持观察倍速。
   - 各剖面倍速挡位由 `src/sim/lunarWarp.ts` 统一提供。
     - `CE4_HOVER_HDA`：`[0.25, 0.5, 1, 2, 4, 8, 16]`
     - `CE4_FULL_DESCENT`：`[0.25, 0.5, 1, 2, 4, 8, 16, 32]`
     - `CE4_ELLIPTICAL_APPROACH`：`[0.25, 0.5, 1, 2, 4, 8, 16, 32, 64]`
     - `CE4_ORBITAL_DESCENT`：`[0.25, 0.5, 1, 2, 4, 8, 16, 32, 64]`（默认开启 Auto-Warp，远月点降轨 / 近月点主减速点火 / 快速调整 / 2 km 光学粗避障 / 100 m 激光精避障 / 4 m 关机均为预设闹钟节点，临近自动阶梯回落至 `1×`）。

### 2.4 3D 完整月球球体、Floating Origin 与环月参考轨道线（Stage A 视觉升级）

1. **完整月球 3D 球面三平面纹理（`src/render/lunar/lunarHighlands.ts`）**：
   - 保留已有的无缝全月球测地线网格（从靶区 DEM 边缘延展至 $\pi R_{\text{moon}}$ 对跖点），将 `createHighlandMaterial` 的远景采样从平面 `lunarXY` 升级为 **3D 球面方向 `normalize(position - vec3(0, -R, 0))` 的三平面（Triplanar）多尺度撞击坑/月海/高地采样**（10 km 内保持局部 `lunarXY` 与靶区 DEM 无缝融合，10 km 外完全切换到无极点/无赤道拉伸的球面三平面纹理，呈现月球正面月海与月球背面南极-艾特肯高地的反照率对比）。
2. **相机相对浮点原点偏移（Floating Origin，`src/render/lunar/lunarSceneController.ts`）**：
   - 当探测器处于高空大弧距（如远月点对跖侧距离靶区原点 $3.5 \times 10^6\text{ m}$）时，直接把模型放在 float32 世界坐标 `(0, -3.5e6, 0)` 会产生数十厘米的模型顶点抖动；
   - 在渲染每帧时计算 double 精度锚点偏移（当 `length(frame.position) > 20_000` 时以 `frame.position` 为锚点，否则为 `(0,0,0)`），将 `world.object`、`model.object`、`hda.object`、`plume.dust`、`trail`、`orbitLine` 以及所有相机统一平移 `-anchor`，彻底消除 100 km 环月轨道上的任何模型抖动！
   - 同步调整高空相机 `near` / `far`（如 100 km 时 `near = 1.2 m`、`far = 6_000_000 m`），保证整颗月球与近景着陆器同时清晰无裁剪。
   - 追踪、分屏主画面、环绕和月面仰拍支持左键拖动与滚轮缩放。分屏仅左侧（竖屏为上侧）接收输入。LCAM 与热力俯瞰保持固定。按 `0`、`Home` 或双击画布复位所有视角。
3. **3D 环月参考轨道线与标记**：
   - 在轨道剖面（`CE4_ORBITAL_DESCENT` / `CE4_ELLIPTICAL_APPROACH` / `CE4_FULL_DESCENT`）中，在场景中绘制**参考轨道预览线**（100 km 环月圆轨虚线/淡蓝线 + 100×15 km 椭圆转移轨金琥珀线 + 实时已飞实线），并支持由 HUD「飞行轨道线」开关与「避障辅助层」开关实时控制显隐。

---

## 3. UI 全面对齐重构规格（Stage B）

完全以 [asteroidHud.ts](../src/ui/asteroidHud.ts)、[asteroidEventArc.ts](../src/ui/asteroidEventArc.ts)、[asteroidInstruments.ts](../src/ui/asteroidInstruments.ts)、[asteroidControlHud.ts](../src/ui/asteroidControlHud.ts)、[asteroidEngineering.ts](../src/ui/asteroidEngineering.ts)、[asteroidLobby.ts](../src/ui/asteroidLobby.ts) 与地球火箭 [ui/index.ts](../src/ui/index.ts) 为蓝本，**最大化复用共享模块与 CSS 类名**，彻底替换旧版 `lunarHud.ts` / `lunarHud.css`：

### 3.1 顶部广播状态栏（`header.ui-top.ui-topbar.lunar-top`）
- **左区（`.ui-top__left`）**：
  - `返回大厅` 按钮（`ui-top__return` + `ArrowLeft` 图标）
  - `LIVE` 脉冲徽标（`ui-top__live`，暂停或结束时静止）
  - 任务标题 `CHANG'E-4 · VON KÁRMÁN`（`.lunar-title`，`var(--font-display)`）
  - 状态区：当前阶段标签 + `PHASE k/N` + `FPS`（带 `@container topbar` 响应式降级）
- **右区（`.ui-top__actions`）**：
  - `工程数据面板` 开关按钮（`ui-top__drawer` + `PanelRight`，`E`）
  - **直接复用 `createHudVisibility`**（[hudVisibility.ts](../src/ui/hudVisibility.ts)）：
    - 移除不适用的 `countdown` / `backdrop` 选项；
    - 追加月球专属选项：`避障监视小窗`（`hazardDock`）、`避障 3D 辅助层`（`hdaOverlay`）；
    - 完整支持 `H` 键纯净录屏、提示浮条 `visibility.hint`、右上角自动显隐 `ui-clean-controls` 与极简角标 `ui-corner-hud`。
  - `任务工具` 下拉菜单（`details.ui-top__tools` + `Wrench`）：
    - 「布放月面障碍」
    - 「蒙特卡洛打靶」
    - 「完整决策日志（`L`）」
    - 「切换画质」
    - 「导出遥测 JSON / CSV」
  - `createLanguageToggle()`
  - 「参数说明书」图标钮（`FileText`，打开 `createLunarSpecModal` 对齐 `asteroidSpecModal.ts`）
  - 「免责声明」图标钮（`Info`，复用 `onDisclaimer`）

### 3.2 底部广播主条（`footer.ui-broadcast-footer.lunar-bottom`）
- **上排控制轨（`.ui-overlay-bottom.lunar-control-rail`）**：
  - 左播放组：播放/暂停图标钮（`Space`）+ 快捷倍速按钮组 + `更多`倍速折叠菜单 + **直接复用 `createAutoWarpToggle`**（[autoWarpControls.ts](../src/ui/autoWarpControls.ts)）；
  - 右控制组：带 `<kbd>1</kbd>–<kbd>6</kbd>` 的机位按钮组（追踪 / LCAM / 热力俯瞰 / 月面仰拍 / 环绕 / 分屏）+ 「避障监视小窗」快开钮（`PanelLeft`）+ 「飞行控制」按钮（`SlidersHorizontal`，`F`）+ 底部仪表折叠钮（`ChevronDown`/`ChevronUp`）。
- **下排弧形事件轴 + 核心仪表条（`.ui-arcbar.lunar-broadcast-strip`）**：
  - **弧形事件轴（`src/ui/lunarEventArc.ts`）**：直接复用 [eventArcGeometry.ts](../src/ui/eventArcGeometry.ts) 与 `eventArc.css`，展示当前剖面全阶段的已飞节点与预计未来节点，点击已飞弧段或历史节点弹出标准 `.ui-arc__popover` 确认回退气泡。
  - **双圆形广播仪表（`src/ui/lunarInstruments.ts`）**：复用 `ui-broadcast-instruments` 样式规范：
    1. **动力表盘**：7500 N 主发动机节流外环（20%–100%）+ 中心主发状态 + 四象限 RCS 点火指示 + 推进剂余量读数；
    2. **姿态与着陆表盘**：嫦娥四号着陆器 SVG 剪影实时随倾角旋转 + 月平线 + 四腿触地/压缩指示 + 喷管净空告警态（normal / warning / danger）。
  - **4 格数字主读数（`.lunar-main-readings`）**：
    - `ALT` 月面高（$\ge 1000\text{ m}$ 显示 `km`，以下显示 `m`）
    - `V_Z` 垂速（`m/s`）
    - `V_H` 水平 / 轨道速（`m/s`）
    - 动态第 4 格：高空轨道/主减速段显示 `DIST` 距靶点弧距（`km`）；避障段显示 `MARGIN` 选点安全裕度（`m`）；低空着陆段显示 `CLEAR` 喷管净空（`m`）与触地压缩。
- **极简角标（`.ui-corner-hud.lunar-corner`）**：纯净模式下可独立开启，展示时钟 + 阶段 + 迷你双仪表 + 核心读数。
- **节点与加速 Toast**：直接复用 `createAlarmToast`（[autoWarpControls.ts](../src/ui/autoWarpControls.ts)）。

### 3.3 左侧按需浮层与避障监视小窗
- **左侧紧凑可折叠「避障监视小窗」（`src/ui/lunarHazardDock.ts`）**：
  - 停靠在左侧安全区域（参考 `tw2-side-panels` / `compareDock` 交互，窄屏自动默认收起；在纯净模式、打开 `ui-controlhud` 或 `ui-overlay-left` 或显示着陆结果卡时自动隐退避让）；
  - 顶部带图层切换微胶囊（高空光学粗避障 / 激光高程 / 坡度 / 粗糙度 / 综合代价）与「展开完整分析」快捷按钮；
  - 2 km 光学粗避障与 100 m 激光三维扫描触发时实时绘制灰度图/热力图 + 危险轮廓 + 可达圆 + 候选落点靶心，不打开右侧大抽屉也能完整欣赏自主避障过程。
- **制导遥测浮层（`aside.ui-overlay-left.lunar-guidance`，快捷键 `G`，默认关闭）**：
  - 显示当前避障策略、目标横向误差、速度误差、当前下方坡度/粗糙度/可达半径 + 2 条实时 Sparkline 趋势曲线（月面高度 + 垂速/主发推力）。
- **飞行控制浮层（`aside.ui-controlhud.lunar-flight-control`，快捷键 `F`，默认关闭，对齐 `asteroidControlHud.ts`）**：
  - 飞行时钟与阶段状态、单步 `+0.5s`（`.`）、重跑确认弹窗（`R`）；
  - 进度回退区：`−5s / −15s / −30s / −60s` 快捷钮 + 回退秒数 / 指定时刻表单 + 范围滑块；
  - 机位网格 + 视角复位（`0`）+ 飞行轨道线开关 + 避障 3D 辅助层开关 + 布放障碍快捷入口。

### 3.4 右侧 4-Tab 工程抽屉（`aside.ui-drawer.lunar-drawer`，默认收起）
- **Tab 1 · 动力与着陆机构**：7500 N 主发推力与节流进度条、推进剂余量条、嫦娥四号 RCS 姿控俯/侧视分布图、四条着陆腿实时压缩进度条（`0–25 cm`）与喷管离地净空。
- **Tab 2 · 避障与制导**：5 图层大尺寸热力雷达 + 图例 + Top-3 候选落点对比表 + 最近决策日志 + 「展开完整决策日志（`L`）」按钮（打开 `createLunarDecisionLogModal`）。
- **Tab 3 · 飞行图表（`src/ui/lunarCharts.ts`，对齐 `asteroidCharts.ts`）**：
  - Canvas 高清折线图：月面高度曲线、垂速与水平速度曲线、7500 N 推力与倾角/净空曲线 + JSON/CSV 遥测导出按钮组。
- **Tab 4 · 运行与调参**：
  - **直接复用 `createAlarmPanel`**（[alarmPanel.ts](../src/ui/alarmPanel.ts)）：时间线闹钟增删改与 Auto-Warp 参数设置；
  - 地形预设、Seed、避障算法、推进剂、激光测距噪声实时参数编辑 + 「布放月面障碍」按钮 + 「复位重跑」按钮 + 视图选项。

### 3.5 着陆结算卡、完整快捷键、参数说明书与机库大厅对齐
- **着陆结果浮层（`section.lunar-result`）**停靠在顶部广播栏下方，在工程抽屉以外的区域水平居中。结算时画布避开卡片和底栏，回退或重跑后恢复全幅。保留裁定标题、关键着陆指标（触地垂速、水平滑移、静止倾角、最小喷管净空、最大腿压缩、剩余推进剂、避障平移量、总历时）和「重新模拟」「回退复盘」「布放障碍再测」「返回大厅」「决策日志」。
- **完整快捷键对齐（`src/lunarMission.ts` + `src/main.ts`）**：传入 `KeybindingStore`、`onToggleQuality`、`onDisclaimer`；完整支持 `Space` / `.` / `[` / `]` / `1–6` / `0` / `Home` / `H` / `F` / `G` / `E` / `L` / `R` / `Esc`。
- **机库大厅对齐（`src/ui/lunarLobby.ts` + `src/ui/lunarLobby.css` + `src/ui/homeLobbyDomains.ts`）**：
  - 左侧 `lobby-dossier` 补齐 `dl.lobby-specs` 规格表（月面干重 `1,340 kg`、主发 `1,500–7,500 N`、激光/光学避障视场 `30° / 20°`、四腿缓冲行程 `25 cm`）；
  - 右侧剖面按钮 2×2 网格（100 km 环月降轨 [默认] / 椭圆轨进近 / 15 km 动力下降 / 200 m 悬停避障）；
  - 关键参数收纳进 `details.lobby-group` 折叠卡片（样式对齐 `asteroidLobby.ts`），并在折叠区外/内提供清晰的「布放月面障碍」入口与计数显示；
  - 同步更新 `homeLobbyDomains.ts` 中 `LUNAR_VEHICLE.annotation` 为 `['4 剖面', '4 profiles']` 以及 4 个剖面的简介与推进剂区间。

---

## 4. 验收门禁

1. `pnpm typecheck` 零报错、`pnpm build` 正常产出分包；
2. `LUNAR_BENCHMARK=1 VITEST_MAX_WORKERS=3 pnpm test` 全量通过（零失败、既有地球火箭金标准与 400 发月球避障基准零回归）；
3. **四剖面端到端闭环自动测试**：
   - `CE4_ORBITAL_DESCENT`（标称 Seed 42）：完整经历 `ORBIT_COAST` → `DEORBIT_BURN` → `TRANSFER_COAST` → `MAIN_BRAKING` → `PITCH_UP` → `COARSE_AVOIDANCE` → `APPROACH_DESCENT` → `HOVER_SCAN` → `AVOIDANCE_TRANSLATE` → `SLOW_DESCENT` → `FREE_FALL_TOUCHDOWN` → `TOUCHDOWN`（`SAFE_TOUCHDOWN`），总历时 ~3,900–4,250 s，100 km 降轨后近月点高度误差合理且最终安全软着陆；
   - `CE4_ELLIPTICAL_APPROACH`（标称 Seed 42）：从 ~20–25 km 椭圆轨滑行接入 `MAIN_BRAKING` → `SAFE_TOUCHDOWN`；
   - `CE4_FULL_DESCENT` 与 `CE4_HOVER_HDA`：保持 100% 既有闭环与基准通过；
4. **架构依赖静态审计**：`guidance/lunar/` 无 `physics/` 导入，`render/lunar/` 无 `physics/`/`guidance/`/`sim/` 导入，全局零 `Math.random()`；
5. **真实浏览器视觉核验**：在本地 dev server 下用 Chromium 截取并肉眼核验 100 km 环月轨道视图、2 km/100 m 避障监视小窗视图、4-Tab 工程抽屉、底部弧形时间轴与双仪表、大厅 4 剖面配置页及窄屏响应式效果。
