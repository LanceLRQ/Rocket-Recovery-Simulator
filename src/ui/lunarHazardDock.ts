import { isOrbitalLunarProfile, type LunarRenderFrame } from '@/core/lunar/types'
import { bi, type BilingualText } from '@/i18n'
import { LUNAR_PHASE_LABELS, type LunarSimulation } from '@/sim/lunarSimulation'
import { broadcastButton as button } from './broadcastUi'
import { ChevronDown, PanelRight, createIcon } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import { attachTooltip } from './tooltip'
import './asteroidCompareDock.css'

const RADAR = {
  elevation: { label: ['高程', 'Elevation'], unit: 'm', scale: 1 },
  slopeRad: { label: ['坡度', 'Slope'], unit: '°', scale: 180 / Math.PI },
  roughnessM: { label: ['粗糙度', 'Roughness'], unit: 'm', scale: 1 },
  cost: { label: ['综合代价', 'Cost'], unit: '', scale: 1 },
} as const
type RadarLayer = keyof typeof RADAR | 'optical'
const layers: RadarLayer[] = ['optical', 'elevation', 'slopeRad', 'roughnessM', 'cost']

export function createLunarRadar(compact = false) {
  const element = el('div', 'lunar-radar')
  const tabs = el('div', 'lunar-radar__tabs')
  tabs.setAttribute('role', 'group')
  bindLocale(tabs, ['避障图层', 'Hazard layers'], 'aria-label')
  const radar = el('canvas', 'lunar-radar__canvas')
  radar.width = radar.height = compact ? 480 : 768
  radar.setAttribute('role', 'img')
  const legend = el('div', 'lunar-radar__legend')
  const pending = el('div', 'lunar-radar__pending')
  const phase = el('strong'), status = el('span')
  pending.append(phase, status)
  element.append(tabs, radar, pending, legend)
  let layer: RadarLayer = 'elevation'
  let flight: LunarSimulation | undefined
  let frame: LunarRenderFrame | undefined
  const buttons = layers.map(key => {
    const name: BilingualText = key === 'optical' ? ['光学', 'Optical'] : RADAR[key].label
    const item = button(name, () => { layer = key; paint() })
    item.dataset.layer = key
    if (key === 'optical') bindLocale(item, ['高空光学粗避障', 'Optical coarse avoidance'], 'aria-label')
    if (key === 'elevation') bindLocale(item, ['激光高程', 'LiDAR elevation'], 'aria-label')
    tabs.append(item)
    return item
  })

  function paint() {
    if (!frame || !flight) return
    const optical = layer === 'optical'
    const image = frame.opticalScan
    const map = optical ? frame.coarseHazardMap : frame.hazardMap
    const selection = flight.selection
    for (const item of buttons) item.setAttribute('aria-pressed', String(item.dataset.layer === layer))
    bindLocale(radar, optical ? ['光学影像与危险轮廓', 'Optical image and hazard contours']
      : ['激光避障热力雷达', 'LiDAR hazard heatmap'], 'aria-label')
    radar.hidden = legend.hidden = !map
    pending.hidden = !!map
    if (!map) {
      setText(status, optical ? frame.opticalScanStartedAt === undefined ? bi('等待 2 km 光学成像', 'Awaiting 2 km optical image') : bi('成像中', 'Imaging')
        : frame.scanStartedAt === undefined ? bi('等待 100 m 激光扫描', 'Awaiting 100 m LiDAR') : bi('扫描中', 'Scanning'))
      return
    }
    const { width, height, originX, originY, spacingM, safe } = map
    const data = layer === 'optical' ? image!.grayscale : layer === 'cost' ? selection?.costGrid : frame.hazardMap![layer]
    let low = Infinity, high = -Infinity
    for (const value of data ?? []) if (Number.isFinite(value)) {
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
    const reach = optical ? flight.coarseReachM : selection?.reachableRadiusM
    const center = optical ? image?.position : selection?.reachableCenter
    const target = optical ? frame.coarseTarget : frame.target
    const notes: string[] = []
    if (layer !== 'optical' && Number.isFinite(low)) {
      const { scale, unit } = RADAR[layer]
      notes.push(`${(low * scale).toFixed(2)}–${(high * scale).toFixed(2)} ${unit}`)
    }
    notes.push(bi('危险轮廓', 'Hazards'))
    if (reach !== undefined) notes.push(bi('可达 ', 'Reach ') + reach.toFixed(1) + ' m')
    if (target) notes.push(bi('◎ 靶点', '◎ Target'))
    setText(legend, notes.join(' · '))
    const ctx = typeof CanvasRenderingContext2D === 'undefined' ? null : radar.getContext('2d')
    if (!ctx) return
    const style = getComputedStyle(radar)
    const sx = radar.width / width, sy = radar.height / height
    const range = Math.max(1e-6, high - low)
    const missing = style.getPropertyValue('--btn-surface-active')
    ctx.clearRect(0, 0, radar.width, radar.height)
    ctx.beginPath()
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      const i = row * width + col
      const value = data?.[i] ?? NaN
      const p = (value - low) / range
      const x = col * sx, y = (height - row - 1) * sy
      ctx.fillStyle = optical ? `hsl(0 0% ${value * 100}%)` : Number.isFinite(value) && frame.hazardMap!.occlusion[i] <= 0.15
        ? `hsl(${Math.round((layer === 'elevation' ? 245 : 170) * (1 - p))} 64% ${30 + 21 * p}%)` : missing
      ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(sx), Math.ceil(sy))
      if (col + 1 < width && safe[i] !== safe[i + 1]) {
        ctx.moveTo(x + sx, y)
        ctx.lineTo(x + sx, y + sy)
      }
      if (row + 1 < height && safe[i] !== safe[i + width]) {
        ctx.moveTo(x, y)
        ctx.lineTo(x + sx, y)
      }
    }
    ctx.strokeStyle = style.getPropertyValue('--warn')
    ctx.lineWidth = 1.5
    ctx.stroke()
    const px = (x: number) => ((x - originX) / spacingM + 0.5) * sx
    const py = (y: number) => (height - (y - originY) / spacingM - 0.5) * sy
    ctx.lineWidth = 3
    ctx.strokeStyle = style.getPropertyValue('--ink')
    if (reach !== undefined && center) {
      ctx.beginPath()
      ctx.setLineDash([8, 6])
      ctx.ellipse(px(center.x), py(center.y), reach * sx / spacingM, reach * sy / spacingM, 0, 0, 2 * Math.PI)
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (optical && image) {
      const x = px(image.position.x), y = py(image.position.y)
      ctx.strokeStyle = style.getPropertyValue('--danger')
      ctx.beginPath()
      ctx.moveTo(x - 8, y - 8)
      ctx.lineTo(x + 8, y + 8)
      ctx.moveTo(x + 8, y - 8)
      ctx.lineTo(x - 8, y + 8)
      ctx.stroke()
    } else {
      for (const site of selection?.candidates.slice(0, 3) ?? []) {
        ctx.beginPath()
        ctx.arc(px(site.x), py(site.y), 6, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
    if (target) {
      ctx.strokeStyle = style.getPropertyValue('--ok')
      ctx.beginPath()
      ctx.arc(px(target.x), py(target.y), 13, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  return { element, tabs, update(next: LunarSimulation, current: LunarRenderFrame, force = false) {
    const reset = next !== flight || !frame || current.t < frame.t
    const lidar = current.scanStartedAt !== undefined
    const full = isOrbitalLunarProfile(next.config.profile)
    if (reset || lidar && frame?.scanStartedAt === undefined) layer = full && !lidar ? 'optical' : 'elevation'
    const changed = reset || force || frame?.hazardMap !== current.hazardMap || frame?.opticalScan !== current.opticalScan ||
      frame?.scanStartedAt !== current.scanStartedAt || frame?.opticalScanStartedAt !== current.opticalScanStartedAt
    frame = current
    flight = next
    buttons[0].disabled = !full
    if (!pending.hidden || changed) setText(phase, bi(...LUNAR_PHASE_LABELS[current.phase]))
    if (changed) paint()
  } }
}

export function createLunarHazardDock(id: string, defaultOpen: boolean, openAnalysis: () => void) {
  const element = el('details', 'tw2-pip lunar-hazard-dock')
  element.id = id
  element.open = defaultOpen
  const summary = el('summary', 'tw2-pip__summary')
  summary.append(el('span', undefined, ['避障监视小窗', 'Hazard monitor']), createIcon(ChevronDown, { size: 13 }))
  const radar = createLunarRadar(true)
  const expand = button(['展开完整分析', 'Open full analysis'], openAnalysis, PanelRight, true)
  attachTooltip(expand, ['展开完整分析', 'Open full analysis'])
  radar.tabs.append(expand)
  element.append(summary, radar.element)
  return { element, update: radar.update }
}
