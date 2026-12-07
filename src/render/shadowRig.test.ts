import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  SHADOW_CAMERA_FAR_M,
  SHADOW_LIGHT_DISTANCE_M,
  SHADOW_MAP_SIZE,
  ShadowRig,
  applyShadowFlags,
  shadowHalfExtent,
  shadowTexelSize,
  snapToShadowTexels,
} from './shadowRig'

// 与 scene.ts 的太阳方向同一组数（非轴向、斜着照，能暴露基底取错的问题）。
const SUN_DIRECTION = new THREE.Vector3(1, 0.6, 0.4).normalize()

describe('shadowHalfExtent', () => {
  it('按距离 × 0.6 线性取值', () => {
    expect(shadowHalfExtent(100)).toBeCloseTo(60, 9)
    expect(shadowHalfExtent(500)).toBeCloseTo(300, 9)
  })

  it('下限 40 m、上限 400 m', () => {
    expect(shadowHalfExtent(0)).toBe(40)
    expect(shadowHalfExtent(10)).toBe(40)
    expect(shadowHalfExtent(1_000)).toBe(400)
    expect(shadowHalfExtent(2_000_000)).toBe(400)
  })
})

describe('shadowTexelSize', () => {
  it('窗口全宽 / 贴图边长', () => {
    expect(shadowTexelSize(40, 2048)).toBeCloseTo(80 / 2048, 12)
    expect(shadowTexelSize(400, 2048)).toBeCloseTo(800 / 2048, 12)
  })
})

/**
 * 用 three 自己的阴影矩阵把世界点投到阴影贴图纹素坐标——判据完全来自
 * `LightShadow.updateMatrices`，不复用被测实现里的任何基底计算。
 */
function texelCoordOf(light: THREE.DirectionalLight, worldPoint: THREE.Vector3): THREE.Vector2 {
  light.updateMatrixWorld()
  light.target.updateMatrixWorld()
  light.shadow.updateMatrices(light)
  const uv = worldPoint.clone().applyMatrix4(light.shadow.matrix)
  return new THREE.Vector2(uv.x * light.shadow.mapSize.x, uv.y * light.shadow.mapSize.y)
}

function fractionalDistanceToInteger(x: number): number {
  return Math.abs(x - Math.round(x))
}

describe('ShadowRig 纹素对齐（防移动闪烁）', () => {
  it('焦点做任意亚纹素/跨纹素平移时，固定世界点的纹素坐标只按整数变化', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const fixedPoint = new THREE.Vector3(37.3, 0, -12.9) // 例如塔架脚下的一点
    const distance = 150 // 半宽 90 m，纹素 ≈ 8.8 cm
    const texel = shadowTexelSize(shadowHalfExtent(distance), SHADOW_MAP_SIZE)

    const base = new THREE.Vector3(5.123, 48.7, -3.31)
    rig.update(base, distance)
    const ref = texelCoordOf(light, fixedPoint)

    // 一组不沿任何坐标轴、长度不是纹素整数倍的平移
    const offsets = [
      new THREE.Vector3(0.37, 0, 0).multiplyScalar(texel),
      new THREE.Vector3(0.11, 0.52, -0.73).multiplyScalar(texel),
      new THREE.Vector3(13.4, -2.2, 7.9),
      new THREE.Vector3(-0.004, 0.003, 0.0021),
    ]
    for (const offset of offsets) {
      rig.update(base.clone().add(offset), distance)
      const moved = texelCoordOf(light, fixedPoint)
      expect(fractionalDistanceToInteger(moved.x - ref.x)).toBeLessThan(1e-4)
      expect(fractionalDistanceToInteger(moved.y - ref.y)).toBeLessThan(1e-4)
    }
  })

  it('对照：不吸附时同样的亚纹素平移会让纹素坐标出现小数位移（证明上一条测试能抓错）', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const fixedPoint = new THREE.Vector3(37.3, 0, -12.9)
    const distance = 150
    const texel = shadowTexelSize(shadowHalfExtent(distance), SHADOW_MAP_SIZE)
    rig.update(new THREE.Vector3(5.123, 48.7, -3.31), distance)

    // 绕过吸附：把光源与 target 整体再平移 0.37 纹素（光空间 x 方向分量非零）
    const shift = new THREE.Vector3(0.37 * texel, 0, 0)
    const ref = texelCoordOf(light, fixedPoint)
    light.position.add(shift)
    light.target.position.add(shift)
    const moved = texelCoordOf(light, fixedPoint)
    const frac = Math.max(fractionalDistanceToInteger(moved.x - ref.x), fractionalDistanceToInteger(moved.y - ref.y))
    expect(frac).toBeGreaterThan(0.05)
  })

  it('吸附后的焦点离原焦点不超过半个纹素对角线，且沿光线方向的分量不变', () => {
    const texel = 0.1
    const focus = new THREE.Vector3(123.456, 78.9, -45.678)
    const out = snapToShadowTexels(focus, SUN_DIRECTION, new THREE.Vector3(0, 1, 0), texel, new THREE.Vector3())
    expect(out.distanceTo(focus)).toBeLessThanOrEqual((texel * Math.SQRT2) / 2 + 1e-9)
    expect(out.dot(SUN_DIRECTION)).toBeCloseTo(focus.dot(SUN_DIRECTION), 9)
  })
})

describe('ShadowRig 摆放', () => {
  it('光源 = 吸附焦点 + 太阳方向 × 2000 m，target 落在吸附焦点', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const focus = new THREE.Vector3(14_000, 600, -2_500)
    rig.update(focus, 80)
    const offset = light.position.clone().sub(light.target.position)
    expect(offset.length()).toBeCloseTo(SHADOW_LIGHT_DISTANCE_M, 6)
    expect(offset.clone().normalize().dot(SUN_DIRECTION)).toBeCloseTo(1, 9)
    const texel = shadowTexelSize(shadowHalfExtent(80), SHADOW_MAP_SIZE)
    expect(light.target.position.distanceTo(focus)).toBeLessThan(texel)
  })

  it('正交窗口随距离伸缩，深度范围覆盖焦点前后各 2000 m', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const camera = light.shadow.camera

    rig.update(new THREE.Vector3(), 30)
    expect([camera.left, camera.right, camera.top, camera.bottom]).toEqual([-40, 40, 40, -40])

    rig.update(new THREE.Vector3(), 300)
    expect(camera.right).toBeCloseTo(180, 9)
    expect(camera.left).toBeCloseTo(-180, 9)
    // 投影矩阵须随之更新——只改 left/right 不调 updateProjectionMatrix 时阴影窗口不会变
    const edge = new THREE.Vector3(180, 0, -1000).applyMatrix4(camera.projectionMatrix)
    expect(edge.x).toBeCloseTo(1, 6)

    rig.update(new THREE.Vector3(), 5_000)
    expect(camera.right).toBe(400)
    expect(camera.near).toBeLessThan(SHADOW_LIGHT_DISTANCE_M)
    expect(camera.far).toBe(SHADOW_CAMERA_FAR_M)
    expect(camera.far - SHADOW_LIGHT_DISTANCE_M).toBeGreaterThanOrEqual(2_000)
  })

  it('开启投影、2048 贴图；normalBias 随纹素尺寸缩放', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    expect(light.castShadow).toBe(true)
    expect(light.shadow.mapSize.x).toBe(2048)
    expect(light.shadow.mapSize.y).toBe(2048)

    rig.update(new THREE.Vector3(), 30)
    const near = light.shadow.normalBias
    rig.update(new THREE.Vector3(), 5_000)
    const far = light.shadow.normalBias
    expect(near).toBeGreaterThan(0)
    expect(far / near).toBeCloseTo(400 / 40, 6)
  })
})

describe('ShadowRig 按需更新', () => {
  it('只在首次、吸附位置或正交窗口有实质变化时返回 true', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const focus = new THREE.Vector3()
    const right = new THREE.Vector3(0, 1, 0).cross(SUN_DIRECTION).normalize()
    const texel = 180 / 2048

    expect(rig.update(focus, 150)).toBe(true)
    expect(rig.update(focus, 150)).toBe(false)
    expect(rig.update(focus.copy(right).multiplyScalar(0.37 * texel), 150)).toBe(false)
    expect(rig.update(focus.copy(right).multiplyScalar(1.1 * texel), 150)).toBe(true)
    expect(rig.update(focus.addScaledVector(SUN_DIRECTION, 0.01), 150)).toBe(true)
    expect(rig.update(focus, 150 + 1e-6)).toBe(false)
    expect(rig.update(focus, 150.1)).toBe(true)
    expect(light.shadow.camera.right).toBeCloseTo(90.06, 9)
  })

  it('启用迟滞时吸收小幅缩放，越过范围或到达上下限时更新窗口', () => {
    const light = new THREE.DirectionalLight()
    const rig = new ShadowRig(light, SUN_DIRECTION)
    const focus = new THREE.Vector3()
    const camera = light.shadow.camera

    expect(rig.update(focus, 150, true)).toBe(true)
    expect(rig.update(focus, 162, true)).toBe(false)
    expect(rig.update(focus, 136, true)).toBe(false)
    expect(camera.right).toBe(90)
    expect(rig.update(focus, 168, true)).toBe(true)
    expect(camera.right).toBeCloseTo(100.8, 9)
    expect(rig.update(focus, 162, true)).toBe(false)
    expect(rig.update(focus, 162)).toBe(true)
    expect(camera.right).toBeCloseTo(97.2, 9)
    expect(rig.update(focus, 640, true)).toBe(true)
    expect(rig.update(focus, 670, true)).toBe(true)
    expect(camera.right).toBe(400)
    expect(rig.update(focus, 720, true)).toBe(false)
    expect(rig.update(focus, 70, true)).toBe(true)
    expect(rig.update(focus, 60, true)).toBe(true)
    expect(camera.right).toBe(40)
    expect(rig.update(focus, 30, true)).toBe(false)
  })

  it('invalidate 让同一位置的下一次更新重新生成阴影', () => {
    const rig = new ShadowRig(new THREE.DirectionalLight(), SUN_DIRECTION)
    const focus = new THREE.Vector3()
    rig.update(focus, 150, true)
    expect(rig.update(focus, 150, true)).toBe(false)
    rig.invalidate()
    expect(rig.update(focus, 150, true)).toBe(true)
    expect(rig.update(focus, 150, true)).toBe(false)
  })
})

describe('applyShadowFlags', () => {
  const box = () => new THREE.BoxGeometry(1, 1, 1)

  function build() {
    const root = new THREE.Group()
    const earth = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    earth.name = 'earth'
    const land = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    land.name = 'land-patch'
    const sea = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    sea.name = 'sea-surface'
    const nestedGroup = new THREE.Group()
    const tower = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    nestedGroup.add(tower)
    const plume = new THREE.Mesh(box(), new THREE.MeshBasicMaterial({ transparent: true }))
    tower.add(plume)
    root.add(earth, land, sea, nestedGroup)
    return { root, earth, land, sea, tower, plume }
  }

  it('贴体小件接收阴影，箭底喷管与服务塔主体保留投影', () => {
    const root = new THREE.Group()
    for (const name of ['octaweb-flanges', 'ship-aft-flanges', 'cz10b-nozzle-cooling-rings', 'lc2-service-windows', 'engine-nozzle', 'lc2-enclosed-service-core']) {
      const mesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
      mesh.name = name
      root.add(mesh)
    }
    applyShadowFlags(root)
    const meshes = root.children as THREE.Mesh[]
    expect(meshes.filter(m => m.castShadow).map(m => m.name)).toEqual(['engine-nozzle', 'lc2-enclosed-service-core'])
    expect(meshes.every(m => m.receiveShadow)).toBe(true)
  })

  it('earth 不参与；land-patch/sea-surface/半透明只接收；其余（含嵌套）投影 + 接收', () => {
    const { root, earth, land, sea, tower, plume } = build()
    // 预置成相反状态，确认函数是"设定"而不是"只开不关"
    earth.castShadow = earth.receiveShadow = true
    land.castShadow = sea.castShadow = true
    plume.castShadow = plume.receiveShadow = true

    applyShadowFlags(root)

    expect([earth.castShadow, earth.receiveShadow]).toEqual([false, false])
    expect([land.castShadow, land.receiveShadow]).toEqual([false, true])
    expect([sea.castShadow, sea.receiveShadow]).toEqual([false, true])
    expect([tower.castShadow, tower.receiveShadow]).toEqual([true, true])
    expect([plume.castShadow, plume.receiveShadow]).toEqual([false, true])
  })
})

it('小天体阴影窗口可缩到 4 m，静止焦点更换配置或太阳方向也会重绘', () => {
  const light = new THREE.DirectionalLight()
  const focus = new THREE.Vector3(0, 0, 0)
  const rig = new ShadowRig(light, SUN_DIRECTION, {
    halfExtentMinM: 4, halfExtentMaxM: 12, lightDistanceM: 120, cameraNearM: 0.5, cameraFarM: 300,
    normalBiasTexels: 0.75, depthBias: -0.00001, pcfRadius: 0,
  })
  const { shadow } = light
  expect(rig.update(focus, 1)).toBe(true)
  expect(shadow.camera).toMatchObject({ right: 4, near: 0.5, far: 300 })
  expect(shadow).toMatchObject({ bias: -0.00001, radius: 0, normalBias: 0.75 * 8 / SHADOW_MAP_SIZE })
  expect(rig.update(focus, 200)).toBe(true)
  expect(shadow.camera.right).toBe(12)
  expect(rig.update(focus, 200)).toBe(false)
  const projection = shadow.camera.projectionMatrix.clone()
  rig.setConfig({ cameraFarM: 250 })
  expect(rig.update(focus, 200)).toBe(true)
  expect(shadow.camera.projectionMatrix.equals(projection)).toBe(false)
  rig.setSunDirection(new THREE.Vector3(-3, 0, 0))
  expect(rig.update(focus, 200)).toBe(true)
  expect(light.position.clone().sub(light.target.position)).toEqual(new THREE.Vector3(-120, 0, 0))
  expect(rig.update(focus, 200)).toBe(false)
})
