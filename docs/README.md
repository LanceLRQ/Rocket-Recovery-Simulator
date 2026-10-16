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
| [07-references.md](./07-references.md) | 外部参考资料索引，含核验状态标注 | 查证某个判断的外部依据；`references/` 存许可证允许再分发的原文 |
| [`references-zh/`](./references-zh/) | `references/` 内 5 篇 PDF 的全文中文翻译副本（Markdown，与原文一一对应） | 快速阅读外文参考；公式、图表编号与原文对应，图表以占位标注需对照原 PDF；AI 翻译未经人工校对，引用前请回查原文；arXiv-2604.23013 那篇与原文同为仅限个人使用，按 `.gitignore` 不入库 |
| [08-aero-descent-trim-feedforward.md](./08-aero-descent-trim-feedforward.md) | 气动下降段配平前馈改造方案（**已实施**，见 06 文档 E35） | 落点偏差 1166 → 399 m 的方案与实施记录；含**四处**被实测推翻的原始结论（§7.3 的着陆燃烧假设与 §7.4 的增益取值后来也被 E37/E39 推翻） |
| [09-ui-redesign-broadcast.md](./09-ui-redesign-broadcast.md) | 新版 UI 方案初版（**已被 11 取代**，保留为过程记录） | 设计令牌、组件规格、落地路径；配套可交互 Demo 见 [`ui-demo/index.html`](./ui-demo/index.html) |
| [10-ui-design-directions.md](./10-ui-design-directions.md) | UI 设计方向三选一 + "AI 味"成因复盘（**已选定 C · 电影级 FUI**） | 同一时刻的三版满保真静帧对比，见 [`ui-demo/design-demos/`](./ui-demo/design-demos/) |
| [11-ui-c-deepening.md](./11-ui-c-deepening.md) | C 方案深化：广播层 + 工程抽屉 + **旋转自适应弧形事件轴**（**已实施**） | 含旋转弧的几何推导与两处自激振荡的踩坑记录；文首列出实施时的三处偏离；Demo 见 [`ui-demo/index-v2.html`](./ui-demo/index-v2.html) |
| [12-render-modernization.md](./12-render-modernization.md) | 3D 渲染现代化改造：WebGL2 后期管线、程序化贴图、箭体/发射场/LZ/驳船重建模、海面、尾焰、粒子、云层、夜间模式（**已实施**） | §6 列出与规格的偏离、性能实测与已知局限；渲染层新缺陷 E71~E75 记在 docs/06 |
| [13-starship-tower-catch.md](./13-starship-tower-catch.md) | 星舰 / 超重助推器塔臂回收方案：箭型参数化、星舰基地与塔臂建模、超重全剖面捕获、飞船从再入界面起算的捕获（**实施中**） | §3 参数表注明 2026-10 取值时间；§12 为分期 TODO，§13 列出待确认事项 |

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
