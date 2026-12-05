/**
 * 确定性程序化贴图库（docs/12 §4 S2）。
 *
 * 基础表面由纯 JS 像素数组生成 `DataTexture`。Canvas 涂装在浏览器中追加，
 * Node 测试仍可用基色或基础贴图构建模型。
 *
 * 两条约定：
 *
 * 1. **确定性**：伪随机只走整数哈希（不用 `Math.random()`），同一组参数永远生成
 *    逐字节相同的像素——画面可复现，测试可断言。
 * 2. **像素缓存在模块级，贴图对象每次新建**：生成一张 1024² 贴图要几十毫秒，单测里
 *    一个 describe 就会构造十几次布景，必须缓存。但缓存的是 `Uint8Array`，不是
 *    `Texture`——贴图对象由各自的拥有者 `dispose()`，若共享同一个 `Texture`，
 *    一处释放就会把别处正在用的 GPU 资源一并带走（布景重建时恰好如此：旧布景
 *    dispose、新布景同时在用）。包装同一份像素数据的多个 `DataTexture` 各自上传、
 *    各自释放，互不牵连。
 *
 * 颜色贴图标 `SRGBColorSpace`；粗糙度、法线、噪声这类标量/向量数据标
 * `NoColorSpace`，否则会被当成颜色二次线性化（world.ts 地球贴图踩过一次）。
 */

import * as THREE from 'three'

// ============================================================
// 确定性哈希与可平铺噪声
// ============================================================

/** 整数坐标哈希，输出 [0,1)。 */
export function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374_761_393) + Math.imul(y | 0, 668_265_263) + Math.imul(seed | 0, 1_442_695_041)
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177)
  h ^= h >>> 16
  return (h >>> 0) / 4_294_967_296
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function wrap(i: number, period: number): number {
  return ((i % period) + period) % period
}

/**
 * 可平铺的格点值噪声：格点按 `period` 取模，x/y 在 [0, period) 上首尾相接，
 * 贴图 `RepeatWrapping` 平铺时没有接缝。
 */
export function tileableValueNoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const u = fade(x - xi)
  const v = fade(y - yi)
  const x0 = wrap(xi, period)
  const y0 = wrap(yi, period)
  const x1 = wrap(xi + 1, period)
  const y1 = wrap(yi + 1, period)
  const n00 = hash2(x0, y0, seed)
  const n10 = hash2(x1, y0, seed)
  const n01 = hash2(x0, y1, seed)
  const n11 = hash2(x1, y1, seed)
  return n00 * (1 - u) * (1 - v) + n10 * u * (1 - v) + n01 * (1 - u) * v + n11 * u * v
}

/**
 * 可平铺 fbm。`u`/`v` ∈ [0,1) 是贴图坐标，`basePeriod` 是最低倍频在一张贴图上的
 * 格点数（每升一倍频翻倍，仍是整数周期，平铺无缝）。输出 [0,1]。
 */
export function tileableFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0
  let amplitude = 0.5
  let normalizer = 0
  let period = basePeriod
  for (let i = 0; i < octaves; i++) {
    sum += tileableValueNoise(u * period, v * period, period, seed + i * 101) * amplitude
    normalizer += amplitude
    amplitude *= 0.5
    period *= 2
  }
  return sum / normalizer
}

// ============================================================
// 像素缓存与贴图包装
// ============================================================

const pixelCache = new Map<string, Uint8Array>()

/** 清空像素缓存。仅供单测验证"生成器本身确定"（绕过缓存重新生成一遍比对）。 */
export function clearTexturePixelCache(): void {
  pixelCache.clear()
}

function cachedPixels(key: string, generate: () => Uint8Array): Uint8Array {
  let data = pixelCache.get(key)
  if (!data) {
    data = generate()
    pixelCache.set(key, data)
  }
  return data
}

type TextureKind = 'color' | 'data'

function wrapPixels(data: Uint8Array, width: number, height: number, kind: TextureKind): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType)
  texture.colorSpace = kind === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  // DataTexture 默认不生成 mipmap；这些贴图会被远距离、掠射角观察（箭体侧面、
  // 场坪），没有 mipmap 会满屏摩尔纹。
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

/** 一组 PBR 贴图。法线贴图可选（纯颜色类贴图没有起伏）。 */
export interface SurfaceTextures {
  map: THREE.DataTexture
  roughnessMap: THREE.DataTexture
  normalMap?: THREE.DataTexture
}

/** 释放一组贴图（拥有者 dispose 时调用；像素缓存不受影响）。 */
export function disposeSurfaceTextures(textures: SurfaceTextures): void {
  textures.map.dispose()
  textures.roughnessMap.dispose()
  textures.normalMap?.dispose()
}

/** 一次绘制的程序化标识或涂装。无 Canvas 的测试环境沿用实体底色。 */
export function canvasColorMap(
  width: number, height: number, fallback: number,
  paint: (ctx: CanvasRenderingContext2D, width: number, height: number) => void,
): THREE.Texture {
  let map: THREE.Texture | undefined
  if (typeof document !== 'undefined' && typeof CanvasRenderingContext2D !== 'undefined') {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (ctx) {
      paint(ctx, width, height)
      map = new THREE.CanvasTexture(canvas)
    }
  }
  map ??= new THREE.DataTexture(new Uint8Array([fallback >> 16, (fallback >> 8) & 255, fallback & 255, 255]), 1, 1)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8
  map.needsUpdate = true
  return map
}

/** 在 sRGB 基色贴图上加涂装，保持它与法线、粗糙度贴图的 UV 对齐。 */
export function paintSurfaceMap(base: THREE.DataTexture, paint: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): THREE.Texture {
  if (typeof document === 'undefined' || typeof CanvasRenderingContext2D === 'undefined') return base
  const { data, width, height } = base.image as { data: Uint8Array; width: number; height: number }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return base

  // DataTexture 的首行是 v=0，画布的首行在顶部。
  const pixels = ctx.createImageData(width, height)
  const stride = width * 4
  for (let row = 0; row < height; row++) {
    const start = (height - 1 - row) * stride
    pixels.data.set(data.subarray(start, start + stride), row * stride)
  }
  ctx.putImageData(pixels, 0, 0)
  paint(ctx, width, height)

  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = base.wrapS
  map.wrapT = base.wrapT
  map.anisotropy = base.anisotropy
  return map
}

const enginePalettes = {
  merlin: ['#606a79', '#83776d', '#514c55', '#8e6e54', '#64514b'],
  raptor: ['#756b61', '#6a727c', '#535c72', '#75645b', '#565d67'],
  'raptor-vac': ['#80664f', '#9b7858', '#545a70', '#81665d', '#5d565c'],
}
const engineCanvases = new Map<keyof typeof enginePalettes, HTMLCanvasElement>()

/** 轴向氧化色和纵向冷却管纹。缓存画布，各模型独立持有并释放贴图。 */
export function engineMetalMaterial(variant: keyof typeof enginePalettes): THREE.MeshStandardMaterial {
  let canvas = engineCanvases.get(variant)
  if (!canvas && typeof document !== 'undefined' && typeof CanvasRenderingContext2D !== 'undefined') {
    const surface = document.createElement('canvas')
    const width = surface.width = 512
    const height = surface.height = 256
    const ctx = surface.getContext('2d')
    if (ctx) {
      const oxide = ctx.createLinearGradient(0, 0, 0, height)
      enginePalettes[variant].forEach((color, i) => oxide.addColorStop([0, 0.17, 0.46, 0.75, 1][i]!, color))
      ctx.fillStyle = oxide
      ctx.fillRect(0, 0, width, height)

      const pitch = variant === 'raptor-vac' ? 8 : variant === 'merlin' ? 16 : 12.8
      for (let i = 0; i < width / pitch; i++) {
        const x = i * pitch
        const a = hash2(i, 0, 123)
        ctx.fillStyle = `rgba(15, 13, 18, ${0.24 + a * 0.13})`
        ctx.fillRect(x, 0, 1.25, height)
        ctx.fillStyle = `rgba(223, 201, 167, ${0.06 + a * 0.18})`
        ctx.fillRect(x + 1.25, 0, variant === 'raptor-vac' ? 1.9 : 2.7, height)
      }
      for (let x = 0; x < width; x++) {
        const a = hash2(x, 1, 123)
        ctx.fillStyle = a > 0.5 ? `rgba(230, 224, 219, ${(a - 0.5) * 0.16})` : `rgba(24, 19, 20, ${(0.5 - a) * 0.2})`
        ctx.fillRect(x, 0, 1, height)
      }
      engineCanvases.set(variant, surface)
      canvas = surface
    }
  }
  const map = canvas ? new THREE.CanvasTexture(canvas) : null
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace
    map.wrapS = THREE.RepeatWrapping
    map.anisotropy = 4
  }
  return new THREE.MeshStandardMaterial({
    map, color: map ? 0xffffff : enginePalettes[variant][1], vertexColors: true, metalness: 0.76, roughness: 0.42,
  })
}

/**
 * 一张"表面"的中间表示：每像素一个 RGB 基色、一个粗糙度、一个高度，三张贴图
 * 由同一份数据导出，保证接缝在颜色、粗糙度、法线上严格对位。
 */
interface SurfaceField {
  width: number
  height: number
  color: Float32Array // 3 × N，0..1，sRGB 值
  roughness: Float32Array // N，0..1
  heightField: Float32Array // N，任意单位，只看相对起伏
}

function createField(width: number, height: number): SurfaceField {
  const n = width * height
  return {
    width,
    height,
    color: new Float32Array(n * 3),
    roughness: new Float32Array(n),
    heightField: new Float32Array(n),
  }
}

function toByte(x: number): number {
  return Math.max(0, Math.min(255, Math.round(x * 255)))
}

function encodeColor(field: SurfaceField): Uint8Array {
  const n = field.width * field.height
  const out = new Uint8Array(n * 4)
  for (let i = 0; i < n; i++) {
    out[i * 4] = toByte(field.color[i * 3]!)
    out[i * 4 + 1] = toByte(field.color[i * 3 + 1]!)
    out[i * 4 + 2] = toByte(field.color[i * 3 + 2]!)
    out[i * 4 + 3] = 255
  }
  return out
}

/**
 * 粗糙度写进 G 通道——three 的 `roughnessMap` 读的是 G（与 metalnessMap 读 B
 * 共用一张 ORM 贴图的约定）。其余通道同值，便于肉眼检查。
 */
function encodeRoughness(field: SurfaceField): Uint8Array {
  const n = field.width * field.height
  const out = new Uint8Array(n * 4)
  for (let i = 0; i < n; i++) {
    const r = toByte(field.roughness[i]!)
    out[i * 4] = r
    out[i * 4 + 1] = r
    out[i * 4 + 2] = r
    out[i * 4 + 3] = 255
  }
  return out
}

/**
 * 高度场 → 切线空间法线（OpenGL 约定，+Y 沿 v 增大方向）。Sobel 取梯度，边界
 * 按平铺取模，保证贴图首尾相接处法线也连续。
 */
function encodeNormal(field: SurfaceField, strength: number): Uint8Array {
  const { width, height, heightField } = field
  const out = new Uint8Array(width * height * 4)
  const h = (x: number, y: number): number => heightField[wrap(y, height) * width + wrap(x, width)]!
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx =
        h(x + 1, y - 1) + 2 * h(x + 1, y) + h(x + 1, y + 1) - (h(x - 1, y - 1) + 2 * h(x - 1, y) + h(x - 1, y + 1))
      const dy =
        h(x - 1, y + 1) + 2 * h(x, y + 1) + h(x + 1, y + 1) - (h(x - 1, y - 1) + 2 * h(x, y - 1) + h(x + 1, y - 1))
      let nx = -dx * strength
      let ny = -dy * strength
      let nz = 1
      const len = Math.hypot(nx, ny, nz)
      nx /= len
      ny /= len
      nz /= len
      const i = (y * width + x) * 4
      out[i] = toByte(nx * 0.5 + 0.5)
      out[i + 1] = toByte(ny * 0.5 + 0.5)
      out[i + 2] = toByte(nz * 0.5 + 0.5)
      out[i + 3] = 255
    }
  }
  return out
}

/** 生成（或取缓存）一组表面贴图。`key` 必须唯一标识全部影响像素的参数。 */
function surfaceTextures(
  key: string,
  width: number,
  height: number,
  build: () => SurfaceField,
  normalStrength: number | null,
): SurfaceTextures {
  // 三张贴图共享一次 build；只有缓存全缺时才真正生成。
  let field: SurfaceField | null = null
  const getField = (): SurfaceField => (field ??= build())
  const color = cachedPixels(`${key}:color`, () => encodeColor(getField()))
  const rough = cachedPixels(`${key}:rough`, () => encodeRoughness(getField()))
  const result: SurfaceTextures = {
    map: wrapPixels(color, width, height, 'color'),
    roughnessMap: wrapPixels(rough, width, height, 'data'),
  }
  if (normalStrength !== null) {
    const normal = cachedPixels(`${key}:normal`, () => encodeNormal(getField(), normalStrength))
    result.normalMap = wrapPixels(normal, width, height, 'data')
  }
  return result
}

type Rgb = readonly [number, number, number]

function hexToRgb(hex: number): Rgb {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255]
}

function setColor(field: SurfaceField, i: number, r: number, g: number, b: number): void {
  field.color[i * 3] = r
  field.color[i * 3 + 1] = g
  field.color[i * 3 + 2] = b
}

/** 距最近一条线（周期坐标）的距离，单位与坐标相同。用来画接缝/分格线。 */
function distanceToLines(coord: number, lines: readonly number[]): number {
  let best = Infinity
  for (const line of lines) {
    const d = Math.abs(coord - line)
    best = Math.min(best, d, 1 - d)
  }
  return best
}

// ============================================================
// 各类表面
// ============================================================

export interface PaintedMetalOptions {
  /** 漆面基色 */
  baseColor: number
  /** 贴图尺寸（u × v）。箭体这类细长件宜 v 方向更大，避免纵向拉伸 */
  width?: number
  height?: number
  /** 横向焊缝环的位置（v，0..1） */
  seamRows?: readonly number[]
  /** 纵向接缝条数（沿 u 均布） */
  seamColumns?: number
  /** 脏污强度 0..1 */
  grime?: number
  seed?: number
}

/**
 * 喷漆金属板：大面积近乎均匀的漆面 + 细接缝（略暗、略粗糙、微凹）+ 低频脏污。
 * 箭体的白漆、二级、整流罩都用它，靠 `seamRows` 摆出各自的焊缝位置。
 */
export function paintedMetalTextures(options: PaintedMetalOptions): SurfaceTextures {
  const width = options.width ?? 512
  const height = options.height ?? 1024
  const seamRows = options.seamRows ?? []
  const seamColumns = options.seamColumns ?? 0
  const grime = options.grime ?? 0.25
  const seed = options.seed ?? 1
  const base = hexToRgb(options.baseColor)
  const key = `painted:${options.baseColor}:${width}x${height}:${seamRows.join(',')}:${seamColumns}:${grime}:${seed}`
  const columnLines = Array.from({ length: seamColumns }, (_, i) => i / Math.max(1, seamColumns))

  return surfaceTextures(
    key,
    width,
    height,
    () => {
      const field = createField(width, height)
      const seamHalfWidthV = 1.2 / height
      const seamHalfWidthU = 1.2 / width
      for (let y = 0; y < height; y++) {
        const v = y / height
        const rowDistance = seamRows.length > 0 ? distanceToLines(v, seamRows) : Infinity
        for (let x = 0; x < width; x++) {
          const u = x / width
          const i = y * width + x
          const colDistance = seamColumns > 0 ? distanceToLines(u, columnLines) : Infinity
          const onSeam = rowDistance < seamHalfWidthV || colDistance < seamHalfWidthU
          // 低频脏污（大块）+ 高频颗粒（漆面不是镜面），纵向拉长一点模拟流痕。
          const blotch = tileableFbm(u, v, 4, 4, seed)
          const streak = tileableFbm(u * 1, v * 0.25, 16, 3, seed + 7)
          const grain = hash2(x, y, seed + 13)
          const dirt = Math.max(0, blotch - 0.45) * 1.6 * grime + Math.max(0, streak - 0.55) * 0.8 * grime
          // 接缝只略暗：真实箭体的搅拌摩擦焊缝几乎与漆面同色，主要靠法线凹槽在
          // 掠射光下显形；压得太暗远看就成了一圈圈黑线（实机近景截图）。
          const shade = 1 - dirt * 0.35 - (grain - 0.5) * 0.02 - (onSeam ? 0.06 : 0)
          setColor(field, i, base[0] * shade, base[1] * shade, base[2] * shade)
          field.roughness[i] = Math.min(1, 0.32 + dirt * 0.35 + (grain - 0.5) * 0.04 + (onSeam ? 0.15 : 0))
          field.heightField[i] = onSeam ? -1 : (grain - 0.5) * 0.02
        }
      }
      return field
    },
    1.6,
  )
}

/**
 * 碳纤维 2×2 斜纹：经纬束交替压叠形成斜向"阶梯"纹，起伏靠法线、明暗靠粗糙度
 * 与基色的微小差异——碳纤维的观感几乎全在高光里，基色本身接近黑。
 */
export function carbonWeaveTextures(options: { repeatCells?: number; seed?: number } = {}): SurfaceTextures {
  const size = 256
  const cells = options.repeatCells ?? 16
  const seed = options.seed ?? 3
  return surfaceTextures(
    `carbon:${cells}:${seed}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x
          const cu = (x / size) * cells
          const cv = (y / size) * cells
          const ix = Math.floor(cu)
          const iy = Math.floor(cv)
          // 2×2 斜纹：每格是经束在上还是纬束在上，按 (ix + iy) 的 4 周期决定，
          // 形成 45° 斜向阶梯。
          const warpOnTop = ((ix + iy) & 3) < 2
          const fu = cu - ix
          const fv = cv - iy
          // 束的截面是圆拱：沿束横向起伏
          const across = warpOnTop ? Math.sin(Math.PI * fu) : Math.sin(Math.PI * fv)
          const grain = hash2(x, y, seed)
          const tone = 0.075 + (warpOnTop ? 0.012 : 0) + across * 0.015
          setColor(field, i, tone, tone * 1.02, tone * 1.08)
          field.roughness[i] = 0.32 + (1 - across) * 0.18 + (grain - 0.5) * 0.04
          field.heightField[i] = across * (warpOnTop ? 1 : 0.8)
        }
      }
      return field
    },
    0.9,
  )
}

export interface StainlessSteelOptions {
  width?: number
  height?: number
  /** 环向焊缝条数（沿 v 均布）：卷板一圈一道 */
  rings?: number
  /** 纵向焊缝条数（沿 u 均布） */
  seamColumns?: number
  seed?: number
  /** 亮面钢板的纵向拉丝与较浅的焊道。 */
  polished?: boolean
}

/**
 * 不锈钢箭体（docs/13 §6.3）：环向卷板逐圈拼焊，每圈钢板的色调与拉丝方向略有差异；
 * 焊缝微凸，两侧有轻微回火色。基色是 sRGB 中灰——
 * 金属的亮度主要来自环境反射，基色压得太亮会整根发白。
 */
export function stainlessSteelTextures(options: StainlessSteelOptions = {}): SurfaceTextures {
  const width = options.width ?? 512
  const height = options.height ?? 1024
  const rings = options.rings ?? 24
  const seamColumns = options.seamColumns ?? 3
  const seed = options.seed ?? 5
  const finish = options.polished
    ? { tone: 0.76, brushU: 3, brushV: 0.12, roughness: 0.86, beadRoughness: 0.08, beadHeight: 0.28 }
    : { tone: 0.62, brushU: 0.5, brushV: 24, roughness: 0.5, beadRoughness: 0.08, beadHeight: 0.08 }
  const heatTint = options.polished ? 1 : 0.1
  const ringContrast = options.polished ? 0.06 : 0.036
  const ringLines = Array.from({ length: rings }, (_, i) => i / rings)
  const columnLines = Array.from({ length: seamColumns }, (_, i) => (i + 0.37) / seamColumns)
  return surfaceTextures(
    `stainless:${width}x${height}:${rings}:${seamColumns}:${seed}:${!!options.polished}`,
    width,
    height,
    () => {
      const field = createField(width, height)
      const beadV = 1.6 / height
      const tintV = (options.polished ? 9 : 5) / height
      const beadU = 1.6 / width
      for (let y = 0; y < height; y++) {
        const v = y / height
        const ring = Math.floor(v * rings)
        const ringTone = (hash2(ring, 0, seed) - 0.5) * ringContrast
        const rowDistance = distanceToLines(v, ringLines)
        for (let x = 0; x < width; x++) {
          const u = x / width
          const i = y * width + x
          const colDistance = distanceToLines(u, columnLines)
          const onBead = rowDistance < beadV || colDistance < beadU
          // 回火色：焊缝两侧几个像素内由淡金过渡到淡蓝，越靠焊缝越重
          const heat = Math.max(0, 1 - Math.min(rowDistance / tintV, (colDistance * width) / (tintV * height)))
          const brush = tileableFbm(u * finish.brushU, v * finish.brushV, 64, 2, seed + ring)
          const blotch = tileableFbm(u, v, 3, 3, seed + 3)
          const grain = hash2(x, y, seed + 9)
          const tone = finish.tone + ringTone + (brush - 0.5) * 0.05 + (blotch - 0.5) * 0.05 + (grain - 0.5) * 0.015
          const r = tone + heatTint * (heat * 0.025)
          const g = tone + heatTint * (heat * 0.014)
          const b = tone + 0.012 - heatTint * (heat * 0.008) + heatTint * (heat * heat * 0.02)
          setColor(field, i, r, g, b)
          field.roughness[i] = Math.min(1, finish.roughness + (brush - 0.5) * 0.08 + (blotch - 0.5) * 0.08 + (onBead ? finish.beadRoughness : 0) + heatTint * (heat * 0.06))
          field.heightField[i] = onBead ? finish.beadHeight : (brush - 0.5) * 0.04
        }
      }
      return field
    },
    0.6,
  )
}

export interface HexTileOptions {
  /** 贴图在 u 方向容纳的瓦片列数（横向间距 √3·r） */
  columns?: number
  /** v 方向的瓦片行数（必须为偶数才能上下平铺，行距 1.5·r） */
  rows?: number
  seed?: number
}

/**
 * 六边形隔热瓦（docs/13 §6.4）：尖顶朝 v 方向的六边形网格，瓦面近黑、逐片色差，
 * 少数更换过的新瓦偏灰；瓦缝更暗、更粗糙、凹陷。网格在 u、v 两个方向都首尾相接，
 * 用 `texture.repeat` 铺满整个迎风面。
 */
export function hexTileTextures(options: HexTileOptions = {}): SurfaceTextures {
  const columns = options.columns ?? 8
  const rows = options.rows ?? 8
  const seed = options.seed ?? 17
  if (rows % 2 !== 0) throw new Error('hexTileTextures: rows 必须为偶数，奇偶行错位才能上下平铺')
  const width = 512
  // 像素按网格的真实宽高比取：宽 columns·√3·r，高 rows·1.5·r
  const height = Math.round((width * rows * 1.5) / (columns * Math.sqrt(3)))
  return surfaceTextures(
    `hextile:${columns}x${rows}:${seed}`,
    width,
    height,
    () => {
      const field = createField(width, height)
      const r = width / (columns * Math.sqrt(3))
      const dx = Math.sqrt(3) * r
      const dy = 1.5 * r
      const gap = 0.07 * r
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          // 找最近与次近的瓦片中心（3×3 邻域，按周期取模）：两者距离之差的一半近似为到瓦缝的距离
          const row0 = Math.floor(y / dy)
          let best = Infinity
          let second = Infinity
          let bestCol = 0
          let bestRow = 0
          for (let jr = row0 - 1; jr <= row0 + 1; jr++) {
            const rowOffset = ((jr % 2) + 2) % 2 === 1 ? dx / 2 : 0
            const col0 = Math.floor((x - rowOffset) / dx)
            for (let jc = col0 - 1; jc <= col0 + 1; jc++) {
              const cx = jc * dx + rowOffset + dx / 2
              const cy = jr * dy + dy / 2
              const d = Math.hypot(x - cx, y - cy)
              if (d < best) {
                second = best
                best = d
                bestCol = ((jc % columns) + columns) % columns
                bestRow = ((jr % rows) + rows) % rows
              } else if (d < second) {
                second = d
              }
            }
          }
          const edge = (second - best) / 2
          const i = y * width + x
          const onGap = edge < gap
          const tile = hash2(bestCol, bestRow, seed)
          const replaced = tile > 0.94
          const grain = hash2(x, y, seed + 5)
          const tone = onGap ? 0.035 : (replaced ? 0.16 : 0.075) + (tile - 0.5) * 0.03 + (grain - 0.5) * 0.012
          setColor(field, i, tone, tone, tone * 1.04)
          field.roughness[i] = onGap ? 0.95 : 0.72 + (tile - 0.5) * 0.1 + (grain - 0.5) * 0.05
          // 瓦面中部略鼓，边缘倒角下沉进瓦缝
          field.heightField[i] = onGap ? -1 : Math.min(1, edge / (gap * 3)) * 0.4
        }
      }
      return field
    },
    1.4,
  )
}

export interface ConcreteOptions {
  /** 基色（浅灰混凝土 / 深灰沥青都用这一个生成器） */
  baseColor?: number
  /** 一张贴图上的分格数（伸缩缝），0 表示不画分格 */
  slabs?: number
  /** 污渍强度 0..1 */
  stains?: number
  seed?: number
}

/** 混凝土 / 沥青：分格伸缩缝 + 大块污渍 + 细颗粒 + 少量发丝裂纹。 */
export function concreteTextures(options: ConcreteOptions = {}): SurfaceTextures {
  const size = 512
  const baseColor = options.baseColor ?? 0x9a9890
  const slabs = options.slabs ?? 4
  const stains = options.stains ?? 0.5
  const seed = options.seed ?? 5
  const base = hexToRgb(baseColor)
  const lines = Array.from({ length: slabs }, (_, i) => i / Math.max(1, slabs))
  return surfaceTextures(
    `concrete:${baseColor}:${slabs}:${stains}:${seed}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      const jointHalfWidth = 1.5 / size
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const i = y * size + x
          const onJoint = slabs > 0 && (distanceToLines(u, lines) < jointHalfWidth || distanceToLines(v, lines) < jointHalfWidth)
          const stain = tileableFbm(u, v, 3, 5, seed)
          const mottle = tileableFbm(u, v, 24, 3, seed + 3)
          const grain = hash2(x, y, seed + 9)
          // 裂纹：域扭曲噪声的等值线，阈值很窄，只留零星细线。
          const crackField = tileableFbm(u + tileableFbm(u, v, 6, 2, seed + 11) * 0.15, v, 8, 4, seed + 17)
          const crack = Math.abs(crackField - 0.5) < 0.004 ? 1 : 0
          const darken = Math.max(0, stain - 0.5) * 0.6 * stains + (mottle - 0.5) * 0.08 + (grain - 0.5) * 0.06
          const shade = 1 - darken - (onJoint ? 0.28 : 0) - crack * 0.18
          setColor(field, i, base[0] * shade, base[1] * shade, base[2] * shade)
          field.roughness[i] = Math.min(1, 0.82 + (grain - 0.5) * 0.1 + (onJoint ? 0.1 : 0) - Math.max(0, stain - 0.6) * 0.2)
          field.heightField[i] = (onJoint ? -1.5 : 0) - crack * 0.6 + (grain - 0.5) * 0.15
        }
      }
      return field
    },
    1.2,
  )
}

/** 民勤式回收坪：洁净均匀的浅灰混凝土板块与细腻分缝，无大片深灰污渍。 */
export function landingPadConcreteTextures(): SurfaceTextures {
  const size = 1024
  const base = hexToRgb(0xbec0bc)
  const warmDust = hexToRgb(0xc7c3b8)
  return surfaceTextures('landing-pad-concrete', size, size, () => {
    const field = createField(size, size)
    for (let y = 0; y < size; y++) {
      const v = y / size
      const row = v * 4
      const rowJoint = Math.abs(row - Math.round(row)) / 4
      for (let x = 0; x < size; x++) {
        const u = x / size
        const i = y * size + x
        const column = u * 8
        const jointDistance = Math.min(rowJoint, Math.abs(column - Math.round(column)) / 8)
        const joint = 1 - THREE.MathUtils.smoothstep(jointDistance, 0.0006, 0.0017)
        const slab = hash2(Math.floor(column), Math.floor(row), 99) - 0.5
        const grain = hash2(x, y, 107) - 0.5
        const fine = tileableFbm(u, v, 20, 4, 103) - 0.5
        const dust = THREE.MathUtils.smoothstep(tileableFbm(u, v, 5, 4, 96), 0.35, 0.72) * 0.24
        const shade = 1 + 0.05 * fine + 0.035 * slab + 0.045 * grain - 0.22 * joint
        setColor(field, i,
          THREE.MathUtils.lerp(base[0], warmDust[0], dust) * shade,
          THREE.MathUtils.lerp(base[1], warmDust[1], dust) * shade,
          THREE.MathUtils.lerp(base[2], warmDust[2], dust) * shade,
        )
        field.roughness[i] = 0.89 + 0.04 * dust + 0.04 * grain
        field.heightField[i] = 0.06 * fine + 0.1 * grain - 0.82 * joint
      }
    }
    return field
  }, 1.2)
}

/**
 * 防滑花纹钢甲板（菱形凸纹）+ 磨损与锈斑。驳船甲板用；烧灼痕迹另由着色器或
 * 贴花叠加，不烘进这里（烧灼位置与甲板尺寸绑定，不该随平铺重复）。
 */
export function steelDeckTextures(options: { seed?: number } = {}): SurfaceTextures {
  const size = 512
  const seed = options.seed ?? 21
  const cells = 32
  return surfaceTextures(
    `deck:${seed}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x
          const cu = (x / size) * cells
          const cv = (y / size) * cells
          const ix = Math.floor(cu)
          const iy = Math.floor(cv)
          // 每格一道短凸棱，相邻格方向互相垂直（花纹钢板的经典交错图案）
          const fu = cu - ix - 0.5
          const fv = cv - iy - 0.5
          const rotated = ((ix + iy) & 1) === 0
          const along = rotated ? fu + fv : fu - fv
          const across = rotated ? fu - fv : fu + fv
          const ridge = Math.max(0, 1 - (across * across) / 0.012) * (Math.abs(along) < 0.42 ? 1 : 0)
          const wear = tileableFbm(x / size, y / size, 4, 4, seed)
          const rust = Math.max(0, tileableFbm(x / size, y / size, 8, 4, seed + 5) - 0.62) * 2.5
          const grain = hash2(x, y, seed + 1)
          const tone = 0.2 + ridge * 0.05 + (wear - 0.5) * 0.06 + (grain - 0.5) * 0.03
          setColor(field, i, tone + rust * 0.16, tone + rust * 0.07, tone + rust * 0.02)
          field.roughness[i] = Math.min(1, 0.62 - ridge * 0.18 + rust * 0.25 + (grain - 0.5) * 0.06)
          field.heightField[i] = ridge
        }
      }
      return field
    },
    2.2,
  )
}

/**
 * 涂装钢板 + 向下的锈流痕：驳船舷侧、储罐支架等长期泡在盐雾里的钢结构。
 * 流痕沿 v 负方向（贴图向下）拉长——贴图的 v 必须与世界"上"对齐才对。
 */
export function rustySteelTextures(options: { baseColor?: number; rust?: number; seed?: number } = {}): SurfaceTextures {
  const size = 512
  const baseColor = options.baseColor ?? 0x3a3d40
  const rustAmount = options.rust ?? 0.6
  const seed = options.seed ?? 31
  const base = hexToRgb(baseColor)
  return surfaceTextures(
    `rusty:${baseColor}:${rustAmount}:${seed}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      for (let y = 0; y < size; y++) {
        const v = y / size
        for (let x = 0; x < size; x++) {
          const u = x / size
          const i = y * size + x
          // u 方向高频、v 方向低频的噪声 = 竖向细长条纹
          const streak = tileableFbm(u, v * 0.125, 32, 3, seed)
          const patch = tileableFbm(u, v, 4, 4, seed + 3)
          const grain = hash2(x, y, seed + 7)
          const rust = Math.min(1, Math.max(0, streak - 0.52) * 3 + Math.max(0, patch - 0.6) * 1.5) * rustAmount
          const r = base[0] * (1 - rust) + 0.36 * rust
          const g = base[1] * (1 - rust) + 0.17 * rust
          const b = base[2] * (1 - rust) + 0.08 * rust
          const shade = 1 + (grain - 0.5) * 0.06
          setColor(field, i, r * shade, g * shade, b * shade)
          field.roughness[i] = Math.min(1, 0.55 + rust * 0.35 + (grain - 0.5) * 0.06)
          field.heightField[i] = rust * 0.3 + (grain - 0.5) * 0.05
        }
      }
      return field
    },
    0.8,
  )
}

/** 波纹金属墙板（厂房外墙）：竖向等距凸棱，颜色均匀、略有脏污。 */
export function corrugatedTextures(options: { baseColor?: number; ribs?: number; seed?: number } = {}): SurfaceTextures {
  const size = 256
  const baseColor = options.baseColor ?? 0xc8c8c4
  const ribs = options.ribs ?? 24
  const seed = options.seed ?? 41
  const base = hexToRgb(baseColor)
  return surfaceTextures(
    `corrugated:${baseColor}:${ribs}:${seed}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x
          const u = x / size
          const profile = Math.sin(u * ribs * Math.PI * 2)
          const dirt = Math.max(0, tileableFbm(u, y / size, 3, 4, seed) - 0.5) * 0.5
          const shade = 1 - dirt * 0.4 + profile * 0.03
          setColor(field, i, base[0] * shade, base[1] * shade, base[2] * shade)
          field.roughness[i] = 0.5 + dirt * 0.3
          field.heightField[i] = profile
        }
      }
      return field
    },
    1.5,
  )
}

/** 黄黑 45° 警戒条（甲板边缘、设备护栏）。只有颜色与粗糙度，没有起伏。 */
export function hazardStripeTextures(options: { stripes?: number } = {}): SurfaceTextures {
  const size = 256
  const stripes = options.stripes ?? 4
  const yellow = hexToRgb(0xe8b32e)
  const black = hexToRgb(0x161616)
  return surfaceTextures(
    `hazard:${stripes}`,
    size,
    size,
    () => {
      const field = createField(size, size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x
          const t = ((x + y) / size) * stripes
          const isYellow = t - Math.floor(t) < 0.5
          const wear = Math.max(0, tileableFbm(x / size, y / size, 6, 3, 51) - 0.6) * 0.8
          const c = isYellow ? yellow : black
          setColor(field, i, c[0] * (1 - wear) + 0.25 * wear, c[1] * (1 - wear) + 0.24 * wear, c[2] * (1 - wear) + 0.22 * wear)
          field.roughness[i] = 0.6 + wear * 0.3
          field.heightField[i] = 0
        }
      }
      return field
    },
    null,
  )
}

/**
 * 烧灼痕迹贴花：中心浓、向外按噪声参差地淡出的烟炱色，透明度写在 A 通道。
 * 发射台导流槽周围、着陆坪与驳船甲板中心共用——烧灼的位置跟设施尺寸绑定，
 * 所以做成单独一张贴花叠在地面上，而不是烘进会平铺重复的地面贴图。
 */
export function scorchDecalTexture(options: { seed?: number; streaks?: number } = {}): THREE.DataTexture {
  const size = 256
  const seed = options.seed ?? 71
  const streaks = options.streaks ?? 12
  const data = cachedPixels(`scorch:${seed}:${streaks}`, () => {
    const out = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5) / size - 0.5
        const dy = (y + 0.5) / size - 0.5
        const r = Math.hypot(dx, dy) * 2 // 0 中心 → 1 内切圆边
        const angle = Math.atan2(dy, dx) / (Math.PI * 2) + 0.5
        // 放射状条纹：沿角度的周期噪声，让边缘呈喷射状而不是规整圆斑
        const ray = tileableFbm(angle, r * 0.25, streaks, 3, seed)
        const blotch = tileableFbm(x / size, y / size, 6, 4, seed + 5)
        const reach = 0.55 + ray * 0.5 + (blotch - 0.5) * 0.25
        const alpha = Math.max(0, Math.min(1, 1 - r / reach)) ** 1.4
        const tone = 0.05 + blotch * 0.05
        const i = (y * size + x) * 4
        out[i] = toByte(tone * 1.05)
        out[i + 1] = toByte(tone)
        out[i + 2] = toByte(tone * 0.92)
        out[i + 3] = toByte(alpha * 0.9)
      }
    }
    return out
  })
  const texture = wrapPixels(data, size, size, 'color')
  // 贴花不平铺：边缘必须是透明而不是接到对边
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  return texture
}

/**
 * 四通道可平铺噪声（线性数据，不是颜色）：R/G/B/A 分别是基础周期 4/8/16/32 的
 * fbm，供云层、尾焰着色器在 GPU 上查表代替逐像素算噪声——纹理采样比片元里
 * 现算 5 倍频哈希便宜一个数量级。
 */
export function tileableNoiseTexture(options: { size?: number; seed?: number } = {}): THREE.DataTexture {
  const size = options.size ?? 256
  const seed = options.seed ?? 61
  const data = cachedPixels(`noise:${size}:${seed}`, () => {
    const out = new Uint8Array(size * size * 4)
    const periods = [4, 8, 16, 32]
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4
        for (let c = 0; c < 4; c++) {
          out[i + c] = toByte(tileableFbm(x / size, y / size, periods[c]!, 4, seed + c * 1000))
        }
      }
    }
    return out
  })
  return wrapPixels(data, size, size, 'data')
}

/** 只对特征点的哈希坐标取模，跨纹理边界的距离仍按相邻格点计算。 */
function tileableWorley(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells
  const y = v * cells
  const column = Math.floor(x)
  const row = Math.floor(y)
  let distanceSq = 1
  for (let j = row - 1; j <= row + 1; j++) {
    const cy = wrap(j, cells)
    for (let i = column - 1; i <= column + 1; i++) {
      const cx = wrap(i, cells)
      const dx = i + 0.12 + 0.76 * hash2(cx, cy, seed) - x
      const dy = j + 0.12 + 0.76 * hash2(cx, cy, seed + 193) - y
      distanceSq = Math.min(distanceSq, dx * dx + dy * dy)
    }
  }
  return 1 - Math.sqrt(distanceSq)
}

/** RGBA 分别存周期 4/8/16/32 的主云团、堆叠团块、边缘侵蚀和绒毛。 */
export function cloudNoiseTexture(options: { size?: number; seed?: number } = {}): THREE.DataTexture {
  const size = options.size ?? 256
  const seed = options.seed ?? 419
  const data = cachedPixels(`cloud-noise:${size}:${seed}`, () => {
    const out = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const i = (y * size + x) * 4
        out[i] = toByte(0.62 * tileableFbm(u, v, 4, 3, seed) + 0.38 * tileableWorley(u, v, 4, seed + 101))
        out[i + 1] = toByte(tileableWorley(u, v, 8, seed + 211))
        out[i + 2] = toByte(0.65 * tileableFbm(u, v, 16, 2, seed + 307) + 0.35 * tileableWorley(u, v, 16, seed + 401))
        out[i + 3] = toByte(tileableWorley(u, v, 32, seed + 503))
      }
    }
    return out
  })
  return wrapPixels(data, size, size, 'data')
}

/** 一个周期含 32 个格点。R 存三倍频地貌，G 存单层砾带；每格 8 个纹素。 */
export const LAND_NOISE_PERIOD = 32
export const LAND_NOISE_TEXELS_PER_CELL = 8
export function landNoiseTexture(): THREE.DataTexture {
  const size = LAND_NOISE_PERIOD * LAND_NOISE_TEXELS_PER_CELL
  const data = cachedPixels('land-noise', () => {
    const pixels = new Uint8Array(size * size * 2)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const v = (y + 0.5) / size
        const i = 2 * (y * size + x)
        pixels[i] = toByte(tileableFbm(u, v, LAND_NOISE_PERIOD, 3, 471))
        pixels[i + 1] = toByte(tileableValueNoise(u * LAND_NOISE_PERIOD, v * LAND_NOISE_PERIOD, LAND_NOISE_PERIOD, 471))
      }
    }
    return pixels
  })
  const texture = new THREE.DataTexture(data, size, size, THREE.RGFormat)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}
