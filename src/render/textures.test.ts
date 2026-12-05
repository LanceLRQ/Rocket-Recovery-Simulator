import { describe, it, expect, beforeEach } from 'vitest'
import * as THREE from 'three'
import {
  carbonWeaveTextures,
  clearTexturePixelCache,
  cloudNoiseTexture,
  hash2,
  hazardStripeTextures,
  paintedMetalTextures,
  rustySteelTextures,
  stainlessSteelTextures,
  steelDeckTextures,
  tileableFbm,
  tileableNoiseTexture,
  tileableValueNoise,
} from './textures'

function pixels(texture: THREE.DataTexture): Uint8Array {
  return texture.image.data as Uint8Array
}

/** 某一行像素（RGBA）的平均亮度，取 R/G/B 均值。 */
function rowMean(texture: THREE.DataTexture, row: number, channel?: number): number {
  const { width } = texture.image
  const data = pixels(texture)
  let sum = 0
  for (let x = 0; x < width; x++) {
    const i = (row * width + x) * 4
    sum += channel === undefined ? (data[i]! + data[i + 1]! + data[i + 2]!) / 3 : data[i + channel]!
  }
  return sum / width
}

const SMALL_METAL = { baseColor: 0xf0f0f0, width: 64, height: 128, seamRows: [0.5], seamColumns: 0, grime: 0 }

describe('确定性哈希与可平铺噪声', () => {
  it('hash2 同输入同输出、落在 [0,1)，换种子结果改变', () => {
    expect(hash2(3, 7, 1)).toBe(hash2(3, 7, 1))
    expect(hash2(3, 7, 1)).not.toBe(hash2(3, 7, 2))
    for (let i = 0; i < 1000; i++) {
      const h = hash2(i, i * 31, 5)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThan(1)
    }
  })

  it('格点噪声按周期首尾相接：x 平移一个周期结果完全相同（平铺无缝的充要条件）', () => {
    for (const [x, y] of [
      [0.3, 0.7],
      [2.5, 1.25],
      [5.9, 3.1],
    ] as const) {
      expect(tileableValueNoise(x + 8, y, 8, 1)).toBeCloseTo(tileableValueNoise(x, y, 8, 1), 12)
      expect(tileableValueNoise(x, y + 8, 8, 1)).toBeCloseTo(tileableValueNoise(x, y, 8, 1), 12)
    }
  })

  it('fbm 在贴图坐标 u=0 与 u=1 处取值相同（左右边缘接得上）', () => {
    for (const v of [0.1, 0.45, 0.83]) {
      expect(tileableFbm(0, v, 4, 5, 9)).toBeCloseTo(tileableFbm(1, v, 4, 5, 9), 10)
      expect(tileableFbm(v, 0, 4, 5, 9)).toBeCloseTo(tileableFbm(v, 1, 4, 5, 9), 10)
    }
  })

  it('fbm 不是常数场（有起伏）', () => {
    const samples = Array.from({ length: 200 }, (_, i) => tileableFbm((i * 0.37) % 1, (i * 0.61) % 1, 4, 4, 2))
    const min = Math.min(...samples)
    const max = Math.max(...samples)
    expect(max - min).toBeGreaterThan(0.2)
  })
})

describe('像素缓存与贴图包装', () => {
  beforeEach(() => clearTexturePixelCache())

  it('云噪声像素可复用，四通道线性采样且沿两个方向无可见接缝', () => {
    const cloud = cloudNoiseTexture()
    const { width, height } = cloud.image
    expect([width, height]).toEqual([256, 256])
    expect(cloud.colorSpace).toBe(THREE.NoColorSpace)
    expect([cloud.wrapS, cloud.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping])
    expect(cloud.generateMipmaps).toBe(true)
    expect(cloud.minFilter).toBe(THREE.LinearMipmapLinearFilter)
    const data = pixels(cloud)
    const same = cloudNoiseTexture({ size: 256, seed: 419 })
    expect(same).not.toBe(cloud)
    expect(pixels(same)).toBe(data)

    for (let channel = 0; channel < 4; channel++) {
      const values = data.filter((_, index) => index % 4 === channel)
      expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(40)
      for (const stride of [1, width]) {
        let seam = 0
        let internal = 0
        for (let i = 0; i < width; i++) {
          const start = i * (stride === 1 ? width : 1)
          const end = start + (width - 1) * stride
          seam += Math.abs(values[start]! - values[end]!)
          internal += (Math.abs(values[start + stride]! - values[start]!) + Math.abs(values[end]! - values[end - stride]!)) / 2
        }
        expect(seam).toBeLessThan(internal * 1.5)
      }
    }
    same.dispose()
    cloud.dispose()
  })

  it('绕过缓存重新生成，像素逐字节相同（生成器本身确定，不只是缓存在起作用）', () => {
    const first = paintedMetalTextures(SMALL_METAL)
    const copy = {
      map: pixels(first.map).slice(),
      rough: pixels(first.roughnessMap).slice(),
      normal: pixels(first.normalMap!).slice(),
    }
    clearTexturePixelCache()
    const second = paintedMetalTextures(SMALL_METAL)
    expect(pixels(second.map)).not.toBe(pixels(first.map)) // 确实是重新生成的新数组
    expect(pixels(second.map)).toEqual(copy.map)
    expect(pixels(second.roughnessMap)).toEqual(copy.rough)
    expect(pixels(second.normalMap!)).toEqual(copy.normal)
  })

  // 用小尺寸金属贴图：512² 的混凝土在全量测试并发时单条就要 5 s 以上，会撞超时
  it('同参数多次调用：贴图对象各自独立（各自 dispose），像素数据共享同一份', () => {
    const a = paintedMetalTextures(SMALL_METAL)
    const b = paintedMetalTextures(SMALL_METAL)
    expect(a.map).not.toBe(b.map)
    expect(pixels(a.map)).toBe(pixels(b.map))
  })

  it('参数不同不会命中同一份缓存', () => {
    const a = paintedMetalTextures(SMALL_METAL)
    const b = paintedMetalTextures({ ...SMALL_METAL, baseColor: 0x202020 })
    expect(pixels(a.map)).not.toEqual(pixels(b.map))
  })

  it('颜色贴图是 sRGB，粗糙度/法线/噪声是非颜色数据', () => {
    const metal = paintedMetalTextures(SMALL_METAL)
    expect(metal.map.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(metal.roughnessMap.colorSpace).toBe(THREE.NoColorSpace)
    expect(metal.normalMap!.colorSpace).toBe(THREE.NoColorSpace)
    expect(tileableNoiseTexture({ size: 32 }).colorSpace).toBe(THREE.NoColorSpace)
  })

  it('开启 mipmap 与平铺（远处掠射观察不出摩尔纹、贴图可重复铺）', () => {
    const t = carbonWeaveTextures()
    expect(t.map.generateMipmaps).toBe(true)
    expect(t.map.minFilter).toBe(THREE.LinearMipmapLinearFilter)
    expect(t.map.wrapS).toBe(THREE.RepeatWrapping)
    expect(t.map.wrapT).toBe(THREE.RepeatWrapping)
  })
})

describe('表面特征确实画进了像素', () => {
  beforeEach(() => clearTexturePixelCache())

  it('喷漆金属：焊缝那一行比漆面暗、比漆面粗糙', () => {
    const t = paintedMetalTextures(SMALL_METAL)
    const seamRow = 64 // v=0.5，高 128
    const panelRow = 32
    expect(rowMean(t.map, seamRow)).toBeLessThan(rowMean(t.map, panelRow) - 10)
    // roughnessMap 读 G 通道
    expect(rowMean(t.roughnessMap, seamRow, 1)).toBeGreaterThan(rowMean(t.roughnessMap, panelRow, 1) + 10)
  })

  it('飞船和超重的不锈钢板粗糙度约为 0.5，焊缝仍比板面粗糙', () => {
    const steel = stainlessSteelTextures({ width: 64, height: 128, rings: 4, seamColumns: 0 })
    const panel = rowMean(steel.roughnessMap, 16, 1) / 255
    expect(panel).toBeGreaterThan(0.45)
    expect(panel).toBeLessThan(0.55)
    expect(rowMean(steel.roughnessMap, 32, 1) / 255).toBeGreaterThan(panel + 0.05)
    expect(rowMean(steel.roughnessMap, 32, 1) / 255).toBeLessThan(panel + 0.12)
    expect(rowMean(steel.map, 32, 0)).toBeLessThanOrEqual(rowMean(steel.map, 32, 2))
    expect(rowMean(steel.normalMap!, 30, 2)).toBeGreaterThan(252)
    expect(rowMean(steel.normalMap!, 30, 1)).not.toBeCloseTo(128, 0)
  })

  it('喷漆金属：焊缝两侧法线朝相反方向倾斜（凹槽），远离焊缝处近乎朝外', () => {
    const t = paintedMetalTextures(SMALL_METAL)
    const g = (row: number): number => rowMean(t.normalMap!, row, 1)
    // 凹槽：下沿那侧（行 62~63）法线 y 分量与上沿那侧（65~66）符号相反
    expect(Math.sign(g(62) - 128)).toBe(-Math.sign(g(66) - 128))
    expect(Math.abs(g(62) - 128)).toBeGreaterThan(5)
    expect(Math.abs(g(20) - 128)).toBeLessThan(3)
  })

  it('碳纤维基色接近黑、但粗糙度有明显起伏（观感在高光里）', () => {
    const t = carbonWeaveTextures()
    const data = pixels(t.map)
    let maxChannel = 0
    for (let i = 0; i < data.length; i += 4) maxChannel = Math.max(maxChannel, data[i]!, data[i + 1]!, data[i + 2]!)
    expect(maxChannel).toBeLessThan(80)
    const rough = pixels(t.roughnessMap)
    let min = 255
    let max = 0
    for (let i = 1; i < rough.length; i += 4) {
      min = Math.min(min, rough[i]!)
      max = Math.max(max, rough[i]!)
    }
    expect(max - min).toBeGreaterThan(30)
  })

  it('警戒条同时含黄与黑两种色块', () => {
    const data = pixels(hazardStripeTextures().map)
    let yellow = 0
    let dark = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! > 180 && data[i + 1]! > 120 && data[i + 2]! < 90) yellow++
      if (data[i]! < 50 && data[i + 1]! < 50 && data[i + 2]! < 50) dark++
    }
    expect(yellow).toBeGreaterThan(data.length / 4 / 5)
    expect(dark).toBeGreaterThan(data.length / 4 / 5)
  })

  it('锈蚀钢板含偏红褐的锈斑像素，花纹钢甲板有凸棱法线', () => {
    const rust = pixels(rustySteelTextures({ rust: 1 }).map)
    let rustPixels = 0
    for (let i = 0; i < rust.length; i += 4) if (rust[i]! > rust[i + 2]! + 30) rustPixels++
    expect(rustPixels).toBeGreaterThan(rust.length / 4 / 50)

    const normal = pixels(steelDeckTextures().normalMap!)
    let tilted = 0
    for (let i = 0; i < normal.length; i += 4) if (Math.abs(normal[i]! - 128) > 20) tilted++
    expect(tilted).toBeGreaterThan(normal.length / 4 / 20)
  })

  it('四通道噪声贴图的四个通道互不相同（不同周期的独立 fbm）', () => {
    const data = pixels(tileableNoiseTexture({ size: 32 }))
    let differRG = 0
    let differBA = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[i + 1]) differRG++
      if (data[i + 2] !== data[i + 3]) differBA++
    }
    expect(differRG).toBeGreaterThan(data.length / 8)
    expect(differBA).toBeGreaterThan(data.length / 8)
  })
})
