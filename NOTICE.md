# 版权、免责与权属声明 / Copyright, Disclaimer & IP Notice

Copyright (C) 2026 LanceLRQ

本项目源代码依据 [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) 开源发布。  
The source code of this project is released under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE).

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

## 二、外观样式、涂装与商标权属声明 / Trademarks, Liveries & Intellectual Property Notice

### 中文

本项目涉及的火箭外观样式、箭体涂装设计、场站与回收平台标识、型号名称及企业徽标均归各自原机构及相关权利人所有，涉及 SpaceX、Falcon 9、Super Heavy、Starship、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3、中国航天科技集团（CASC）、中国运载火箭技术研究院（CALT）、中国火箭（CHINAROCKET）、长征十号乙（CZ-10B）、“领航者”号海上回收平台及海南商业航天发射场。

- 本项目与上述任何机构**不存在**官方隶属、授权、赞助或背书关系。
- GNU GPL-3.0 协议仅适用于本项目的原创源代码，**不授予**任何第三方商标、商号、企业徽标或受保护外观/涂装的商业使用许可。严禁利用本项目中的相关外观样式、涂装或名称从事商业宣传、商业分发或引人误解的用途。
- 如相关权利人认为本项目中的任何展示存在不当之处，请联系项目维护者，我们将及时移除或调整。

### English

All rocket exterior designs, liveries, site and recovery platform markings, vehicle names, and corporate logos depicted in this project belong to their respective owners. These include SpaceX, Falcon 9, Super Heavy, Starship, LandSpace, Zhuque-3 / ZQ-3, China Aerospace Science and Technology Corporation (CASC), China Academy of Launch Vehicle Technology (CALT), CHINAROCKET, Long March 10B (CZ-10B), the Linghangzhe offshore recovery platform, and Hainan Commercial Space Launch Site.

- This project has **no** official affiliation, authorization, sponsorship, or endorsement from any of those organizations.
- The GNU GPL-3.0 license applies solely to the original source code of this project and does **not** grant any trademark, trade dress, or commercial usage rights to third-party brands, liveries, or logos. Any commercial, promotional, or misleading use of third-party names, logos, or liveries depicted herein is strictly unauthorized.
- If any rights holder believes any depiction is inappropriate, please contact the project maintainers for prompt removal or adjustment.

---

## 三、主要公开参考资料 / Public References

火箭、场站与回收平台的 3D 模型和涂装贴图，均依据公开可见特征由代码程序化重构。仓库不分发这些视觉参考的第三方图片原文件。地球远景使用 NASA Blue Marble 底图（美国政府公有领域）及 `three-globe` 水域遮罩（MIT License），详见下文第四节。

The 3D models and livery textures for the vehicles, sites, and recovery platforms are reconstructed entirely in code from publicly visible features. The repository does not distribute the original third-party reference images for those models. The distant Earth view uses NASA Blue Marble imagery (U.S. Government Public Domain) and the `three-globe` water mask (MIT License); see Section 4 below.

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

---

## 四、第三方开源组件、字体与贴图许可 / Third-Party Open-Source Components, Fonts & Textures

以下第三方运行时组件、字体及贴图资源按各自原始协议分发，其版权归各自权利人所有：

The following third-party runtime libraries, fonts, and texture assets are distributed under their respective original licenses and remain the copyright of their respective owners:

| 组件 / 资源 | 来源 / Source | 许可证 / License |
|---|---|---|
| `three` | https://github.com/mrdoob/three.js | MIT License |
| `lucide` | https://github.com/lucide-icons/lucide | ISC License |
| `@fontsource/barlow-semi-condensed` (Barlow Semi Condensed) | https://github.com/fontsource/font-files | SIL Open Font License 1.1 (OFL-1.1) |
| `@fontsource/jetbrains-mono` (JetBrains Mono) | https://github.com/fontsource/font-files | SIL Open Font License 1.1 (OFL-1.1) |
| `public/textures/earth-bluemarble.jpg` | NASA Earth Observatory · Blue Marble Next Generation (`world.topo.bathy.200407`) — https://visibleearth.nasa.gov/collection/1484/blue-marble | U.S. Government Public Domain |
| `public/textures/earth-water.jpg` | Derived from `three-globe` (`example/img/earth-water.png`, Copyright (c) Vasco Asturiano) — https://github.com/vasturiano/three-globe | MIT License |
