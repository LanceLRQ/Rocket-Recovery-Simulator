import { LUNAR_COARSE_CAMERA, LUNAR_FULL_DESCENT, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import { RAD } from '@/core/math'
import { CHANGE4 } from '@/vehicle/change4'
import type { BilingualText } from '@/i18n'
import { LUNAR_VEHICLE } from './homeLobbyDomains'
import { createInfoModal } from './infoModal'
import { el } from './localizedDom'

export function createLunarSpecModal() {
  const dialog = createInfoModal('ui-vehicle-spec-modal', ['嫦娥四号技术档案', 'Chang’e-4 technical dossier'],
    ['嫦娥四号参数说明书', 'Chang’e-4 specifications'])
  dialog.element.classList.add('lunar-spec-modal')
  const content = el('div', 'ui-vehicle-spec-modal__content')
  const { dryMassKg, initialPropellantKg, initialAltitudeM, mainEngine, lidar, footpadRadiusM, nozzleClearanceM } = CHANGE4
  const groups: readonly (readonly [BilingualText, readonly (readonly [BilingualText, BilingualText | string])[]])[] = [
    [['着陆器与四腿缓冲', 'Lander & landing gear'], [
      ...LUNAR_VEHICLE.specs,
      [['标称湿质量（环月）', 'Nominal wet mass in orbit'], (dryMassKg + initialPropellantKg).toLocaleString('en-US') + ' kg'],
      [['主发比冲 / 节流', 'Specific impulse / throttle'], `${mainEngine.ispS} s · 20%–100%`],
      [['足垫分布半径 / 喷管净空', 'Footpad radius / nozzle clearance'], `${footpadRadiusM} m / ${nozzleClearanceM} m`],
    ]],
    [['轨道与两级避障', 'Orbit & hazard avoidance'], [
      [['着陆区', 'Landing site'], LUNAR_VEHICLE.site],
      [['坐标', 'Coordinates'], LUNAR_VEHICLE.coordinates],
      [['远月点 / 近月点', 'Apolune / perilune'], `${initialAltitudeM / 1000} km / ${LUNAR_FULL_DESCENT.initialAltitudeM / 1000} km`],
      [['光学粗避障', 'Optical coarse avoidance'], `${LUNAR_COARSE_CAMERA.altitudeM / 1000} km · ${LUNAR_COARSE_CAMERA.fovRad * RAD}°`],
      [['激光精避障', 'LiDAR fine avoidance'], `100 m · ${lidar.resolution} × ${lidar.resolution} · ${lidar.durationS} s`],
      [['γ 关机高度', 'Gamma cutoff altitude'], LUNAR_LIMITS.gammaCutoffM + ' m'],
    ]],
  ]
  for (const [title, rows] of groups) {
    const section = el('section', 'ui-doc-card')
    const list = el('dl', 'ui-vehicle-spec-modal__rows')
    for (const [label, value] of rows) {
      const row = el('div', 'ui-vehicle-spec-modal__row')
      row.append(el('dt', undefined, label), el('dd', undefined, value))
      list.append(row)
    }
    section.append(el('h3', undefined, title), list)
    content.append(section)
  }
  dialog.body.append(content)
  return dialog
}
