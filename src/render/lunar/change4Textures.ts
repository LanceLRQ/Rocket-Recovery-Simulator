import * as THREE from 'three'
import { lunarRandom } from '@/core/lunar/lunarTerrain'

function texture(pixels: Uint8Array, width: number, height: number, color: boolean) {
  const map = new THREE.DataTexture(pixels, width, height)
  map.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}

/** Fold ridges are the boundaries between irregular facets in a periodic Voronoi diagram. */
export function foilNormals() {
  const size = 192, cells = 8
  const unit = lunarRandom(0xce4)
  const sites = Array.from({ length: cells * cells }, () => [unit(), unit()])
  const heights = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x * cells / size + 0.16 * Math.sin(y * Math.PI * 6 / size)
      const v = y * cells / size + 0.12 * Math.sin(x * Math.PI * 10 / size)
      const col = Math.floor(u), row = Math.floor(v)
      let nearest = Infinity, second = Infinity
      for (let j = row - 1; j <= row + 1; j++) {
        for (let i = col - 1; i <= col + 1; i++) {
          const site = sites[((j + cells) % cells) * cells + (i + cells) % cells]
          const d = (i + site[0] - u) ** 2 + (j + site[1] - v) ** 2
          if (d < nearest) { second = nearest; nearest = d }
          else if (d < second) second = d
        }
      }
      const ridge = Math.exp(-10 * (second - nearest))
      heights[y * size + x] = 2.7 * ridge + 2.1 * nearest + 0.42 * Math.sin(Math.PI * (3 * u + 5 * v) + 3 * ridge)
    }
  }
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = heights[y * size + (x + size - 1) % size] - heights[y * size + (x + 1) % size]
      const dy = heights[((y + size - 1) % size) * size + x] - heights[((y + 1) % size) * size + x]
      const n = 127 / Math.hypot(dx, dy, 1)
      pixels.set([128 + dx * n, 128 + dy * n, 128 + n, 255], (y * size + x) * 4)
    }
  }
  const map = texture(pixels, size, size, false)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.repeat.set(3, 2)
  return map
}

/** Five stars on the 30 × 20 construction grid. DataTexture row zero is the bottom edge. */
export function flagTexture() {
  const width = 300, height = 200
  const pixels = new Uint8Array(width * height * 4)
  const stars = [[5, 5, 3], [10, 2, 1], [12, 4, 1], [12, 7, 1], [10, 9, 1]].map(([cx, cy, r], index) => {
    const angle = index ? Math.atan2(5 - cy, 5 - cx) : -Math.PI / 2
    return Array.from({ length: 10 }, (_, i) => {
      const radius = i % 2 ? r * 0.382 : r
      return [cx + radius * Math.cos(angle + i * Math.PI / 5), cy + radius * Math.sin(angle + i * Math.PI / 5)]
    })
  })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / 10, v = (height - y - 0.5) / 10
      const gold = v < 10.2 && u < 13.2 && stars.some(polygon => {
        let inside = false
        for (let i = 0, j = 9; i < 10; j = i++) {
          const [ax, ay] = polygon[i], [bx, by] = polygon[j]
          if ((ay > v) !== (by > v) && u < (bx - ax) * (v - ay) / (by - ay) + ax) inside = !inside
        }
        return inside
      })
      pixels.set(gold ? [255, 222, 0, 255] : [222, 41, 16, 255], 4 * (y * width + x))
    }
  }
  return texture(pixels, width, height, true)
}

/** Silver interconnects and fine bus bars in a single draw per solar array. */
export function solarCells() {
  const width = 512, height = 256
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x % 32, v = y % 32
      const border = u < 1 || v < 2 || Math.min(u, 31 - u) + Math.min(v, 31 - v) < 4
      const contact = v === 2 && Math.abs(u - 16) < 3
      const shade = 2 * Math.sin((x >> 5) + (y >> 5) * 3) + (u % 5 === 0 ? 9 : 0)
      pixels.set(contact ? [170, 157, 133, 255] : border ? [69, 72, 72, 255] :
        [24 + shade, 30 + shade, 41 + shade, 255], 4 * (y * width + x))
    }
  }
  return texture(pixels, width, height, true)
}
