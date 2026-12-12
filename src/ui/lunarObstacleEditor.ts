import { LunarTerrainField, lunarRandom } from '@/core/lunar/lunarTerrain'
import type { CustomObstacleKind, LunarCustomObstacle, LunarSimConfig } from '@/core/lunar/types'
import type { BilingualText } from '@/i18n'
import { createInfoModal } from './infoModal'
import { bindLocale, el } from './localizedDom'
import './lunarObstacleEditor.css'

const SHAPES: Record<CustomObstacleKind, { label: BilingualText; color: string; dimensions: readonly [number, number][] }> = {
  BOULDER: { label: ['巨石', 'Boulder'], color: '--warn', dimensions: [[0.5, 0.28], [1.3, 0.9], [2.4, 1.8]] },
  CRATER: { label: ['撞击坑', 'Crater'], color: '--brand', dimensions: [[2.8, 0.7], [5, 1.6], [9, 3.2]] },
  SLOPE_PATCH: { label: ['陡坡丘', 'Slope patch'], color: '--ok', dimensions: [[3, 0.75], [5, 1.6], [8, 3.6]] },
}
const MAP_SIZE = 320
const SCALE = MAP_SIZE / 100

export function createLunarObstacleEditor(onApply: (obstacles: readonly LunarCustomObstacle[]) => void) {
  const modal = createInfoModal('lunar-obstacle-editor', ['月面障碍布放', 'Lunar obstacle editor'], ['100 m × 100 m 月面靶区', '100 m × 100 m terrain'], () => {})
  const canvas = el('canvas', 'lunar-obstacle-editor__map')
  canvas.width = canvas.height = MAP_SIZE
  canvas.tabIndex = 0
  bindLocale(canvas, ['月面顶视图。方向键移动，Enter 布放，Delete 删除。', 'Terrain map. Arrow keys move, Enter places, Delete removes.'], 'aria-label')
  const position = el('output', 'lunar-obstacle-editor__position')
  const controls = el('div', 'lunar-obstacle-editor__controls')

  function select(labels: BilingualText, options: readonly { value: string; label: BilingualText }[]) {
    const label = el('label')
    const input = el('select', 'ui-field__select')
    for (const { value, label: copy } of options) {
      const option = el('option', undefined, copy)
      option.value = value
      input.append(option)
    }
    label.append(el('span', undefined, labels), input)
    controls.append(label)
    return input
  }
  const kind = select(['障碍', 'Obstacle'], (Object.keys(SHAPES) as CustomObstacleKind[]).map(value => ({ value, label: SHAPES[value].label })))
  const size = select(['尺寸', 'Size'], [
    { value: '0', label: ['小', 'Small'] }, { value: '1', label: ['中', 'Medium'] }, { value: '2', label: ['大', 'Large'] },
  ])
  size.value = '1'
  const area = select(['随机区域', 'Randomization area'], [
    { value: 'fov', label: ['激光视场', 'LiDAR footprint'] }, { value: 'origin', label: ['原落点周边', 'Near original target'] },
  ])
  const status = el('output', 'lunar-obstacle-editor__status')
  status.setAttribute('aria-live', 'polite')
  const actions = el('div', 'lunar-obstacle-editor__actions')
  function action(copy: BilingualText, callback: () => void, primary = false) {
    const button = el('button', 'ui-button' + (primary ? ' ui-button--primary' : ''), copy)
    button.type = 'button'
    button.addEventListener('click', callback)
    actions.append(button)
  }

  let config: LunarSimConfig
  let draft: LunarCustomObstacle[] = []
  let generation = 0
  let serial = 0
  let cursor = { x: 0, y: 0 }
  let lastPlaced: typeof cursor | undefined
  let terrain: LunarTerrainField
  let background: ImageData | undefined

  function paint() {
    position.value = `E ${cursor.x.toFixed(1)} m · N ${cursor.y.toFixed(1)} m`
    const ctx = typeof CanvasRenderingContext2D === 'undefined' ? null : canvas.getContext('2d')
    if (!ctx) return
    if (!background) {
      background = ctx.createImageData(MAP_SIZE, MAP_SIZE)
      const heights = new Float32Array(101 * 101)
      for (let v = 0; v <= 100; v++) for (let u = 0; u <= 100; u++) heights[v * 101 + u] = terrain.heightAt(u - 50, 50 - v)
      for (let v = 0; v < MAP_SIZE; v++) for (let u = 0; u < MAP_SIZE; u++) {
        const i = Math.round(v / SCALE) * 101 + Math.round(u / SCALE)
        const z = heights[i], previous = heights[Math.max(0, i - 1)]
        const contour = Math.floor(z) !== Math.floor(previous) || Math.floor(z) !== Math.floor(heights[Math.max(0, i - 101)])
        const shade = Math.max(32, Math.min(183, 91 + 6 * z + 38 * (z - previous) + (contour ? 15 : 0)))
        const offset = (v * MAP_SIZE + u) * 4
        background.data[offset] = background.data[offset + 1] = shade
        background.data[offset + 2] = shade + 4
        background.data[offset + 3] = 255
      }
    }
    ctx.putImageData(background, 0, 0)
    ctx.lineWidth = 1
    const style = getComputedStyle(canvas)
    ctx.strokeStyle = style.getPropertyValue('--ink-2')
    ctx.setLineDash([5, 5])
    ctx.strokeRect((50 - 26.8) * SCALE, (50 - 26.8) * SCALE, 53.6 * SCALE, 53.6 * SCALE)
    ctx.setLineDash([])
    for (const obstacle of terrain.obstacles) {
      if (Math.abs(obstacle.x) > 50 + obstacle.radiusM || Math.abs(obstacle.y) > 50 + obstacle.radiusM) continue
      ctx.globalAlpha = draft.some(entry => entry.id === obstacle.id) ? 1 : 0.38
      ctx.strokeStyle = style.getPropertyValue(SHAPES[obstacle.kind].color)
      ctx.beginPath()
      ctx.arc((obstacle.x + 50) * SCALE, (50 - obstacle.y) * SCALE, Math.max(1, obstacle.radiusM * SCALE), 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    for (const [point, color] of [[{ x: 0, y: 0 }, '--alert'], [cursor, '--ink']] as const) {
      const x = (point.x + 50) * SCALE, y = (50 - point.y) * SCALE
      ctx.strokeStyle = style.getPropertyValue(color)
      ctx.beginPath()
      ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y)
      ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5)
      ctx.stroke()
    }
  }

  function redraw() {
    terrain = new LunarTerrainField({ ...config, customObstacles: draft })
    background = undefined
    bindLocale(status, [`${draft.length} 个自定义障碍`, `${draft.length} custom obstacles`])
    paint()
  }

  function add(obstacleKind: CustomObstacleKind, radiusM: number, heightM: number, azimuthRad: number, point = cursor) {
    let id: string
    do { id = `custom-${++serial}` } while (draft.some(entry => entry.id === id))
    draft.push({ id, kind: obstacleKind, ...point, radiusM, heightM, azimuthRad })
  }

  function place() {
    const selected = kind.value as CustomObstacleKind
    const [radius, height] = SHAPES[selected].dimensions[Number(size.value)]
    add(selected, radius, height, 0)
    lastPlaced = cursor
    redraw()
  }

  function remove() {
    let best = -1, closest = Infinity
    for (const [i, obstacle] of draft.entries()) {
      const distance = Math.hypot(obstacle.x - cursor.x, obstacle.y - cursor.y)
      if (distance <= Math.max(2, obstacle.radiusM) && distance <= closest) {
        best = i; closest = distance
      }
    }
    if (best >= 0) { draft.splice(best, 1); redraw() }
  }

  function pointAt(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    cursor = {
      x: Math.max(-50, Math.min(50, Math.round((100 * (event.clientX - rect.left) / Math.max(1, rect.width) - 50) * 10) / 10)),
      y: Math.max(-50, Math.min(50, Math.round((50 - 100 * (event.clientY - rect.top) / Math.max(1, rect.height)) * 10) / 10)),
    }
  }
  canvas.addEventListener('contextmenu', event => event.preventDefault())
  canvas.addEventListener('pointerdown', event => {
    canvas.focus()
    pointAt(event)
    if (event.button === 2) { event.preventDefault(); remove(); paint() }
    else if (event.button === 0) { canvas.setPointerCapture?.(event.pointerId); place() }
  })
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' && !(event.buttons & 1)) return
    pointAt(event)
    const radius = SHAPES[kind.value as CustomObstacleKind].dimensions[Number(size.value)][0]
    if ((event.buttons & 1) && lastPlaced && Math.hypot(cursor.x - lastPlaced.x, cursor.y - lastPlaced.y) >= 2 * radius) place()
    else paint()
  })
  canvas.addEventListener('keydown', event => {
    const step = event.shiftKey ? 5 : 0.5
    if (event.key === 'Enter' || event.key === ' ') place()
    else if (event.key === 'Delete' || event.key === 'Backspace') remove()
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      cursor = { ...cursor, x: Math.max(-50, Math.min(50, cursor.x + (event.key === 'ArrowLeft' ? -step : step))) }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      cursor = { ...cursor, y: Math.max(-50, Math.min(50, cursor.y + (event.key === 'ArrowDown' ? -step : step))) }
    } else return
    event.preventDefault()
    event.stopPropagation()
    paint()
  })

  action(['自动随机', 'Randomize'], () => {
    const random = lunarRandom(config.seed + ++generation)
    const span = area.value === 'origin' ? 9 : 25
    draft = []
    for (let i = 0; i < (span === 9 ? 8 : 16); i++) {
      const obstacleKind: CustomObstacleKind = i % 4 === 1 ? 'CRATER' : i % 7 === 3 ? 'SLOPE_PATCH' : 'BOULDER'
      const [radius, height] = SHAPES[obstacleKind].dimensions[Math.floor(random() * 3)]
      add(obstacleKind, radius, height, 2 * Math.PI * random(), {
        x: (2 * random() - 1) * span, y: (2 * random() - 1) * span,
      })
    }
    redraw()
  })
  action(['删除光标下障碍', 'Remove at cursor'], remove)
  action(['清空自定义', 'Clear custom obstacles'], () => { draft = []; redraw() })
  action(['确认', 'Apply'], () => {
    const obstacles = draft.map(entry => ({ ...entry }))
    modal.dismiss()
    onApply(obstacles)
  }, true)
  modal.body.append(controls, canvas, position, actions, status)
  return {
    element: modal.element, dismiss: modal.dismiss, dispose: modal.dispose,
    open(next: LunarSimConfig, trigger?: HTMLElement) {
      config = next
      draft = [...config.customObstacles]
      generation = 0
      serial = 0
      cursor = { x: 0, y: 0 }
      lastPlaced = undefined
      redraw()
      modal.open(trigger)
    },
  }
}
