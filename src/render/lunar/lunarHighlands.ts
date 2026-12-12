import * as THREE from 'three'
import { MOON_BODY } from '@/core/bodies'
import { VON_KARMAN_SITE } from '@/core/lunar/lunarConstants'
import { lunarRandom } from '@/core/lunar/lunarTerrain'
import { LUNAR_HORIZON_EDGE_M } from './lunarSurface'

/** Periodic impact relief. RG stores signed tangent slopes, B stores ejecta and soil albedo. */
export function createImpactAtlas(): THREE.DataTexture {
  const size = 1024, mask = size - 1
  const random = lunarRandom(0x434532)
  const relief = new Float32Array(size * size), soil = new Float32Array(relief.length)
  for (let i = 0; i < relief.length; i++) soil[i] = 0.48 + 0.09 * random()
  // Fractured highlands and subdued basalt plains between the impacts. Each lattice wraps
  // exactly on the atlas edge, including its finite-difference normal.
  for (const step of [128, 32, 8]) {
    const side = size / step, values = Float32Array.from({ length: side * side }, () => random() - 0.5)
    for (let y = 0; y < size; y++) {
      const row = Math.floor(y / step), top = ((row + 1) % side) * side
      const fy = THREE.MathUtils.smoothstep(y % step, 0, step)
      for (let x = 0; x < size; x++) {
        const col = Math.floor(x / step), right = (col + 1) % side
        const fx = THREE.MathUtils.smoothstep(x % step, 0, step)
        const noise = THREE.MathUtils.lerp(THREE.MathUtils.lerp(values[row * side + col], values[row * side + right], fx),
          THREE.MathUtils.lerp(values[top + col], values[top + right], fx), fy)
        relief[y * size + x] += step * 0.085 * noise
        soil[y * size + x] += 0.15 * noise
      }
    }
  }
  // Old, broad bowls first. Younger impacts excavate their floors and break their rims.
  for (let i = 0; i < 4800; i++) {
    const radius = 1.6 + 98 / (1 + i * 0.18) ** 0.69
    const cx = random() * size, cy = random() * size, angle = random() * 6.28
    const freshness = 0.3 + 0.7 * random(), ellipticity = 0.88 + 0.24 * random()
    const reach = radius * 2.6
    for (let y = Math.floor(cy - reach); y <= cy + reach; y++) {
      for (let x = Math.floor(cx - reach); x <= cx + reach; x++) {
        const u = (x - cx) / radius, v = (y - cy) / radius * ellipticity
        const distance = Math.hypot(u, v)
        if (distance > 2.3) continue
        const a = Math.atan2(v, u) + angle
        const r = distance * (1 + 0.048 * Math.sin(3 * a) + 0.032 * Math.sin(7 * a))
        const p = (y & mask) * size + (x & mask)
        const bowl = Math.max(0, 1 - r * r)
        const lip = Math.exp(-((r - 1) ** 2) / 0.038)
        relief[p] += radius * freshness * (0.105 * lip - 0.24 * bowl)
        const rays = Math.max(0, Math.cos(11 * a + 1.7 * Math.sin(4 * a) + 0.55 * r)) ** 7
        soil[p] += freshness * (0.11 * lip - 0.07 * bowl + 0.21 * rays * Math.max(0, 1 - Math.abs(r - 1.24)))
      }
    }
  }
  const pixels = new Uint8Array(4 * relief.length)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = y * size + x
      const dx = relief[y * size + ((x - 1) & mask)] - relief[y * size + ((x + 1) & mask)]
      const dy = relief[((y - 1) & mask) * size + x] - relief[((y + 1) & mask) * size + x]
      pixels[4 * p] = THREE.MathUtils.clamp(128 + 64 * dx, 0, 255)
      pixels[4 * p + 1] = THREE.MathUtils.clamp(128 + 64 * dy, 0, 255)
      pixels[4 * p + 2] = Math.min(255, 255 * soil[p])
      pixels[4 * p + 3] = 255
    }
  }
  const atlas = new THREE.DataTexture(pixels, size, size)
  atlas.wrapS = atlas.wrapT = THREE.RepeatWrapping
  atlas.minFilter = THREE.LinearMipmapLinearFilter
  atlas.magFilter = THREE.LinearFilter
  atlas.generateMipmaps = true
  atlas.anisotropy = 4
  atlas.needsUpdate = true
  return atlas
}

export function createHighlandMaterial(regolith: THREE.MeshStandardMaterial, atlas: THREE.DataTexture) {
  const material = regolith.clone()
  material.onBeforeCompile = (shader, renderer) => {
    regolith.onBeforeCompile(shader, renderer)
    shader.uniforms.impactAtlas = { value: atlas }
    const lat = THREE.MathUtils.degToRad(VON_KARMAN_SITE.latitudeDeg)
    const lon = THREE.MathUtils.degToRad(VON_KARMAN_SITE.longitudeDeg)
    // Earth-facing direction in the landing site's east, up, south frame.
    shader.uniforms.nearSide = { value: new THREE.Vector3(-Math.sin(lon), Math.cos(lat) * Math.cos(lon), Math.sin(lat) * Math.cos(lon)) }
    // Large clip coordinates can lose edge triangles on software GL. Homogeneous
    // rescaling leaves the projection intact. Undo it for the surface and log depth.
    shader.vertexShader = 'varying vec4 lunarVertex;\n' + shader.vertexShader.replace('#include <logdepthbuf_vertex>', `
      #include <logdepthbuf_vertex>
      float clipScale = max(1., abs(gl_Position.w) / 4096.);
      gl_Position /= clipScale;
      lunarVertex = vec4(position, 1.) / clipScale;
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        vFragDepth /= clipScale;
      #endif
    `)
    shader.fragmentShader = `
      varying vec4 lunarVertex;
      uniform sampler2D impactAtlas;
      uniform vec3 nearSide;
      // Transform each signed slope back to the common lunar frame before blending.
      vec4 triplanarImpact(vec3 p, vec3 w) {
        vec3 x = texture2D(impactAtlas, p.yz).rgb;
        vec3 y = texture2D(impactAtlas, p.xz).rgb;
        vec3 z = texture2D(impactAtlas, p.xy).rgb;
        x.rg -= 128./255.;
        y.rg -= 128./255.;
        z.rg -= 128./255.;
        vec3 slope = w.x * vec3(0., x.rg) + w.y * vec3(y.r, 0., y.g) + w.z * vec3(z.rg, 0.);
        return vec4(slope, dot(w, vec3(x.b, y.b, z.b)));
      }
    ` + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace('#include <logdepthbuf_fragment>', `
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        gl_FragDepth = vIsPerspective == 0. ? gl_FragCoord.z : log2(vFragDepth / lunarVertex.w) * logDepthBufFC * .5;
      #endif
    `).replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 lunarPosition = lunarVertex.xyz / lunarVertex.w;
      const float lunarRadius = ${MOON_BODY.equatorialRadius.toFixed(1)};
      vec3 radial = normalize(lunarPosition - vec3(0., -lunarRadius, 0.));
      vec3 w = radial * radial;
      w *= w;
      w /= dot(w, vec3(1.));
      vec3 p = radial * lunarRadius;
      vec4 basins = triplanarImpact(p / 2480000. + vec3(.25,.54,.84), w);
      vec4 old = triplanarImpact(p / 621000. + vec3(.32,.57,.14), w);
      vec4 mid = triplanarImpact(p / 127000. + vec3(.18,.81,.33), w);
      vec4 young = triplanarImpact(p / 17700. + vec3(.73,.21,.49), w);
      float maria = smoothstep(-.24, .75, dot(radial, nearSide))
                  * (1. - smoothstep(.455, .56, basins.a * .75 + old.a * .25));
      float albedo = mix(.49, .19, maria) * dot(vec4(basins.a, old.a, mid.a, young.a), vec4(.5,.39,.24,.13));
      vec3 rock = vec3(1.03, 1., .96) * albedo;
      // Chord length, unlike the tangent projection, never goes back to zero at the antipode.
      float distanceM = length(lunarPosition);
      float blend = smoothstep(1400., 10000., distanceM);
      vec2 lunarXY = vec2(lunarPosition.x, -lunarPosition.z);
      vec3 fines = texture2D(impactAtlas, lunarXY / 670. + vec2(.49,.31)).rgb;
      float apron = smoothstep(600., 3100., distanceM);
      diffuseColor.rgb = mix(diffuseColor.rgb * (1. + apron * (fines.b - .53)), rock, blend);
    `).replace('#include <lights_physical_fragment>', `
      vec3 slope = (.92 * basins.xyz + 1.45 * old.xyz + 1.2 * mid.xyz + .9 * young.xyz) * (1. - .6 * maria);
      vec3 reliefNormal = normalize(radial + slope - radial * dot(radial, slope));
      vec3 localNormal = mix(normal, normalize(tbn * vec3((fines.rg - 128./255.) * .65, 1.)), apron);
      vec3 globalNormal = mat3(viewMatrix) * reliefNormal;
      normal = blend == 1. ? globalNormal : normalize(mix(localNormal, globalNormal, blend));
      // Soft Earthshine reveals relief on the Earth-facing night side of the transfer.
      float earthshine = max(0., dot(reliefNormal, nearSide)) * smoothstep(0., .4, dot(radial, nearSide));
      totalEmissiveRadiance += blend * rock * vec3(.12, .15, .20) * earthshine;
      #include <lights_physical_fragment>
    `)
  }
  return material
}

/** Join the actual DEM perimeter to geodesic rings. All vertices use tangent-origin metres,
 * so a float32 translation by the lunar radius never rounds off the sub-metre seam. */
export function createHorizonGeometry(horizon?: THREE.BufferGeometry) {
  const radius = MOON_BODY.equatorialRadius
  const edge = new Map<string, { x: number; y: number; z: number; color: THREE.Color; normal: THREE.Vector3 }>()
  if (horizon) {
    const p = horizon.getAttribute('position'), c = horizon.getAttribute('color'), n = horizon.getAttribute('normal')
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      if (Math.max(Math.abs(x), Math.abs(z)) !== LUNAR_HORIZON_EDGE_M) continue
      edge.set(x + ',' + z, { x, y: p.getY(i), z, color: new THREE.Color().fromBufferAttribute(c, i),
        normal: new THREE.Vector3(n.getX(i), n.getY(i), n.getZ(i)) })
    }
  }
  const boundary = [...edge.values()].sort((a, b) => Math.atan2(-a.z, a.x) - Math.atan2(-b.z, b.x))
  const count = boundary.length || 384
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = []
  const distances = [0, 20, 60, 140, 340, 800, 1800, 4000, 8000, 14000]
  for (let d = 22000; d < Math.PI * radius; d += d < 850000 ? 7500 : 48000) distances.push(d)
  distances.push(Math.PI * radius)
  for (const [row, d] of distances.entries()) {
    for (let i = 0; i < count; i++) {
      const b = boundary[i], uniform = -Math.PI + i * 2 * Math.PI / count
      const a = THREE.MathUtils.lerp(b ? Math.atan2(-b.z, b.x) : uniform, uniform, THREE.MathUtils.smoothstep(d, 0, 14000))
      const start = b ? Math.hypot(b.x, b.z) : 0
      const t = Math.min(Math.PI, Math.asin(start / radius) + d / radius)
      const r = radius * Math.sin(t), cx = Math.cos(a), sz = -Math.sin(a)
      let x = r * cx, y = -2 * radius * Math.sin(t / 2) ** 2, z = r * sz
      const n = new THREE.Vector3(Math.sin(t) * cx, Math.cos(t), Math.sin(t) * sz)
      if (b && d < 1800) {
        const fade = 1 - THREE.MathUtils.smoothstep(d, 0, 1800)
        const grade = -(b.normal.x * cx + b.normal.z * sz) / b.normal.y
        y += fade * (b.y + start ** 2 / (2 * radius) + grade * d * Math.exp(-d / 120))
        n.lerp(b.normal, Math.exp(-d / 160)).normalize()
        if (!row) { x = b.x; y = b.y; z = b.z }
      }
      positions.push(x, y, z)
      normals.push(n.x, n.y, n.z)
      const fade = THREE.MathUtils.smoothstep(d, 0, 100)
      colors.push(THREE.MathUtils.lerp(b?.color.r ?? 0.36, 0.36, fade), THREE.MathUtils.lerp(b?.color.g ?? 0.35, 0.35, fade),
        THREE.MathUtils.lerp(b?.color.b ?? 0.33, 0.33, fade))
      uvs.push(x / 4, -z / 4)
      if (row) {
        const k = row * count + i, next = row * count + (i + 1) % count
        indices.push(k - count, k, next, k - count, next, next - count)
      }
    }
  }
  return new THREE.BufferGeometry().setIndex(indices)
    .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    .setAttribute('surfaceDetail', new THREE.BufferAttribute(new Float32Array(uvs.length), 2))
}
