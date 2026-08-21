# 07 · 外部参考资料

> 调试过程中查到的公开资料索引。**不是文献综述**——只收录与本项目某个具体判断
> 直接相关的条目，并写明它印证了什么、没能回答什么。
>
> 原文存放在 [`docs/references/`](./references/)。⚠️ **入库前先核许可证**——
> 不可再分发的原文不进 git（只留链接与摘录），逐篇清单见 [§6](#6-再分发说明)。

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
要求"、"预报精度与蒙特卡洛相当"。正文未读——**现已有 [`scripts/pdftext.py`](../scripts/pdftext.py)
可读，本地副本也在，只是还没读**，不再是工具限制。

**判断**：方法偏重散布的**统计整形**，与本项目当前的确定性单条弹道问题不完全对口，
优先级低于上面两篇。

### *Design of a Gain-Scheduled LQR Controller for Landing of a Reusable Launch Vehicle* → **已升级，见 §4**

*Processes* 2026, 14(15), 2458，DOI [10.3390/pr14152458](https://doi.org/10.3390/pr14152458)

~~⚠️ 抓取被对方服务器拒绝（HTTP 403），标题与 DOI 之外的信息一概未核。~~
原文已由用户手动下载入库并逐句读过，条目移到
[§4](#4-触地倾覆判据)（它的倾角判据是那一节的核心证据）。这里只留指路。

> 教训：当时判定"抓取 403 → 只能停在[仅检索摘要]"，但没想到**让用户手动下载**这条
> 路。自动抓取失败不等于拿不到原文。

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

## 4. 触地倾覆判据

用在哪：[02 文档 §6.1](./02-flight-profile.md#61-倾覆判据) 与 `vehicle/falcon9.ts` 的
`tipsOver`；起因是 [06 文档 E48](./06-open-issues.md)——原判据是裸倾角 `> 5°`，
与真实倾覆角差 3.4 倍。

### Aklan 等 · *Integrated Lander-Propulsion-GNC Framework for Autonomous Lunar Powered Descent* **[已读原文]** · 🚫 **不入库**

arXiv [2604.23013](https://arxiv.org/abs/2604.23013)（HTML 全文：<https://arxiv.org/html/2604.23013v1>）
**本篇不入库**（见下方许可证说明），需自行从上面的链接下载。
作者：Emre Aklan、Fatih Seker、Bekir Gencalioglu、Mehmet Batuhan Kaya、Yigit Serceoglu、
Furkan Yavuz、Omer Burak Iskender、Burak Yaglioglu。已录用于 IEEE RAST 2026。

**直接引用**（正文原句）：

> "Landing stability depends critically on the footprint diameter and center-of-gravity height"
>
> `arctan(D/2h_CoG) = arctan(1.885/1.47) ≈ 52°`
>
> "providing ample margin above the 29° maximum guidance tilt angle"
>
> "increasing the footprint diameter enhances stability but adds structural mass, while
> lowering the center of gravity improves stability"

正文还给了两张敏感度表：足印直径 1.5→3.5 m 时倾覆角 36.87°→60.25°（质心高固定
1.0 m）；质心高 0.5→1.5 m 时倾覆角 63.43°→33.69°（足印直径固定 2.0 m）。

**印证了什么**：`atan(半足印 / 质心高)` 就是静态倾覆角的标准闭式，本项目照此实现。

**更要紧的是它的留裕做法**：倾覆角 52°、制导倾角上限 29°，制导限**刻意落在倾覆角
以内**。我们这里是反的——制导推力锥 20° > 静态倾覆角 17.1°，即制导自己就能把箭体
指到翻倒姿态。这条外部对照直接催生了 [06 文档 E48](./06-open-issues.md)。

**没能回答什么**：它用的是 `D/2`（朝腿方向的力臂），即四腿构型里**偏乐观**的那一侧。
最不利方向是相邻两腿连线，力臂要再除 √2——这一步由下面 Kim 等与 NASA SP-2013-605
两篇补上，不是我们自己拍的。

> ⚠️ **本篇不可再分发**：arXiv 非独占许可叠加 "© 2026 IEEE. Personal use permitted;
> other uses require IEEE permission"。放进私有仓库本不违规，但**一旦进了 git 历史，
> 日后要开源就得重写历史**——已列入 `.gitignore`，正文摘录留在上面就够用了。见 §6。

### Zupp · *NASA SP-2013-605 · Apollo Program — Lunar Module Touchdown Dynamics* **[已读原文]** · 📄 **本地有存**

NASA/SP-2013-605，George A. Zupp（NASA JSC 结构工程部），2013 年 1 月。
<https://www.lpi.usra.edu/lunar/documents/SP-2013-605.pdf>
本地副本：[`references/NASA-SP-2013-605-apollo-program-analysis.pdf`](./references/NASA-SP-2013-605-apollo-program-analysis.pdf)

**直接引用**（正文原句）：

> "the minimum overturning radius is a line perpendicular to a line connecting two
> adjacent footpads and the center of mass"
>
> "…was to land on a slope of up to 12 degrees with a sink velocity of up to 10 feet per
> second and a horizontal velocity of up to 5 feet per second in any direction with
> respect to the landing slope. The touchdown velocity envelope was later modified to
> accommodate a maximum sink speed of 10.0 feet per second with a 0.0 foot per second
> horizontal velocity. As the sink speed was decreased to 7.0 feet per second, the
> horizontal velocity was linearly increased to 4.0 feet per second."

**印证了两件事**：

1. **倾覆轴取"相邻两腿连线的垂线"**——与本项目 `TIP_OVER_HALF_WIDTH` 的取法逐字一致。
   这条不是我们自己推的巧合，是登月舱着陆动力学的标准定义（正文还把它类比为倒立摆）。
2. **触地判据必须是"下沉速度—水平速度"的耦合包线**，不是两个独立阈值。

> ⚠️ **同一份文档里有一条反过来的证据，不能只引用对自己有利的那半边。** 正文明确写着
> *"Analysis and test data indicated that planar landings were not the most critical for
> overturning stability"*，兰利的 1/6 缩比落震试验与全尺寸落震试验都验证了
> *"the minimum overturning stability was **not** the path of minimum overturning radius"*。
>
> 也就是说：**最小倾覆半径方向并不等于最不利倾覆方向**。真实的最不利工况牵涉到
> 各腿触地次序、吸能行程与非平面姿态，纯几何推不出来。本项目的 `tipsOver` 是一个
> **静态几何 + 刚性碰撞能量**的判据，它比裸倾角阈值好得多，但按这条外部证据，
> 它在某些非平面触地构型下**仍可能偏乐观**。已登记为该判据的已知局限，见
> [06 文档 E48](./06-open-issues.md)。

### Tariq, Wasim & Sohail · *Design of a Gain-Scheduled LQR Controller for Landing of a Reusable Launch Vehicle* **[已读原文]** · 📄 **本地有存**

*Processes* 2026, 14(15), 2458，DOI [10.3390/pr14152458](https://doi.org/10.3390/pr14152458) · **CC BY 4.0**
本地副本：[`references/MDPI-processes-14-02458-rlv-gain-scheduled-lqr.pdf`](./references/MDPI-processes-14-02458-rlv-gain-scheduled-lqr.pdf)
作者：Ikrama Tariq、Muhammad Wasim、Muhammad Umer Sohail（Institute of Space Technology, Islamabad）

对象就是**猎鹰 9 号构型的一级着陆燃烧**（"The Falcon-9-inspired descent trajectory is
used as a reference point for the landing"），6-DOF 非线性模型 + TVC，与本项目可比性最高。

**它的验收判据**（正文 §7 原句）：

> "The acceptance criteria are: Touchdown vertical speed not exceeding 2 m/s in magnitude;
> Thrust within prescribed limits, gimbal command within ±8 deg; **Maximum tilt below 20 deg**;
> Final lateral error below 2 m."

**2000 例蒙特卡洛结果**：通过率 100%，触地速度 −0.783~−0.654 m/s，最终横向误差最大
0.250 m，而**倾角均值 5.64°、最大 10.72°**。横向偏置恢复算例里，22.36 m 初始横向误差
被压到 0.005 m，过程中"the vehicle remains below the 20 deg tilt limit"。

**起到的作用**：这是最直接的对照。一篇以猎鹰 9 号为参照的着陆研究，**倾角判据取 20°**，
且蒙特卡洛里 10.72° 的触地被计为通过。本项目原先把 6.45° 判成"倾覆"，与之相差一个
量级——这是 [E48](./06-open-issues.md) 最有力的外部旁证。

> 注意口径差别：该文的 20° 是**全程**最大倾角上限，本项目的 17.1° 是**触地瞬间**的
> 静态倾覆角。两者不是同一个量，不能直接互换；它印证的是"5° 这个量级不对"，
> 而不是"本项目该把阈值改成 20°"。

### Kim 等 · *Prediction and Validation of Landing Stability of a Lunar Lander by a Classification Map* **[已读原文]** · 📄 **本地有存**

*Aerospace* 2021, 8(12), 380，DOI [10.3390/aerospace8120380](https://doi.org/10.3390/aerospace8120380) · **CC BY 4.0**
本地副本：[`references/MDPI-aerospace-08-00380-lander-stability-classification.pdf`](./references/MDPI-aerospace-08-00380-lander-stability-classification.pdf)
作者：Kim Y.-B.、Jeong H.-J.、Park S.-M.、Lim J. H.、Lee H.-H.

着陆结局分 safe（稳定）/ sliding（滑移）/ tip-over（静不稳定）三类，按坡度、摩擦系数、
软/硬地面做落震有限元仿真（300 例，单例 15 分钟），逻辑回归拟合成分类图，再蒙特卡洛
10,000 组抽样。

**它给出的静态倾覆判据**（引自 Pham 等，正文式 11/12）：绕支点做力矩平衡，当另一侧
支反力 `F_R2` 归零即失稳，化简得

> `tan α ≥ L / (2·h)`

**这与本项目 `staticTipOverAngle` 是同一个闭式**（本项目写作 `atan(b/h)`，其中
`b = L/2`）。

**最要紧的一条**——正文原句：

> "the tip-over angle of the 1-2-1 landing configuration was 51.7°, which was higher than
> 41.8° of the 2-2 landing configuration. This means that the 1-2-1 landing was more
> stable than the 2-2 landing."

四腿着陆器绕**相邻两腿连线**翻（2-2 构型）比绕**单腿方向**翻（1-2-1 构型）更容易，
两者倾覆角 41.8° vs 51.7°。核一下比值：`tan(51.7°)/tan(41.8°) = 1.2662/0.8941 = 1.416`,
而 `√2 = 1.414`——**这正是本项目把力臂从 9 m 除以 √2 得到 6.36 m 的那个系数**，
误差 0.1%。这条是对该系数最直接的外部验证，也说明 arXiv:2604.23013 那篇直接用 `D/2`
是取了偏乐观的一侧。

> ⚠️ **该文自己声明了这个静态判据的局限**：*"this static stability condition had some
> limitations because it cannot consider the effect of soft soil regolith and the actual
> 3D terrain"*。软土项对本项目不适用（着陆坪/驳船甲板是刚性面），但"静态几何判据
> 不足以覆盖真实触地"这一点，与上面 NASA SP-2013-605 的落震试验结论一致。

**另外**：该文提到多数月面任务的触地指标是**竖直 < 3 m/s、横向 < 1 m/s**——横向限值
比竖直严 3 倍，又一次说明横速才是倾覆的主导输入。

### Lin 等 · 横速与俯仰角对软着陆动力学的影响 **[仅检索摘要]**

*Int. J. Aerospace Engineering* 2022:3277581，<https://onlinelibrary.wiley.com/doi/10.1155/2022/3277581>

未取到原文。检索摘要称：7-DOF 软着陆动力学模型，考察不同初始水平速度、俯仰角与
坡度；下坡着陆时过大的水平速度更易倾覆，上坡则更易造成支柱结构失效。

**起到的作用**：仅作为"水平速度是倾覆主导输入"的方向性旁证。⚠️ 数值一行未读，不引用。

---

## 5. 检索没有覆盖到的东西

如实记下来，免得下次重复查：

- **没有拿到任何"落点散布 vs 控制构型"的量化曲线**。所有公开科普来源都停在定性
  描述；AIAA / JGCD 两篇正文未读，MDPI 那篇被 403 挡住。
- **没有找到 SpaceX 官方的制导算法描述**。这在预期之内。
- ~~本机没有 PDF 文本提取工具，下载到 PDF 也读不了正文。~~ **已解决**：仓库里的
  [`scripts/pdftext.py`](../scripts/pdftext.py) 是个纯标准库的极简抽取器（解 FlateDecode
  流 + 取 `Tj`/`TJ` 字符串），不依赖 poppler。排版还原得很糟、连字与私有编码会变成
  `002c` 之类的乱码，但**关键词定位与逐句核对完全够用**——本节四篇 [已读原文] 全靠它。
  大文件（10 MB 级）单次要跑一两分钟，用 `run_in_background`。
- **MDPI 与 lpi.usra.edu 对本机自动抓取一律 403**（WebFetch、MCP 抓取都被挡）。
  **绕法只有一条：让用户手动下载。** 别在抓取上反复试，直接说明需要哪几个 URL。
  arXiv 另有 `arxiv.org/html/<id>v1` 的 HTML 全文可直接读，不受此限。
- **"bank angle / 升力矢量控制"是升力式再入（航天飞机、阿波罗）的语言**，不是一级
  回收的。一级以小攻角飞行，横向控制以**攻角 + 滚转调制**表述，不做倾侧反转。
  本项目 `aeroDescent.ts` 里的 `bankAngle` 是"横向加速度方向角"，与再入制导文献里的
  bank angle 不是同一个量，**检索时容易撞词**。

---

## 6. 再分发说明

**只有许可证允许再分发的原文进 git。** 逐篇：

| 文件 | 出处 | 许可证 | 入库 |
|---|---|---|---|
| `arXiv-2504.11894-…-dispersion-control.pdf` | arXiv:2504.11894，Chen / Zhang / Li | **CC BY 4.0** | ✅ |
| `MDPI-aerospace-08-00380-…-stability-…pdf` | *Aerospace* 8(12):380，Kim 等 | **CC BY 4.0** | ✅ |
| `MDPI-processes-14-02458-…-lqr.pdf` | *Processes* 14(15):2458，Tariq 等 | **CC BY 4.0** | ✅ |
| `NASA-SP-2013-605-…-apollo-…pdf` | NASA/SP-2013-605，Zupp | **美国政府作品，公有领域** | ✅ |
| `arXiv-2604.23013-…-gnc-framework.pdf` | arXiv:2604.23013，Aklan 等 | arXiv 非独占 + © 2026 IEEE，**仅个人使用** | 🚫 `.gitignore` |

**为什么最后一篇不入库**：本仓库目前是私有的（已核 `isPrivate: true`），放进去本不
违规——IEEE 那句 "Personal use permitted" 覆盖这种用法。不入库是因为**不可逆**：
一旦进了 git 历史，日后要开源就得 `git filter-repo` 重写历史 + 强推，所有克隆作废；
而 `.gitignore` 是零成本的。它只有 2.2 MB，省不了空间，却是唯一会造成这个后果的
文件，而正文该引的已逐句摘录在 §4。**"能放"和"该放"是两回事，判断依据是可逆性。**

体积不是约束：GitHub 单文件 50 MiB 警告 / 100 MiB 阻断、仓库推荐 < 1 GB，私有仓库
不另设更严限制。入库 4 篇后仓库约 29 MB，占推荐上限 3%，**不需要 Git LFS**——
LFS 反而要求 clone 端装客户端、CI 额外配置，为 29 MB 付这个代价不划算。
PDF 是已压缩二进制、git 做不了 delta，但归档件写一次不再改，是一次性开销。

付费墙文章与机构库的作者接受稿同样不入库——前者无权分发，后者的绿色开放获取授权
通常只覆盖作者机构自己托管。

> ⚠️ **"在 arXiv 上"不等于"可以再分发"。** arXiv 默认的
> [非独占许可](http://arxiv.org/licenses/nonexclusive-distrib/1.0/)只授权 arXiv 自己
> 分发，作者保留其余权利；被期刊/会议录用后往往还叠加出版方的版权声明。
> arXiv:2604.23013 就是这种情况（附 "© 2026 IEEE. Personal use permitted; other uses
> require IEEE permission"）——**入库前逐篇核 abs 页底部的许可证，别看域名**。
> 反过来，MDPI 与 NASA STI 的东西默认是可以留的，不必一刀切地拒绝入库。
