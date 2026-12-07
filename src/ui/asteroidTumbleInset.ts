import { HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { clamp } from '@/core/math'
import type { AsteroidTumbleViewAngles } from '@/render/asteroid'
import { ChevronDown, createIcon } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidTumbleInset.css'

const INITIAL_ANGLES = { azimuth: 0.5, elevation: 0.24 }

export function createAsteroidTumbleInset(id: string, open: boolean) {
  const element = el('details', 'tw2-pip tw2-tumble-inset')
  element.id = id
  element.open = open
  const summary = el('summary', 'tw2-pip__summary')
  summary.append(el('span', undefined, ['Kamoʻoalewa · 非主轴翻滚', 'Kamoʻoalewa · Non-principal-axis tumble']), createIcon(ChevronDown, { size: 13 }))
  const body = el('div', 'tw2-tumble-inset__body')
  const viewport = el('div', 'tw2-tumble-inset__view')
  const canvas = el('canvas')
  canvas.width = canvas.height = 160
  canvas.tabIndex = 0
  bindLocale(canvas, ['拖动或按方向键旋转，双击或按 Home 复位', 'Drag or use arrow keys to orbit. Double-click or press Home to reset.'], 'aria-label')
  bindLocale(canvas, ['拖动旋转 · 双击复位', 'Drag to orbit · Double-click to reset'], 'title')
  const axes = el('div', 'tw2-tumble-inset__axes')
  axes.append(el('span', undefined, 'L'), el('span', undefined, 'x'), el('span', undefined, 'y · z'))
  axes.setAttribute('aria-hidden', 'true')
  viewport.append(canvas, axes)

  const dimensions = `${HO3_PHYSICAL.extentsM.map(size => size.toFixed(1)).join(' × ')} m`
  const stats = el('dl', 'tw2-tumble-inset__stats')
  for (const [label, value] of [
    [['进动', 'Precession'], `${HO3_PHYSICAL.precessionPeriodMin.toFixed(2)} min`],
    [['长轴自旋', 'Long-axis spin'], `${HO3_PHYSICAL.spinPeriodMin.toFixed(2)} min`],
    [['章动角', 'Nutation'], HO3_PHYSICAL.nutationRangeDeg.map(deg => `${Math.round(deg)}°`).join('–')],
  ] as const) stats.append(el('dt', undefined, label), el('dd', undefined, value))
  const rate = el('dd', 'tw2-tumble-inset__rate')
  stats.append(el('dt', undefined, ['角速率 ω', 'Spin rate ω']), rate)
  body.append(el('div', 'tw2-tumble-inset__dimensions', dimensions), viewport, stats)
  element.append(summary, body)

  const angles: AsteroidTumbleViewAngles = { ...INITIAL_ANGLES }
  let pointer: { id: number; x: number; y: number } | undefined
  function orbit(x: number, y: number) {
    angles.azimuth = (angles.azimuth - x) % (2 * Math.PI)
    angles.elevation = clamp(angles.elevation + y, -1.45, 1.45)
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || pointer) return
    canvas.setPointerCapture(event.pointerId)
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  canvas.onpointermove = event => {
    if (pointer?.id !== event.pointerId) return
    orbit((event.clientX - pointer.x) * 0.015, (event.clientY - pointer.y) * 0.015)
    pointer.x = event.clientX
    pointer.y = event.clientY
  }
  canvas.onlostpointercapture = () => { pointer = undefined }
  canvas.ondblclick = () => Object.assign(angles, INITIAL_ANGLES)
  canvas.onkeydown = event => {
    switch (event.key) {
      case 'ArrowLeft': orbit(-0.15, 0); break
      case 'ArrowRight': orbit(0.15, 0); break
      case 'ArrowUp': orbit(0, 0.15); break
      case 'ArrowDown': orbit(0, -0.15); break
      case 'Home': Object.assign(angles, INITIAL_ANGLES); break
      default: return
    }
    event.preventDefault()
  }
  return { element, canvas, angles, update(omega: number) { setText(rate, `${omega.toFixed(2)} °/min`) } }
}
