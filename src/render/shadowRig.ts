/**
 * 跟随焦点的太阳阴影相机（docs/12 §4 S1）。
 *
 * 场景跨度 0 ~ 140 km，一张 2048² 的阴影贴图不可能覆盖全场；只在焦点（箭体
 * 几何中心）周围开一个随观察距离伸缩的正交窗口：贴近看时窗口小、纹素细，
 * 拉远看时窗口大、纹素粗——反正远处也看不清阴影细节。
 *
 * 窗口每帧跟着焦点平移，若不处理，焦点每移动一个"非整数纹素"，所有阴影边缘
 * 都会在纹素网格里重新采样一次，表现为静止物体（塔架、支座）的阴影边缘一路
 * 闪烁爬行。这里把焦点在**光空间**里吸附到纹素网格上：窗口只按整纹素平移，
 * 世界里同一点永远落在同一个纹素的同一位置，阴影边缘就钉住不动了。
 */

import * as THREE from 'three'

/** 光源沿太阳方向相对焦点的退距 (m)：远大于焦点周围可能投影的物体高度（塔 ~90 m、全箭 ~70 m）。 */
export const SHADOW_LIGHT_DISTANCE_M = 2_000
/**
 * 正交阴影相机近/远裁剪面 (m)，以光源为起点。焦点在 2000 m 处，前后各留
 * 2000 m，任何落在窗口里的投影物与接收面都在深度范围内。深度贴图 24 位以上，
 * 4000 m 跨度下深度分辨率仍在毫米量级，不需要为精度收窄。
 */
export const SHADOW_CAMERA_NEAR_M = 1
export const SHADOW_CAMERA_FAR_M = 4_000
export const SHADOW_MAP_SIZE = 2_048

const HALF_EXTENT_DISTANCE_RATIO = 0.6
const HALF_EXTENT_MIN_M = 40
const HALF_EXTENT_MAX_M = 400
const HALF_EXTENT_DEADBAND = 0.1
const SHADOW_CHANGE_EPSILON_M = 1e-5

/**
 * 法线偏移量，以"阴影纹素边长"为单位。
 *
 * 阴影痤疮（acne）的尺度是一个纹素在接收面上的投影：太阳高度角约 29°，地面上
 * 一个纹素对应的深度起伏约为 纹素 × cot(29°) ≈ 1.8 纹素，PCF 采样盘还会再往外
 * 取一两个纹素。法线偏移要盖住这段才不出条纹，取 1.5 纹素；再大会让着陆腿与
 * 地面接触处出现"漏光"（peter-panning）。纹素边长随窗口在 0.04~0.39 m 间变化，
 * 偏移量随纹素尺寸换算。固定为 0.1 m 时拉远会满屏条纹，固定为 0.5 m 时贴近看着陆腿的
 * 影子会脱离脚底。
 */
const NORMAL_BIAS_TEXELS = 1.5
/**
 * 深度偏移（阴影深度 [0,1] 单位）。4000 m 深度范围下 2e-5 ≈ 8 cm，只负责兜住
 * 正对太阳的平面上那点浮点量化误差；坡面上的痤疮交给按纹素换算的 normalBias，
 * 两者分工后不需要把常数 bias 加大到让细杆（避雷针、腿）的影子断开。
 */
const SHADOW_DEPTH_BIAS = -0.00002
/**
 * PCF 采样盘半径（纹素）。three r185 的 PCF 是硬件比较 + 5 点 Vogel 盘，半径 2
 * 给出约 4 纹素宽的软边：贴近看（纹素 4 cm）是十几厘米的半影，与太阳角直径
 * 0.53° 在几十米外投影出的真实半影同一量级。
 */
const SHADOW_PCF_RADIUS = 2

export interface ShadowRigOptions {
  halfExtentMinM?: number
  halfExtentMaxM?: number
  lightDistanceM?: number
  cameraNearM?: number
  cameraFarM?: number
  normalBiasTexels?: number
  depthBias?: number
  pcfRadius?: number
}

const EARTH_SHADOW = {
  halfExtentMinM: HALF_EXTENT_MIN_M, halfExtentMaxM: HALF_EXTENT_MAX_M,
  lightDistanceM: SHADOW_LIGHT_DISTANCE_M, cameraNearM: SHADOW_CAMERA_NEAR_M, cameraFarM: SHADOW_CAMERA_FAR_M,
  normalBiasTexels: NORMAL_BIAS_TEXELS, depthBias: SHADOW_DEPTH_BIAS, pcfRadius: SHADOW_PCF_RADIUS,
} satisfies Required<ShadowRigOptions>

/** 正交阴影相机半宽 (m)，地球默认限制在 40–400 m。 */
export function shadowHalfExtent(cameraDistanceM: number, minM = HALF_EXTENT_MIN_M, maxM = HALF_EXTENT_MAX_M): number {
  return Math.min(maxM, Math.max(minM, cameraDistanceM * HALF_EXTENT_DISTANCE_RATIO))
}

/** 阴影贴图一个纹素在光空间里的边长 (m)。 */
export function shadowTexelSize(halfExtentM: number, mapSize: number): number {
  return (2 * halfExtentM) / mapSize
}

const _origin = new THREE.Vector3()
const _basis = new THREE.Matrix4()
const _right = new THREE.Vector3()
const _up = new THREE.Vector3()
const _forward = new THREE.Vector3()

/**
 * 把焦点在光空间里吸附到纹素网格上，结果写入 `out` 并返回。
 *
 * 光空间基底必须与 three 阴影相机实际用的那组**逐位一致**：阴影相机由
 * `LightShadow.updateMatrices` 里的 `camera.lookAt(target)` 定向，内部就是
 * `Matrix4.lookAt(eye, target, camera.up)`。这里直接用同一个函数、同一个 up
 * 算基底，而不是自己再推一遍叉乘——自己推的基底只要差一个符号或换了 up，
 * 吸附就对不上真实纹素网格，闪烁照旧，测试却可能因为"自己跟自己比"而通过。
 *
 * 只吸附垂直于光线的两个分量；沿光线方向的分量不影响光栅化落在哪个纹素，原样保留。
 *
 * @param lightDirection 单位向量，从焦点指向光源（即太阳方向）
 * @param cameraUp 阴影相机的 up 向量（`light.shadow.camera.up`）
 */
export function snapToShadowTexels(
  focus: THREE.Vector3,
  lightDirection: THREE.Vector3,
  cameraUp: THREE.Vector3,
  texelSize: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  _basis.lookAt(lightDirection, _origin, cameraUp)
  _basis.extractBasis(_right, _up, _forward)
  const u = focus.dot(_right)
  const v = focus.dot(_up)
  const du = Math.round(u / texelSize) * texelSize - u
  const dv = Math.round(v / texelSize) * texelSize - v
  return out.copy(focus).addScaledVector(_right, du).addScaledVector(_up, dv)
}

// 法兰、冷却环和窗板贴在已有投影的实体表面，保留其受光效果即可。
const RECEIVE_ONLY_MESHES = new Set([
  'land-patch', 'sea-surface', 'octaweb-flanges', 'ship-aft-flanges', 'cz10b-nozzle-cooling-rings', 'lc2-service-windows',
  // 塔灯和台面下的喷淋环沿用主体投影。
  'tower-obstruction-lights', 'deluge-ring',
])

/**
 * 网格的阴影参与规则（docs/12 §3 统一约定）：
 *   - `earth`：不参与。半径 6378 km 的球既进不了 400 m 的阴影窗口，也不该接收
 *     ——它在近处被陆地色块/海面盖住，接收阴影只会白白多一次阴影采样。
 *   - `land-patch` / `sea-surface`：只接收。贴地的大面片投影没有意义，还会在
 *     阴影贴图里糊出一整片遮挡深度。
 *   - 半透明网格（尾焰、RCS 喷气、地面烧灼贴花）：只接收不投影。加色发光体投出
 *     实心黑影是错的；但贴在地面上的半透明贴花必须接收——否则塔架阴影扫过时
 *     贴花那一块保持全亮，像一块亮斑浮在阴影里。不受光照的尾焰材质接收阴影
 *     没有任何效果，统一按"只接收"处理不必再细分。
 *   - 贴体法兰、喷管冷却环和塔身窗板只接收阴影，轮廓阴影由底板、喷管和塔身提供。
 *   - 其余网格：投影 + 接收。
 *
 * 布景重建后要对新的 world.object 重新调用一次（新网格默认都不参与阴影）。
 */
export function applyShadowFlags(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    const materials: THREE.Material[] = Array.isArray(child.material) ? child.material : [child.material]
    if (child.name === 'earth') {
      child.castShadow = false
      child.receiveShadow = false
    } else if (RECEIVE_ONLY_MESHES.has(child.name) || materials.some((m) => m.transparent)) {
      child.castShadow = false
      child.receiveShadow = true
    } else {
      child.castShadow = true
      child.receiveShadow = true
    }
  })
}

/**
 * 每帧按焦点与观察距离摆放太阳光及其阴影相机。
 *
 * 光源沿当前太阳方向从焦点后退；方向或配置改变时，下个视口重新吸附纹素。
 *
 * 调用方须保证 `light.target` 已加入场景（否则 target 的 matrixWorld 不随渲染
 * 更新，阴影相机会对着旧位置）。
 */
export class ShadowRig {
  private readonly direction: THREE.Vector3
  private readonly snapped = new THREE.Vector3()
  private readonly config = { ...EARTH_SHADOW }
  private dirty = true

  constructor(
    private readonly light: THREE.DirectionalLight,
    sunDirection: THREE.Vector3,
    options: ShadowRigOptions = {},
  ) {
    this.direction = sunDirection.clone().normalize()
    light.castShadow = true
    light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE)
    this.setConfig(options)
  }

  /** 局部更新配置，省略的字段沿用当前值。 */
  setConfig(options: ShadowRigOptions): void {
    Object.assign(this.config, options)
    const { shadow } = this.light
    shadow.camera.near = this.config.cameraNearM
    shadow.camera.far = this.config.cameraFarM
    shadow.camera.updateProjectionMatrix()
    shadow.bias = this.config.depthBias
    shadow.radius = this.config.pcfRadius
    this.dirty = true
  }

  setSunDirection(sunDirection: THREE.Vector3): void {
    this.direction.copy(sunDirection).normalize()
    this.light.position.copy(this.light.target.position).addScaledVector(this.direction, this.config.lightDistanceM)
    this.dirty = true
  }

  /**
   * @param focus 焦点世界坐标（箭体几何中心）。只读，不保留引用——
   *   `RocketModel.getBodyPosition()` 返回的是复用的暂存向量。
   * @param cameraDistanceM 当前渲染相机到焦点的距离 (m)
   * @param quantizeExtent 稳定镜头启用窗口迟滞，吸收小幅缩放
   * @returns 阴影贴图是否需要按新的焦点或窗口重绘
   */
  update(focus: THREE.Vector3, cameraDistanceM: number, quantizeExtent = false): boolean {
    const { shadow, target } = this.light
    const camera = shadow.camera
    const { halfExtentMinM, halfExtentMaxM, lightDistanceM, normalBiasTexels } = this.config
    let half = shadowHalfExtent(cameraDistanceM, halfExtentMinM, halfExtentMaxM)
    if (quantizeExtent && half > halfExtentMinM && half < halfExtentMaxM
      && Math.abs(camera.right - half) <= camera.right * HALF_EXTENT_DEADBAND) {
      half = camera.right
    }
    const extentChanged = Math.abs(camera.right - half) > SHADOW_CHANGE_EPSILON_M
    const texel = shadowTexelSize(extentChanged ? half : camera.right, shadow.mapSize.x)

    snapToShadowTexels(focus, this.direction, camera.up, texel, this.snapped)
    if (!this.dirty && !extentChanged && this.snapped.distanceToSquared(target.position) <= SHADOW_CHANGE_EPSILON_M ** 2) {
      return false
    }
    this.dirty = false
    target.position.copy(this.snapped)
    this.light.position.copy(this.snapped).addScaledVector(this.direction, lightDistanceM)

    if (extentChanged) {
      camera.left = -half
      camera.right = half
      camera.top = half
      camera.bottom = -half
      camera.updateProjectionMatrix()
    }
    shadow.normalBias = texel * normalBiasTexels
    return true
  }

  invalidate(): void {
    this.dirty = true
  }
}
