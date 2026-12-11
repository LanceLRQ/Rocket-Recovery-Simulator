# 版权、免责与权属声明 / Copyright, Disclaimer & IP Notice

Copyright (C) 2026 LanceLRQ

本项目源代码依据 [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) 开源发布，并附带下文第二节所述的未修改嵌入/展示附加许可及公益、教学与航天机构免费专项授权说明。  
The source code of this project is released under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE), together with the unmodified embedding & display additional permission and the free special-licensing policy for education, public outreach, and spaceflight organizations set out in Section 2 below.

---

## 一、AI 生成与仿真免责声明 / AI Generation & Simulation Disclaimer

### 中文

- **AI 辅助与生成**：本模拟项目全程由 AI 辅助与生成（参与制作的模型包括：Gemini 4 Neon、GPT 6.2 Astra、GPT 6.2 Sol、Claude Fable、Claude Opus；特别感谢 [@cycsics](https://github.com/cycsics/) 提供 AI 订阅支持）。全部动力学方程、推力与比冲曲线、气动升阻表、制导控制律、大气与重力模型及地理高程，均基于公开文献与公开报道进行了工程简化与数值近似。
- **工程安全免责声明**：**模拟数据绝不代表真实航天飞行环境、实际发射场测控遥测、真实火箭内部设计参数或任何商业或涉密数据。本项目不保证仿真精度与工程适用性，不适用于任何真实航天工程设计、安全评估或决策，任何因使用本项目算法、参数或输出所产生的风险与后果均由使用者自行承担。**
- **开源协议与无担保条款**：本项目源代码依据 GNU GPL-3.0 开源（要求衍生作品同样以 GPL-3.0 开源），项目定位为航天科普、制导与控制（GNC）算法演示与技术交流。软件按“现状（AS IS）”提供，不附带任何明示或默示担保；详见 [LICENSE](./LICENSE) 第 15–17 条。

### English

- **AI-Assisted Generation**: This simulator was built with AI assistance and generation throughout (models used include Gemini 4 Neon, GPT 6.2 Astra, GPT 6.2 Sol, Claude Fable, and Claude Opus; special thanks to [@cycsics](https://github.com/cycsics/) for AI subscription support). All equations of motion, thrust and specific impulse curves, aerodynamic lift and drag tables, guidance and control laws, atmosphere and gravity models, and terrain elevations use engineering simplifications and numerical approximations based on public literature and reporting.
- **Engineering Safety Disclaimer**: **Simulation data do not represent real spaceflight environments, actual launch-site tracking and telemetry, internal rocket design parameters, or any commercial or classified data. This project makes no guarantee of accuracy or engineering suitability and is not suitable for real aerospace engineering design, safety assessment, or operational decisions. Any risk or consequence arising from using the algorithms, parameters, or outputs of this project rests solely with the user.**
- **Open-Source License & No Warranty**: The source code is licensed under GNU GPL-3.0 (requiring derivative works to remain open source under GPL-3.0). The project is intended for spaceflight education, guidance, navigation & control (GNC) algorithm demonstrations, and technical discussion. The software is provided "AS IS", without warranty of any kind; see Sections 15–17 of [LICENSE](./LICENSE).

---

## 二、开源许可、附加嵌入例外与专项授权 / Open-Source License, Embedding Exception & Special Licensing

### 中文

1. **主协议（GNU GPL-3.0）**  
   本项目原创源代码依 [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) 授权发布（许可正文不做修改）。任何修改、换皮、删改版权或二次打包分发本项目的行为均须遵循 GPL-3.0，以同协议开放完整源代码；本仓库明确反对闭源换皮售卖或移除出处的商业分发行为。
2. **GPL-3.0 第 7 条附加许可：未修改嵌入与展示例外**  
   作为依据 GNU GPL-3.0 第 7 条授予的附加许可（Additional Permission），任何个人、航天自媒体、高校、科技馆/科普展厅或机构，在**不修改本项目源代码且完整保留页面内的版权、项目来源及免责声明**的前提下，可以：
   - 直接部署、离线/内网展示本项目原版构建产物，或通过 `iframe`、WebView、展厅大屏外壳、教学课件及网页容器将其嵌入其他系统；
   - 录制、截取或直播本项目运行画面用于科普创作、课堂教学、新闻报道与学术交流。  
   上述未修改的嵌入、部署与展示行为**不构成对宿主系统的 GPL 衍生传染，不要求宿主系统或承载内容开源**。一旦修改本项目源码、隐藏或移除来源/免责声明，或拆出核心代码模块编入非 GPL 软件，本附加许可不再适用，须完整遵循 GPL-3.0 或另行获取书面专项授权。
3. **公益、教学与航天机构免费专项授权（双许可绿色通道）**  
   本项目大力支持社会公益、科普教育以及商业航天与航天科研本身的发展。若**高校教学/科研团队、公益科技馆/科普展厅、或正规航天研发与商业航天机构**需要将本项目的物理引擎、制导控制（GNC）或三维渲染子模块深度集成、二次定制至闭源系统/展项中，且不便适用 GPL-3.0，欢迎通过 GitHub 仓库（https://github.com/LanceLRQ/TouchdownLab）联系版权持有人（LanceLRQ）说明具体用途；经核实后，可获授**免费的书面非 GPL 专项授权**。
4. **代码与第三方数据/资产分治**  
   GPL-3.0 仅适用于本项目原创源代码。项目引入的第三方开源组件、字体、贴图、3D 网格及天体科学数据资产按各自原始许可协议分发（见下文第五节），不因合入本仓库而改变其原始权属与许可条款。
   - `src/core/asteroid/ho3RehearsalData.ts` 包含 548 帧纯数值轨道与翻滚姿态反演索引，源自 `exoplanet5/tianwen-2`（v2，Copyright (c) 2026 Zhuoxiao），按 **MIT License** 授权。
   - 本仓库和发布版不附带 CNSA／国防科工局对照影像。用户可导入本地 MP4。部署方也可在构建时设置 `VITE_HO3_MEDIA_BASE_URL`，指向独立托管 `manifest.json` 与影像分包的静态目录。外部影像由原权利人保留版权，独立于 GPL-3.0 源码分发。
5. **社区贡献授权说明**  
   向本仓库提交 Pull Request 或其他代码贡献，即表示贡献者确认其有权提交该贡献，并同意该贡献除按 GNU GPL-3.0 发布外，亦同步适用本节第 2 条所述的第 7 条附加许可，且授权项目版权持有人依本节第 3 条政策面向公益、教学、科研与航天机构签发免费专项授权。

### English

1. **Primary License (GNU GPL-3.0)**  
   The original source code of this project is licensed under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) without modification to the license text. Any modified, rebranded, or repackaged distribution must comply with GPL-3.0 and release its complete corresponding source code under GPL-3.0. Closed-source rebranding or paid redistribution without source release is expressly opposed.
2. **Additional Permission under GPL-3.0 Section 7: Unmodified Embedding & Display Exception**  
   As an Additional Permission granted under Section 7 of GNU GPL-3.0, any individual, spaceflight content creator, university, science museum, exhibition hall, or organization—provided that **the source code of this project is not modified and all in-app copyright, attribution, and disclaimer notices remain intact and visible**—is permitted to:
   - deploy or display the unmodified build artifacts (including offline or intranet exhibition kiosks), or embed them inside another application, courseware, or website via `iframe`, WebView, or presentation shell;
   - record, screenshot, or livestream the running simulator for spaceflight outreach, classroom teaching, journalism, and technical presentations.  
   Such unmodified embedding, deployment, and display **do not trigger GPL copyleft obligations on the host application or surrounding content**. If you modify the source code, remove or obscure attribution/disclaimer notices, or extract modules into a non-GPL program, this exception does not apply and full GPL-3.0 compliance (or a separate written license) is required.
3. **Free Special Licensing for Education, Public Outreach & Spaceflight Organizations**  
   This project actively supports public outreach, academic teaching, and the aerospace and commercial spaceflight community. If a **university research/teaching group, non-profit science museum/exhibition, or aerospace/commercial spaceflight organization** needs to deeply integrate or customize modules of this simulator inside a closed-source system or exhibition where GPL-3.0 is impractical, please contact the copyright holder (`LanceLRQ`) via the GitHub repository (https://github.com/LanceLRQ/TouchdownLab) with a brief description of the intended use. Upon verification, a **free written non-GPL license** may be granted.
4. **Separation of Source Code and Third-Party Data / Assets**  
   GPL-3.0 applies to the original source code of this project. Third-party open-source libraries, fonts, textures, 3D meshes, and planetary/space science datasets remain governed by their respective original licenses (listed in Section 5 below).
   - `src/core/asteroid/ho3RehearsalData.ts` contains the 548-frame numerical trajectory and tumbling pose reconstruction index derived from `exoplanet5/tianwen-2` (v2, Copyright (c) 2026 Zhuoxiao) under the **MIT License**.
   - This repository and its published build do not bundle CNSA or SASTIND reference footage. Users may import a local MP4. Deployers may set `VITE_HO3_MEDIA_BASE_URL` at build time to a static directory hosting `manifest.json` and the media packs independently. The original rights holders retain copyright to the external footage, which is separate from the GPL-3.0 source distribution.
5. **Contribution Licensing**  
   By submitting a Pull Request or other code contribution to this repository, you confirm that you have the right to submit it and agree that your contribution is licensed under GNU GPL-3.0, subject to the Section 7 Unmodified Embedding & Display Exception above, and may be additionally licensed by the copyright holder under the free education, public outreach, and spaceflight organization special-licensing policy in item 3.

---

## 三、外观样式、涂装与商标权属声明 / Trademarks, Liveries & Intellectual Property Notice

### 中文

本项目涉及的火箭外观样式、箭体涂装设计、场站与回收平台标识、型号名称及企业徽标均归各自原机构及相关权利人所有，涉及 SpaceX、Falcon 9、Falcon Heavy、Super Heavy、Starship、Blue Origin、New Glenn（新格伦）、LPV1 *Jacklyn*（杰奎琳号）海上回收船、New Shepard（新谢泼德）、Launch Site One（Corn Ranch）、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3、中国航天科技集团（CASC）、中国运载火箭技术研究院（CALT）、中国火箭（CHINAROCKET）、长征十号乙（CZ-10B）、“领航者”号海上回收平台、海南商业航天发射场、天问二号探测器（Tianwen-2）及中国国家航天局（CNSA）。

- 本项目与上述任何机构**不存在**官方隶属、授权、赞助或背书关系。
- GNU GPL-3.0 协议仅适用于本项目的原创源代码，**不授予**任何第三方商标、商号、企业徽标或受保护外观/涂装的商业使用许可。严禁利用本项目中的相关外观样式、涂装或名称从事商业宣传、商业分发或引人误解的用途。
- 如相关权利人认为本项目中的任何展示存在不当之处，请联系项目维护者，我们将及时移除或调整。

### English

All rocket exterior designs, liveries, site and recovery platform markings, vehicle names, and corporate logos depicted in this project belong to their respective owners. These include SpaceX, Falcon 9, Falcon Heavy, Super Heavy, Starship, Blue Origin, New Glenn, the LPV1 *Jacklyn* landing platform vessel, New Shepard, Launch Site One (Corn Ranch), LandSpace, Zhuque-3 / ZQ-3, China Aerospace Science and Technology Corporation (CASC), China Academy of Launch Vehicle Technology (CALT), CHINAROCKET, Long March 10B (CZ-10B), the Linghangzhe offshore recovery platform, Hainan Commercial Space Launch Site, the Tianwen-2 spacecraft, and the China National Space Administration (CNSA).

- This project has **no** official affiliation, authorization, sponsorship, or endorsement from any of those organizations.
- The GNU GPL-3.0 license applies solely to the original source code of this project and does **not** grant any trademark, trade dress, or commercial usage rights to third-party brands, liveries, or logos. Any commercial, promotional, or misleading use of third-party names, logos, or liveries depicted herein is strictly unauthorized.
- If any rights holder believes any depiction is inappropriate, please contact the project maintainers for prompt removal or adjustment.

---

## 四、主要公开参考资料 / Public References

火箭、场站与回收平台的 3D 模型和涂装贴图，均依据公开可见特征由代码程序化重构。仓库不分发这些视觉参考的第三方图片原文件。地球远景使用 NASA Blue Marble 底图（美国政府公有领域）及 `three-globe` 水域遮罩（MIT License），详见下文第五节。

The 3D models and livery textures for the vehicles, sites, and recovery platforms are reconstructed entirely in code from publicly visible features. The repository does not distribute the original third-party reference images for those models. The distant Earth view uses NASA Blue Marble imagery (U.S. Government Public Domain) and the `three-globe` water mask (MIT License); see Section 5 below.

- **通用与算法 / General & GNC**
  - Blackmore, L. (2016). *Autonomous Precision Landing of Space Rockets*. The Bridge, National Academy of Engineering. https://www.nae.edu/164207/Autonomous-Precision-Landing-of-Space-Rockets
  - D'Souza, C. (1997). *An Optimal Guidance Law for Planetary Landing*. AIAA. https://doi.org/10.2514/6.1997-3709
  - NASA Visible Earth · *Blue Marble Next Generation*. https://visibleearth.nasa.gov/collection/1484/blue-marble
  - *U.S. Standard Atmosphere, 1976* (NASA-TM-X-74335). https://ntrs.nasa.gov/citations/19770009539
- **猎鹰 9 号 / Falcon 9**
  - SpaceX Falcon 9 Official Overview: https://www.spacex.com/vehicles/falcon-9/
  - SpaceX Falcon User's Guide: https://www.spacex.com/media/falcon-users-guide-2021-09.pdf
  - NASA Kennedy Space Center · Launch Complex 39A: https://www.nasa.gov/kennedy/
- **超重与星舰 / Super Heavy & Starship**
  - SpaceX Starship Official Overview: https://www.spacex.com/vehicles/starship/
  - FAA · SpaceX Starship-Super Heavy Project at Boca Chica: https://www.faa.gov/space/stakeholder_engagement/spacex_starship
- **新格伦 / New Glenn**
  - Blue Origin · New Glenn Official Overview & BE-4 Engine: https://www.blueorigin.com/new-glenn
  - [灰机百科 / 卫星百科 · 新格伦运载火箭、BE-4 与杰奎琳号资料 / HuijiWiki / Satellite Wiki · New Glenn, BE-4, and Jacklyn References](https://sat.huijiwiki.com/)
  - [Wikipedia · New Glenn & LPV1 Jacklyn](https://en.wikipedia.org/wiki/New_Glenn)
- **新谢泼德 / New Shepard**
  - Blue Origin · New Shepard & BE-3PM Official Overview: https://www.blueorigin.com/new-shepard
  - FAA · Supplemental Environmental Assessment for the Blue Origin West Texas Launch Site (Corn Ranch / Launch Site One): https://www.faa.gov/space/
  - [灰机百科 / 卫星百科 · 新谢泼德与 BE-3PM 资料 / HuijiWiki / Satellite Wiki · New Shepard & BE-3PM References](https://sat.huijiwiki.com/)
  - [Wikipedia · New Shepard & BE-3](https://en.wikipedia.org/wiki/New_Shepard)
- **朱雀三号 / Zhuque-3**
  - [蓝箭航天官网 · 朱雀三号 / LandSpace Official Site · Zhuque-3](https://www.landspace.com/)
  - [维基百科 · 朱雀三号 / Wikipedia · Zhuque-3](https://en.wikipedia.org/wiki/Zhuque-3)
  - [新华网 · 朱雀三号试飞、酒泉发射与民勤回收 / Xinhua · Zhuque-3 Flight Tests, Jiuquan Launches, and Minqin Recovery](https://www.news.cn/)
  - [灰机百科 / 卫星百科 · 朱雀三号资料 / HuijiWiki / Satellite Wiki · Zhuque-3 References](https://sat.huijiwiki.com/)
  - [人民日报（@人民日报）· 朱雀三号报道 / People’s Daily · Zhuque-3 Coverage](https://www.people.com.cn/)
  - [微博 @空天逐梦 · 朱雀三号科普与实拍 / Weibo @空天逐梦 · Zhuque-3 Explainers and Footage](https://weibo.com/)
  - [微博 @卡尔达瓦里希 · 朱雀三号资料与实拍 / Weibo @卡尔达瓦里希 · Zhuque-3 References and Footage](https://weibo.com/u/5658451754)
  - [B站 @云上天镜SpaceLens · 朱雀三号科普与影像 / Bilibili @云上天镜SpaceLens · Zhuque-3 Explainers and Imagery](https://www.bilibili.com/video/BV1F5Nc6nEgY/)
- **长征十号乙 / Long March 10B**
  - [维基百科 · 长征十号系列与长征十号乙 / Wikipedia · Long March 10 Family and Long March 10B](https://zh.wikipedia.org/wiki/%E9%95%BF%E5%BE%81%E5%8D%81%E5%8F%B7%E8%BF%90%E8%BD%BD%E7%81%AB%E7%AE%AD)
  - [灰机百科 / 卫星百科 · 长征十号乙与“领航者”号 / HuijiWiki / Satellite Wiki · Long March 10B and Linghangzhe](https://sat.huijiwiki.com/)
  - [新华社（@新华社）· 首飞与海上网系回收 / Xinhua · Maiden Flight and Offshore Net Recovery](https://www.news.cn/)
  - [人民日报（@人民日报）· 长征十号乙与海南商业航天发射场 / People’s Daily · Long March 10B and Hainan Commercial Space Launch Site](https://www.people.com.cn/)
  - [微博 @空天逐梦 · “领航者”号与长征十号系列实拍 / Weibo @空天逐梦 · Linghangzhe and Long March 10 Family Footage](https://weibo.com/)
  - [微博 @卡尔达瓦里希 · 长征十号系列资料与实拍 / Weibo @卡尔达瓦里希 · Long March 10 Family References and Footage](https://weibo.com/u/5658451754)
  - [B站 @云上天镜SpaceLens · 长征十号乙构型参数与科普 / Bilibili @云上天镜SpaceLens · Long March 10B Configuration and Explainers](https://www.bilibili.com/video/BV1F5Nc6nEgY/)
  - [央视新闻《中国造物记》、人民画报等公开新闻与影像 / CCTV News (China’s Creations), China Pictorial, and Other Public Coverage and Imagery](https://news.cctv.com/)
- **嫦娥四号着陆器与冯·卡门撞击坑 / Chang’e-4 lander and Von Kármán crater**
  - 着陆器外形、隔热箔、太阳翼及月壤明暗参考中国探月工程公开影像。[国家航天局 · 嫦娥四号两器互拍](https://www.cnsa.gov.cn/n6758823/n6758838/c6808659/content.html) · [嫦娥二号 7 米分辨率全月球影像图](https://www.cnsa.gov.cn/n6758824/n6759009/n6759040/n6759287/c6794531/content.html)
  - 仓库分发的 `public/models/change4-lander.glb`、机库矢量图及程序化月壤贴图均为项目原创，随项目采用 GPL-3.0-only。官方实拍原图版权归原权利人所有。
- **天问二号与小行星 2016 HO3 / Tianwen-2 & Asteroid 2016 HO3 (469219 Kamoʻoalewa)**
  - 中国国家航天局（CNSA）2026-07-02 抵近探测通稿 / CNSA rendezvous release (2026-07-02)
  - [国家航天局 · 天问二号首次小行星采样通报（2026-12-05） / CNSA · First asteroid sampling by Tianwen-2 (2026-12-05)](https://www.cnsa.gov.cn/n6758823/n6758838/c10820602/content.html)
  - [国防科工局 · 采样监视影像（2026-12-05） / SASTIND · Sampling monitor footage (2026-12-05)](https://www.sastind.gov.cn/video/2026120502.mp4)
  - [Zhang, R., Zhang, H. 等（2026）· 天问二号任务 · Space Science Reviews 222:11 / Zhang, R., Zhang, H., et al. (2026) · Tianwen-2 Mission · Space Science Reviews 222:11](https://link.springer.com/article/10.1007/s11214-026-01268-9)
  - [中国航天科技集团 · 天问二号 1:1 构型 / CASC · Full-scale Tianwen-2 configuration](https://mp.weixin.qq.com/s/tIq9hqq1SNBQhxEAlbdqSA)
  - Zhuoxiao (`exoplanet5/tianwen-2`, v2, 2026-12-06): Reconstructed 3D shape mesh, tumbling dynamics & descent rehearsal trajectory of 469219 Kamoʻoalewa — https://github.com/exoplanet5/tianwen-2 (MIT License, see Section 5 below)
  - Zhang, H., Ge, D., et al. (2025). *System Modeling and Simulation of TianWen-2 Sampling on an Asteroid Regolith Surface*. Space: Science & Technology.

---

## 五、第三方组件与资源许可 / Third-Party Component & Asset Licenses

以下第三方组件及资源适用各自原始许可与权属条款。

The following third-party components and assets remain subject to their original license and copyright terms.

天问二号重建数据与地球水域遮罩的 MIT 许可证全文见 [THIRD-PARTY-LICENSES.txt](./public/THIRD-PARTY-LICENSES.txt)，发布版也在站点根目录提供同一文件。

The full MIT notices for the Tianwen-2 reconstruction data and the Earth water mask are in [THIRD-PARTY-LICENSES.txt](./public/THIRD-PARTY-LICENSES.txt). The published site includes the same file at its root.

| 组件 / 资源 | 来源 / Source | 许可证 / License |
|---|---|---|
| `three` | https://github.com/mrdoob/three.js | MIT License |
| `lucide` | https://github.com/lucide-icons/lucide | ISC License |
| `@fontsource/chakra-petch` (Chakra Petch) | https://github.com/fontsource/font-files | SIL Open Font License 1.1 (OFL-1.1) |
| `@fontsource/jetbrains-mono` (JetBrains Mono) | https://github.com/fontsource/font-files | SIL Open Font License 1.1 (OFL-1.1) |
| `public/textures/earth-bluemarble.jpg` | NASA Earth Observatory · Blue Marble Next Generation (`world.topo.bathy.200407`) — https://visibleearth.nasa.gov/collection/1484/blue-marble | U.S. Government Public Domain |
| `public/textures/earth-water.jpg` | Derived from `three-globe` (`example/img/earth-water.png`, Copyright (c) 2019 Vasco Asturiano) — https://github.com/vasturiano/three-globe | MIT License |
| `src/core/asteroid/ho3MeshData.ts` & `ho3Constants.ts` | Simplified 3D mesh & tumbling parameters derived from `exoplanet5/tianwen-2` (v2, Copyright (c) 2026 Zhuoxiao) — https://github.com/exoplanet5/tianwen-2 | MIT License |
| `src/core/asteroid/ho3RehearsalData.ts` | 548 帧数值轨道与翻滚姿态反演索引 / 548-frame numerical trajectory and tumbling pose index. [exoplanet5/tianwen-2](https://github.com/exoplanet5/tianwen-2) v2, Copyright (c) 2026 Zhuoxiao | MIT License |

天问二号对照影像源自 CNSA／国防科工局于 2026-12-05 公开发布的视频，版权归原权利人所有。通过本地 MP4 或 `VITE_HO3_MEDIA_BASE_URL` 提供的影像独立于本仓库及其 GPL-3.0 源码分发。

Tianwen-2 reference footage comes from the video released by CNSA and SASTIND on 2026-12-05. The original rights holders retain copyright. Footage supplied as a local MP4 or through `VITE_HO3_MEDIA_BASE_URL` is separate from this repository and its GPL-3.0 source distribution.
