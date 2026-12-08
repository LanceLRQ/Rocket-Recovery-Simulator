import * as THREE from 'three'
import { hash2, tileableNoiseTexture } from './textures'

// 每半圈一组扇形色带，坐标从左下起。白漆从相邻翼片之间透出。
const BLADES = [
  { color: 0x184b78, points: [[0.12, 0.28], [0.24, 0.49], [0.92, 0.79], [0.48, 0.49]] },
  { color: 0x2c80ad, points: [[0.10, 0.24], [0.49, 0.46], [0.85, 0.57], [0.42, 0.36]] },
  { color: 0x183c60, points: [[0.09, 0.20], [0.39, 0.33], [0.70, 0.39], [0.40, 0.28]] },
] as const

/** 圆周 UV 横向平铺，DataTexture 第 0 行对应筒段底部。 */
function shellMap(section: 'hull' | 'upper' | 'fairing' | 'interstage' | 'skirt', height: number, rings: number) {
  const width = 512
  const pixels = new Uint8Array(width * height * 4)
  const row = new Uint32Array(width / 2)
  const dark = section === 'skirt' || section === 'interstage'
  const columns = dark ? 12 : section === 'fairing' ? 2 : 6

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height
    let base = dark ? 0x1d3751 : 0xf1f3ef
    if (section === 'skirt' && v < 0.34) base = 0x292e34
    if (section === 'interstage' && (v < 0.14 || v > 0.91)) base = 0x292e34
    if (section === 'hull' && v < 0.026) base = v < 0.019 ? 0x214764 : 0x6691a7
    if (section === 'upper' && v > 0.10 && v < 0.13) base = 0x335f7e
    row.fill(base)
    if (section === 'hull') {
      for (const { color, points } of BLADES) {
        let left = 1, right = 0
        for (let i = 0; i < points.length; i++) {
          const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length]
          if (v < Math.min(y0, y1) || v >= Math.max(y0, y1)) continue
          const u = x0 + (x1 - x0) * (v - y0) / (y1 - y0)
          left = Math.min(left, u)
          right = Math.max(right, u)
        }
        row.fill(color, Math.round(left * row.length), Math.round(right * row.length))
      }
    }
    const ring = Math.abs(v * rings - Math.round(v * rings)) * height / rings
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width
      const seam = Math.abs(u * columns - Math.round(u * columns)) * width / columns
      const face = (u * 2) % 1
      let paint = row[x % row.length]
      let shade = hash2(x, y, 736) * 0.018 + 0.99
      if (seam < 0.65 || ring < 0.9) shade -= dark ? 0.25 : 0.13
      else if (seam < 1.5 || ring < 1.9) shade += 0.035

      if (section === 'hull' || section === 'upper') {
        // 浅色线槽在两端收头，紧固箍沿轴向间隔排布。
        if (v > 0.06 && v < 0.94 && face > 0.954 && face < 0.972) {
          paint = face < 0.960 || y % 31 < 2 ? 0xa9b5bb : 0xe1e6e4
        }
        const hatch = Math.max(Math.abs(face - 0.37) / 0.048, Math.abs(v - 0.16) / 0.018)
        if (hatch < 1) paint = hatch > 0.82 ? 0x85959e : 0xd2d9d8
      }
      if (dark && v > 0.68 && v < 0.78 && (u * 24) % 1 > 0.84) paint = 0x121b24
      const i = (y * width + x) * 4
      pixels[i] = Math.round((paint >>> 16) * shade)
      pixels[i + 1] = Math.round(((paint >>> 8) & 255) * shade)
      pixels[i + 2] = Math.round((paint & 255) * shade)
      pixels[i + 3] = 255
    }
  }
  const map = new THREE.DataTexture(pixels, width, height)
  map.name = `new-glenn-${section}`
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = 8
  map.needsUpdate = true
  return map
}

export function createNewGlennLivery() {
  const textures: THREE.Texture[] = []
  function shell(section: Parameters<typeof shellMap>[0], height: number, rings: number, roughness: number) {
    const map = shellMap(section, height, rings)
    textures.push(map)
    return new THREE.MeshStandardMaterial({ name: map.name, map, roughness, metalness: 0.13 })
  }
  const hull = shell('hull', 1024, 9, 0.48)
  const upper = shell('upper', 384, 4, 0.45)
  const fairing = shell('fairing', 512, 3, 0.42)
  const interstage = shell('interstage', 160, 3, 0.68)
  const skirt = shell('skirt', 192, 3, 0.72)
  const strakeEdge = new THREE.MeshStandardMaterial({ name: 'new-glenn-strake-edge', color: 0x3a434d, roughness: 0.74, metalness: 0.18 })
  const soot = { value: 0 }
  const noise = tileableNoiseTexture({ size: 128, seed: 736 })
  textures.push(noise)
  for (const material of [hull, skirt, strakeEdge]) {
    material.onBeforeCompile = shader => {
      shader.uniforms.uNewGlennSoot = soot
      shader.uniforms.uNewGlennNoise = { value: noise }
      shader.uniforms.uNewGlennHull = { value: material === hull ? 1 : 0 }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uNewGlennSoot;
          uniform float uNewGlennHull;
          uniform sampler2D uNewGlennNoise;`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          float deposit = uNewGlennSoot;
          #ifdef USE_MAP
            float streak = texture2D(uNewGlennNoise, vMapUv * vec2(4.0, 0.36)).g;
            float cloud = texture2D(uNewGlennNoise, vMapUv * vec2(1.0, 0.7)).r;
            float tail = 1.0 - smoothstep(0.04, 0.43, vMapUv.y + (cloud - 0.5) * 0.24);
            deposit *= (0.55 + 0.45 * streak) * mix(1.0, tail, uNewGlennHull);
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.13, 0.11, 0.095), deposit);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.94, deposit);')
    }
  }
  return { hull, upper, fairing, interstage, skirt, strakeEdge, soot, textures }
}
