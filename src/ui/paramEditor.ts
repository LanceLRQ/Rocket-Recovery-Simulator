import type { BilingualText } from '@/i18n'
import type { CameraMode, RenderQuality } from '@/render'
import type { VehicleId } from '@/types'
import type { ViewPreferences } from './homeLobby'
import { bindLocale, el, refreshLocalized } from './localizedDom'
import { HEAVY_CAMERAS, NET_PLATFORM_CAMERA_LABEL, TRI_SPLIT_REQUIREMENTS } from './cameraBar'

const CAMERA_OPTIONS: readonly { value: CameraMode; label: BilingualText }[] = [
  { value: 'CHASE', label: ['跟随视角', 'Chase'] },
  { value: 'ONBOARD', label: ['箭载视角', 'Onboard'] },
  { value: 'PAD', label: ['地面机位', 'Pad'] },
  { value: 'ORBIT', label: ['自由环绕', 'Orbit'] },
  { value: 'SPLIT', label: ['分屏', 'Split'] },
  { value: 'ENTRY', label: ['再入追踪', 'Entry'] },
]
let nextSettingsId = 0

export function createViewSettings(vehicle: VehicleId, callbacks: {
  onCameraChange(mode: CameraMode): void
  onRenderQualityChange?(quality: RenderQuality): void
  onNightModeChange(night: boolean): void
  onCameraShakeChange?(enabled: boolean): void
  onSootEnabledChange?(enabled: boolean): void
  onAudioMutedChange?(muted: boolean): void
  onAudioVolumeChange?(volume: number): void
}) {
  const settingsId = ++nextSettingsId
  const element = document.createElement('section')
  element.className = 'ui-panel ui-paramEditor'
  const title = el('h2', 'ui-panel__title', ['画面与声音设置', 'View & Audio Settings'])
  const body = document.createElement('div')
  body.className = 'ui-panel__body ui-paramEditor__body'
  element.append(title, body)

  function field(label: BilingualText, control: HTMLInputElement | HTMLSelectElement, readout?: HTMLElement): void {
    const wrap = document.createElement('label')
    wrap.className = 'ui-field'
    if (control.type === 'checkbox') wrap.classList.add('ui-paramEditor__toggle')
    if (control.id) wrap.htmlFor = control.id
    const name = el('span', 'ui-field__label', label)
    wrap.append(name, control)
    if (readout) {
      wrap.classList.add('ui-paramEditor__volume')
      wrap.append(readout)
    }
    body.append(wrap)
  }

  function option(value: string, label: BilingualText): HTMLOptionElement {
    const node = el('option', undefined, label)
    node.value = value
    return node
  }

  const camera = document.createElement('select')
  camera.className = 'ui-field__select ui-paramEditor__cameraSelect'
  for (const { label, value } of CAMERA_OPTIONS) camera.add(option(value, label))
  const entryCamera = camera.querySelector<HTMLOptionElement>('[value="ENTRY"]')!
  const heavyCameras = HEAVY_CAMERAS.map(({ mode, label }) => option(mode, label))
  const triSplit = heavyCameras.find(node => node.value === 'TRI_SPLIT')!
  bindLocale(triSplit, TRI_SPLIT_REQUIREMENTS, 'title')
  function setTriSplitSupported(supported: boolean): void {
    if (triSplit.disabled === !supported) return
    triSplit.disabled = !supported
    bindLocale(triSplit, supported ? ['三路分屏', 'Triple Split'] : ['三路分屏（高画质，≥1024px）', 'Triple Split (High Quality, ≥1024px)'])
  }
  setTriSplitSupported(false)
  const tower = option('TOWER', ['塔顶机位', 'Tower'])
  camera.addEventListener('change', () => {
    if (!camera.selectedOptions[0]?.disabled) callbacks.onCameraChange(camera.value as CameraMode)
  })
  field(['相机视角', 'Camera'], camera)

  const quality = document.createElement('select')
  quality.className = 'ui-field__select'
  quality.add(option('high', ['高画质', 'High Quality']))
  quality.add(option('balanced', ['流畅优先', 'Balanced']))
  quality.addEventListener('change', () => callbacks.onRenderQualityChange?.(quality.value as RenderQuality))
  field(['渲染画质', 'Quality'], quality)

  const night = document.createElement('input')
  night.type = 'checkbox'
  night.addEventListener('change', () => callbacks.onNightModeChange(night.checked))
  field(['夜间模式', 'Night'], night)

  const shake = document.createElement('input')
  shake.type = 'checkbox'
  shake.addEventListener('change', () => callbacks.onCameraShakeChange?.(shake.checked))
  field(['镜头微震', 'Camera Shake'], shake)

  const soot = document.createElement('input')
  soot.type = 'checkbox'
  soot.addEventListener('change', () => callbacks.onSootEnabledChange?.(soot.checked))
  field(['熏黑涂装（彩蛋）', 'Sooty Livery (Easter Egg)'], soot)

  const audio = document.createElement('input')
  audio.id = `engine-audio-${settingsId}`
  audio.type = 'checkbox'
  audio.setAttribute('switch', '')
  audio.setAttribute('role', 'switch')
  audio.addEventListener('change', () => callbacks.onAudioMutedChange?.(!audio.checked))
  field(['发动机音效', 'Engine Audio'], audio)

  const volume = document.createElement('input')
  volume.id = `audio-volume-${settingsId}`
  volume.className = 'ui-field__range'
  volume.type = 'range'
  volume.min = '0'
  volume.max = '100'
  volume.step = '5'
  volume.addEventListener('input', () => callbacks.onAudioVolumeChange?.(volume.valueAsNumber / 100))
  const volumeReadout = el('span', 'ui-field__value')
  volumeReadout.setAttribute('aria-hidden', 'true')
  field(['音效音量', 'Audio Volume'], volume, volumeReadout)

  function setVehicle(next: VehicleId): void {
    const suborbital = next === 'NEW_SHEPARD'
    entryCamera.hidden = entryCamera.disabled = suborbital
    for (const node of heavyCameras) {
      if (next !== 'FALCON_HEAVY' && !(suborbital && node.value === 'DIRECTOR')) node.remove()
      else if (!node.parentElement) {
        refreshLocalized(node)
        camera.add(node)
      }
    }
    bindLocale(tower, next === 'CZ10B' ? NET_PLATFORM_CAMERA_LABEL : ['塔顶机位', 'Tower'])
    if (next === 'FALCON9' || next === 'NEW_GLENN' || suborbital) tower.remove()
    else if (!tower.parentElement) {
      refreshLocalized(tower)
      camera.add(tower)
    }
  }
  setVehicle(vehicle)

  return {
    element,
    setVehicle,
    setTriSplitSupported,
    setCameraMode(mode: CameraMode) { camera.value = mode },
    setPreferences(preferences: ViewPreferences) {
      quality.value = preferences.quality
      night.checked = preferences.night
      shake.checked = preferences.shake
      soot.checked = !!preferences.soot
      audio.checked = !preferences.muted
      volume.value = String(Math.round(preferences.volume * 100))
      const percent = `${volume.value}%`
      volumeReadout.textContent = percent
      volume.setAttribute('aria-valuetext', percent)
    },
  }
}
