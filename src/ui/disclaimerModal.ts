import type { BilingualText } from '@/i18n'
import { createInfoModal } from './infoModal'
import { el } from './localizedDom'
import './disclaimerModal.css'

// 填入公开的 GitHub 仓库地址即可启用入口。
export const PROJECT_GITHUB_URL: string = 'https://github.com/LanceLRQ/Rocket-Recovery-Simulator'
export const PROJECT_LICENSE = 'GPL-3.0'

const ACK_KEY = 'landing-sim-disclaimer-ack-v1'
const MODEL_NAMES = ['Claude Opus 5.0', 'Claude Opus 5.5', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'Gemini 4 Neon']
const REFERENCES: readonly { label: BilingualText; sources: readonly (readonly [url: string, title: BilingualText])[] }[] = [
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
    ],
  },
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

  const disclaimer = el('section')
  const limits = el('p', 'ui-disclaimer-modal__limits')
  limits.append(el('strong', undefined, [
    '模拟数据绝不代表真实航天飞行环境、实际发射场测控遥测、真实火箭内部设计参数或任何商业或涉密数据。严禁将本项目输出用于任何真实航天工程设计、安全评估或决策。',
    'Simulation data do not represent real spaceflight environments, actual launch-site tracking and telemetry, internal rocket design parameters, or any commercial or classified data. Use of any output for real aerospace engineering design, safety assessment, or decisions is strictly prohibited.',
  ]))
  disclaimer.append(
    el('h3', undefined, ['AI 生成与仿真免责声明', 'AI Generation and Simulation Disclaimer']),
    el('p', undefined, [
      '本模拟项目全程由 AI 辅助与生成。全部动力学方程、推力与比冲曲线、气动升阻表、制导控制律、大气与重力模型及地理高程，均基于公开文献和公开报道进行了工程简化与数值近似。',
      'This simulator was built with AI assistance and generation throughout. All equations of motion, thrust and specific impulse curves, aerodynamic lift and drag tables, guidance and control laws, atmosphere and gravity models, and terrain elevations use engineering simplifications and numerical approximations based on public literature and reporting.',
    ]),
    limits,
    el('p', undefined, [
      '本项目仅供航天科普、算法演示与非商业技术交流。',
      'This project is solely for spaceflight education, algorithm demonstrations, and non-commercial technical discussion.',
    ]),
  )

  const trademarks = el('section')
  trademarks.append(
    el('h3', undefined, ['外观样式、涂装与商标权属声明', 'Trademarks, Liveries & Intellectual Property Notice']),
    el('p', undefined, [
      '本项目涉及的火箭外观样式、箭体涂装设计、着陆场坪标识、型号名称及企业徽标（含 SpaceX、Falcon 9、Super Heavy、Starship、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3 等）均归各自原公司及相关权利人所有。本项目与上述机构不存在官方隶属、授权、赞助或背书关系。如权利人认为展示有不当之处，请联系项目维护者及时移除或调整。',
      'All rocket exterior designs, liveries, landing pad markings, vehicle names, and corporate logos depicted here, including SpaceX, Falcon 9, Super Heavy, Starship, LandSpace, and Zhuque-3 / ZQ-3, belong to their respective owners. This project has no official affiliation, authorization, sponsorship, or endorsement from those organizations. Rights holders may contact the project maintainers for prompt removal or adjustment.',
    ]),
  )

  const models = el('section')
  const modelList = el('ul', 'ui-disclaimer-modal__models')
  for (const name of MODEL_NAMES) modelList.append(el('li', undefined, name))
  models.append(el('h3', undefined, ['参与制作的 AI 模型', 'AI Models Used']), modelList)

  const references = el('section')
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

  return {
    ...dialog,
    openOnFirstVisit(trigger?: HTMLButtonElement): void {
      if (shownOnFirstVisit) return
      try {
        if (window.localStorage.getItem(ACK_KEY) === '1') return
      } catch {
        // 存储受限时只在当前页面记住弹出状态。
      }
      shownOnFirstVisit = true
      dialog.open(trigger)
    },
    createTrigger(className: string) { return dialog.createTrigger(['声明', 'About'], className) },
  }
}
