import type { BilingualText } from '@/i18n'
import type { CameraMode, RenderQuality } from '@/render'
import type { VehicleId } from '@/types'
import type { ViewPreferences } from './homeLobby'
import { bindLocale, el, refreshLocalized } from './localizedDom'
import { NET_PLATFORM_CAMERA_LABEL } from './cameraBar'

const CAMERA_OPTIONS: readonly { value: CameraMode; label: BilingualText }[] = [
  { value: 'CHASE', label: ['跟随视角', 'Chase'] },
  { value: 'ONBOARD', label: ['箭载视角', 'Onboard'] },
  { value: 'PAD', label: ['地面机位', 'Pad'] },
  { value: 'ORBIT', label: ['自由环绕', 'Orbit'] },
  { value: 'SPLIT', label: ['分屏', 'Split'] },
  { value: 'ENTRY', label: ['再入追踪', 'Entry'] },
]

export function createViewSettings(vehicle: VehicleId, callbacks: {
  onCameraChange(mode: CameraMode): void
  onRenderQualityChange?(quality: RenderQuality): void
  onNightModeChange(night: boolean): void
  onCameraShakeChange?(enabled: boolean): void
}) {
  const element = document.createElement('section')
  element.className = 'ui-panel ui-paramEditor'
  const title = el('h2', 'ui-panel__title', ['画面设置', 'View Settings'])
  const body = document.createElement('div')
  body.className = 'ui-panel__body ui-paramEditor__body'
  element.append(title, body)

  function field(label: BilingualText, control: HTMLElement): void {
    const wrap = document.createElement('label')
    wrap.className = 'ui-field'
    const name = el('span', 'ui-field__label', label)
    wrap.append(name, control)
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
  const tower = option('TOWER', ['塔顶机位', 'Tower'])
  camera.addEventListener('change', () => callbacks.onCameraChange(camera.value as CameraMode))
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

  function setVehicle(next: VehicleId): void {
    bindLocale(tower, next === 'CZ10B' ? NET_PLATFORM_CAMERA_LABEL : ['塔顶机位', 'Tower'])
    if (next === 'FALCON9') tower.remove()
    else if (!tower.parentElement) {
      refreshLocalized(tower)
      camera.add(tower)
    }
  }
  setVehicle(vehicle)

  return {
    element,
    setVehicle,
    setCameraMode(mode: CameraMode) { camera.value = mode },
    setPreferences(preferences: ViewPreferences) {
      quality.value = preferences.quality
      night.checked = preferences.night
      shake.checked = preferences.shake
    },
  }
}
