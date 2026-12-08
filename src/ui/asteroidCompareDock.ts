import { bi, type BilingualText } from '@/i18n'
import { createHo3FootageStore, type Ho3FootageFrame, type Ho3FootageStatus } from '@/core/asteroid/ho3FootageStore'
import type { findClosestRehearsalFrame, sampleRehearsalAt } from '@/core/asteroid/ho3Rehearsal'
import { HO3_REHEARSAL_FRAME_COUNT } from '@/core/asteroid/ho3RehearsalData'
import { asteroidButton as button } from './asteroidUi'
import { ChevronDown, createIcon, Trash2, Video } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidCompareDock.css'

type RehearsalFrame = Pick<ReturnType<typeof sampleRehearsalAt>, 'frame' | 'frameIndex'>
type CompareFrame = RehearsalFrame | ReturnType<typeof findClosestRehearsalFrame>
const SIZE = 256
const SEEK_INTERVAL_MS = 80

export function createAsteroidCompareDock(id: string, defaultOpen = true) {
  const store = createHo3FootageStore()
  const element = el('details', 'tw2-pip tw2-compare-dock')
  element.id = id
  element.open = defaultOpen
  const summary = el('summary', 'tw2-pip__summary')
  summary.append(el('span', undefined, ['实拍与模型对照', 'Camera & model comparison']), createIcon(ChevronDown, { size: 13 }))
  const body = el('div', 'tw2-compare-dock__body')
  const views = el('div', 'tw2-compare-dock__views')
  const source = el('section', 'tw2-compare-dock__pane')
  const sourceSquare = el('div', 'tw2-compare-dock__square')
  const camera = el('canvas', 'tw2-compare-dock__camera')
  camera.width = camera.height = SIZE
  camera.setAttribute('role', 'img')
  bindLocale(camera, ['相机画面', 'Camera Frame'], 'aria-label')
  const placeholder = el('div', 'tw2-compare-dock__placeholder', ['拖入本地 MP4', 'Drop a local MP4'])
  const loadingOverlay = el('div', 'tw2-compare-dock__loading')
  loadingOverlay.setAttribute('role', 'status')
  loadingOverlay.setAttribute('aria-live', 'polite')
  const loadingSpinner = el('span', 'tw2-compare-dock__spinner')
  loadingSpinner.setAttribute('aria-hidden', 'true')
  const loadingText = el('span', 'tw2-compare-dock__loading-text')
  loadingOverlay.append(loadingSpinner, loadingText)
  loadingOverlay.hidden = true
  const frameMeta = el('p', 'tw2-compare-dock__meta')
  sourceSquare.append(placeholder, camera, loadingOverlay)
  source.append(el('h3', undefined, ['相机画面', 'Camera Frame']), sourceSquare, frameMeta)

  const model = el('section', 'tw2-compare-dock__pane')
  const modelSquare = el('div', 'tw2-compare-dock__square')
  const modelMode = el('p', 'tw2-compare-dock__meta')
  const canvas = el('canvas')
  canvas.width = canvas.height = SIZE
  canvas.setAttribute('role', 'img')
  bindLocale(canvas, ['2016 HO3 导航相机模型画面', '2016 HO3 navigation camera model view'], 'aria-label')
  modelSquare.append(canvas)
  model.append(el('h3', undefined, ['三维模型对照', 'Model View']), modelSquare, modelMode)
  views.append(source, model)

  const controls = el('div', 'tw2-compare-dock__controls')
  const modes = el('div', 'tw2-compare-dock__modes')
  modes.setAttribute('role', 'group')
  bindLocale(modes, ['对照布局', 'Comparison layout'], 'aria-label')
  const sideBySide = button(['并排', 'Side by side'], () => setLayout(false))
  const overlay = button(['叠层', 'Overlay'], () => setLayout(true))
  modes.append(sideBySide, overlay)
  const opacityControl = el('label', 'tw2-compare-dock__opacity')
  const opacity = el('input')
  opacity.type = 'range'
  opacity.min = '0'
  opacity.max = '100'
  opacity.value = '50'
  bindLocale(opacity, ['实拍不透明度', 'Camera opacity'], 'aria-label')
  const opacityValue = el('span')
  opacityValue.setAttribute('aria-hidden', 'true')
  opacityControl.append(opacity, opacityValue)
  const progress = el('progress', 'tw2-compare-dock__progress')
  bindLocale(progress, ['实拍分包加载进度', 'Reference footage loading progress'], 'aria-label')
  const picker = el('input')
  picker.type = 'file'
  picker.accept = 'video/mp4,.mp4'
  picker.hidden = true
  const clear = button(['清除缓存', 'Clear cache'], () => void clearCache(), Trash2, true)
  const importVideo = button(['导入本地 MP4', 'Import local MP4'], () => picker.click(), Video, true)
  const removeVideo = button(['移除本地 MP4', 'Remove local MP4'], () => clearLocalVideo())
  const actions = el('div', 'tw2-compare-dock__actions')
  actions.append(removeVideo, importVideo, clear, picker)
  controls.append(modes, opacityControl, actions)
  opacity.addEventListener('input', updateOpacity)

  const footer = el('small', 'tw2-compare-dock__credit')
  footer.setAttribute('role', 'status')
  body.append(controls, views, progress, footer)
  element.append(summary, body)

  let layered = false
  let active = false
  let clearing = false
  let cleared = false
  let framePending = false
  let selected: CompareFrame | undefined
  let presented: CompareFrame | undefined
  let contactTime: number | undefined
  let requestedIndex: number | undefined
  let request: AbortController | undefined
  let drawing: CanvasRenderingContext2D | null | undefined
  let localProblem: BilingualText | undefined
  let video: HTMLVideoElement | undefined
  let videoEvents: AbortController | undefined
  let lastSeek = -Infinity
  let lastVideoTime = -1
  let seekTimer: ReturnType<typeof setTimeout> | undefined
  let status: Ho3FootageStatus

  function updateOpacity() {
    camera.style.opacity = layered ? String(opacity.valueAsNumber / 100) : '1'
    const value = `${opacity.value}%`
    opacity.setAttribute('aria-valuetext', value)
    setText(opacityValue, value)
  }

  function setLayout(next: boolean) {
    layered = next
    element.dataset.layout = next ? 'overlay' : 'side-by-side'
    sideBySide.setAttribute('aria-pressed', String(!next))
    overlay.setAttribute('aria-pressed', String(next))
    opacityControl.hidden = !next
    source.hidden = next
    const square = next ? modelSquare : sourceSquare
    const pane = next ? model : source
    square.append(camera, loadingOverlay)
    pane.append(frameMeta)
    updateOpacity()
  }

  function renderOverlay() {
    const { state, localVideoName, targetChunkLoadedBytes, targetChunkTotalBytes } = status
    const targetChunkPending = targetChunkTotalBytes === undefined || (targetChunkLoadedBytes ?? 0) < targetChunkTotalBytes
    const remoteLoading = !clearing && !cleared && !localVideoName && (
      (framePending && (state === 'loading' || state === 'idle') && (targetChunkPending || !presented)) ||
      (!presented && (state === 'loading' || (state === 'idle' && active)))
    )
    const localLoading = !clearing && Boolean(localVideoName) && !presented && !localProblem
    const showLoading = remoteLoading || localLoading
    loadingOverlay.hidden = !showLoading
    if (showLoading) {
      let copy: string
      if (localLoading) {
        copy = bi('正在载入视频…', 'Loading video…')
      } else if (targetChunkTotalBytes && targetChunkLoadedBytes !== undefined) {
        if (targetChunkLoadedBytes >= targetChunkTotalBytes) {
          copy = bi('正在解码影像…', 'Decoding frames…')
        } else {
          const pct = Math.min(99, Math.round(targetChunkLoadedBytes / targetChunkTotalBytes * 100))
          copy = bi(`正在加载实拍影像 ${pct}%`, `Loading footage ${pct}%`)
        }
      } else {
        copy = bi('正在加载实拍影像…', 'Loading footage…')
      }
      setText(loadingText, copy)
    }
    if (!showLoading && camera.hidden) {
      const copy = state === 'error'
        ? bi('实拍加载失败 · 可拖入本地 MP4', 'Load failed · Drop local MP4')
        : cleared
          ? bi('缓存已清除 · 切帧可重新加载', 'Cache cleared · Change frames to reload')
          : bi('拖入本地 MP4', 'Drop a local MP4')
      setText(placeholder, copy)
      placeholder.hidden = false
    } else {
      placeholder.hidden = true
    }
  }

  function renderStatus() {
    const { state, cachedBytes, loadedBytes, totalBytes, localVideoName } = status
    progress.hidden = state !== 'loading' || clearing || !!localVideoName
    if (!progress.hidden) {
      if (totalBytes) {
        progress.max = totalBytes
        progress.value = loadedBytes
      } else progress.removeAttribute('value')
    }
    clear.disabled = clearing || (!loadedBytes && !cachedBytes && !localVideoName && state !== 'loading')
    importVideo.disabled = clearing
    removeVideo.hidden = !localVideoName
    frameMeta.hidden = !!localVideoName
    let message: string
    if (localProblem) message = bi(...localProblem)
    else if (localVideoName) message = bi(`本地 MP4 · ${localVideoName}`, `Local MP4 · ${localVideoName}`)
    else if (clearing) message = bi('正在清除缓存…', 'Clearing cache…')
    else if (state === 'error') message = bi('实拍影像加载失败，可导入本地 MP4', 'Footage failed to load; import a local MP4')
    else if (cleared) message = bi('缓存已清除 · 切帧可重新加载', 'Cache cleared · Change frames to reload')
    else if (state === 'unavailable') message = bi('参考影像未提供 · 国家航天局（CNSA）/ 国防科工局', 'Reference footage unavailable · CNSA / SASTIND')
    else message = bi('影像来源：国家航天局（CNSA）/ 国防科工局', 'Footage source: CNSA / SASTIND')
    setText(footer, message)
    renderOverlay()
  }

  function renderMetadata() {
    if (!selected) return
    const shown = presented && presented.frameIndex !== selected.frameIndex ? presented : selected
    const { frame } = shown
    const seq = '#' + String(frame.seq).padStart(3, '0')
    const lens = `F${frame.gear} · ${frame.exposureMs.toFixed(3)}\u00A0ms · ${frame.rangeM}\u00A0m`
    setText(frameMeta, 'rangeDeltaM' in shown
      ? bi(`参考匹配 · REF ${seq} · Δr = ${shown.rangeDeltaM.toFixed(1)}\u00A0m`, `Reference match · REF ${seq} · Δr = ${shown.rangeDeltaM.toFixed(1)}\u00A0m`)
      : bi(`实拍帧 ${seq} · ${lens}`, `Frame ${seq} · ${lens}`))
    frameMeta.title = 'altDeltaM' in shown ? `${lens} · Δh = ${shown.altDeltaM.toFixed(1)}\u00A0m` : lens
    setText(modelMode, 'rangeDeltaM' in selected ? bi('当前仿真导航视角', 'Current simulated navigation view')
      : selected.frame.registered ? bi('同姿态同光照', 'Matched pose and lighting') : bi('位姿插值', 'Interpolated pose'))
  }

  function draw(image: CanvasImageSource, width = SIZE, height = SIZE) {
    if (drawing === undefined) drawing = camera.getContext('2d')
    if (!drawing || !width || !height) return
    const scale = SIZE / Math.max(width, height)
    const w = width * scale, h = height * scale
    drawing.clearRect(0, 0, SIZE, SIZE)
    drawing.imageSmoothingEnabled = image === video
    drawing.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h)
    camera.hidden = false
    renderOverlay()
  }

  function erase() {
    drawing?.clearRect(0, 0, SIZE, SIZE)
    presented = undefined
    camera.hidden = true
    renderOverlay()
  }

  function drawVideo() {
    if (!active || !video || video.readyState < 2 || video.seeking || video.currentTime === lastVideoTime) return
    presented = selected
    draw(video, video.videoWidth, video.videoHeight)
    lastVideoTime = video.currentTime
  }

  function seekVideo() {
    if (!active || !video || !selected || video.readyState < 1 || video.seeking || !Number.isFinite(video.duration)) return
    const time = Math.min(video.duration, contactTime ?? selected.frameIndex / (HO3_REHEARSAL_FRAME_COUNT - 1) * video.duration)
    if (Math.abs(video.currentTime - time) < 1 / 60) {
      drawVideo()
      return
    }
    if (seekTimer !== undefined) return
    const delay = SEEK_INTERVAL_MS - (performance.now() - lastSeek)
    if (delay > 0) {
      seekTimer = setTimeout(() => { seekTimer = undefined; seekVideo() }, delay)
    } else {
      lastSeek = performance.now()
      video.currentTime = time
    }
  }

  function detachVideo() {
    videoEvents?.abort()
    videoEvents = undefined
    clearTimeout(seekTimer)
    seekTimer = undefined
    video = undefined
    lastSeek = -Infinity
    lastVideoTime = -1
  }

  function showFrame() {
    if (!active || clearing || !selected) return
    if (video) { seekVideo(); return }
    const { frameIndex } = selected
    if (frameIndex === requestedIndex) return
    requestedIndex = frameIndex
    cleared = false
    request?.abort()
    request = new AbortController()
    const { signal } = request
    const result = store.requestFrame(frameIndex, signal)
    const show = (frame?: Ho3FootageFrame) => {
      if (!active || signal.aborted) return
      framePending = false
      if (!frame) {
        if (presented) { erase(); renderMetadata() }
        else renderOverlay()
        return
      }
      if (frame.kind === 'image') {
        presented = selected
        draw(frame.image)
        renderMetadata()
        store.prefetchRemaining()
      } else {
        video = frame.video
        videoEvents = new AbortController()
        const options = { signal: videoEvents.signal }
        video.addEventListener('loadedmetadata', seekVideo, options)
        video.addEventListener('loadeddata', seekVideo, options)
        video.addEventListener('seeked', () => { drawVideo(); seekVideo() }, options)
        const fail = () => {
          localProblem = ['无法读取此 MP4，请选取其他文件。', 'This MP4 could not be read. Choose another file.']
          clearLocalVideo(true)
        }
        video.addEventListener('error', fail, options)
        renderOverlay()
        if (video.error) fail()
        else seekVideo()
      }
    }
    if (result instanceof Promise) {
      framePending = true
      renderOverlay()
      void result.then(show)
    } else {
      framePending = false
      show(result)
    }
  }

  function loadLocal(file: File | undefined) {
    if (!file || !active) return
    if (store.importLocalVideo(file)) {
      localProblem = undefined
      detachVideo()
      erase()
      requestedIndex = undefined
      showFrame()
    } else localProblem = ['请选择 MP4 文件。', 'Choose an MP4 file.']
    renderStatus()
  }

  function clearLocalVideo(keepError = false) {
    if (!keepError) localProblem = undefined
    detachVideo()
    store.clearLocalVideo()
    erase()
    requestedIndex = undefined
    showFrame()
  }

  async function clearCache() {
    clearing = true
    framePending = false
    localProblem = undefined
    request?.abort()
    detachVideo()
    erase()
    await store.clearCache()
    clearing = false
    cleared = true
    requestedIndex = selected?.frameIndex
    if (active) renderStatus()
  }

  picker.addEventListener('change', () => {
    loadLocal(picker.files?.[0])
    picker.value = ''
  })
  for (const square of [sourceSquare, modelSquare]) {
    square.addEventListener('dragover', event => {
      if (!active || (square === modelSquare && !layered) || !event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      square.dataset.dragging = ''
    })
    square.addEventListener('dragleave', event => {
      if (!(event.relatedTarget instanceof Node) || !square.contains(event.relatedTarget)) delete square.dataset.dragging
    })
    square.addEventListener('drop', event => {
      if (square === modelSquare && !layered) return
      event.preventDefault()
      delete square.dataset.dragging
      loadLocal(event.dataTransfer?.files[0])
    })
  }
  const unsubscribe = store.subscribe(next => {
    status = next
    if (active) renderStatus()
  })
  setLayout(false)
  erase()
  return {
    element, canvas,
    update(next: CompareFrame | undefined, contactSeconds?: number) {
      selected = next
      contactTime = contactSeconds
      renderMetadata()
      showFrame()
    },
    setActive(next: boolean) {
      if (active === next) return
      active = next
      if (active) {
        renderStatus()
        showFrame()
      } else {
        request?.abort()
        framePending = false
        requestedIndex = undefined
        detachVideo()
        delete sourceSquare.dataset.dragging
        delete modelSquare.dataset.dragging
        store.pause()
        renderOverlay()
      }
    },
    refreshLocale: renderStatus,
    dispose() {
      active = false
      request?.abort()
      detachVideo()
      unsubscribe()
      store.dispose()
    },
  }
}
