import * as THREE from 'three'
import { NEW_SHEPARD_SPEC as spec } from '@/vehicle/newShepard'
import { BLUE_ORIGIN_FEATHER, BLUE_ORIGIN_GLYPHS, featherScanline } from './blueOriginMark'
import { hash2 } from './textures'

/** 同一张 UV 图从承力裙底沿至分离环，活动舱门闭合时也能对齐瓦缝。 */
export function createNewShepardLivery() {
  const width = 512, height = 1024, half = width / 2
  const clean = new Uint8Array(width * height * 4)
  // 将羽轴竖起，实物尺寸投影到筒面；每半圈印一组羽毛和纵向字标。
  const feather = BLUE_ORIGIN_FEATHER.map(([x, y]) => [
    -0.072 + (x * 0.49 - y * 0.87) * 8.6 / (Math.PI * spec.diameter),
    0.54 + (x * 0.87 + y * 0.49) * 8.6 / spec.length,
  ] as const)
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height
    const cuts = featherScanline(v, feather)
    for (let x = 0; x < half; x++) {
      const u = (x + 0.5) / width - 0.25
      const tile = Math.floor(v * 45)
      let rgb = 0xf1f1ed
      let shade = 0.992 + 0.008 * hash2(x, y, 337)
      if (v < 0.192) {
        rgb = 0x414548
        shade = 0.83 + 0.17 * hash2(Math.floor(u * 32 + (tile % 2) * 0.5), tile, 21)
        const seam = (u * 32 + 8 + (tile % 2) * 0.5) % 1
        if (seam < 0.045 || (v * 45) % 1 < 0.062) shade *= 0.66
      } else if (v < 0.203 || (v > 0.212 && v < 0.215) || (v > 0.824 && v < 0.843)) {
        rgb = 0x234f80
      } else if (v > 0.969 || (v > 0.854 && v < 0.859)) {
        rgb = 0x333e49
      } else {
        if ((v * 12) % 1 < 0.009) shade *= 0.89
        for (let i = 0; i < cuts.length; i += 2) {
          if (u >= cuts[i]! && u < cuts[i + 1]!) rgb = 0x23659e
        }
      }
      const index = (y * width + x) * 4
      clean[index] = (rgb >>> 16) * shade
      clean[index + 1] = ((rgb >> 8) & 255) * shade
      clean[index + 2] = (rgb & 255) * shade
      clean[index + 3] = 255
    }
  }
  for (const [index, letter] of [...'BLUE ORIGIN'].entries()) {
    if (letter === ' ') continue
    BLUE_ORIGIN_GLYPHS[letter]!.forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (!(bits & (16 >> col))) continue
        const left = 158 + row * 3
        const bottom = 310 + index * 36 + col * 6
        for (let y = bottom; y < bottom + 6; y++) for (let x = left; x < left + 3; x++) {
          clean.set([28, 61, 95], (y * width + x) * 4)
        }
      }
    })
  }
  for (let y = 0; y < height; y++) {
    const i = y * width * 4
    clean.copyWithin(i + half * 4, i, i + half * 4)
  }
  const soot = clean.slice()
  for (let x = 0; x < width; x++) {
    const a = 2 * Math.PI * x / width
    const reach = 0.31 + 0.07 * Math.cos(4 * a) + 0.035 * Math.sin(13 * a)
    for (let y = 0; y < height * reach; y++) {
      const coat = 1 - (1 - y / (height * reach)) ** 1.4 * (0.24 + 0.08 * hash2(x, y, 93))
      const i = (y * width + x) * 4
      for (let channel = 0; channel < 3; channel++) soot[i + channel] = clean[i + channel]! * coat
    }
  }
  const texture = (name: string, pixels: Uint8Array) => {
    const map = new THREE.DataTexture(pixels, width, height)
    map.name = name
    map.colorSpace = THREE.SRGBColorSpace
    map.wrapS = THREE.RepeatWrapping
    map.generateMipmaps = true
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.magFilter = THREE.LinearFilter
    map.anisotropy = 8
    map.needsUpdate = true
    return map
  }
  return { clean: texture('ns-factory-paint', clean), soot: texture('ns-flight-paint', soot) }
}
