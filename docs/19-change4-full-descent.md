# 19 · 嫦娥四号 15 km 六阶段动力下降与粗—精接力避障（`CE4_FULL_DESCENT`）方案

> 状态：**已完成**（2026-12-11 在分支 `feat/change4-lunar-hda` 交付，在已交付 `CE4_HOVER_HDA` 200 m 悬停避障专项之上，补齐 `CE4_FULL_DESCENT` 15 km 完整六阶段动力下降、2 km 光学阴影粗避障与 100 m 激光三维精避障接力、Auto-Warp 自动加速与 15 km 球面月表远景渲染）。
>
> 分工策略（沿用双阶段黄金流水线）：
> - **Phase 4A（核心代码、球面动力下降、光学粗避障与 UI 集成 · `codex` / `gpt-6.2-sol` / `xhigh`）**：球面中心引力动力学与 15 km 初态、六阶段闭环制导（主减速 → 快速调整 → 2 km 光学阴影粗避障 → 100 m 激光精避障 → 避障平移 → 4 m 关机四腿缓冲）、虚拟光学粗避障相机与纯视觉阴影/方差危险图算法、Auto-Warp 自动倍速与闹钟预设、大厅/路由/HUD 双剖面切换与光学粗避障雷达图层、全量单元测试与闭环验收。
> - **Phase 4B（15 km 球面月表远景、官方参考高空贴图与粗避障 3D 可视化 · `codex` / `gpt-6.2-astra` / `high`）**：半径 1,737.4 km 球面月表远景壳层（消除 15 km 高空边缘穿帮，无缝衔接靶区高精度 DEM）、参考中国航天嫦娥二号全月影像图色调与环形山形态的高空月面程序化/烘焙纹理、2 km 光学粗避障 3D 视锥/阴影危险热图投影、500 km 级下降轨迹与 LCAM 高空俯瞰视觉精修。

---

## 1. 硬约束（零回归与架构红线）

1. **零回归**：
   - `CE4_HOVER_HDA`（200 m 悬停避障专项）的物理轨迹、400 发多策略基准行为、自定义障碍布放及现有 17 个月球测试文件必须 **100% 保持通过、无退化**；
   - 既有 8 款地球火箭（含 `src/sim/golden.test.ts`）与天问二号小行星任务 **0 行物理改动、100% 零回归**。
2. **依赖矩阵不动（`docs/04 §8`）**：
   - `src/guidance/lunar/`（含新增 `coarseAvoidance.ts` 与 `fullDescentGuidance.ts`）**严禁导入 `src/physics/`**；光学粗避障算法只能消费物理层输出的 `OpticalCoarseObservation` 单色灰度图，绝不允许偷看 `LunarTerrainField` 高程真值；
   - `src/render/lunar/` **严禁导入 `src/physics/`、`src/guidance/` 或 `src/sim/`**；
   - `src/vehicle/lunarStateMachine.ts` 不反向依赖 `src/guidance/`。
3. **确定性与 Node 单测友好**：严禁使用 `Math.random()` 或墙钟时间；所有高空贴图与几何均支持纯 Node 无 DOM 环境下 `vitest` 直接通过。
4. **15 km 全流程闭环验收硬指标**：
   - `CE4_FULL_DESCENT`（标称 Seed 42、`VON_KARMAN_NOMINAL`）完整经历：`MAIN_BRAKING` → `PITCH_UP` → `COARSE_AVOIDANCE`（2 km 光学粗避障触发并完成宏观修正）→ `APPROACH_DESCENT` → `HOVER_SCAN`（100 m 激光三维精避障）→ `AVOIDANCE_TRANSLATE` → `SLOW_DESCENT` → `FREE_FALL_TOUCHDOWN`（4 m γ 关机）→ `TOUCHDOWN`（`SAFE_TOUCHDOWN`）；
   - 总飞行时长落于 **620 – 780 s**（贴近嫦娥四号“黑色 750 秒”），进入 200 m 精避障窗时水平位置落入核心精避障靶区（$\|\mathbf{p}_{xy}\| \le 40\text{ m}$）、推进剂余量合理（~80–180 kg）、最终触地指标与 `CE4_HOVER_HDA` 同级安全（$v_z \le 3.8\text{ m/s}$，$v_h \le 0.8\text{ m/s}$，静止倾角 $\le 8^\circ$，喷管净空 $> 0.25\text{ m}$）；
   - 四种 HDA 精避障策略均可在 `CE4_FULL_DESCENT` 末段无缝接力执行，且用户在靶区手动布放的障碍物在 15 km 全段下降到 100 m 时依然能被激光雷达真实检出并规避。

---

## 2. 15 km 球面月心动力学与全段参数核算

### 2.1 为何必须采用月心球面中心引力（禁止平坦月面假设）
- 15 km 近月点轨道速度约 **$1,692\text{ m/s}$**，主减速段沿月面水平飞越弧长约 **400 – 470 km**（地心/月心张角 $\sim 14^\circ$）；
- 在该速度下，曲率离心加速度 $v_h^2 / (R_{\text{moon}} + h) \approx 1.63\text{ m/s}^2$ 几乎完全抵消当地月球重力 $g \approx 1.60\text{ m/s}^2$；若用平坦直角系重力，将凭空多出数百 m/s 的虚假重力损失。

### 2.2 靶心切面月心坐标与无缝衔接方案
- 以着陆靶点 $(0, 0, 0)$ 为原点、当地 ENU 为基准轴（$+z$ 沿靶点当地天顶），定义月球质心在局部系中的固定坐标：
  $$\mathbf{c}_{\text{moon}} = (0, 0, -R_{\text{moon}}), \qquad R_{\text{moon}} = 1,737,400\text{ m}$$
- 对任意位置 $\mathbf{p}$：
  - 月心矢量 $\mathbf{r} = \mathbf{p} - \mathbf{c}_{\text{moon}}$，$r = \|\mathbf{r}\|$，当地天顶单位矢量 $\hat{\mathbf{u}}_r = \mathbf{r} / r$；
  - 球面高度 $h_{\text{sph}} = r - R_{\text{moon}}$；
  - 精确中心引力加速度 $\mathbf{g}(\mathbf{p}) = -\dfrac{\mu_{\text{moon}}}{r^3}\mathbf{r}$；
  - 当进入核心精细靶区（$\|\mathbf{p}_{xy}\| \le 1,500\text{ m}$ 且 $h_{\text{sph}} \le 3,000\text{ m}$）时，球面曲率落差小于 $0.65\text{ m}$（在 $\pm 100\text{ m}$ 靶区内 $< 0.003\text{ m}$），直接无缝切换至 `LunarTerrainField.heightAt(x, y)` 精密表面高度，零跳变接入现有 100 m 悬停激光避障与四腿接触物理！
  - 注：`CE4_HOVER_HDA` 保持现有物理积分路径不变，确保既有金标准与 400 发基准逐位一致。

### 2.3 `CE4_FULL_DESCENT` 标称起始参数与时间预算

| 参数 | 标称取值 | 物理依据 |
|---|---|---|
| 起始球面高度 $h_0$ | **15,000 m** | 15×100 km 椭圆轨近月点动力下降起点 `[官方/论文]` |
| 起始切向水平速度 $v_{h,0}$ | **1,692.5 m/s**（沿大圆向靶点 $+x$ 方向进近） | 15×100 km 环月椭圆轨近月点活力公式 $\sqrt{\mu(2/r_p - 1/a)}$ `[核算]` |
| 起始上游大圆弧距 $S_0$ | 由标称制导闭环整定（约 **380 – 450 km**，即着陆点上游月心角 ~12.5°–14.8°） | 保证主减速结束后精准抵达靶点上空 5.5–6 km 处进入近垂直下降 `[核算]` |
| 触地干重 $m_{\text{dry}}$ | **1,340 kg** | 与 `CE4_HOVER_HDA` 完全一致 |
| 15 km 起始推进剂 $m_{\text{prop},0}$ | **1,370 kg**（可调 1,280 – 1,500 kg；起始湿重 **2,710 kg**） | 总 $\Delta v \approx 1,880\text{–}1,950\text{ m/s}$，$I_{sp} = 310\text{ s}$，抵达 200 m 时剩余 ~110–140 kg 无缝衔接精避障 `[核算]` |
| 7500 N 主发动机 | 1,500 – 7,500 N，$I_{sp} = 310\text{ s}$ | 主减速段满推力 ~460–500 s，平均加速度 ~3.6 m/s² |

---

## 3. 六阶段飞行剖面与 2 km 光学粗避障设计

### 3.1 完整阶段序列（扩展 `LunarPhase`）

| 阶段 | 高度与速度区间 | 典型时长 | 制导与传感器行为 |
|---|---|---|---|
| **1. `MAIN_BRAKING`**（主减速段） | $h: 15\text{ km} \to \sim 5.8\text{ km}$<br>$v_h: 1,692 \to \sim 60\text{ m/s}$ | ~460 – 500 s | 7500 N 高推力反推减速；显式多项式 / ZEM-ZEV（球面局部切平面加速度映射）精准收敛至靶点正上方 5.8 km、近零水平速度点，复现嫦娥四号月背高空切入垂直进近特征 |
| **2. `PITCH_UP`**（快速调整段） | $h: \sim 5.8\text{ km} \to \sim 4.8\text{ km}$ | ~20 s | 20 s 内将着陆器从近水平刹车态平稳俯仰抬头至近竖直向下（倾角 $< 12^\circ$），光学相机视轴对准下方月面，速度平稳收拢 |
| **3. `COARSE_AVOIDANCE`**（接近与光学粗避障段） | $h: \sim 4.8\text{ km} \to 200\text{ m}$<br>（**~2,000 m 触发光学粗避障成像**） | ~110 – 140 s | 距月面 **~2,000 m** 时启动虚拟光学相机获取下方 $600\text{ m}\times 600\text{ m}$ 单色阴影灰度图 → 纯视觉粗避障算法剔除大型粗撞击坑与强阴影险区 → 选出平坦粗安全落区并执行 20–120 m 级宏观平移，在 200 m 高度精准交棒给精避障！ |
| **4. `APPROACH_DESCENT`** | $200\text{ m} \to 100\text{ m}$ | ~10 s | 复用既有 200 m → 100 m 垂直减速段 |
| **5. `HOVER_SCAN` → `AVOIDANCE_TRANSLATE`** | $100\text{ m} \to 30\text{ m}$ | ~35 – 50 s | 复用既有 100 m 激光三维扫描精避障 + 4 种策略（含 45 m 复扫改道与四足偏航） |
| **6. `SLOW_DESCENT` → `FREE_FALL_TOUCHDOWN` → `TOUCHDOWN`** | $30\text{ m} \to 4\text{ m} \to 0\text{ m}$ | ~20 s | 复用既有 4 m γ 关机与四腿弹塑性触地缓冲判定 |

### 3.2 虚拟光学粗避障相机与纯视觉粗避障算法

- **中尺度粗避障地貌**（`src/core/lunar/lunarTerrain.ts` 扩展环带 $[-400\text{ m}, +400\text{ m}]^2$）：
  - **严禁改动核心靶区 $[-60\text{ m}, +60\text{ m}]^2$ 的确定性高度场**（确保 `CE4_HOVER_HDA` 零回归）；
  - 在外环 $70\text{ m} \sim 380\text{ m}$ 之间叠加数座大型粗避障撞击坑（直径 $40\text{–}130\text{ m}$、深度 $6\text{–}20\text{ m}$），为 2 km 光学相机提供清晰的高反差黑影坑壁；
  - 在 `CE4_FULL_DESCENT` 主减速瞄准点引入可控/标称粗瞄准偏置（例如指向外环大型撞击坑边缘 $(+75\text{ m}, +40\text{ m})$，或随 Seed 扰动），让 2 km 光学粗避障真实发挥作用——识别出原进近下方的大坑阴影，主动规划宏观平移切回平坦的精细靶区附近！
- **虚拟光学成像相机**（`src/physics/lunar/sensorSimulation.ts::simulateOpticalCoarseCamera`）：
  - 视场角约 $20^\circ \times 20^\circ$，2,000 m 高度覆盖约 $700\text{ m}\times 700\text{ m}$，输出 $96 \times 96$ 像素单色灰度图 `OpticalCoarseObservation`（像元约 ~7.3 m）；
  - 按太阳方向 $\hat{\mathbf{s}}$（低仰角侧光，与 `lunarSceneController` 光照一致）用月面 Lommel-Seeliger 反射率 + 沿太阳方向的地形自遮挡阴影追踪计算每像素灰度（0 = 纯黑阴影，1 = 强受光坑缘），叠加轻微相机读出噪声（确定性 PRNG）。
- **纯视觉粗避障算法**（`src/guidance/lunar/coarseAvoidance.ts`，严禁导入 `physics/`）：
  - 仅消费 `OpticalCoarseObservation` 灰度矩阵：
    1. **暗影危险检测**：局部窗口内阴影像素（亮度 $< I_{\text{shadow}}$）比例越高越危险（对应大坑背阴壁与深坑底）；
    2. **纹理/明暗跳变检测**：Sobel 梯度幅值与局部灰度标准差（对应受光斜坡与陡峭坑缘明暗分界）；
    3. **综合粗安全度与 EDT**：生成二值粗安全域并计算欧氏距离变换 $d_{\text{coarse}}$，在可达修正半径（如 $\le 140\text{ m}$）内综合粗安全度、边缘裕度与向标称目标区的贴近度，选出最优粗安全中心 $(x_c^*, y_c^*)$ 并记录 `COARSE_SCAN` / `COARSE_TARGET_SELECTED` 中英双语决策日志。

---

## 4. Auto-Warp 自动加速、HUD 与高空 3D 视觉升级

1. **Auto-Warp 与闹钟节点**（复用 `src/sim/autoWarp.ts` & `src/sim/alarmClock.ts`）：
   - `CE4_FULL_DESCENT` 倍速挡位扩展至 `[0.25, 0.5, 1, 2, 4, 8, 16, 32]`；
   - 默认开启 Auto-Warp（`maxRate = 32`），在主减速段自动提速并在临近「快速调整 (`PITCH_UP`)」「2 km 光学粗避障 (`COARSE_AVOIDANCE`)」「100 m 激光精避障 (`HOVER_SCAN`)」「4 m 关机 (`FREE_FALL_TOUCHDOWN`)」前平滑阶梯降回 `1×`；手动切倍速即刻退出交还控制权。
2. **大厅、路由与 HUD**：
   - `lunarLobby.ts` 顶部增加剖面切换按钮组（镜像 `asteroidLobby.ts`）：**「200 m 悬停避障 (`CE4_HOVER_HDA`)」** 与 **「15 km 完整下降 (`CE4_FULL_DESCENT`)」**；切换剖面自动同步推荐起始推进剂（120 kg vs 1,370 kg）与简介；
   - `viewState.ts` 完整路由支持 `#/home/CE4_HOVER_HDA`、`#/mission/CE4_HOVER_HDA`、`#/home/CE4_FULL_DESCENT`、`#/mission/CE4_FULL_DESCENT`；
   - `lunarHud.ts` 工程抽屉新增 **「光学粗避障图层」**（展示 2 km 拍摄的单色阴影灰度图 + 粗危险轮廓 + 原进近点红叉 → 粗选安全区蓝青靶环），100 m 后自动切回激光三维 4 视图热力雷达，完整串联“粗—精接力避障”视觉叙事！
3. **15 km 球面月表与远景渲染（Phase 4B · `gpt-6.2-astra` `high`）**：
   - **大尺度球面月表壳层（`lunarHorizonShell` / `lunarWorld.ts` 升级）**：构建以 `(0, -1_737_400, 0)` 为球心的真实月球曲率广域壳层（覆盖着陆区周围 650 km 航迹及地平线），参考中国航天嫦娥二号全月影像图的高反差月背高地/南极-艾特肯盆地环形山纹理（程序化多尺度环形山与月海/高地反照率烘焙贴图，GPL-3.0 合规、纯 Node 友好），与核心靶区高精度 DEM 平滑融合无裂缝；
   - **2 km 光学粗避障 3D 视锥与投影**：`hdaVisualizer.ts` 支持绘制 2 km 光学相机扫描框、粗避障阴影危险叠层与粗平移轨迹弧线；
   - **15 km 全程轨道轨迹线 & 相机自适应**：`lunarCameras.ts` 根据高度自适应裁剪面与跟拍距离，使 15 km 高空反推刹车、6 km 快速抬头、2 km 光学俯瞰、100 m 激光扫描与 4 m 月尘着陆全程画面流畅震撼。
