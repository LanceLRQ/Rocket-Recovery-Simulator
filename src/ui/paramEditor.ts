import type { CameraMode, RenderQuality } from '@/render'
import type { VehicleId } from '@/types'
import type { ViewPreferences } from './homeLobby'

const CAMERA_OPTIONS: readonly { value: CameraMode; label: string }[] = [
  { value: 'CHASE', label: '跟随视角' },
  { value: 'ONBOARD', label: '箭载视角' },
  { value: 'PAD', label: '地面机位' },
  { value: 'ORBIT', label: '自由环绕' },
  { value: 'SPLIT', label: '分屏' },
  { value: 'ENTRY', label: '再入追踪' },
]

export function createViewSettings(vehicle: VehicleId, callbacks: {
  onCameraChange(mode: CameraMode): void
  onRenderQualityChange?(quality: RenderQuality): void
  onNightModeChange(night: boolean): void
  onCameraShakeChange?(enabled: boolean): void
}) {
  const element = document.createElement('section')
  element.className = 'ui-panel ui-paramEditor'
  const title = document.createElement('h2')
  title.className = 'ui-panel__title'
  title.textContent = '画面设置'
  const body = document.createElement('div')
  body.className = 'ui-panel__body ui-paramEditor__body'
  element.append(title, body)

  function field(label: string, control: HTMLElement): void {
    const wrap = document.createElement('label')
    wrap.className = 'ui-field'
    const name = document.createElement('span')
    name.className = 'ui-field__label'
    name.textContent = label
    wrap.append(name, control)
    body.append(wrap)
  }

  const camera = document.createElement('select')
  camera.className = 'ui-field__select ui-paramEditor__cameraSelect'
  for (const { label, value } of CAMERA_OPTIONS) camera.add(new Option(label, value))
  const tower = new Option('塔顶机位', 'TOWER')
  camera.addEventListener('change', () => callbacks.onCameraChange(camera.value as CameraMode))
  field('相机视角', camera)

  const quality = document.createElement('select')
  quality.className = 'ui-field__select'
  quality.add(new Option('高画质', 'high'))
  quality.add(new Option('流畅优先', 'balanced'))
  quality.addEventListener('change', () => callbacks.onRenderQualityChange?.(quality.value as RenderQuality))
  field('渲染画质', quality)

  const night = document.createElement('input')
  night.type = 'checkbox'
  night.addEventListener('change', () => callbacks.onNightModeChange(night.checked))
  field('夜间模式', night)

  const shake = document.createElement('input')
  shake.type = 'checkbox'
  shake.addEventListener('change', () => callbacks.onCameraShakeChange?.(shake.checked))
  field('镜头微震', shake)

  function setVehicle(next: VehicleId): void {
    if (next === 'FALCON9') tower.remove()
    else if (!tower.parentElement) camera.add(tower)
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
