/**
 * 场站夜间照明（docs/12 S9b）：灯头材质与泛光灯的昼/夜参数挂在 userData 上，
 * 由 `applySiteNightMode` 遍历布景统一切换。
 *
 * 泛光灯白天也常驻（强度 0）：灯的数量一变，场景里所有材质都要重新编译，切一次
 * 夜间模式会卡上一两秒。代价是白天每个片元多算几盏强度为 0 的聚光灯。
 */

import * as THREE from 'three'

interface NightLampUserData {
  dayEmissiveIntensity: number
  nightEmissiveIntensity: number
}

interface FloodlightUserData {
  nightIntensity: number
}

/** 灯头/航行灯材质：白天微亮（不到 Bloom 阈值），夜间提到 HDR 让 Bloom 晕出光斑。 */
export function nightLampMaterial(emissive: THREE.ColorRepresentation, dayIntensity: number, nightIntensity: number): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: 0x222222, emissive, emissiveIntensity: dayIntensity, roughness: 0.4 })
  const userData: NightLampUserData = { dayEmissiveIntensity: dayIntensity, nightEmissiveIntensity: nightIntensity }
  Object.assign(material.userData, userData)
  return material
}

/**
 * 泛光灯：从灯头位置照向目标点的聚光灯（不投影——每盏灯一张阴影贴图承受不起）。
 * 强度单位坎德拉，照度 = 强度 / 距离²；目标点与灯一起挂到 parent 下，随布景变换。
 */
export function addFloodlight(
  parent: THREE.Object3D,
  position: THREE.Vector3,
  target: THREE.Vector3,
  nightIntensity: number,
  halfAngle: number,
): THREE.SpotLight {
  const light = new THREE.SpotLight(0xfff0d8, 0, 0, halfAngle, 0.5, 2)
  light.name = 'site-floodlight'
  light.position.copy(position)
  light.target.position.copy(target)
  const userData: FloodlightUserData = { nightIntensity }
  Object.assign(light.userData, userData)
  parent.add(light, light.target)
  return light
}

export function applySiteNightMode(root: THREE.Object3D, night: boolean): void {
  root.traverse((object) => {
    if (object instanceof THREE.SpotLight && 'nightIntensity' in object.userData) {
      object.intensity = night ? (object.userData as FloodlightUserData).nightIntensity : 0
      return
    }
    if (!(object instanceof THREE.Mesh)) return
    const materials: THREE.Material[] = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial) || !('nightEmissiveIntensity' in material.userData)) continue
      const data = material.userData as NightLampUserData
      material.emissiveIntensity = night ? data.nightEmissiveIntensity : data.dayEmissiveIntensity
    }
  })
}
