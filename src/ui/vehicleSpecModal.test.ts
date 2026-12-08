// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { MISSION_MODULES, MISSION_PHASES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests } from '@/i18n'
import type { MissionId } from '@/types'
import { missionConfig } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { createUi } from './index'

function mount(mission: MissionId = 'CZ10B_NET_CATCH') {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const container = document.body.appendChild(document.createElement('div'))
  const config = missionConfig(mission)
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(),
    onRewindTo: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(),
    onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
  }
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config), vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange(next) {
        const selected = missionConfig(next)
        ui.applyConfig(selected, missionLobbyModel(selected))
      },
      onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(), onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove(); canvas.mockRestore(); resetLocaleForTests() })
  const dialog = container.querySelector<HTMLDialogElement>('.ui-vehicle-spec-modal')!
  const trigger = (scope: string) => container.querySelector<HTMLButtonElement>(`${scope} button[aria-controls^="ui-vehicle-spec-modal-"]`)!
  const tabs = () => [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const panel = () => dialog.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const prepare = () => container.querySelector<HTMLButtonElement>('.lobby-select')!.click()
  return { prepare, container, dialog, trigger, tabs, panel, press, ui, callbacks }
}

it('按卡片顺序展示八份规格、模型尺寸和逐车出处', () => {
  const { prepare, dialog, trigger, tabs, panel } = mount()
  prepare()
  trigger('.lobby-setup__tools').click()
  expect(dialog.open).toBe(true)
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(tabs().map(tab => tab.textContent)).toEqual(['长征十号乙', '朱雀三号', '猎鹰 9 号', '重型猎鹰', '超重助推器', '星舰上面级', '新格伦', '新谢泼德'])

  const cases = [
    ['CZ10B', 'YF-100N', 'spacechina.com'],
    ['zhuque3', 'TQ-12A', 'landspace.com'],
    ['FALCON9', 'Merlin 1D', 'spacex.com'],
    ['FALCON_HEAVY', 'Merlin 1D', 'spacex.com'],
    ['SUPER_HEAVY', 'Raptor', 'faa.gov'],
    ['STARSHIP', 'Raptor', 'faa.gov'],
    ['NEW_GLENN', 'BE-4', 'blueorigin.com'],
    ['NEW_SHEPARD', 'BE-3PM', null],
  ] as const
  for (const [index, [vehicle, engine, domain]] of cases.entries()) {
    const tab = tabs()[index]
    tab.click()
    const active = panel()
    expect(active.id).toBe(tab.getAttribute('aria-controls'))
    expect(active.getAttribute('aria-labelledby')).toBe(tab.id)
    expect(dialog.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1)
    for (const copy of ['总体与构型参数', '动力系统', '气动与回收机构', '任务飞行时序', '数据来源与出处', '官方公开', '仿真近似', engine]) {
      expect(active.textContent).toContain(copy)
    }
    const headings = [...active.querySelectorAll('h3')].map(heading => heading.textContent)
    expect(headings.slice(-2)).toEqual(['任务飞行时序', '数据来源与出处'])
    const timeline = active.querySelectorAll('section')[3]!
    const note = timeline.querySelector('[data-evidence="sim"]')!
    expect(note.parentElement!.textContent).toContain('模拟进度条与任务时钟由物理仿真实时解算，非官方参考时序')
    if (vehicle !== 'zhuque3') {
      expect(timeline.textContent).toContain('完整官方任务时序待补充')
      expect(timeline.textContent).toContain('一手公开资料')
      expect(timeline.textContent).toContain('→')
      expect(timeline.textContent).not.toMatch(/T0\s*\+/)
    }
    const spec = vehicleSpec(vehicle)
    expect(active.textContent).toContain(`${spec.length} m`)
    expect(active.textContent).toContain(`${spec.dryMass / 1000} t`)
    expect(active.textContent).toContain(`${spec.engine.thrustSeaLevel / 1000} kN / ${spec.engine.thrustVacuum / 1000} kN`)
    const links = [...active.querySelectorAll<HTMLAnchorElement>('a')]
    if (domain) {
      expect(links.length).toBeGreaterThanOrEqual(2)
      expect(links.some(link => new URL(link.href).hostname.endsWith(domain))).toBe(true)
      expect(links.every(link => link.protocol === 'https:' && link.relList.contains('noopener'))).toBe(true)
    } else {
      expect(links).toHaveLength(1)
      expect(links[0].href).toContain('17-new-shepard-recovery')
      expect(links[0].relList.contains('noopener')).toBe(true)
    }
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  for (const tab of tabs()) {
    tab.click()
    expect(panel().textContent).not.toMatch(/\p{Script=Han}/u)
    expect(panel().textContent).toContain('Verified Public Sources')
    expect(panel().textContent).toContain('Mission Flight Timeline')
    if (!tab.id.endsWith('-zhuque3')) {
      expect(panel().textContent).toContain('Full official mission timeline pending — community contributions with primary public sources are welcome.')
    }
  }
})

it('各载具的工程蓝图、机盘与飞行剖面按数据渲染并即时翻译', () => {
  const { prepare, dialog, trigger, tabs, panel } = mount()
  prepare()
  trigger('.lobby-setup__tools').click()
  const vehicles = Object.values(MISSION_MODULES)
  for (const [index, module] of vehicles.entries()) {
    tabs()[index].click()
    const spec = vehicleSpec(module.vehicle)
    const blueprint = panel().querySelector('.ui-doc-blueprint')!
    const engineDiagram = panel().querySelector('svg.ui-doc-engines__drawing')!
    const profile = panel().querySelector('svg.ui-doc-profile__drawing')!
    expect(blueprint.querySelector('img')?.getAttribute('src')).toBe(module.thumbnail)
    expect(blueprint.querySelector('svg.ui-doc-blueprint__dimensions')?.textContent).toContain(spec.length + ' m')
    expect(engineDiagram.querySelectorAll('[data-nozzle]')).toHaveLength(spec.engineLayout.reduce((sum, ring) => sum + ring.count, 0))
    expect(engineDiagram.querySelectorAll('[data-nozzle][data-gimballed="true"]')).toHaveLength(spec.engine.gimballedCount)
    expect(profile.querySelectorAll('[data-milestone]').length).toBeGreaterThanOrEqual(5)
    expect([...panel().querySelectorAll('section > h3')].map(heading => heading.textContent)).toEqual([
      '总体与构型参数', '动力系统', '气动与回收机构', '任务飞行时序', '数据来源与出处',
    ])
    if (module.vehicle === 'zhuque3') {
      for (const time of ['137', '142', '308', '540', '634', '1176', '374–424', '484–521']) {
        expect(profile.textContent).toContain(time)
      }
    } else {
      const phases = [...profile.querySelectorAll('[data-milestone]:not([data-route])')].map(node => node.getAttribute('data-milestone'))
      expect(phases).toEqual(MISSION_PHASES[module.profiles[0].id])
    }
    if (module.vehicle === 'FALCON9') {
      expect(profile.textContent).toContain('LZ-1')
      expect(profile.textContent).toContain('ASDS')
      expect([...profile.querySelectorAll('[data-route="RTLS"]')].map(node => node.getAttribute('data-milestone')))
        .toEqual(MISSION_PHASES.F9_RTLS.slice(MISSION_PHASES.F9_RTLS.indexOf('BOOSTBACK') + 1))
    }
    if (module.vehicle === 'NEW_GLENN') {
      expect(profile.textContent).toContain('Jacklyn')
      expect(profile.textContent).toContain('悬停横移')
    }
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u)
  for (const svg of dialog.querySelectorAll('svg[role="img"]')) {
    expect(svg.getAttribute('aria-label')).not.toMatch(/\p{Script=Han}/u)
  }
})

it('朱雀三号遥二按任务卡显示三条时序、15 个事件与官方参数', () => {
  const { prepare, dialog, trigger, panel } = mount('ZQ3_DOWNRANGE')
  prepare()
  trigger('.lobby-setup__tools').click()
  const timeline = panel().querySelectorAll('section')[3]!
  expect([...timeline.querySelectorAll('h4')].map(heading => heading.firstChild!.textContent)).toEqual([
    '发射与上升分离', '二级入轨与离轨（任务参考）', '一子级回收',
  ])
  const times = ['T0 s', 'T0 + 133 s', 'T0 + 137 s', 'T0 + 142 s', 'T0 + 308 s', 'T0 + 540 s', 'T0 + 544 s',
    'T0 + 604 s', 'T0 + 634 s', 'T0 + 1176 s', '分离后', 'T0 + 374 s', 'T0 + 424 s', 'T0 + 484 s', 'T0 + 521 s']
  const events = ['起飞', '一级分机依次关机', '一二级级间分离', '二级点火', '整流罩分离预令发出', '二级一次关机', '末修段开始',
    '末修段结束', '星箭分离', '二级二次点火离轨', '高空调姿', '一子级再入动力段分机起动', '一子级再入动力段分机关机',
    '一子级着陆段分机起动', '一子级着陆关机']
  const officialLists = () => [...timeline.querySelectorAll('section dl')]
  const entries = (tag: 'dt' | 'dd') => officialLists().flatMap(list => [...list.querySelectorAll(tag)].map(item => item.textContent))
  expect(officialLists().map(list => list.querySelectorAll('dt').length)).toEqual([4, 6, 5])
  expect(entries('dt')).toEqual(times)
  expect(entries('dd')).toEqual(events)
  expect(timeline.querySelectorAll('[data-evidence="official"]')).toHaveLength(3)
  for (const value of ['570 t', '7542 kN', '1 台天鹊-15A（TQ-15A），喷管扩张比 100', '蓝箭航天 2 号工位 / 民勤着陆坪']) {
    expect([...panel().querySelectorAll('[data-evidence="official"]')].some(tag => tag.parentElement!.textContent!.includes(value))).toBe(true)
  }
  expect(panel().querySelector('a[href="https://www.landspace.com/news-detail.html?itemid=76"]')!.textContent).toContain('ZQ-3 Y2 遥二任务卡')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(entries('dt')).toEqual(times.map(time => time === '分离后' ? 'After separation' : time))
  expect(entries('dd')).toEqual([
    'Liftoff', 'Stage 1 engines sequential cutoff', 'Stage separation', 'Stage 2 ignition', 'Fairing separation pre-command',
    'SECO-1', 'Vernier / terminal trim start', 'Vernier / terminal trim end', 'Payload separation (Honghu-03)', 'Stage 2 deorbit burn',
    'High-altitude attitude flip & reorientation', 'Stage 1 entry burn start', 'Stage 1 entry burn cutoff', 'Stage 1 landing burn start',
    'Stage 1 landing burn cutoff / touchdown at Minqin',
  ])
  expect(panel().textContent).not.toMatch(/\p{Script=Han}/u)
})

it('长征十号乙分别列出公开点火编组和仿真点火参数', () => {
  const { prepare, trigger, panel } = mount()
  prepare()
  trigger('.lobby-setup__tools').click()
  const copy = panel().textContent
  for (const text of ['3 × YF-100N', '2 × YF-100P', '2 × YF-100L',
    '起飞 7 台 → 再入点火外圈 2 台 YF-100N → 着陆前期中心 1 台 YF-100N + 外圈 2 台 YF-100P → 末端捕获中心 1 台 YF-100N',
    '仿真点火编组', '7 (3N+2P+2L) → 2N → 1N+2P → 1N', '公开报道', '公开估算']) expect(copy).toContain(text)
})

it('打开时选中当前任务载具，切换标签与语言保持焦点和对话框状态', () => {
  const { prepare, dialog, trigger, tabs, panel, press } = mount('F9_ASDS')
  prepare()
  trigger('.lobby-setup__tools').click()
  expect(tabs()[2].getAttribute('aria-selected')).toBe('true')
  tabs()[2].focus()
  press('ArrowRight')
  expect(document.activeElement).toBe(tabs()[3])
  expect(tabs()[3].tabIndex).toBe(0)
  expect(tabs()[2].tabIndex).toBe(-1)
  press('End')
  press('ArrowRight')
  expect(document.activeElement).toBe(tabs()[0])
  press('ArrowLeft')
  expect(document.activeElement).toBe(tabs()[7])
  press('Home')
  expect(document.activeElement).toBe(tabs()[0])
  press('ArrowLeft')
  press('ArrowLeft')
  const glenn = panel()
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.focus()
  language.click()
  expect(dialog.open).toBe(true)
  expect(panel()).toBe(glenn)
  expect(document.activeElement).toBe(language)
  expect(tabs()[6].textContent).toBe('New Glenn')
  for (const text of ['Configuration & Dimensions', 'Aerodynamics & Recovery Hardware', 'Verified Public Sources', 'Official', 'Sim Approx']) {
    expect(glenn.textContent).toContain(text)
  }
  expect(glenn.textContent).not.toMatch(/\p{Script=Han}/u)
  language.click()
  expect(tabs()[6].textContent).toBe('新格伦')
})

it('大厅和飞行入口跟随任务，Escape 返回焦点，切换视图关闭说明书', () => {
  const { prepare, container, dialog, trigger, tabs, press, ui, callbacks } = mount()
  const mastheadSpecs = trigger('.lobby-masthead__actions')
  mastheadSpecs.click()
  expect(dialog.open).toBe(true)
  expect(tabs()[0].getAttribute('aria-selected')).toBe('true')
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(mastheadSpecs)

  container.querySelector<HTMLButtonElement>('[data-vehicle="zhuque3"]')!.click()
  mastheadSpecs.click()
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  press('Escape')

  prepare()
  const lobby = trigger('.lobby-setup__tools')
  lobby.click()
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  tabs()[4].click()
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(lobby)
  expect(container.querySelector<HTMLElement>('.home-lobby')!.dataset.stage).toBe('prepare')
  ui.setView('SIMULATION')
  const sim = trigger('.ui-top')
  sim.click()
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  press('F1')
  press(' ')
  expect(container.querySelector<HTMLDialogElement>('.ui-help-modal')!.open).toBe(false)
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  ui.setView('HOME')
  expect(dialog.open).toBe(false)
})
