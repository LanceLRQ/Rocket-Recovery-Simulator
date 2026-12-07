import type { AsteroidGuideVisibility } from '@/render/asteroid'
import { bindLocale, el } from './localizedDom'
import { ChevronDown, createIcon } from './icons'

const GUIDES = [
  ['trajectory', ['已飞 / 未飞轨迹', 'Flown / upcoming path'], '#58bfff'],
  ['los', ['视线 LOS', 'Line of sight'], '#ff5e82'],
  ['sun', ['太阳方向', 'Sun direction'], '#ffb84d'],
  ['momentum', ['角动量 L', 'Angular momentum L'], '#7f8cff'],
  ['axes', ['体轴 x · y · z', 'Body axes x · y · z'], '#ff9c5b'],
  ['site', ['采样靶区', 'Sampling site'], '#f4b96e'],
] as const

export function createAsteroidGuidesLegend(id: string, onChange: (guide: keyof AsteroidGuideVisibility, visible: boolean) => void) {
  const element = el('details', 'tw2-pip tw2-guides-legend')
  element.id = id
  element.open = true
  const summary = el('summary', 'tw2-pip__summary')
  summary.append(el('span', undefined, ['力学辅助线图例', 'Mechanics guides legend']), createIcon(ChevronDown, { size: 13 }))
  const body = el('div', 'tw2-guides-legend__items')
  const controls = GUIDES.map(([guide, text, color]) => {
    const label = el('label')
    label.dataset.guide = guide
    const check = el('input')
    check.type = 'checkbox'
    check.name = guide
    check.onchange = () => onChange(guide, check.checked)
    const swatch = el('i')
    swatch.style.setProperty('--guide-color', color)
    swatch.setAttribute('aria-hidden', 'true')
    const caption = el('span', undefined, text)
    label.append(check, swatch, caption)
    body.append(label)
    return { guide, check, caption }
  })
  element.append(summary, body)
  return { element, update(visibility: AsteroidGuideVisibility, replay: boolean) {
    for (const { guide, check } of controls) check.checked = visibility[guide]
    bindLocale(controls[0]!.caption, replay ? GUIDES[0][1] : ['飞行轨道线', 'Flight trajectory'])
    element.dataset.replay = String(replay)
  } }
}
