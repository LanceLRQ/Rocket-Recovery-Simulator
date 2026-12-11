import * as THREE from 'three'
import { lunarRandom } from '@/core/lunar/lunarTerrain'

/** Four metres of repeatable regolith. All stamps and finite differences wrap on the same torus. */
export function createRegolithMaterial(): THREE.MeshStandardMaterial {
  const size = 512
  const mask = size - 1
  const count = size * size
  const random = lunarRandom(0x4d415245)
  const relief = new Float32Array(count)
  const clasts = new Float32Array(count)
  const grain = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    grain[i] = 255 * random()
    relief[i] = (grain[i] / 255 - 0.5) * 0.46
  }

  // Low bowl and raised rim for impacts. The broken faces of clasts concentrate on crater floors.
  for (let stamp = 0; stamp < 1020; stamp++) {
    const pit = stamp < 42
    const radius = pit ? 1.8 + 10 * random() ** 2.6 : 1 + 4.5 * random() ** 3
    const cx = random() * size, cy = random() * size
    const axis = random() * 2 * Math.PI, cs = Math.cos(axis), sn = Math.sin(axis)
    const aspect = 0.56 + 0.44 * random()
    for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
      for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
        const dx = (x - cx) / radius, dy = (y - cy) / radius
        const u = dx * cs + dy * sn, v = (dy * cs - dx * sn) / aspect
        const r = pit ? Math.sqrt(u * u + v * v) : Math.max(Math.abs(u), Math.abs(v), 0.73 * Math.abs(u + v))
        if (r >= 1) continue
        const i = (y & mask) * size + (x & mask)
        if (pit) {
          const bowl = Math.max(0, 1 - (r / 0.78) ** 2)
          const rim = Math.max(0, 1 - Math.abs(r - 0.78) / 0.22)
          relief[i] += radius * (0.04 * rim - 0.068 * bowl)
        } else {
          const face = Math.min(1, 3 * (1 - r)) * (0.8 + 0.25 * u)
          relief[i] += radius * 0.13 * face
          clasts[i] = Math.max(clasts[i], face)
        }
      }
    }
  }

  // A coarse mineral field is packed into the unused red channel of the roughness texture.
  // Adjacent rock facets sample the same inclusions across their shared edges.
  function mineral(x: number, y: number, step: number) {
    const a = x & -step, b = y & -step
    const u = (x - a) / step, v = (y - b) / step
    const c = (a + step) & mask, d = (b + step) & mask
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(grain[b * size + a], grain[b * size + c], u),
      THREE.MathUtils.lerp(grain[d * size + a], grain[d * size + c], u), v)
  }
  const color = new Uint8Array(count * 4)
  const normal = new Uint8Array(count * 4)
  const roughness = new Uint8Array(count * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const dx = (relief[y * size + ((x - 1) & mask)] - relief[y * size + ((x + 1) & mask)]) * 0.75
      const dy = (relief[((y - 1) & mask) * size + x] - relief[((y + 1) & mask) * size + x]) * 0.75
      const inv = 127 / Math.sqrt(1 + dx * dx + dy * dy)
      const shade = Math.min(248, 167 + grain[i] * 0.22 + clasts[i] * 13 + relief[i] * 4)
      const p = 4 * i
      color[p] = shade + 3
      color[p + 1] = shade
      color[p + 2] = shade - 4
      color[p + 3] = clasts[i] * 255
      normal[p] = 128 + dx * inv
      normal[p + 1] = 128 + dy * inv
      normal[p + 2] = 128 + inv
      normal[p + 3] = 255
      roughness[p] = 0.56 * mineral(x, y, 32) + 0.29 * mineral(x, y, 8) + 0.15 * grain[i]
      roughness[p + 1] = 224 + grain[i] * 0.09 - clasts[i] * 47
    }
  }

  function texture(data: Uint8Array) {
    const map = new THREE.DataTexture(data, size, size)
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.magFilter = THREE.LinearFilter
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.generateMipmaps = true
    map.anisotropy = 4
    map.needsUpdate = true
    return map
  }
  const map = texture(color)
  map.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, map, normalMap: texture(normal), roughnessMap: texture(roughness), roughness: 1,
  })
  material.normalScale.set(0.48, 0.48)
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute vec2 surfaceDetail;\nvarying vec2 vSurfaceDetail;\n' + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurfaceDetail = surfaceDetail;')
    shader.fragmentShader = 'varying vec2 vSurfaceDetail;\n' + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      diffuseColor.rgb *= mix(1.0, 0.55 + 0.95 * texelRoughness.r, vSurfaceDetail.y);
      roughnessFactor *= mix(1.0, 0.90, vSurfaceDetail.y);
    `)
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      vec3 smoothSurface = normal;
      #include <normal_fragment_maps>
      vec3 facetNormal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
      normal = normalize(mix(smoothSurface, facetNormal, 0.90 * vSurfaceDetail.y)
                       + (normal - smoothSurface) * (1.0 + 0.5 * vSurfaceDetail.y));
    `)
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      '#include <map_fragment>\ndiffuseColor.rgb *= 1.0 + vSurfaceDetail.x * (0.62 * sampledDiffuseColor.a - 0.065);')
  }
  return material
}
