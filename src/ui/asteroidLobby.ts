import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { BilingualText } from '@/i18n'
import { createAsteroidParamEditor } from './asteroidParamEditor'
import { createCountryFlag } from './countryFlag'
import type { HomeLobbyOptions } from './homeLobby'
import { ASTEROID_VEHICLE } from './homeLobbyDomains'
import { ArrowLeft, createIcon, Crosshair, Loader2, Rocket, RotateCcw } from './icons'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'
import './asteroidLobby.css'

const profiles = {
  TW2_SAMPLING: {
    title: ['末段接触采样 · 34 m', 'Terminal sampling · 34 m'],
    description: (grams: number): BilingualText => [
      `34 m 悬停对准 → 0.09 m/s 随动垂降 → 压紧激励采样 ≥${grams} g → 0.29 m/s 复飞`,
      `Align at 34 m → co-rotate at 0.09 m/s → contact and sample ≥${grams} g → ascend at 0.29 m/s`,
    ],
  },
  TW2_REHEARSAL_300M: {
    title: ['完整下降演练 · 300 m', 'Full rehearsal · 300 m'],
    description: (): BilingualText => ['2026-11-20 · 300 m → 100 m → 34 m → 3.6 m 折返复飞',
      '2026-11-20 · 300 m → 100 m → 34 m → turn and ascend at 3.6 m'],
  },
  TW2_REHEARSAL_REPLAY: {
    title: ['11·20 实拍全过程复盘 · 4h', '11-20 Rehearsal Replay · 4h'],
    description: (): BilingualText => [
      '2026-11-20 08:57–13:01 · 548 帧实拍反演 300 m → 3.6 m → 270 m 全程同步复盘',
      '2026-11-20 08:57–13:01 · 548 reconstructed frames from 300 m to 3.6 m and back to 270 m',
    ],
  },
} as const

export function createAsteroidLobby(config: AsteroidSimConfig, callbacks: HomeLobbyOptions['callbacks'], id: string, onBack: () => void) {
  const element = el('aside', 'lobby-setup asteroid-lobby')
  element.id = id + '-asteroid-setup'
  element.setAttribute('role', 'dialog')
  const heading = el('header', 'lobby-setup__header')
  const identity = el('div', 'lobby-setup__heading')
  const origin = el('div', 'lobby-vehicle__origin')
  origin.append(createCountryFlag(ASTEROID_VEHICLE.manufacturer.country), el('span', undefined, ASTEROID_VEHICLE.manufacturer.name))
  const title = el('h2', 'lobby-setup__title', ASTEROID_VEHICLE.name)
  title.id = id + '-tw2-title'
  element.setAttribute('aria-labelledby', title.id)
  const back = el('button', 'lobby-back lobby-text-button ui-button--with-icon')
  back.type = 'button'
  back.append(createIcon(ArrowLeft, { size: 16 }), el('span', undefined, ['返回机库', 'Back']))
  back.addEventListener('click', onBack)
  attachTooltip(back, ['返回机库', 'Back'], { shortcut: 'Esc' })
  const tools = el('div', 'lobby-setup__tools')
  const reset = el('button', 'lobby-text-button ui-button--icon-only')
  reset.type = 'button'
  reset.append(createIcon(RotateCcw, { size: 16 }))
  bindLocale(reset, ['恢复默认参数', 'Restore Defaults'], 'aria-label')
  reset.addEventListener('click', callbacks.onRestoreDefaults)
  identity.append(origin, title)
  tools.append(reset)
  heading.append(back, identity, tools)

  const body = el('div', 'lobby-setup__body')
  const scroll = el('div', 'lobby-setup__scroll')
  const dossier = el('div', 'lobby-dossier')
  const artwork = el('img', 'lobby-dossier__thumbnail')
  artwork.src = ASTEROID_VEHICLE.artwork.src
  bindLocale(artwork, ['天问二号探测器', 'Tianwen-2 spacecraft'], 'alt')
  const target = el('p', 'asteroid-lobby__target', ['小行星 2016 HO3 (469219 Kamoʻoalewa)', 'Asteroid 2016 HO3 (469219 Kamoʻoalewa)'])
  const specs = el('dl', 'lobby-specs')
  const specsData: [BilingualText, string][] = [
    [['小行星尺寸', 'Asteroid dimensions'], '29.8 × 19.6 × 13.5 m'],
    [['进动 / 自旋周期', 'Precession / spin'], '27.83 / 49.67 min'],
    [['太阳翼翼展', 'Solar span'], '15 m'],
    [['化学推力器', 'Chemical thrusters'], '16'],
  ]
  for (const [label, value] of specsData) {
    const row = el('div')
    row.append(el('dt', undefined, label), el('dd', undefined, value))
    specs.append(row)
  }
  dossier.append(artwork, specs, target)
  const choices = el('div', 'lobby-profile')
  choices.setAttribute('role', 'group')
  bindLocale(choices, ['任务剖面', 'Mission profile'], 'aria-label')
  const description = el('p', 'asteroid-lobby__profile')
  const buttons = (Object.keys(profiles) as AsteroidProfileId[]).map(profile => {
    const choice = el('button', 'lobby-profile__choice', profiles[profile].title)
    choice.type = 'button'
    choice.dataset.profile = profile
    choice.addEventListener('click', () => callbacks.onAsteroidProfileChange?.(profile))
    choices.append(choice)
    return choice
  })
  const params = el('details', 'lobby-group')
  const replayHint = el('p', 'asteroid-lobby__profile', [
    '采用 548 帧实拍反演轨迹，无需物理调参', 'Uses the trajectory reconstructed from 548 frames. Physical tuning is unnecessary.',
  ])
  const editor = createAsteroidParamEditor(config, patch => callbacks.onAsteroidConfigChange?.(patch), id + '-tw2')
  params.append(el('summary', 'lobby-group__title', ['关键参数', 'Mission parameters']), editor.element)
  scroll.append(choices, description, replayHint, params)
  body.append(dossier, scroll)
  const actions = el('footer', 'lobby-actions')
  const launch = el('button', 'lobby-launch ui-button--with-icon')
  launch.type = 'button'
  const launchText = el('span', 'lobby-launch__text')
  const launchMain = el('span', 'lobby-launch__main')
  launchText.append(launchMain)
  launch.append(createIcon(Rocket, { size: 16 }), launchText)
  launch.addEventListener('click', callbacks.onLaunch)
  const mc = el('button', 'lobby-monte-carlo ui-button--with-icon')
  mc.type = 'button'
  mc.setAttribute('aria-haspopup', 'dialog')
  mc.append(createIcon(Crosshair, { size: 15 }), el('span', undefined, ['蒙特卡洛打靶', 'Monte Carlo']))
  mc.addEventListener('click', callbacks.onMonteCarlo)
  const loadingNote = el('span', 'lobby-actions__loading')
  loadingNote.append(createIcon(Loader2, { size: 14, className: 'lobby-spinner' }), el('span', undefined, ['加载任务…', 'Loading Mission…']))
  actions.append(loadingNote, launch, mc)
  element.append(heading, body, actions)
  let loading = false
  let replay = false

  function setLoading(next: boolean): void {
    loading = next
    loadingNote.hidden = !loading
    launch.disabled = reset.disabled = loading
    mc.disabled = loading || replay
    launch.setAttribute('aria-busy', String(loading))
    mc.setAttribute('aria-busy', String(loading))
    params.toggleAttribute('inert', loading)
  }

  function update(next: AsteroidSimConfig) {
    for (const choice of buttons) choice.setAttribute('aria-pressed', String(choice.dataset.profile === next.profile))
    bindLocale(description, profiles[next.profile].description(next.targetSampleMassG))
    replay = next.profile === 'TW2_REHEARSAL_REPLAY'
    if (replay) params.open = false
    params.hidden = reset.hidden = replay
    replayHint.hidden = !replay
    setLoading(loading)
    bindLocale(mc, replay ? ['复盘使用固定反演轨迹，蒙特卡洛仅用于物理仿真', 'Replay uses a fixed trajectory. Monte Carlo is available in physics simulations.']
      : ['蒙特卡洛打靶', 'Monte Carlo'], 'title')
    bindLocale(launchMain, replay ? ['开始 4h 实拍复盘', 'Start 4h Replay'] : ['启动模拟', 'Launch Simulation'])
    if (!replay) editor.update(next)
  }
  update(config)
  return { element, back, update, setLoading }
}
