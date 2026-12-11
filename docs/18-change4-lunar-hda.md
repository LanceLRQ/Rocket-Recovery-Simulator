# 18 · 嫦娥四号月球软着陆与悬停自主避障（HDA）方案

> 状态：**已完成**（2026-12-11 在分支 `feat/change4-lunar-hda` 交付，首发覆盖 `CE4_HOVER_HDA` 200 m → 100 m 悬停激光三维避障 → 4 m γ 关机四腿缓冲软着陆专项任务，同步预留 `CE4_FULL_DESCENT` 15 km 全段扩展接口）。
>
> 已定取舍（用户确认）：
> 1. **首发切入范围（悬停精避障专项优先）**：先聚焦 **`CE4_HOVER_HDA`**（起始高度 200 m，约 10 s 切入 100 m 悬停激光三维扫描、避障横向平移与 4 m 关机四腿缓冲触地），把**随机复杂月面地形、非理想虚拟激光雷达、4 种可对比自主避障（HDA）算法、真实 6-DOF 四腿触地稳定性判定、3D 热力可视化与 100 地形蒙特卡洛打靶**做到极致；后续阶段再补齐 15 km 完整六阶段动力下降与 2 km 光学粗避障。
> 2. **默认主角构型**：首发默认**嫦娥四号着陆器**（月球背面南极-艾特肯盆地·冯·卡门撞击坑 `45.444°S, 177.599°E`），严格参照本地实拍图（`/Volumes/文献资料/中国航天/探月工程/嫦娥四号/`）还原金色皱褶 MLI 主体、五星红旗、太阳翼、四条悬臂式缓冲着陆腿（主缓冲支柱+伸缩副撑杆+碟形足垫）、150 N / 10 N 姿控喷口、顶部抛物面天线、地形相机云台、玉兔二号转移双坡道以及嫦娥四号标志性的三根 5 m 低频射电探测仪长鞭天线；嫦娥三号/五号后续扩展。
> 3. **交互式人工造障与自动随机确认**：用户在起飞/降落前大厅或仿真重置面板，除了可切换 5 套难度地形预设与随机种子（Seed），还可直接在**交互式月面地形靶区画布（支持 2D 顶视标定图 / 3D 视口点选）中指定区域放置障碍物（大石块、撞击坑、倾斜坡区）**，或点击 **「自动随机」** 生成一批障碍物布局、预览并点 **「确认」** 锁定地形，随后执行降落观察探测器 GNC 如何临场自主避障。
> 4. **月球高清贴图与开源合规策略**：参考中国航天官方发布的嫦娥二号全月影像图与嫦娥三/四号月面高清实拍图的色温、反照率（灰褐-冷灰微泛黄月壤、高反差白色棱角岩块、撞击坑喷射毯明暗对比）构建高分辨率月面材质与远景月球贴图；仓库内分发资产严守 `GPL-3.0` 开源许可兼容（采用公有领域 / 自由许可参考源或纯程序化高精烘焙纹理，并在 `NOTICE.md` 规范致谢中国探月工程公开影像参考），保持纯 Node 单元测试零 DOM/网络依赖可回退。
> 5. **分工策略**：
>    - **阶段 1（核心代码与算法闭环 · `codex` / `gpt-6.2-sol` / `xhigh`）**：`src/core/lunar/`（含确定性 `LunarTerrainField` 与手动/随机障碍物数据模型）、`src/physics/lunar/`（6-DOF 7500 N 变推力动力学、虚拟激光三维扫描仪仿真、四腿弹塑性触地缓冲动力学）、`src/vehicle/change4.ts` 与 `lunarStateMachine.ts`、`src/guidance/lunar/`（点云 DEM 建图、滑窗平面拟合、欧氏距离变换 EDT 与 **4 种自主避障算法**）、`src/sim/lunarSimulation.ts` 与多 Worker `lunarMonteCarlo.ts`、大厅 `LUNAR_LANDING` 激活、`src/lunarMission.ts`、交互式障碍物布放器（指定区域放障 + 自动随机 + 确认）、激光避障 4 视图热力雷达 HUD、基础可运行场景控制器及全量单元测试 + 100 地形算法对比基准测试。
>    - **阶段 2（高精度三维建模、月面贴图与视觉特效 · `codex` / `gpt-6.2-astra` / `high`，可使用 Blender MCP）**：对照 `/Volumes/文献资料/中国航天/探月工程/嫦娥四号/` 高清实拍图精雕嫦娥四号着陆器三维模型（可借助运行中的 Blender MCP 辅助构建/导出轻量化 GLB 或精细程序化分层几何，同时保证四条着陆腿独立压缩缓冲动画、150 N/10 N 姿控与 7500 N 主发动机对齐、纯 Node 单测回退）、打造参考中国航天官方高清月照质感的月面材质与远景地貌/环形山、精修 3D 激光扫描扫掠光束 + 贴地安全热力网格 + 真空径向月尘羽流 + 降落相机（LCAM）渲染与机库矢量剪影 SVG。

---

## 1. 硬约束（违反任一条均不通过验收）

1. **既有全部任务零回归**：地球 8 款可复用火箭（含 `src/sim/golden.test.ts` 逐位一致金标准）与天问二号 3 个小行星任务（`TW2_*`）必须 **0 行物理改动、100% 自动化测试通过**。
2. **严格遵守单向分层依赖铁律（`docs/04 §8`）**：
   - `src/guidance/lunar/` 与 `src/control/` **严禁导入 `src/physics/`**（制导算法绝不允许直接读取 `LunarTerrainField` 真值或物理状态真值，只能消费虚拟传感器输出的带噪声/遮挡点云观测数据包 `LidarScanObservation`！）；
   - `src/render/lunar/` **严禁导入 `src/physics/`、`src/guidance/` 或 `src/sim/`**（仅依赖 `@/types`、`@/core/lunar/`、`@/render/`）；
   - `src/vehicle/lunarStateMachine.ts` 不反向依赖 `src/guidance/`。
3. **确定性与 Node 单测友好**：
   - 物理积分、随机地形生成、激光测距噪声、避障算法、蒙特卡洛打靶与程序化纹理**严禁使用 `Math.random()` 或墙钟时间**；同配置同 Seed 两次运行结果逐位一致；
   - 所有新增模块必须能在 `vitest` 纯 Node 环境下直接通过（渲染贴图与可选 GLB 资产须提供确定性程序化/几何回退，不得因缺少浏览器 DOM 或 fetch 崩溃）。
4. **物理与算法闭环实测达标**：
   - 标称 `VON_KARMAN_NOMINAL`（标称落点下方 20–25 m 撞击坑壁，坡度 ~15°）：探测器在 100 m 悬停触发激光扫描、检出危险坑壁并自主水平平移 8–22 m 至安全区，4 m γ 关机自由落体，四腿稳态触地判定 `SAFE_TOUCHDOWN`（触地垂速 $\le 3.8\text{ m/s}$、横速 $\le 0.8\text{ m/s}$、静止倾角 $\le 8^\circ$、底部喷管净空 $> 0.25\text{ m}$）；
   - 4 种避障策略须在对应测试场景中体现出**真实可验证的算法差异**（非换皮）：
     - `STEEP_SLOPE_TRAP`（100 m 处被噪声/粗格距掩盖的 25 cm 隐蔽石块）：`DUAL_SCAN_DIVERT`（45 m 二次高精复扫）成功率显著高于单扫 `BASELINE_COST`；
     - 低推进剂 + 远距多坑场景：`FUEL_REACHABLE`（可达集约束）显著降低燃油耗尽率；
     - `EXTREME_SURVIVAL`（全域无 $\theta \le 8^\circ, r \le 0.2\text{ m}$ 完美平地）：`FOOTPAD_AWARE`（偏航四足跨石精算）能求生站稳而传统硬阈值策略失败或高倾翻。
   - **手工布障生效验证**：用户在标称安全落点 $(0, 0)$ 手动放置巨石或撞击坑后确认运行，探测器必须真实探测到该人工障碍物并自主规避着陆到周边安全区！

---

## 2. 嫦娥四号着陆器工程参数表（`src/vehicle/change4.ts`）

> 参数交叉核实自张洪华等《嫦娥三号自主避障软着陆控制技术》（2014）、《嫦娥四号着陆器制导导航与控制系统》（2019）、雷娟萍等《嫦娥三号 7500 N 变推力发动机研制》（2014）及中科院上海技物所激光三维成像公开资料。

| 参数 | 建模取值 | 来源 / 核验 | 标记 |
|---|---|---|---|
| `id` / 默认 `LunarProfileId` | `'CHANGE4'` / `'CE4_HOVER_HDA'` | 本方案契约 | — |
| 着陆区 | 月球背面 · 冯·卡门撞击坑（`45.444°S, 177.599°E`） | CNSA 官方 | `[官方]` |
| 天体物理参数 | 复用 `MOON_BODY`（$R=1,737.4\text{ km}$, $g \approx 1.622\text{ m/s}^2$, 无大气） | `src/core/bodies/index.ts` | `[官方]` |
| 触地干重 `dryMassKg` | **1,340 kg**（着陆器 1,200 kg + 玉兔二号巡视器 140 kg） | CNSA / 论文 | `[官方/论文]` |
| 200 m 起始推进剂 `initialPropellantKg` | **120 kg**（标称，可调 35–200 kg；约占全段 1,100 kg 预算末段余量） | 齐奥尔科夫斯基核算 | `[核算]` |
| 主体几何尺寸 | $2.2\text{ m} \times 2.2\text{ m} \times 1.6\text{ m}$（高含顶部设备 ~2.4 m） | 实拍图比例与公开数据 | `[实拍/估算]` |
| 四腿着陆足印半径 `footpadRadiusM` | **2.05 m**（对角跨距 **4.10 m**，45°/135°/225°/315° 均布，足垫底面距质心 $-1.15\text{ m}$） | 实拍图与工程文献 | `[论文/估算]` |
| 底部主喷管离地净空 `nozzleClearanceM` | **0.58 m**（足垫未压缩态；压缩 0.25 m 后剩余 ~0.33 m，故障碍石高限 0.20 m） | 实拍图几何核算 | `[实拍/估算]` |
| 转动惯量（干重近似） | `I = diag(1150, 1150, 1450) kg·m²`（按实态质量微调） | 均质箱体+四腿估算 | `[近似]` |
| 主变推力发动机（1 × 7500 N） | 推力范围 **1,500 – 7,500 N**（5:1 连续节流），真空 $I_{sp} = \mathbf{310\text{ s}}$，一阶滞后 $\tau_T = 0.08\text{ s}$，无死区硬关机 | 雷娟萍 2014 / CE-4 公开指标 | `[官方/论文]` |
| 姿控系统（RCS） | 28 台双组元（150 N + 10 N 组合等效三轴最大控制力矩 $\pm 650\text{ N·m}$，比冲 290 s，响应滞后 0.04 s） | 探月工程公开数据 | `[论文/近似]` |
| 激光三维成像敏感器 | FOV **$30^\circ \times 30^\circ$**，100 m 覆盖 **$53.6\text{ m} \times 53.6\text{ m}$**，扫掠时间 **0.25 s**，100 m 格网 $96\times 96$（点距 ~0.56 m）/ 45 m 复扫 $96\times 96$（点距 ~0.25 m），测距噪声 $\sigma_r = \mathbf{0.05\text{ m}}$（可调） | 上海技物所舒嵘团队指标 | `[论文]` |
| γ 关机敏感器高度 | **4.0 m**（距正下方真实表面高度 $\le 4.0\text{ m}$ 触发主发立即硬关机） | 探月工程公开数据 | `[官方/论文]` |
| 安全着陆工程包线 | 坡度 $\le 8^\circ$，粗糙度/障碍高 $\le 0.20\text{ m}$，触地 $v_z \le 3.8\text{ m/s}$，$v_h \le 1.0\text{ m/s}$，静止倾角 $\le 12^\circ$ | 张洪华 2014 / 2019 | `[论文]` |

> **悬停物理自洽验证**：200 m 起始质量 $m = 1,460\text{ kg}$，月球重力 $W = 1,460 \times 1.622 = 2,368\text{ N}$；悬停所需节流比 $2,368 / 7,500 = 31.6\%$，稳稳落在 $[20\%, 100\%]$ 连续变推力包线内；悬停质量流率 $\dot{m} = 2,368 / (310 \times 9.80665) \approx 0.779\text{ kg/s}$，悬停 13 s 耗油仅约 10.1 kg，横向平移 15 m 额外耗油约 12–18 kg。

---

## 3. 随机地形与交互式人工造障设计（`src/core/lunar/lunarTerrain.ts`）

### 3.1 唯一真相源：`LunarTerrainField`（实现 `TerrainField`）

坐标系约定：局部站心 ENU 坐标系（`x` 东、`y` 北、`z` 向上，与 `src/core/terrain/index.ts` 一致；Three.js 渲染层按 `(x, z, -y)` 映射至 Y-up）。覆盖范围：$[-160\text{ m}, +160\text{ m}]^2$（核心避障靶区为 $[-60\text{ m}, +60\text{ m}]^2$）。

四层叠加函数：
$$z(x, y) = z_{\text{macro}}(x, y) + \sum_i z_{\text{crater}, i}(x, y) + \max_j z_{\text{boulder}, j}(x, y) + z_{\text{micro}}(x, y)$$

- **`z_macro`**：全局基底斜坡（可控坡角与方位角）+ 确定性分形值噪声（3 个八度，波长 120 m / 55 m / 24 m）。
- **`z_crater`**：抛物碗内凹 + 高斯隆起坑缘（Rim），支持预设生成与**用户手动放置**。
- **`z_boulder`**：离散多面体/截断棱角椭球石块（含位置、水平半径 $a,b$、高度 $h$、朝向与粗糙度因子），使用 **2D 空间哈希桶（Spatial Hash Grid，桶宽 4 m）** 加速 `heightAt`、`normalAt` 与 `raycast`，既支持高频物理触地查询，又能让激光雷达射线**真实扫出巨石侧面与背面遮挡盲区**！
- **`z_micro`**：厘米级高频月壤起伏（2–4 cm）。

### 3.2 五套内置地形难度预设

| 预设 ID (`LunarTerrainPreset`) | 特点描述 | 默认陷阱与检验目标 |
|---|---|---|
| `VON_KARMAN_NOMINAL` | 复刻嫦娥四号冯·卡门坑：温和起伏 + 撞击坑群 + 稀疏石块 | $(0,0)$ 附近布置 1 座直径 ~22 m 撞击坑壁（坡度 ~15°），逼出 10–16 m 标准精避障 |
| `MARE_IMBRIUM_BOULDERS` | 复刻嫦娥三号雨海实拍：低基底坡度 + **高密度棱角巨石滩** | 原落点周边密布 0.35–1.3 m 巨石，考验距离变换裕度与狭缝穿针选点 |
| `CRATER_LABYRINTH` | 重叠撞击坑群，大面积高坡坑壁，仅留 2–3 处狭窄安全台地 | 考验长距搜索（20–32 m）与 `FUEL_REACHABLE` 可达集燃耗规划 |
| `STEEP_SLOPE_TRAP` | 宏观 6°–9° 斜坡 + 1 块看似平坦但暗藏 **26–32 cm 隐蔽矮石** 的次优台地 | 考验 `DUAL_SCAN_DIVERT` 45 m 二次高分辨率复扫并当场改道 |
| `EXTREME_SURVIVAL` | 全域基底倾角 8.5°–10.5° 且散落碎石（无传统硬阈值完美平地） | 考验 `FOOTPAD_AWARE` 四足偏航耦合跨石与极限降级求生 |

### 3.3 交互式障碍物布放器（用户指定区域放障 + 「自动随机」+「确认」）

新增结构化自定义障碍物清单 `LunarCustomObstacle[]`（纳入 `LunarSimConfig`，可随配置保存、回放与导出）：

```ts
export type CustomObstacleKind = 'BOULDER' | 'CRATER' | 'SLOPE_PATCH'

export interface LunarCustomObstacle {
  readonly id: string
  readonly kind: CustomObstacleKind
  /** 局部 ENU 坐标 (m)，范围 [-55, 55] */
  readonly x: number
  readonly y: number
  /** 石块半宽 / 撞击坑半径 / 坡区半径 (m) */
  readonly radiusM: number
  /** 石块高度 (m) / 撞击坑深度 (m) / 坡区最大抬升 (m) */
  readonly heightM: number
  /** 坡区倾斜方位角或石块朝向 (rad) */
  readonly azimuthRad: number
}
```

**交互流程（大厅准备页 + 仿真工具栏均可打开「月面障碍布放」面板）**：
1. 面板内置一个 **$100\text{ m}\times 100\text{ m}$ 顶视月面地形交互画布**（绘制当前基底等高线、现有坑与巨石、标称原落点 $(0,0)$ 十字准星与 100 m 激光视场方框 $53.6\text{ m}\times 53.6\text{ m}$）；
2. **手动指定区域放置**：选择障碍类型（`巨石` / `撞击坑` / `陡坡丘`）及尺寸档位（小/中/大），点击或拖拽画布上任意区域即可实时放置（支持右键/点击删除单个障碍、或「清空自定义」）；
3. **一键「自动随机」**：点击【自动随机】按钮（基于递增确定性种子），按当前选定区域（全视场 / 原落点陷阱区）或难度自动随机散布一批石块与撞击坑，并在画布上即时预览；
4. **「确认并应用」**：点击【确认】将最终障碍清单锁定写入 `LunarSimConfig.customObstacles`，重建唯一真相源 `LunarTerrainField` 与 3D 地形网格，随即启动/重跑仿真，直接观察探测器如何扫描、标红这些障碍并临场改道！

---

## 4. 虚拟传感器与 4 种自主避障算法规格（`src/physics/lunar/sensorSimulation.ts` & `src/guidance/lunar/`）

### 4.1 虚拟激光三维成像传感器（物理层产出，制导层只读消费）

- 位于 `src/physics/lunar/sensorSimulation.ts`（唯一允许调用 `LunarTerrainField.raycast` 的感知模块）；
- 输出 `LidarScanObservation`（纯数据结构定义在 `src/core/lunar/types.ts`）：包含扫描时刻探测器估计位姿、网格维度 $N\times N$、每个回波点的三维坐标（已加确定性高斯测距噪声 $\sigma_r$、微姿态运动畸变及 IMU 去畸变残差）与有效性标志（`VALID` / `OCCLUDED` / `OUT_OF_RANGE`）；
- **遮挡盲区真实建模**：若射线途中撞击巨石前缘或撞击坑近壁，则其后方无法直视的地面格网无落点，重采样到 DEM 时显式标记为 `OCCLUDED`。

### 4.2 通用 DEM 制图与危险度提取（`src/guidance/lunar/hazardMap.ts`）

严禁导入 `physics/`，纯数学处理 `LidarScanObservation`：
1. 将有效点云投影重采样为局部水平 DEM 栅格（网格步长 $\Delta g$：100 m 扫描取 `0.55 m`，45 m 复扫取 `0.25 m`）；
2. 对每个中心格点 $(u, v)$，取覆盖着陆器足印 + 净空裕度的圆形滑窗（半径 $R_w = 3.0\text{ m}$，直径 $6.0\text{ m}$）：
   - 统计窗内有效点比例，若盲区或空洞占比 $> 15\%$ 标记为 `OCCLUDED`；
   - **最小二乘平面拟合** $z = a x + b y + c$，计算局部坡度 $\theta = \arccos(1 / \sqrt{1 + a^2 + b^2})$；
   - **局部粗糙度 / 障碍高差**：$r = \max_{k \in W} |z_k - (a x_k + b y_k + c)|$（稳健抑制单点噪声可取 98 分位或与邻域中值滤波联动，同时保留 $\ge 0.20\text{ m}$ 石块峰值）；
3. **二值安全域与欧氏距离变换（EDT）**：
   - 安全硬判据：$S(u,v) = [\theta \le \theta_{\max}] \wedge [r \le r_{\max}] \wedge [\text{valid}]$（默认 $\theta_{\max} = 8^\circ, r_{\max} = 0.20\text{ m}$）；
   - 使用两遍扫描法（Meijster / Felzenszwalb 线性时间 $O(N^2)$ 精确 EDT）计算每个安全格点到最近危险格点的欧氏距离 $d_{\text{margin}}(u, v)$。

### 4.3 四种可对比自主避障策略（`src/guidance/lunar/siteSelector.ts`）

| 策略 ID (`LunarHdaStrategy`) | 触发高度与扫描次数 | 核心决策公式与行为 |
|---|---|---|
| `BASELINE_COST` | 100 m 单次扫描 | 在 $S(u,v)=1$ 且 $d_{\text{margin}} \ge 1.0\text{ m}$ 的格点中极小化：<br>$$J = 0.35\frac{\theta}{\theta_{\max}} + 0.35\frac{r}{r_{\max}} + 0.20\,e^{-d_{\text{margin}}/3.0} + 0.10\frac{\|\Delta\mathbf{p}\|}{R_{\text{fov}}}$$<br>若无满足硬阈值格点则回退到坡度+粗糙度最小点。 |
| `FUEL_REACHABLE` | 100 m 单次扫描 | 先依据剩余推进剂 $m_{\text{prop}}$、悬停质量 $m$、下降高度 $h$ 与最大倾角 $\phi_{\max}=16^\circ$ 解析估算平移燃耗 $\Delta m_{\text{divert}}(\|\Delta\mathbf{p}\|)$ 及**最大安全可达半径 $R_{\text{reach}}$**（留出 12 kg 缓降与应急余量）；仅在 $\|\Delta\mathbf{p}\| \le R_{\text{reach}}$ 内选点，并将燃耗项权重随推进剂余量紧张程度动态提升：$w_f = 0.15 + 0.55\cdot \operatorname{clamp}(1 - m_{\text{margin}}/40, 0, 1)$。 |
| `DUAL_SCAN_DIVERT` | **100 m 首扫 + 45 m 二次高精复扫** | 100 m 按燃料可达代价选出初选安全点并开始平移下降；降至 **45 m** 时执行第二次高分辨率（格距 0.25 m）扫描，复验当前锁定点周边 6 m 窗内是否存在原本被 100 m 粗格距漏检的 $\ge 0.20\text{ m}$ 障碍或超限坡度；若安全度不达标，立即触发 **`RETARGET_DIVERT` 在线二次侧移重规划**，并将决策写入日志与 3D 轨迹高亮！ |
| `FOOTPAD_AWARE` | 100 m 首扫 + 45 m 复扫 + **四足偏航联合精算** | 当常规安全域存在时择优选点并附加四足净空校验；当常规安全域**为空或极窄**（如 `EXTREME_SURVIVAL` 全域斜坡碎石）时，对 Top-K 候选中心点枚举偏航角 $\psi \in \{0^\circ, 15^\circ, 30^\circ, 45^\circ, 60^\circ, 75^\circ\}$：<br>① 采样 4 个足垫坐标 $(x_k, y_k)$ 对应 DEM 高程 $z_k$；<br>② 拟合 4 足着陆平面倾角 $\theta_{\text{pad}}$ 与四足共面误差（悬空高度差）；<br>③ 检查着陆器中心半径 0.85 m 范围内最大石高 $z_{\text{center}} - z_{\text{padPlane}}$ 是否小于主喷管净空（留出缓冲压缩量后 $< 0.30\text{ m}$）；<br>④ 极小化倾翻风险与喷管撞石风险，输出最优 $(x^*, y^*, \psi^*)$ 并由姿控系统在避障段主动转体对准偏航角 $\psi^*$！ |

### 4.4 六阶段状态机（首发 200 m 专项）与制导律

- 阶段序列（`LunarPhase`）：
  `APPROACH_DESCENT`（200 m → 100 m 垂直减速）→ `HOVER_SCAN`（100 m 悬停 4–6 s 稳姿 + 激光扫描建图选点）→ `AVOIDANCE_TRANSLATE`（100 m → 30 m，含 `DUAL_SCAN_DIVERT` 在 45 m 处触发 `RESCAN_DIVERT` 二次复扫与改道，采用带 $\phi_{\max} \le 16^\circ$ 倾角限幅的三阶多项式 / ZEM-ZEV 平移制导与偏航角跟踪）→ `SLOW_DESCENT`（30 m → 4 m 以 $-2.0\text{ m/s}$ 垂直缓降并消除横速）→ `FREE_FALL_TOUCHDOWN`（4 m γ 关机敏感器触发主发硬关机 → 自由落体 → 四腿异步触地弹塑性缓冲与 3 s 稳态观测）→ `TOUCHDOWN` / `FAILED`。
- 4 腿触地缓冲物理（`src/physics/lunar/landerContact.ts`）：
  - 实时计算 4 条腿足垫在世界系的位置与速度，逐腿查询 `LunarTerrainField.heightAt`；
  - 轴向缓冲力采用**弹塑性屈服模型**（压缩阶段达到蜂窝铝/拉伸杆屈服力平台 $F_{\text{yield}}$ 时产生不可逆塑性行程 $\delta_{\text{pl}}$，回弹刚度低且仅恢复弹性段，完全杜绝“月球弹簧床”假象）；
  - 切向采用库仑摩擦（$\mu_s = 0.70$）；
  - 实时检测主喷管底部球体是否与地面/巨石相交（触发 `NOZZLE_STRIKE`），积分至静止或 3 s 后综合判定：`SAFE_TOUCHDOWN` / `HARD_LANDING` / `NOZZLE_STRIKE` / `TIP_OVER` / `PROPELLANT_EXHAUSTED`。

---

## 5. 系统集成与文件架构清单

完全参照 `asteroid`（天问二号）独立深空域模式接入，零污染地球火箭主链路：

```text
src/
├── core/lunar/
│   ├── types.ts                  # LunarProfileId, LunarHdaStrategy, LunarTerrainPreset, LunarCustomObstacle, LidarScanObservation, HazardMapGrid, LunarSimConfig, LunarState, LunarTelemetrySample
│   ├── lunarConstants.ts         # 冯·卡门坑站点、7500N/激光/着陆包线标称常量
│   ├── lunarTerrain.ts           # 唯一真相源 LunarTerrainField（实现 TerrainField + 空间哈希巨石射线求交 + 5 套预设 + 自定义障碍物合并）
│   └── index.ts
├── physics/lunar/
│   ├── lunarDynamics.ts          # 6-DOF 月球重力 + 7500N 节流滞后 + RCS 姿控力矩
│   ├── sensorSimulation.ts       # 虚拟激光三维成像敏感器（30° FOV 射线投射 + 5 cm 噪声 + 遮挡盲区 + IMU 畸变/去畸变）
│   └── landerContact.ts          # 四腿独立异步触地 + 蜂窝铝/拉伸杆弹塑性吸能 + 喷管净空/倾翻检测
├── vehicle/
│   ├── change4.ts                # 嫦娥四号规格与默认 LunarSimConfig
│   └── lunarStateMachine.ts      # 阶段推进与终局物理判定
├── guidance/lunar/               # 【严禁 import physics/】
│   ├── hazardMap.ts              # 点云重采样 DEM + 滑窗平面拟合 + 精确线性时间 EDT
│   ├── siteSelector.ts           # 4 种 HDA 选点策略 + 候选点排行榜（Top-3）+ 偏航四足精算
│   └── hdaGuidance.ts            # 悬停定高 + 平移多项式/ZEM-ZEV + 45 m 二次复扫改道 + 偏航对准 + 4 m 关机
├── sim/
│   ├── lunarSimulation.ts        # 确定性仿真会话（200 Hz 物理 / 10 Hz 制导 / rewindTo 关键帧 / 决策日志 / 遥测导出）
│   ├── lunarMonteCarlo.ts        # 多地形 + 多策略批量对比统计（支持按策略横向输出成功率/燃耗/倾翻率）
│   └── lunarMonteCarloWorker.ts  # Web Worker 并发执行器
├── render/lunar/                 # 【阶段 1 提供可运行基础版，阶段 2 由 6.2-astra + Blender MCP 精雕升级】
│   ├── lunarWorld.ts             # 实现 WorldEnvironment：纯黑星野、参考官方月照的月面纹理/DEM 网格、Instanced 巨石群、远景环形山
│   ├── change4Model.ts           # 嫦娥四号着陆器（支持 Blender MCP 导出 GLB + 分层可动四腿/姿态喷口/鞭状天线/坡道 + Node 回退）
│   ├── lunarPlume.ts             # 7500 N 真空低仰角扩散羽流 + 150 N/10 N 姿控羽流 + 贴地月尘径向扬尘
│   ├── hdaVisualizer.ts          # 3D 激光扫描光束扫掠 + 地面贴合安全热力网格 + 原落点红叉/最优靶心/四足偏航预览/三维平移弧线
│   ├── lunarCameras.ts           # 6 机位：追踪 / 降落相机 LCAM / 激光热力俯瞰 / 月面仰拍 / 环绕 / 双路分屏
│   └── lunarSceneController.ts   # 独占 SceneContext，复用 PostProcessingPipeline 与 DEEP_SPACE 光照预设
├── ui/
│   ├── lunarLobby.ts / .css      # 月球大厅配置抽屉（含地形预设、避障算法选择与内嵌障碍布放触发入口）
│   ├── lunarObstacleEditor.ts / .css  # 交互式障碍布放器（指定区域点击放巨石/坑/坡 + 【自动随机】 + 【确认】）
│   ├── lunarHud.ts / .css        # 直播风 HUD + 激光避障 4 视图热力雷达（高程/坡度/粗糙度/代价+可达圆）+ Top-3 候选点表
│   └── lunarMonteCarloPanel.ts   # 多地形 × 多算法横向对比打靶面板（支持单发一键复现）
├── lunarMission.ts               # 月球域动态懒加载装配点（镜像 src/asteroidMission.ts）
└── assets/vehicles/change4.svg   # 嫦娥四号机库矢量剪影
```

**主工程最小侵入改动点（严格限定）**：
- `src/ui/homeLobbyDomains.ts`：将 `LUNAR_LANDING.status` 从 `'upcoming'` 升级为 `'ready'`，注册 `CHANGE4` 就绪卡片与 `CE4_HOVER_HDA` 剖面（保留 `CHANGE5` 为规划中）；
- `src/app/viewState.ts`：扩展 `RoutedMission` 与 `isLunarProfile` 支持 `#/home/CE4_HOVER_HDA` 与 `#/mission/CE4_HOVER_HDA`；
- `src/ui/homeLobby.ts` & `src/main.ts`：镜像 `asteroid` 懒加载分支挂载 `lunarLobby` 与 `lunarMission`，**不触碰任何地球火箭与小行星核心代码**；
- `public/textures/` & `public/models/` & `NOTICE.md`：若引入轻量化月面参考贴图或 Blender 导出 `.glb` 模型，须确保体积轻量（贴图 $\le 1\text{ MB}$，GLB $\le 2\text{ MB}$）、离线零外链、并在 `NOTICE.md` 规范致谢。

---

## 6. 两阶段 Codex 派工与验收门槛

### 阶段 1：核心代码与算法闭环（`gpt-6.2-sol` · `xhigh`）
- **职责范围**：完成全部 `core/lunar/`、`physics/lunar/`、`vehicle/change4.ts`、`vehicle/lunarStateMachine.ts`、`guidance/lunar/`（全部 4 种 HDA 策略）、`sim/lunarSimulation.ts` + `lunarMonteCarlo*`、`ui/lunar*`（含交互式手动/自动随机放障器与 4 视图激光热力雷达）、`src/lunarMission.ts`、大厅与路由接入、以及可完整运行的 `render/lunar/` 基础三维可视化。
- **验收门禁**：
  1. `pnpm typecheck` 0 错误；
  2. `pnpm test` 全量通过（含既有全部测试 + 新增地形/传感器/4 策略避障/四腿触地/手动放障/确定性/UI 测试）；
  3. 自动化算法基准测试证明：5 套地形预设标称通过，4 种算法在各自针对场景体现真实差异，手动放置障碍物能触发真实改道。

### 阶段 2：高精度 3D 建模、月球官方参考贴图与视觉精修（`gpt-6.2-astra` · `high` · 可使用 Blender MCP）
- **职责范围**：
  1. 对照 `/Volumes/文献资料/中国航天/探月工程/嫦娥四号/` 实拍图（重点 `20190111034036.jpg`、`20190104041518.jpg`、`CE4-2020.10.12.jpg`、`CE4-2021.05.07.jpg`），使用 Blender MCP 辅助构建并精修嫦娥四号高精 3D 资产（或高细节可动部件 + 烘焙法线/金色皱褶 MLI 材质），确保：主体、金色皱褶 MLI、五星红旗、太阳翼、顶部抛物面天线、地形相机云台、3 根 5 m 长鞭天线、背面双坡道、150 N/10 N 姿控喷口与 7500 N 主喷管还原到位，且**4 条悬臂着陆腿支持实时独立缓冲压缩动画**；
  2. 参考中国航天官方高清月球照片（嫦娥二号全月图 / 嫦娥四号月面实拍色温与细节），精修 `lunarWorld.ts` 月面材质、多尺度撞击坑/棱角巨石视觉表现、远景冯·卡门环形山轮廓与硬阴影；
  3. 精修 `hdaVisualizer.ts`（3D 多波束激光扫描扫掠光束 + 贴地热力网格 + 靶心/四足预览）与 `lunarPlume.ts`（真空宽角扩散尾焰 + 贴地径向吹扬月尘粒子）；
  4. 绘制高质量 `src/assets/vehicles/change4.svg` 机库矢量图，更新 `NOTICE.md` 致谢说明。
- **验收门禁**：
  1. 不破坏任何阶段 1 接口与物理真值一致性（3D 地形网格与巨石同 `LunarTerrainField` 严丝合缝，零穿模）；
  2. `pnpm typecheck && pnpm test && pnpm build` 全绿，且在浏览器实机中画面精致流畅、无控制台报错。
