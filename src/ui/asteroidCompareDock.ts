import { bi } from '@/i18n'
import type { findClosestRehearsalFrame, Ho3RehearsalFrame } from '@/core/asteroid/ho3Rehearsal'
import { ChevronDown, createIcon } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidCompareDock.css'

export function createAsteroidCompareDock(id: string, open: boolean) {
  const element = el('details', 'tw2-pip tw2-compare-dock')
  element.id = id
  element.open = open
  const summary = el('summary', 'tw2-pip__summary')
  summary.append(el('span', undefined, ['实拍与模型对照', 'Camera & model comparison']), createIcon(ChevronDown, { size: 13 }))
  const source = el('section', 'tw2-compare-dock__pane')
  const cameraTitle = el('h3', undefined, ['相机画面', 'Camera Frame'])
  const frameMeta = el('p', 'tw2-compare-dock__meta')
  const square = el('div', 'tw2-compare-dock__square')
  const visual = el('div', 'tw2-compare-dock__visual')
  const placeholder = el('div', 'tw2-compare-dock__placeholder', [
    '实拍对照帧通道就绪（Phase U3 接入 256px 懒加载包）', 'Camera frame channel ready (256 px images in Phase U3)',
  ])
  visual.hidden = true
  square.append(visual, placeholder, frameMeta)
  source.append(cameraTitle, square)

  const model = el('section', 'tw2-compare-dock__pane')
  const modelMode = el('p', 'tw2-compare-dock__mode')
  const canvas = el('canvas', 'tw2-compare-dock__square')
  canvas.width = canvas.height = 256
  canvas.setAttribute('role', 'img')
  bindLocale(canvas, ['2016 HO3 导航相机模型画面', '2016 HO3 navigation camera model view'], 'aria-label')
  model.append(el('h3', undefined, ['三维模型对照', 'Model View']), modelMode, canvas)
  const body = el('div', 'tw2-compare-dock__body')
  body.append(source, model)
  element.append(summary, body)
  let frame: Ho3RehearsalFrame | undefined

  function setCameraFrameVisual(next: HTMLElement | null) {
    visual.replaceChildren(...(next ? [next] : []))
    visual.hidden = next === null
    placeholder.hidden = next !== null
  }
  return {
    element, canvas, setCameraFrameVisual,
    update(next?: Ho3RehearsalFrame, reference?: ReturnType<typeof findClosestRehearsalFrame>) {
      const shown = next ?? reference?.frame
      if (shown !== frame) {
        frame = shown
        setCameraFrameVisual(null)
      }
      if (!shown) return
      const seq = '#' + String(shown.seq).padStart(3, '0')
      const lens = `F${shown.gear} · ${shown.exposureMs.toFixed(3)} ms · ${shown.rangeM} m`
      setText(frameMeta, reference
        ? bi(`参考匹配 · REF ${seq} · Δr = ${reference.rangeDeltaM.toFixed(1)} m`, `Reference match · REF ${seq} · Δr = ${reference.rangeDeltaM.toFixed(1)} m`)
        : bi(`实拍帧 ${seq} · ${lens}`, `Frame ${seq} · ${lens}`))
      frameMeta.title = reference ? `${lens} · Δh = ${reference.altDeltaM.toFixed(1)} m` : lens
      setText(modelMode, reference ? bi('当前仿真导航视角', 'Current simulated navigation view')
        : shown.registered ? bi('同姿态同光照', 'Matched pose and lighting') : bi('位姿插值', 'Interpolated pose'))
    },
  }
}
