# 07 · 外部参考资料

> 调试过程中查到的公开资料索引。**不是文献综述**——只收录与本项目某个具体判断
> 直接相关的条目，并写明它印证了什么、没能回答什么。
>
> 能合法再分发的原文存放在 [`docs/references/`](./references/)。

---

## 核验状态约定

外部资料的可信度取决于**我们实际读到了多少**，这一点必须与内容本身分开标注。
与 [docs/README.md 的数据可信度约定](./README.md#数据可信度约定)同理：

| 标记 | 含义 |
|---|---|
| **[已读原文]** | 抓取到正文并直接引用其中的表述 |
| **[仅摘要]** | 读到摘要 / abstract 页，正文未获取 |
| **[仅检索摘要]** | **只有搜索引擎返回的转述，原文一行未读**——引用其结论前必须先自己核 |

⚠️ **[仅检索摘要] 的条目不构成证据。** 它们的作用是"指出该往哪看"，不是"证明某个
数值对不对"。本表里这类条目占多数，别把它们当成已核实的事实用。

---

## 1. 已经用于项目判断的资料

### ZLSA Design · 猎鹰 9 号一级弹道图 **[已读原文]**

<https://zlsadesign.com/infographic/trajectory/spacex-falcon9-booster-dpl/>

**用在哪**：[06 文档 E30 / E34](./06-open-issues.md)。

**印证了什么**：再入燃烧 ~70 km 点火、**~40 km 关机**；着陆燃烧 ~8 km 点火，且
*"on most missions this is done with only the center engine"*。

**起到的作用**：我们的再入燃烧曾在 59.8 km 就关机，与之差一个量级——这条外部数字
直接指出了 ENTRY_BURN 进/出门判据口径分裂的缺陷（触地竖直速度 27.1 → 2.02 m/s）。
"多数任务只用中心一台机"这一条则在四轮之后才用上，成为 E34 改用单台机受控收尾的
外部依据（触地 0.87 → 0.27 m/s，着陆点火 0.74 → 3.71 km）。

> 这条是**资料驱动排查**的样板：当自己的系统在某个量上与真实系统差一个数量级，
> 那个量本身就是线索（[06 文档经验 33](./06-open-issues.md)）。

---

## 2. 气动下降段落点精度（当前主线）

背景见 [08 文档](./08-aero-descent-trim-feedforward.md)：RTLS 落点偏差 1166 m
（判据 5 m），实测 40 km 交接时预报误差只有 800 m——**气动下降段自己把误差做大了**，
根因是箭体守不住配平攻角。

### Simplício, Marcos & Bennani · *Guidance of Reusable Launchers: Improving Descent and Landing Performance* **[仅摘要]**

*Journal of Guidance, Control, and Dynamics*, Vol. 42, No. 10 (2019), pp. 2206–2219
DOI [10.2514/1.G004155](https://doi.org/10.2514/1.G004155)

作者：Pedro Simplício、Andrés Marcos（University of Bristol），Samir Bennani（ESA）

- 出版社版（付费墙）：<https://arc.aiaa.org/doi/abs/10.2514/1.G004155>
- **开放获取的作者接受稿**（Bristol 机构库）：
  <https://research-information.bris.ac.uk/ws/files/203243300/Guidence_of_Reusable_Launchers_Improving_descent_and_landing_performance.pdf>
  （仓库文件名里的 `Guidence` 是对方的拼写，不是笔误）

**摘要要点**：提出 **DESCENDO**（Descending over Extended Envelopes using Successive
Convexification-based Optimisation）——在线序列凸优化制导，定位在"计算效率"与
"弹道最优性"之间。先用传统制导技术做动力下降与着陆的权衡分析，再用凸优化细化。
一级由 **TVC 与翼面经增益调度 PID 操纵**，对比 TVC-only / fins-only / both 三种构型，
含风扰与不确定性的蒙特卡洛。配套结论是气动操纵能提供**可观的控制权能**
（significant control authority）以实现 pinpoint landing。

**为什么是最该读的一篇**：本项目当前卡在"权能存在但用不上"——10 km 处横向权能上限
22.8 m/s²，实际产生 0。这篇的**增益调度**做法与 `control/attitude.ts` 里
`kp *= AERO_GAIN_REFERENCE_Q / q̄` 那一处直接可比。

> ⚠️ **未随仓库分发**。AIAA 的绿色开放获取一般只授权**作者所在机构库**托管，
> 第三方仓库再分发是另一回事。用上面的链接自行下载。

### Simplício, Marcos & Bennani · *Reusable Launchers: Development of a Coupled Flight Mechanics, Guidance, and Control Benchmark* **[仅检索摘要]**

*Journal of Spacecraft and Rockets*, Vol. 57, No. 1 (2020), pp. 74–89
DOI [10.2514/1.A34429](https://doi.org/10.2514/1.A34429)

上一篇所用基准模型的说明文章。细长低升阻比箭体的反推飞行，覆盖 RTLS 与下程回收
两种任务，载具配深节流 TVC + 翼面 + 冷气推力器——**与本项目的执行机构组合一致**。

想要落点散布（footprint / dispersion）的量化数字，这篇的可能性最大；检索摘要里没有。

### Chen, Zhang & Li · *Trajectory Dispersion Control for Precision Landing Guidance of Reusable Rockets* **[仅摘要]** · 📄 **本地有存**

arXiv:[2504.11894](https://arxiv.org/abs/2504.11894)（2025-04-16）· **CC BY 4.0**
本地副本：[`references/arXiv-2504.11894-trajectory-dispersion-control.pdf`](./references/arXiv-2504.11894-trajectory-dispersion-control.pdf)

期刊版似为 *JGCD* 的 *Explicit Trajectory Dispersion Control for Precision Landing
Guidance of Reusable Rockets*，DOI [10.2514/1.G009289](https://doi.org/10.2514/1.G009289)
（**两者是否同一篇未核**）。

**摘要要点**：在线弹道散布控制 = 广义多项式混沌（gPC）展开 + 伪谱配点做在线预报，
配合梯度下降实时整定参数化最优反馈制导律（POFGL）的参数。适用阶段是**大气层内着陆段**。

**没能回答**：摘要**未给出任何落点误差的量化数值**，只说"能改善性能指标、满足精度
要求"、"预报精度与蒙特卡洛相当"。正文未读（PDF 6.2 MB，本地无文本提取工具）。

**判断**：方法偏重散布的**统计整形**，与本项目当前的确定性单条弹道问题不完全对口，
优先级低于上面两篇。存进仓库是因为它是唯一一篇许可证明确允许再分发的。

### *Design of a Gain-Scheduled LQR Controller for Landing of a Reusable Launch Vehicle* **[仅检索摘要]**

*Processes*（MDPI）, DOI [10.3390/pr14152458](https://doi.org/10.3390/pr14152458)

**为什么记它**：标题直指本项目当前缺陷所在——可重复使用一级着陆的**增益调度**控制器
设计。MDPI 全刊 CC BY，正文应可自由下载。

⚠️ 抓取被对方服务器拒绝（HTTP 403），**标题与 DOI 之外的信息一概未核**，摘要都没读到。

### EUCASS · *Reusable Launchers Re-entry Controlled Dynamics Simulator* **[仅检索摘要]**

<https://www.eucass.eu/doi/EUCASS2022-6193.pdf>（开放 PDF）

会议论文，再入受控动力学仿真器。与本项目"自建仿真器 + 闭环制导"的形态接近，
可作架构层面的对照。未读。

---

## 3. 栅格翼与真实 F9 落点精度

以下全部 **[仅检索摘要]**，一行原文都没读，**引用前必须自己核**。

| 来源 | 链接 | 检索摘要中的相关表述 |
|---|---|---|
| BGR | <https://www.bgr.com/2193547/what-are-grid-fins-for-on-spacex-falcon-9-rocket/> | 单片约 21 ft²（≈1.95 m²）；Block 5 为钛制局部后掠峰型；栅格翼独立转动改变绕流以控制升力与阻力 |
| The Shamblog | <https://theshamblog.com/can-spacex-land-a-rocket-with-1-2-cm-accuracy/> | LZ-1 着陆精度已达米级；着陆姿态误差"远小于 1°"——原文自称是目测估计而非实测数据 |
| Wikipedia · Falcon 9 B1050 | <https://en.wikipedia.org/wiki/Falcon_9_B1050> | CRS-16 栅格翼液压泵失速导致失控滚转，改为受控海上溅落——**失去气动操纵权能的后果实例** |
| Grokipedia · Grid fin | <https://grokipedia.com/page/Grid_fin> | 发展史：CRS-5 首次轨道使用因液压油耗尽失败；ORBCOMM-2（2015-12-21）首次成功；2017 年闭环液压 + 钛制后 18 次全成功 |
| Space 'n' Science | <https://www.spaceandscience.fr/en/blog/grid-fins> | 栅格翼与冷气 RCS 协同，由星载计算机统一调度 |
| Team Arcis (Medium) | <https://teamarcis.medium.com/grid-fins-8fc5175113d3> | 科普性质，无独立数据 |
| Smithsonian NASM 藏品 | <https://airandspace.si.edu/collection-objects/grid-fin-rocket-launch-vehicle-falcon-9/nasm_A20220607000> | 实物藏品页，可作几何尺寸的旁证 |

### 一条值得单独拎出来的说法

多个来源转述：**猎鹰 9 号下降段起初刻意瞄偏着陆点，确认系统正常后才转向目标**。

若属实，它间接证明栅格翼具备**公里级的横向转向权能**——正是本项目当前缺的那一段
（需要纠正 1.2 km，10 km 处按 `½at²` 算理论上有 2.5 km 能力，见 08 文档）。

⚠️ **但这条只有检索转述，未见一手来源。** 不要当结论用，只当作"值得去核"的线索。

### 相邻构型的气动数据

| 来源 | 链接 | 相关性 |
|---|---|---|
| ZQ-3 栅格翼数值与实验分析 | <https://www.sciencedirect.com/science/article/abs/pii/S0094576526001165> | *Acta Astronautica*，LOX/LCH4 可重复使用一级的栅格翼气动性能，可作 `FALCON9.gridFin.liftSlope` 等 **[近似]** 参数的旁证。付费墙 |
| RETALT（DLR / EU Horizon 2020） | Charbonnier 等人关于垂直着陆构型气动操纵面的数值研究 | 对比了级间段展开花瓣、栅格翼、平板翼三种操纵面。**未取到具体链接** |

---

## 4. 检索没有覆盖到的东西

如实记下来，免得下次重复查：

- **没有拿到任何"落点散布 vs 控制构型"的量化曲线**。所有公开科普来源都停在定性
  描述；AIAA / JGCD 两篇正文未读，MDPI 那篇被 403 挡住。
- **没有找到 SpaceX 官方的制导算法描述**。这在预期之内。
- **本机没有 PDF 文本提取工具**（`pdftotext` / poppler 均未安装），所以即便下载到
  开放获取 PDF 也读不了正文。要深入读文献得先补这个工具链。
- **"bank angle / 升力矢量控制"是升力式再入（航天飞机、阿波罗）的语言**，不是一级
  回收的。一级以小攻角飞行，横向控制以**攻角 + 滚转调制**表述，不做倾侧反转。
  本项目 `aeroDescent.ts` 里的 `bankAngle` 是"横向加速度方向角"，与再入制导文献里的
  bank angle 不是同一个量，**检索时容易撞词**。

---

## 5. 再分发说明

`docs/references/` 只存**许可证明确允许再分发**的原文。当前仅一篇：

| 文件 | 出处 | 许可证 |
|---|---|---|
| `arXiv-2504.11894-trajectory-dispersion-control.pdf` | arXiv:2504.11894，Chen / Zhang / Li | **CC BY 4.0**（署名即可再分发） |

其余条目一律只存链接。付费墙文章与机构库的作者接受稿都不放进仓库——前者无权分发，
后者的绿色开放获取授权通常只覆盖作者机构自己托管。
