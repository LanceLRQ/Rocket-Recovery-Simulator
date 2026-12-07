import { ClampToEdgeWrapping, NoColorSpace, RepeatWrapping, SRGBColorSpace, type DataTexture } from 'three'
import { describe, expect, it, vi } from 'vitest'
import * as patterns from './asteroidTextures'
import { createFlagTexture, createMliFoilTextures, createRegolithDetailTextures, createSolarFanTexture } from './asteroidTextures'

const rgba = (texture: DataTexture, u: number, v: number) => {
  const { data, width, height } = texture.image
  const i = 4 * (Math.floor(v * height) * width + Math.floor(u * width))
  return Array.from(data!.slice(i, i + 4))
}

describe('程序化深空贴图', () => {
  const generate = (library: typeof patterns) => [library.createRegolithDetailTextures(), library.createMliFoilTextures('gold'), library.createMliFoilTextures('silver')]
    .flatMap(({ map, normalMap }) => [map, normalMap]).concat(library.createSolarFanTexture(), library.createFlagTexture())
  it('冷缓存重建全部 8 张贴图，逐字节一致且可以分别释放', async () => {
    const first = generate(patterns)
    vi.resetModules()
    const second = generate(await import('./asteroidTextures'))
    for (let i = 0; i < first.length; i++) {
      expect(first[i].isDataTexture).toBe(true)
      expect(first[i] !== second[i]).toBe(true)
      expect(Buffer.from(first[i].image.data!).equals(Buffer.from(second[i].image.data!))).toBe(true)
      first[i].dispose()
      second[i].dispose()
    }
  })

  it('角砾岩和两种隔热箔具有可平铺、有起伏的单位微法线', () => {
    for (const { map, normalMap } of [createRegolithDetailTextures(), createMliFoilTextures('gold'), createMliFoilTextures('silver')]) {
      expect([map.image.width, map.image.height]).toEqual([256, 256])
      expect(map.colorSpace).toBe(SRGBColorSpace)
      expect(normalMap.colorSpace).toBe(NoColorSpace)
      expect(normalMap.wrapS).toBe(RepeatWrapping)
      expect(normalMap.wrapT).toBe(RepeatWrapping)
      const xs: number[] = []
      for (let i = 0; i < normalMap.image.data!.length; i += 4 * 193) {
        const normal = Array.from(normalMap.image.data!.slice(i, i + 3), n => n / 127.5 - 1)
        expect(Math.abs(Math.hypot(...normal) - 1)).toBeLessThan(0.008)
        xs.push(normal[0])
      }
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.5)
      map.dispose()
      normalMap.dispose()
    }
  })

  it('512 方形纹理内包含正十边形、十条金肋和黑色圆毂', () => {
    const fan = createSolarFanTexture()
    expect([fan.image.width, fan.image.height]).toEqual([512, 512])
    expect(rgba(fan, 0.01, 0.01)[3]).toBe(0)
    expect(rgba(fan, 0.5, 0.5)[0]).toBeLessThan(20)
    const circle = (a: number) => rgba(fan, 0.5 + 0.36 * Math.cos(a), 0.5 + 0.36 * Math.sin(a))
    let ribs = 0
    for (let i = 0; i < 720; i++) {
      if (circle(i * Math.PI / 360)[0] > 200 && circle((i - 1) * Math.PI / 360)[0] < 200) ribs++
    }
    expect(ribs).toBe(10)
    fan.dispose()
  })

  it('国旗按标准作图网格放置一大四小五颗星，悬挂侧在左上', () => {
    const flag = createFlagTexture()
    expect([flag.image.width, flag.image.height, flag.wrapS]).toEqual([256, 170, ClampToEdgeWrapping])
    for (const [x, y] of [[5, 5], [10, 2], [12, 4], [12, 7], [10, 9]]) {
      expect(rgba(flag, x / 30, 1 - y / 20)).toEqual([255, 222, 0, 255])
    }
    expect(rgba(flag, 0.8, 0.25)).toEqual([222, 26, 32, 255])
    flag.dispose()
  })
})
