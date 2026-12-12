# 猎鹰 9 号一级回收模拟 · 文档索引

本目录存放项目的调研结论、算法设计与实施规划。01~05 在编码开始前完成，作为实现阶段的唯一事实来源（Single Source of Truth）；06 起是随开发推进增补的活文档与专项方案。

## 文档清单

| 文档 | 内容 | 用途 |
|---|---|---|
| [01-falcon9-parameters.md](./01-falcon9-parameters.md) | 猎鹰 9 号 Block 5 真实参数调研 | 载具建模的数据来源，`src/vehicle/falcon9.ts` 直接对应此文档 |
| [02-flight-profile.md](./02-flight-profile.md) | 发射与回收飞行剖面、事件时间线 | 飞行状态机与事件触发条件的依据 |
| [03-guidance-control-algorithms.md](./03-guidance-control-algorithms.md) | 制导律、姿态控制、发动机控制算法设计 | 核心算法实现规格，含完整公式与伪代码 |
| [04-architecture.md](./04-architecture.md) | 技术架构、模块划分、接口契约 | 代码组织与模块间协议 |
| [05-implementation-plan.md](./05-implementation-plan.md) | 任务分解、并发派工、验收标准 | 施工计划与质量门禁 |
| [06-open-issues.md](./06-open-issues.md) | **当前进度、契约债务、待办、已修正的规格错误** | **活文档 —— 开新会话或接手时先读这一篇** |
| [07-references.md](./07-references.md) | 外部参考资料索引，含核验状态标注 | 查证某个判断的外部依据（第三方 PDF 与译稿不随仓库分发，仅留链接与摘录） |
| [08-aero-descent-trim-feedforward.md](./08-aero-descent-trim-feedforward.md) | 气动下降段配平前馈改造方案（**已实施**，见 06 文档 E35） | 落点偏差 1166 → 399 m 的方案与实施记录；含**四处**被实测推翻的原始结论（§7.3 的着陆燃烧假设与 §7.4 的增益取值后来也被 E37/E39 推翻） |
| [09-ui-redesign-broadcast.md](./09-ui-redesign-broadcast.md) | 新版 UI 方案初版（**已被 11 取代**，保留为过程记录） | 设计令牌、组件规格、落地路径（早期静态 HTML 草稿已移出仓库） |
| [10-ui-design-directions.md](./10-ui-design-directions.md) | UI 设计方向三选一 + "AI 味"成因复盘（**已选定 C · 电影级 FUI**） | 三套设计方向文字复盘（早期静态比选草稿已移出仓库） |
| [11-ui-c-deepening.md](./11-ui-c-deepening.md) | C 方案深化：广播层 + 工程抽屉 + **旋转自适应弧形事件轴**（**已实施**） | 含旋转弧的几何推导与两处自激振荡的踩坑记录；文首列出实施时的三处偏离 |
| [12-render-modernization.md](./12-render-modernization.md) | 3D 渲染现代化改造：WebGL2 后期管线、程序化贴图、箭体/发射场/LZ/驳船重建模、海面、尾焰、粒子、云层、夜间模式（**已实施**） | §6 列出与规格的偏离、性能实测与已知局限；渲染层新缺陷 E71~E75 记在 docs/06 |
| [13-starship-tower-catch.md](./13-starship-tower-catch.md) | 星舰 / 超重助推器塔臂回收方案：箭型参数化、星舰基地与塔臂建模、超重全剖面捕获、飞船从再入界面起算的捕获（**已实施**） | §3 参数表注明 2026-10 取值时间；§12 为分期 TODO，§13 列出待确认事项 |
| [14-ui-perf-montecarlo-audit.md](./14-ui-perf-montecarlo-audit.md) | UI 清晰度审查、3D 渲染/仿真性能诊断与前端蒙特卡洛/遥测规划（**已实施**） | 记录 UI 审查基线、性能诊断与蒙特卡洛打靶/遥测导出落地方案 |
| [15-falcon-heavy-multi-booster.md](./15-falcon-heavy-multi-booster.md) | 重型猎鹰（Falcon Heavy）多助推器回收模拟方案（**已实施**） | 27 机捆绑动力学、三体编排、多 Worker 并行、多场站渲染与多火箭镜头演示架构 |
| [16-new-glenn-recovery.md](./16-new-glenn-recovery.md) | 新格伦（New Glenn 7×2）海上回收模拟方案（**已实施**） | 7 台 BE-4 参数核验（含灰机百科）、6 腿六边形倾覆、官方船旁偏移→单机悬停平移制导、LPV1 *Jacklyn* 与 LC-36 建模 |
| [17-new-shepard-recovery.md](./17-new-shepard-recovery.md) | 新谢泼德（New Shepard）亚轨道双体回收与通用降落伞方案（**已实施**） | 单台 BE-3PM 氢氧动力、无翻转亚轨道 VTVL、环形翼与 8 片气动减速板、可复用行星无关降落伞引擎、载人舱双体伴飞与导播视角 |
| [18-change4-lunar-hda.md](./18-change4-lunar-hda.md) | 嫦娥四号月球软着陆与悬停自主避障（HDA）方案（**已实施**） | 7500 N 深度变推力悬停、确定性四层月面地形与交互式手动/自动随机放障、虚拟激光三维扫描与 4 种自主避障算法对比、四腿弹塑性触地缓冲与热力雷达可视化 |
| [19-change4-full-descent.md](./19-change4-full-descent.md) | 嫦娥四号 15 km 六阶段动力下降与粗—精接力避障方案（**已实施**） | 15 km 月心球面动力下降、主减速与快速调整段、2 km 虚拟光学阴影粗避障与 100 m 激光精避障接力、Auto-Warp 自动加速与 15 km 球面月表远景 |
| [20-change4-orbital-descent-and-ui.md](./20-change4-orbital-descent-and-ui.md) | 嫦娥四号 100 km 环月轨道全流程降轨与统一广播级 UI 重构方案（**已实施**） | 100 km 环月降轨 / 椭圆轨进近 / 15 km 动力下降 / 200 m 悬停避障四剖面统一流程、全月球三平面贴图与 Floating Origin、全面复用项目广播级 HUD/事件轴/仪表/抽屉/快捷键/闹钟体系 |

## 项目定位

一个运行在浏览器中的猎鹰 9 号一级回收模拟器，**重点不是画面，而是算法**：

- **完整 6-DOF 刚体动力学** —— 位置、速度、姿态四元数、角速度全状态积分，变质量惯量张量
- **五段闭环制导** —— 上升引力转弯 / 返场落点反解 / 再入减速 / 栅格翼气动下降 / ZEM-ZEV 动力下降
- **真实的执行机构约束** —— 节流下限 40%、TVC 摆角 ±5°、栅格翼作动速率限幅、冷气推力器脉冲
- **可视化的算法决策过程** —— 面板逐周期展示 `t_go`、ZEM/ZEV 幅值、点火判据、约束饱和状态与决策理由

## 核心看点

猎鹰 9 号一级在着陆时刻**推重比恒大于 1，物理上无法悬停**（详见 [01 文档第 5 节](./01-falcon9-parameters.md#5-关键约束推导)）。这意味着着陆点火时刻存在唯一解——早一秒会在空中耗尽燃料后被推力反向加速，晚一秒直接撞地。这种被称为 **hoverslam / suicide burn** 的机动，是本项目算法部分最值得呈现的内容。

## 技术选型

| 维度 | 选择 |
|---|---|
| 构建工具 | Vite |
| 语言 | TypeScript（矢量/四元数运算受益于类型检查） |
| 3D 渲染 | Three.js |
| 物理保真度 | 完整 6-DOF 刚体 |
| 回收剖面 | RTLS（返回发射场）+ ASDS（海上驳船）双模式可切换 |
| 动力下降制导 | ZEM/ZEV 最优能量制导 + 点火时刻在线求解 |

## 数据可信度约定

调研数据在文档中按可信度分级标注，实现时不得混淆：

| 标记 | 含义 |
|---|---|
| **[官方]** | SpaceX 官网、FAA/NASA 公开文件明确给出 |
| **[遥测]** | 发射直播实时遥测叠加显示，逐次任务有波动 |
| **[估算]** | 业界普遍引用但无官方确认，或由公开数据反推 |
| **[近似]** | 缺乏公开数据，采用工程经验值或同类构型类比 |
