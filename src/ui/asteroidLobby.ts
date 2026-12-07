import thumbnail from '@/assets/vehicles/tianwen2.svg'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { BilingualText } from '@/i18n'
import { createAsteroidParamEditor } from './asteroidParamEditor'
import { createCountryFlag } from './countryFlag'
import type { HomeLobbyOptions } from './homeLobby'
import { createIcon, Crosshair, Rocket, RotateCcw } from './icons'
import { bindLocale, el } from './localizedDom'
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

export function createAsteroidLobby(config: AsteroidSimConfig, callbacks: HomeLobbyOptions['callbacks'], id: string) {
  const element = el('aside', 'lobby-setup asteroid-lobby')
  const heading = el('header', 'asteroid-lobby__header')
  const origin = el('div', 'lobby-vehicle__origin')
  origin.append(createCountryFlag('CN'), el('span', undefined, ['中国国家航天局 / 中国航天科技集团', 'CNSA / CASC']))
  const title = el('h2', 'lobby-setup__title', ['天问二号', 'Tianwen-2'])
  title.id = id + '-tw2-title'
  element.setAttribute('aria-labelledby', title.id)
  const reset = el('button', 'lobby-text-button ui-button--icon-only')
  reset.type = 'button'
  reset.append(createIcon(RotateCcw, { size: 16 }))
  bindLocale(reset, ['恢复默认参数', 'Restore Defaults'], 'aria-label')
  reset.addEventListener('click', callbacks.onRestoreDefaults)
  heading.append(origin, title, reset)

  const scroll = el('div', 'asteroid-lobby__scroll')
  const dossier = el('div', 'asteroid-lobby__dossier')
  const artwork = el('img', 'lobby-dossier__thumbnail')
  artwork.src = thumbnail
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
  dossier.append(artwork, target, specs)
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
  scroll.append(dossier, choices, description, replayHint, params)
  const actions = el('footer', 'lobby-actions')
  const launch = el('button', 'lobby-launch ui-button--with-icon')
  launch.type = 'button'
  const launchText = el('span', 'lobby-launch__text')
  const launchMain = el('span', 'lobby-launch__main')
  const launchSub = el('span', 'lobby-launch__sub')
  launchText.append(launchMain, launchSub)
  launch.append(createIcon(Rocket, { size: 16 }), launchText)
  launch.addEventListener('click', callbacks.onLaunch)
  const mc = el('button', 'lobby-monte-carlo ui-button--with-icon')
  mc.type = 'button'
  mc.setAttribute('aria-haspopup', 'dialog')
  mc.append(createIcon(Crosshair, { size: 15 }), el('span', undefined, ['蒙特卡洛打靶', 'Monte Carlo']))
  mc.addEventListener('click', callbacks.onMonteCarlo)
  actions.append(launch, mc)
  element.append(heading, scroll, actions)
  function update(next: AsteroidSimConfig) {
    for (const choice of buttons) choice.setAttribute('aria-pressed', String(choice.dataset.profile === next.profile))
    bindLocale(description, profiles[next.profile].description(next.targetSampleMassG))
    const replay = next.profile === 'TW2_REHEARSAL_REPLAY'
    if (replay) params.open = false
    params.hidden = reset.hidden = replay
    replayHint.hidden = !replay
    mc.disabled = replay
    bindLocale(mc, replay ? ['复盘使用固定反演轨迹，蒙特卡洛仅用于物理仿真', 'Replay uses a fixed trajectory. Monte Carlo is available in physics simulations.']
      : ['蒙特卡洛打靶', 'Monte Carlo'], 'title')
    bindLocale(launchMain, replay ? ['开始复盘', 'START REPLAY'] : ['启动模拟', 'LAUNCH'])
    bindLocale(launchSub, replay ? ['REPLAY', ''] : ['LAUNCH', ''])
    if (!replay) editor.update(next)
  }
  update(config)
  return { element, launch, update }
}
