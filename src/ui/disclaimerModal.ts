import type { BilingualText } from '@/i18n'
import { createIcon, Info, TriangleAlert } from './icons'
import { createInfoModal } from './infoModal'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'
import './disclaimerModal.css'

// 填入公开的 GitHub 仓库地址即可启用入口。
export const PROJECT_GITHUB_URL: string = 'https://github.com/LanceLRQ/Rocket-Recovery-Simulator'
export const PROJECT_LICENSE = 'GPL-3.0'

const ACK_KEY = 'landing-sim-disclaimer-ack-v1'
const SPONSOR_GITHUB_URL = 'https://github.com/cycsics/'
const MODEL_NAMES = ['Gemini 4 Neon', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'Claude Fable', 'Claude Opus']
type ReferenceSource = readonly [url: string, title: BilingualText]
const REFERENCES: readonly { label: BilingualText; sources?: readonly ReferenceSource[] }[] = [
  {
    label: ['通用与算法', 'General & GNC'],
    sources: [
      ['https://www.nae.edu/164207/Autonomous-Precision-Landing-of-Space-Rockets',
        ['Blackmore, L. (2016) · 太空火箭自主精确着陆 · The Bridge（NAE）', 'Blackmore, L. (2016) · Autonomous Precision Landing of Space Rockets · The Bridge (NAE)']],
      ['https://doi.org/10.2514/6.1997-3709',
        ["D'Souza, C. (1997) · 行星着陆最优制导律 · AIAA", "D'Souza, C. (1997) · An Optimal Guidance Law for Planetary Landing · AIAA"]],
      ['https://visibleearth.nasa.gov/collection/1484/blue-marble',
        ['NASA Visible Earth · Blue Marble Next Generation 全球地表影像', 'NASA Visible Earth · Blue Marble Next Generation']],
      ['https://ntrs.nasa.gov/citations/19770009539',
        ['1976 年美国标准大气（NASA-TM-X-74335）', 'U.S. Standard Atmosphere, 1976 (NASA-TM-X-74335)']],
    ],
  },
  {
    label: ['猎鹰 9 号', 'Falcon 9'],
    sources: [
      ['https://www.spacex.com/vehicles/falcon-9/', ['SpaceX 猎鹰 9 号官方介绍', 'SpaceX Falcon 9 Official Overview']],
      ['https://www.spacex.com/media/falcon-users-guide-2021-09.pdf', ['SpaceX 猎鹰系列载具用户指南', "SpaceX Falcon User's Guide"]],
      ['https://www.nasa.gov/kennedy/', ['NASA 肯尼迪航天中心 · LC-39A 发射工位', 'NASA Kennedy Space Center · Launch Complex 39A']],
    ],
  },
  {
    label: ['超重与星舰', 'Super Heavy & Starship'],
    sources: [
      ['https://www.spacex.com/vehicles/starship/', ['SpaceX 星舰官方介绍', 'SpaceX Starship Official Overview']],
      ['https://www.faa.gov/space/stakeholder_engagement/spacex_starship',
        ['FAA · 博卡奇卡星舰与超重助推器项目', 'FAA · SpaceX Starship-Super Heavy Project at Boca Chica']],
    ],
  },
  {
    label: ['朱雀三号', 'Zhuque-3'],
    sources: [
      ['https://www.landspace.com/', ['蓝箭航天官网 · 朱雀三号（ZQ-3）', 'LandSpace Official Site · Zhuque-3 (ZQ-3)']],
      ['https://en.wikipedia.org/wiki/Zhuque-3', ['维基百科 · 朱雀三号', 'Wikipedia · Zhuque-3']],
      ['https://www.news.cn/',
        ['新华网 · 朱雀三号飞行试验、酒泉发射与民勤陆地回收公开报道', 'Xinhua · Public Reporting on Zhuque-3 Flight Tests, Jiuquan Launches and Minqin Land Recovery']],
      ['https://sat.huijiwiki.com/', ['灰机百科 / 卫星百科 · 朱雀三号公开资料', 'HuijiWiki / Satellite Wiki · Zhuque-3 Public References']],
      ['https://www.people.com.cn/', ['人民日报（@人民日报）· 朱雀三号公开报道', 'People’s Daily · Zhuque-3 Coverage']],
      ['https://weibo.com/', ['微博 @空天逐梦 · 朱雀三号科普与实拍影像', 'Weibo · Kongtian Zhumeng · Zhuque-3 Explainers and Footage']],
      ['https://weibo.com/u/5658451754', ['微博 @卡尔达瓦里希 · 朱雀三号公开资料与实拍', 'Weibo · Ka’er Dawalixi · Zhuque-3 References and Footage']],
      ['https://www.bilibili.com/video/BV1F5Nc6nEgY/', ['B站 @云上天镜SpaceLens · 朱雀三号科普与影像', 'Bilibili · SpaceLens · Zhuque-3 Explainers and Imagery']],
    ],
  },
  {
    label: ['长征十号乙', 'Long March 10B'],
    sources: [
      ['https://zh.wikipedia.org/wiki/%E9%95%BF%E5%BE%81%E5%8D%81%E5%8F%B7%E8%BF%90%E8%BD%BD%E7%81%AB%E7%AE%AD',
        ['维基百科 · 长征十号系列与长征十号乙运载火箭', 'Wikipedia · Long March 10 Family and Long March 10B']],
      ['https://sat.huijiwiki.com/',
        ['灰机百科 / 卫星百科 · 长征十号乙与“领航者”号海上网系回收', 'HuijiWiki / Satellite Wiki · Long March 10B and Linghangzhe Offshore Net Recovery']],
      ['https://www.news.cn/',
        ['新华社（@新华社）· 长征十号乙首飞与海上网系回收公开报道', 'Xinhua · Long March 10B Maiden Flight and Offshore Net Recovery']],
      ['https://www.people.com.cn/',
        ['人民日报（@人民日报）· 长征十号乙与海南商业航天发射场公开报道', 'People’s Daily · Long March 10B and Hainan Commercial Space Launch Site']],
      ['https://weibo.com/',
        ['微博 @空天逐梦 · “领航者”号与长征十号系列实拍及公开航天影像', 'Weibo · Kongtian Zhumeng · Linghangzhe and Long March 10 Family Footage and Imagery']],
      ['https://weibo.com/u/5658451754',
        ['微博 @卡尔达瓦里希 · 长征十号系列公开资料与实拍', 'Weibo · Ka’er Dawalixi · Long March 10 Family References and Footage']],
      ['https://www.bilibili.com/video/BV1F5Nc6nEgY/',
        ['B站 @云上天镜SpaceLens · 长征十号乙构型参数与公开科普资料', 'Bilibili · SpaceLens · Long March 10B Configuration and Explainers']],
      ['https://news.cctv.com/',
        ['央视新闻《中国造物记》、人民画报等公开新闻与影像', 'CCTV News (China’s Creations), China Pictorial, and Other Public Coverage and Imagery']],
    ],
  },
  { label: ['天问二号', 'Tianwen-2'] },
]

function externalLink(url: string, className?: string): HTMLAnchorElement {
  const link = el('a', className)
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

export function createDisclaimerModal() {
  const { body, ...dialog } = createInfoModal('ui-disclaimer-modal', ['声明', 'About'], ['声明内容', 'About This Site'], () => {
    try {
      window.localStorage.setItem(ACK_KEY, '1')
    } catch {
      // 禁用存储时仍可正常关闭声明。
    }
  })
  let shownOnFirstVisit = false

  const disclaimer = el('section', 'ui-doc-card ui-disclaimer-modal__notice')
  const noticeTitle = el('h3')
  const warning = el('span', 'ui-disclaimer-modal__warning')
  warning.append(createIcon(TriangleAlert, { size: 18 }))
  attachTooltip(warning, ['仿真数据使用限制', 'Simulation data use restrictions'])
  noticeTitle.append(warning, el('span', undefined, ['AI 生成与仿真免责声明', 'AI Generation and Simulation Disclaimer']))
  const limits = el('p', 'ui-disclaimer-modal__limits')
  limits.append(el('strong', undefined, [
    '模拟数据绝不代表真实航天飞行环境、实际发射场测控遥测、真实火箭内部设计参数或任何商业或涉密数据。本项目不保证仿真精度与工程适用性，不适用于任何真实航天工程设计、安全评估或决策，使用风险由使用者自行承担。',
    'Simulation data do not represent real spaceflight environments, actual launch-site tracking and telemetry, internal rocket design parameters, or any commercial or classified data. This project makes no guarantee of accuracy or engineering suitability and is not suitable for real aerospace engineering design, safety assessment, or operational decisions; use is at your own risk.',
  ]))
  const thirdPartyLicenses = externalLink('./THIRD-PARTY-LICENSES.txt')
  bindLocale(thirdPartyLicenses, ['第三方许可证全文', 'Third-party licenses'])
  const licenses = el('p')
  licenses.append(thirdPartyLicenses)
  disclaimer.append(
    noticeTitle,
    el('p', undefined, [
      '本模拟项目全程由 AI 辅助与生成。全部动力学方程、推力与比冲曲线、气动升阻表、制导控制律、大气与重力模型及地理高程，均基于公开文献和公开报道进行了工程简化与数值近似。',
      'This simulator was built with AI assistance and generation throughout. All equations of motion, thrust and specific impulse curves, aerodynamic lift and drag tables, guidance and control laws, atmosphere and gravity models, and terrain elevations use engineering simplifications and numerical approximations based on public literature and reporting.',
    ]),
    limits,
    el('p', undefined, [
      '本项目定位为航天科普、算法演示与技术交流；源代码按 GNU GPL-3.0 协议以“现状（AS IS）”提供，不附带任何担保。',
      'This project is intended for spaceflight education, algorithm demonstrations, and technical discussion; the source code is provided "AS IS" under GNU GPL-3.0 without warranty of any kind.',
    ]),
    el('p', undefined, [
      'GNU GPL-3.0 第 7 条附加许可允许嵌入或展示未修改的原版，须完整保留版权、来源与免责声明，宿主系统可保持闭源。修改或提取源码须遵循 GPL-3.0 或另获书面授权。',
      'The Section 7 additional permission permits embedding and display of an unmodified build with all copyright, attribution and disclaimer notices visible. The host may remain closed source. Modified or extracted code requires GPL-3.0 compliance or a separate written license.',
    ]),
    el('p', undefined, [
      '高校教学科研团队、公益科技馆及航天研发与商业航天机构可通过项目仓库联系版权持有人，说明闭源集成或定制用途，经核实可获免费书面专项授权。',
      'University teaching and research teams, nonprofit science museums, and aerospace or commercial spaceflight organizations may contact the copyright holder via the project repository. A free written license for closed-source integration or customization may be granted after review.',
    ]),
    el('p', undefined, [
      '本仓库不附带国家航天局（CNSA）及国防科工局的对照影像，版权归原权利人所有。对照栏可导入本地 MP4，部署时也可通过 VITE_HO3_MEDIA_BASE_URL 读取在源码发行包之外托管的影像。',
      'This repository does not bundle CNSA or SASTIND reference footage. Copyright remains with the original rights holders. Import a local MP4 in the comparison panel, or set VITE_HO3_MEDIA_BASE_URL at build time to load footage hosted outside the source distribution.',
    ]),
    licenses,
  )

  const trademarks = el('section', 'ui-doc-card ui-disclaimer-modal__trademarks')
  trademarks.append(
    el('h3', undefined, ['外观样式、涂装与商标权属声明', 'Trademarks, Liveries & Intellectual Property Notice']),
    el('p', undefined, [
      '本项目涉及的火箭外观样式、箭体涂装设计、着陆场坪标识、型号名称及企业徽标，包括 SpaceX、Falcon 9、Super Heavy、Starship、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3，以及中国航天科技集团（CASC）、中国运载火箭技术研究院（CALT）、中国火箭（CHINAROCKET）、长征十号乙（CZ-10B）、“领航者”号海上回收平台、海南商业航天发射场、天问二号探测器（Tianwen-2）及中国国家航天局（CNSA）的相关外观与标识，均归各自原公司及相关权利人所有。本项目与上述机构不存在官方隶属、授权、赞助或背书关系。如权利人认为展示有不当之处，请联系项目维护者及时移除或调整。',
      'All rocket exterior designs, liveries, landing pad markings, vehicle names, and corporate logos depicted here belong to their respective owners. These include SpaceX, Falcon 9, Super Heavy, Starship, LandSpace, Zhuque-3 / ZQ-3, China Aerospace Science and Technology Corporation (CASC), China Academy of Launch Vehicle Technology (CALT), CHINAROCKET, Long March 10B (CZ-10B), the Linghangzhe offshore recovery platform, Hainan Commercial Space Launch Site, the Tianwen-2 spacecraft, and the China National Space Administration (CNSA). This project has no official affiliation, authorization, sponsorship, or endorsement from those organizations. Rights holders may contact the project maintainers for prompt removal or adjustment.',
    ]),
  )

  const models = el('section', 'ui-doc-card ui-disclaimer-modal__model-card')
  const modelList = el('ul', 'ui-disclaimer-modal__models')
  for (const name of MODEL_NAMES) modelList.append(el('li', undefined, name))
  const sponsor = el('li', 'ui-disclaimer-modal__sponsor')
  const sponsorLink = externalLink(SPONSOR_GITHUB_URL)
  sponsorLink.textContent = '@cycsics'
  sponsor.append(
    el('span', undefined, ['特别感谢 ', 'Special thanks to ']),
    sponsorLink,
    el('span', undefined, [' 提供 AI 订阅支持', ' for AI subscription support']),
  )
  modelList.append(sponsor)
  models.append(el('h3', undefined, ['参与制作的 AI 模型', 'AI Models Used']), modelList)

  const references = el('section', 'ui-doc-card ui-disclaimer-modal__references')
  const referencesTitle = el('h3', undefined, ['参考资料与公开来源', 'References and Public Sources'])
  referencesTitle.id = `${dialog.element.id}-references`
  const tabList = el('div', 'ui-disclaimer-modal__tabs')
  tabList.setAttribute('role', 'tablist')
  tabList.setAttribute('aria-labelledby', referencesTitle.id)
  const tabs: HTMLButtonElement[] = []
  const panels: HTMLElement[] = []
  references.append(referencesTitle, tabList)

  function selectTab(index: number): void {
    tabs.forEach((tab, i) => {
      const selected = i === index
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      panels[i].hidden = !selected
    })
  }

  function appendSources(panel: HTMLElement, sources: readonly ReferenceSource[]) {
    const list = el('ul', 'ui-disclaimer-modal__sources')
    for (const [url, title] of sources) {
      const item = el('li')
      const link = externalLink(url)
      const arrow = el('span', 'ui-disclaimer-modal__external', '↗')
      arrow.setAttribute('aria-hidden', 'true')
      link.append(el('span', undefined, title), arrow)
      item.append(link)
      list.append(item)
    }
    panel.append(list)
  }

  for (const [index, { label, sources }] of REFERENCES.entries()) {
    const tab = el('button', 'ui-disclaimer-modal__tab', label)
    tab.type = 'button'
    tab.id = `${referencesTitle.id}-tab-${index}`
    tab.setAttribute('role', 'tab')
    const panel = el('div')
    panel.id = `${referencesTitle.id}-panel-${index}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    tab.setAttribute('aria-controls', panel.id)
    tab.addEventListener('click', () => selectTab(index))
    tab.addEventListener('keydown', event => {
      let next: number
      switch (event.key) {
        case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
        case 'ArrowRight': next = (index + 1) % tabs.length; break
        case 'Home': next = 0; break
        case 'End': next = tabs.length - 1; break
        default: return
      }
      event.preventDefault()
      selectTab(next)
      tabs[next].focus()
    })
    if (sources) appendSources(panel, sources)
    tabs.push(tab)
    panels.push(panel)
    tabList.append(tab)
    references.append(panel)
  }
  selectTab(0)

  const githubClass = 'ui-disclaimer-modal__github'
  const github = PROJECT_GITHUB_URL ? externalLink(PROJECT_GITHUB_URL, githubClass) : el('div', githubClass)
  // GitHub mark from Primer Octicons.
  github.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>'
  const githubCopy = el('span', 'ui-disclaimer-modal__github-copy')
  const githubTitle = el('span', 'ui-disclaimer-modal__github-title')
  githubTitle.append(el('strong', undefined, 'GitHub'), el('span', 'ui-disclaimer-modal__license', PROJECT_LICENSE))
  githubCopy.append(githubTitle, el('span', undefined, PROJECT_GITHUB_URL
    ? ['以 GNU GPL-3.0 协议开源 · 查看 GitHub 仓库', 'Open Source under GNU GPL-3.0 · View GitHub Repository']
    : ['即将以 GNU GPL-3.0 协议开源 · GitHub 仓库入口预留', 'Open Source under GNU GPL-3.0 · GitHub Repository Coming Soon']))
  github.append(githubCopy)
  body.append(disclaimer, trademarks, models, references, github)

  const footer = el('footer', 'ui-disclaimer-modal__footer')
  const confirm = el('button', 'ui-disclaimer-modal__confirm', ['我已知晓并进入', 'I Understand — Enter'])
  confirm.type = 'button'
  confirm.addEventListener('click', dialog.dismiss)
  footer.append(confirm)
  dialog.element.append(footer)

  let footageDetails: Promise<void> | undefined
  function loadFootageDetails() {
    footageDetails ??= import('./asteroidFootageCredits').then(({ TIANWEN2_REFERENCES }) => {
      const panel = panels.at(-1)!
      panel.append(el('p', undefined, TIANWEN2_REFERENCES.note))
      appendSources(panel, TIANWEN2_REFERENCES.sources)
    }).catch(() => { footageDetails = undefined })
  }
  function open(trigger?: HTMLElement) {
    dialog.open(trigger)
    loadFootageDetails()
  }

  return {
    ...dialog, open,
    openOnFirstVisit(trigger?: HTMLButtonElement): void {
      if (shownOnFirstVisit) return
      try {
        if (window.localStorage.getItem(ACK_KEY) === '1') return
      } catch {
        // 存储受限时只在当前页面记住弹出状态。
      }
      shownOnFirstVisit = true
      open(trigger)
    },
    createTrigger(className: string) {
      const trigger = dialog.createTrigger('', `${className} ui-button--icon-only`)
      trigger.addEventListener('click', loadFootageDetails)
      trigger.append(createIcon(Info, { size: 16 }))
      bindLocale(trigger, ['声明', 'About'], 'aria-label')
      attachTooltip(trigger, ['免责声明与参考资料', 'Disclaimer & References'])
      return trigger
    },
  }
}
