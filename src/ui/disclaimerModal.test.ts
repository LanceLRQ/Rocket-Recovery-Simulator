// @vitest-environment jsdom
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests } from '@/i18n'
import { missionConfig } from '@/vehicle/missions'
import { createUi } from './index'

const ACK_KEY = 'landing-sim-disclaimer-ack-v1'
beforeEach(() => { localStorage.removeItem(ACK_KEY) })

function mount() {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const container = document.body.appendChild(document.createElement('div'))
  const config = missionConfig('ZQ3_DOWNRANGE')
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(),
    onRewindTo: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(),
    onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
  }
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config), vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove(); canvas.mockRestore(); resetLocaleForTests() })
  const trigger = (selector: string) => container.querySelector<HTMLButtonElement>(`${selector} button[aria-controls^="ui-disclaimer-"]`)!
  const dialog = container.querySelector<HTMLDialogElement>('.ui-disclaimer-modal')!
  return { trigger, dialog, ui, callbacks }
}

it('首页与模拟器顶栏共用声明弹层，关闭按钮和 Escape 将焦点还给入口', () => {
  const { trigger, dialog, ui, callbacks } = mount()
  const home = trigger('.lobby-masthead__actions')
  expect(home?.querySelector('svg')).not.toBeNull()
  expect(home?.getAttribute('aria-label')).toBe('声明')
  expect(home.closest('.lobby-masthead__secondary')).not.toBeNull()
  const github = home.nextElementSibling as HTMLAnchorElement | null
  expect(github?.classList.contains('lobby-masthead__github')).toBe(true)
  expect(github?.getAttribute('href')).toBe('https://github.com/LanceLRQ/Rocket-Recovery-Simulator')
  expect(github?.target).toBe('_blank')
  expect(github?.rel).toBe('noopener noreferrer')
  home.click()
  expect(dialog.open).toBe(true)
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(document.activeElement?.id).toBe(dialog.getAttribute('aria-labelledby'))
  const close = dialog.querySelector<HTMLButtonElement>('.ui-info-modal__close')!
  expect(close.querySelector('svg')).not.toBeNull()
  expect(close.getAttribute('aria-label')).toBe('关闭')
  close.click()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(home)

  ui.setView('SIMULATION')
  const sim = trigger('.ui-top')
  expect(sim.previousElementSibling?.classList.contains('ui-top__help')).toBe(true)
  sim.click()
  expect(dialog.open).toBe(true)
  for (const key of [' ', '.', 'F1', 'Escape']) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  }
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  expect(callbacks.onStep).not.toHaveBeenCalled()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(sim)
})

it('点击遮罩关闭弹层，内容区拖到遮罩时保持打开', () => {
  const { trigger, dialog } = mount()
  expect(trigger('.home-lobby')).not.toBeNull()
  trigger('.home-lobby').click()
  dialog.querySelector('section')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(true)
  dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(false)
})

it.each(['确认按钮', '关闭按钮', '遮罩', 'Escape', '原生取消'])('首访通过%s关闭后记忆确认状态，重挂载只可手动打开', (method) => {
  const { ui, dialog } = mount()
  ui.showFirstVisitDisclaimer()
  expect(dialog.open).toBe(true)
  expect(localStorage.getItem(ACK_KEY)).toBeNull()
  switch (method) {
    case '确认按钮': dialog.querySelector<HTMLButtonElement>('.ui-disclaimer-modal__confirm')!.click(); break
    case '关闭按钮': dialog.querySelector<HTMLButtonElement>('.ui-info-modal__header .ui-button')!.click(); break
    case '遮罩':
      for (const type of ['pointerdown', 'pointerup']) {
        dialog.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 20, clientY: 20 }))
      }
      break
    case 'Escape': window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); break
    case '原生取消': dialog.dispatchEvent(new Event('cancel', { cancelable: true })); break
  }
  expect(dialog.open).toBe(false)
  expect(localStorage.getItem(ACK_KEY)).toBe('1')

  const next = mount()
  next.ui.showFirstVisitDisclaimer()
  expect(next.dialog.open).toBe(false)
  next.trigger('.home-lobby').click()
  expect(next.dialog.open).toBe(true)
})

it('存储被禁用时首访仍可阅读和关闭，当前页面不会再次自动弹出', () => {
  const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Storage is disabled', 'SecurityError')
  })
  onTestFinished(() => { storage.mockRestore() })
  const { dialog, ui } = mount()
  ui.showFirstVisitDisclaimer()
  expect(dialog.open).toBe(true)
  dialog.querySelector<HTMLButtonElement>('.ui-disclaimer-modal__confirm')!.click()
  ui.showFirstVisitDisclaimer()
  expect(dialog.open).toBe(false)
})

it('打开时可实时切换中英文 AI 仿真条款、五个模型名称和确认按钮', () => {
  const { trigger, dialog } = mount()
  const home = trigger('.home-lobby')
  expect(home).not.toBeNull()
  home.click()
  const models = ['Gemini 4 Neon', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'Claude Fable', 'Claude Opus']
  expect([...dialog.querySelectorAll('.ui-disclaimer-modal__models li:not(.ui-disclaimer-modal__sponsor)')].map(li => li.textContent)).toEqual(models)
  const sponsor = dialog.querySelector<HTMLAnchorElement>('.ui-disclaimer-modal__sponsor a')!
  expect(sponsor.getAttribute('href')).toBe('https://github.com/cycsics/')
  expect(sponsor.target).toBe('_blank')
  expect(sponsor.rel).toBe('noopener noreferrer')
  for (const text of [...models, '@cycsics', 'AI 订阅支持', '全程由 AI 辅助与生成', '动力学方程', '推力与比冲曲线', '气动升阻表', '制导控制律',
    '大气与重力模型', '地理高程', '实际发射场测控遥测', '真实火箭内部设计参数', '商业或涉密数据',
    '不适用于任何真实航天工程设计、安全评估或决策', '现状（AS IS）', '第 7 条', '免费书面专项授权', '我已知晓并进入']) {
    expect(dialog.textContent).toContain(text)
  }
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.focus()
  language.click()
  expect(dialog.open).toBe(true)
  expect(document.activeElement).toBe(language)
  expect(home.getAttribute('aria-label')).toBe('About')
  for (const text of [...models, 'AI assistance and generation throughout', 'equations of motion', 'specific impulse curves',
    'lift and drag tables', 'guidance and control laws', 'atmosphere and gravity models', 'terrain elevations',
    'launch-site tracking and telemetry', 'internal rocket design parameters', 'commercial or classified data',
    'engineering design, safety assessment, or operational decisions', 'provided "AS IS" under GNU GPL-3.0', 'I Understand — Enter']) {
    expect(dialog.textContent).toContain(text)
  }
  language.click()
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('h2')?.textContent).toBe('声明')
})

it('独立的权属章节实时显示中英文权利人、关系与联系条款', () => {
  const { trigger, dialog } = mount()
  trigger('.home-lobby').click()
  const title = '外观样式、涂装与商标权属声明'
  const section = [...dialog.querySelectorAll('section')].find(el => el.querySelector('h3')?.textContent === title)
  for (const text of ['着陆场坪标识', '各自原公司及相关权利人', '官方隶属、授权、赞助或背书', '联系项目维护者及时移除或调整']) {
    expect(section?.textContent).toContain(text)
  }
  for (const text of ['中国航天科技集团（CASC）', '中国运载火箭技术研究院（CALT）', '中国火箭（CHINAROCKET）',
    '长征十号乙（CZ-10B）', '“领航者”号海上回收平台', '海南商业航天发射场', '天问二号探测器（Tianwen-2）', '中国国家航天局（CNSA）']) expect(section?.textContent).toContain(text)
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.click()
  expect(dialog.open).toBe(true)
  expect(section?.querySelector('h3')?.textContent).toBe('Trademarks, Liveries & Intellectual Property Notice')
  for (const text of ['landing pad markings', 'their respective owners', 'affiliation, authorization, sponsorship, or endorsement',
    'contact the project maintainers', 'prompt removal or adjustment']) expect(section?.textContent).toContain(text)
  for (const text of ['China Aerospace Science and Technology Corporation (CASC)', 'China Academy of Launch Vehicle Technology (CALT)',
    'CHINAROCKET', 'Long March 10B (CZ-10B)', 'Linghangzhe offshore recovery platform', 'Hainan Commercial Space Launch Site', 'Tianwen-2 spacecraft', 'China National Space Administration (CNSA)']) {
    expect(section?.textContent).toContain(text)
  }
  language.click()
  expect(section?.querySelector('h3')?.textContent).toBe(title)
})

it('六个参考标签页切换对应外链，并在切换语言后保留选中项', async () => {
  const { trigger, dialog } = mount()
  trigger('.home-lobby').click()
  const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  expect(tabs.map(tab => tab.textContent)).toEqual(['通用与算法', '猎鹰 9 号', '超重与星舰', '朱雀三号', '长征十号乙', '天问二号'])
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
  const urls = [
    ['https://www.nae.edu/164207/Autonomous-Precision-Landing-of-Space-Rockets', 'https://doi.org/10.2514/6.1997-3709',
      'https://visibleearth.nasa.gov/collection/1484/blue-marble', 'https://ntrs.nasa.gov/citations/19770009539'],
    ['https://www.spacex.com/vehicles/falcon-9/', 'https://www.spacex.com/media/falcon-users-guide-2021-09.pdf', 'https://www.nasa.gov/kennedy/'],
    ['https://www.spacex.com/vehicles/starship/', 'https://www.faa.gov/space/stakeholder_engagement/spacex_starship'],
    ['https://www.landspace.com/', 'https://en.wikipedia.org/wiki/Zhuque-3', 'https://www.news.cn/',
      'https://sat.huijiwiki.com/', 'https://www.people.com.cn/',
      'https://weibo.com/', 'https://weibo.com/u/5658451754', 'https://www.bilibili.com/video/BV1F5Nc6nEgY/'],
    ['https://zh.wikipedia.org/wiki/%E9%95%BF%E5%BE%81%E5%8D%81%E5%8F%B7%E8%BF%90%E8%BD%BD%E7%81%AB%E7%AE%AD',
      'https://sat.huijiwiki.com/', 'https://www.news.cn/', 'https://www.people.com.cn/',
      'https://weibo.com/', 'https://weibo.com/u/5658451754', 'https://www.bilibili.com/video/BV1F5Nc6nEgY/', 'https://news.cctv.com/'],
    ['https://www.cnsa.gov.cn/n6758823/n6758838/c10820602/content.html',
      'https://www.sastind.gov.cn/video/2026120502.mp4',
      'https://link.springer.com/article/10.1007/s11214-026-01268-9',
      'https://github.com/exoplanet5/tianwen-2',
      'https://mp.weixin.qq.com/s/tIq9hqq1SNBQhxEAlbdqSA'],
  ]
  for (const [index, tab] of tabs.entries()) {
    tab.click()
    expect(tabs.filter(item => item.getAttribute('aria-selected') === 'true')).toEqual([tab])
    const panels = dialog.querySelectorAll('[role="tabpanel"]:not([hidden])')
    expect(panels).toHaveLength(1)
    const panel = panels[0]!
    expect(panel.id).toBe(tab.getAttribute('aria-controls'))
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
    if (index === 5) await vi.waitFor(() => expect(panel.querySelectorAll('a')).toHaveLength(urls[index]!.length))
    const links = [...panel.querySelectorAll('a')]
    expect(links.map(link => link.getAttribute('href'))).toEqual(urls[index])
    if (index === 3 || index === 4) {
      for (const source of ['灰机百科', '@人民日报', '@空天逐梦', '@卡尔达瓦里希', '@云上天镜SpaceLens']) {
        expect(panel.textContent).toContain(source)
      }
    }
    if (index === 4) {
      for (const source of ['@新华社', '中国造物记', '人民画报']) expect(panel.textContent).toContain(source)
    }
    for (const link of links) {
      expect(link.target).toBe('_blank')
      expect(link.rel).toBe('noopener noreferrer')
      expect(link.textContent).toContain('↗')
    }
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(tabs.map(tab => tab.textContent)).toEqual(['General & GNC', 'Falcon 9', 'Super Heavy & Starship', 'Zhuque-3', 'Long March 10B', 'Tianwen-2'])
  expect(tabs[5]!.getAttribute('aria-selected')).toBe('true')
  expect(dialog.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Tianwen-2 Mission')
  expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u)
  tabs[5]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  expect(document.activeElement).toBe(tabs[0])
  expect(tabs[0]!.tabIndex).toBe(0)
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
  expect(tabs[5]!.tabIndex).toBe(-1)
})

it('开源声明说明影像由用户提供或外部托管，并链接第三方许可证全文', async () => {
  const { trigger, dialog } = mount()
  trigger('.home-lobby').click()
  const tab = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')].at(-1)!
  tab.click()
  const panel = dialog.querySelector('[role="tabpanel"]:not([hidden])')!
  await vi.waitFor(() => expect(panel.textContent).toContain('548 帧'))
  for (const copy of ['版权归原权利人所有', '本仓库不附带', '本地 MP4', 'VITE_HO3_MEDIA_BASE_URL']) {
    expect(dialog.textContent).toContain(copy)
  }
  expect(panel.textContent).toContain('国家航天局')
  expect(panel.textContent).toContain('548 帧')
  expect(dialog.querySelector('a[href="./THIRD-PARTY-LICENSES.txt"]')?.textContent).toContain('第三方许可证')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  for (const copy of ['original rights holders', 'does not bundle', 'local MP4', 'VITE_HO3_MEDIA_BASE_URL']) {
    expect(dialog.textContent).toContain(copy)
  }
  expect(panel.textContent).toContain('CNSA')
  expect(panel.textContent).toContain('548-frame')
  expect(dialog.querySelector('a[href="./THIRD-PARTY-LICENSES.txt"]')?.textContent).toContain('Third-party licenses')
})

it('GitHub 入口展示 Octocat、GPL-3.0 徽标、仓库外链及双语状态', () => {
  const { trigger, dialog } = mount()
  trigger('.home-lobby').click()
  const card = dialog.querySelector<HTMLAnchorElement>('a.ui-disclaimer-modal__github')!
  expect(card.querySelector('svg path')).not.toBeNull()
  expect(card.querySelector('.ui-disclaimer-modal__license')?.textContent).toBe('GPL-3.0')
  expect(card.getAttribute('href')).toBe('https://github.com/LanceLRQ/Rocket-Recovery-Simulator')
  expect(card.target).toBe('_blank')
  expect(card.rel).toBe('noopener noreferrer')
  expect(card.textContent).toContain('以 GNU GPL-3.0 协议开源 · 查看 GitHub 仓库')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(card.textContent).toContain('Open Source under GNU GPL-3.0 · View GitHub Repository')
})
