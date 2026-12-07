import { ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace } from 'three'
import { hash2, tileableFbm, tileableValueNoise } from '../textures'

const SIZE = 256
const TAU = 2 * Math.PI

// 只有这八张固定图案共享 CPU 像素；每次装配独立持有 GPU 纹理。
const pixelsByName = new Map<string, Uint8Array>()
function createCachedDataTexture(key: string, width: number, height: number, kind: 'color' | 'data',
  generate: () => Uint8Array) {
  let pixels = pixelsByName.get(key)
  if (!pixels) {
    pixels = generate()
    pixelsByName.set(key, pixels)
  }
  const texture = new DataTexture(pixels, width, height)
  texture.colorSpace = kind === 'color' ? SRGBColorSpace : NoColorSpace
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.generateMipmaps = true
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

// 高度与色调共用同一个表面场；边界差分跨到相邻的重复单元。
function reliefTextures(key: string, rgb: readonly number[], strength: number,
  sample: (u: number, v: number) => readonly [height: number, shade: number]) {
  let heights: Float32Array | undefined
  const buildColor = () => {
    heights = new Float32Array(SIZE * SIZE)
    const pixels = new Uint8Array(heights.length * 4)
    for (let i = 0; i < heights.length; i++) {
      const [h, shade] = sample((i % SIZE + 0.5) / SIZE, (Math.floor(i / SIZE) + 0.5) / SIZE)
      heights[i] = h
      for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.min(255, Math.max(0, Math.round(rgb[c] * shade)))
      pixels[i * 4 + 3] = 255
    }
    return pixels
  }
  const map = createCachedDataTexture(key + '-color', SIZE, SIZE, 'color', buildColor)
  const normalMap = createCachedDataTexture(key + '-normal', SIZE, SIZE, 'data', () => {
    if (!heights) buildColor()
    const h = (x: number, y: number) => heights![((y + SIZE) % SIZE) * SIZE + (x + SIZE) % SIZE]
    const pixels = new Uint8Array(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const nx = (h(x - 1, y) - h(x + 1, y)) * strength
      const ny = (h(x, y - 1) - h(x, y + 1)) * strength
      const scale = 127.5 / Math.hypot(nx, ny, 1)
      pixels.set([Math.round(127.5 + nx * scale), Math.round(127.5 + ny * scale), Math.round(127.5 + scale), 255], (y * SIZE + x) * 4)
    }
    return pixels
  })
  return { map, normalMap }
}

export function createRegolithDetailTextures() {
  const voronoi = (u: number, v: number, period: number, seed: number) => {
    const x = ((u % 1) + 1) % 1 * period
    const y = ((v % 1) + 1) % 1 * period
    const cx = Math.floor(x), cy = Math.floor(y)
    let first = Infinity, second = Infinity, clast = 0
    for (let j = cy - 1; j <= cy + 1; j++) for (let i = cx - 1; i <= cx + 1; i++) {
      const ix = (i + period) % period, iy = (j + period) % period
      const dx = x - (i + 0.12 + 0.76 * hash2(ix, iy, seed))
      const dy = y - (j + 0.12 + 0.76 * hash2(ix, iy, seed + 23))
      const d = dx * dx + dy * dy
      if (d < first) {
        second = first
        first = d
        clast = hash2(ix, iy, seed + 47)
      } else second = Math.min(second, d)
    }
    return { ridge: Math.min(1, (second - first) * 5.2), clast }
  }
  return reliefTextures('ho3-regolith', [255, 255, 255], 1.75, (u, v) => {
    // 域扭曲打散单一周期胞壁，叠加双尺度角砾与多层高频碎屑 fBm，消除近景重复蜂窝感。
    const wx = (tileableValueNoise(u * 7, v * 7, 7, 31) - 0.5) * 0.09
    const wy = (tileableValueNoise(u * 7, v * 7, 7, 67) - 0.5) * 0.09
    const coarse = voronoi(u + wx, v + wy, 11, 17)
    const fine = voronoi(u - 0.5 * wy, v + 0.5 * wx, 23, 83)
    const fbmMid = tileableFbm(u, v, 16, 4, 141)
    const fbmFine = tileableFbm(u, v, 48, 3, 277)
    const micro = hash2(Math.floor(u * SIZE), Math.floor(v * SIZE), 419)
    const height = 0.22 * coarse.ridge * (0.4 + 0.6 * coarse.clast) + 0.14 * fine.ridge + 0.36 * fbmMid + 0.28 * fbmFine
    const shade = 0.44 + 0.12 * coarse.clast + 0.08 * fine.clast + 0.20 * fbmMid + 0.11 * fbmFine + 0.05 * micro
    return [height, shade]
  })
}

export function createMliFoilTextures(tone: 'gold' | 'silver') {
  const rgb = tone === 'gold' ? [248, 182, 69] : [234, 235, 238]
  return reliefTextures('tw2-foil-' + tone, rgb, 3.8, (u, v) => {
    const warp = tileableValueNoise(u * 6, v * 6, 6, 97) - 0.5
    const fold = (phase: number) => 2 * Math.abs(phase - Math.floor(phase + 0.5))
    const a = fold(8 * u + 7 * v + 0.85 * warp)
    const b = fold(9 * u - 6 * v - 0.67 * warp)
    const facet = Math.min(a, b)
    const wrinkle = tileableFbm(u, v, 32, 2, 713)
    return [facet + 0.17 * wrinkle, 0.69 + 0.24 * facet + 0.10 * wrinkle + 0.12 * Math.exp(-14 * facet)]
  })
}

// 以 +U 为第一条径向肋。每瓣使用自身的切向/径向坐标排布矩形电池和母线。
export function createSolarFanTexture() {
  const size = 512, step = TAU / 10
  const texture = createCachedDataTexture('tw2-solar-fan', size, size, 'color', () => {
    const pixels = new Uint8Array(size * size * 4)
    const seam = (x: number) => Math.abs(x - Math.round(x))
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1
      const r = Math.hypot(u, v), theta = Math.atan2(v, u)
      const sector = Math.floor(theta / step)
      const a = theta - (sector + 0.5) * step
      const radial = r * Math.cos(a), tangent = r * Math.sin(a)
      const edge = Math.cos(step / 2) - radial
      const ribDistance = r * Math.sin(step / 2 - Math.abs(a))
      const row = radial * 17, col = tangent * 26
      const cell = hash2(Math.floor(row), Math.floor(col), 875 + sector)
      let color: readonly number[]
      if (edge < 0) color = [0, 0, 0, 0]
      else if (r < 0.102) color = r > 0.093 ? [76, 69, 62, 255] : [12, 14, 19, 255]
      else if (ribDistance < 0.009 || edge < 0.008) color = [249, 151, 50, 255]
      else if (ribDistance < 0.015) color = [114, 63, 30, 255]
      else if (seam(row) < 0.023 || seam(col) < 0.038) color = [151, 165, 172, 255]
      else if (seam(row * 3) < 0.062) color = [68, 84, 109, 255]
      else color = [10 + 6 * cell, 20 + 11 * cell, 39 + 14 * cell, 255]
      pixels.set(color, (y * size + x) * 4)
    }
    return pixels
  })
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping
  return texture
}

export function createFlagTexture() {
  const width = 256, height = 170
  const texture = createCachedDataTexture('tw2-flag', width, height, 'color', () => {
    // 30 × 20 作图网格，从左上角计数；四颗小星各有一个角指向大星中心。
    const stars = [[5, 5, 3], [10, 2, 1], [12, 4, 1], [12, 7, 1], [10, 9, 1]].map(([cx, cy, r], i) => {
      const angle = i === 0 ? -Math.PI / 2 : Math.atan2(5 - cy, 5 - cx)
      return Array.from({ length: 10 }, (_, j) => {
        const radius = j % 2 === 0 ? r : r * Math.sin(Math.PI / 10) / Math.sin(3 * Math.PI / 10)
        return [cx + radius * Math.cos(angle + j * Math.PI / 5), cy + radius * Math.sin(angle + j * Math.PI / 5)]
      })
    })
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const px = (x + 0.5) * 30 / width, py = 20 - (y + 0.5) * 20 / height
      const gold = px < 14 && py < 11 && stars.some(polygon => {
        let inside = false
        for (let i = 0, j = 9; i < 10; j = i++) {
          const [ax, ay] = polygon[i], [bx, by] = polygon[j]
          if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) inside = !inside
        }
        return inside
      })
      pixels.set(gold ? [255, 222, 0, 255] : [222, 26, 32, 255], (y * width + x) * 4)
    }
    return pixels
  })
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping
  return texture
}
