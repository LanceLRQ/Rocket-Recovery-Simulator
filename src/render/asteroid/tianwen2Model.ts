import * as THREE from 'three'
import type { AsteroidActuatorState, ProbeDerivedState, ProbeState } from '@/core/asteroid/types'
import { TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { mergeAll, pipeGeometry } from '../structureGeometry'
import { hash2 } from '../textures'
import { createFlagTexture, createMliFoilTextures, createSolarFanTexture } from './asteroidTextures'
import { aciQuatToThree, aciToThreeVec3, probeBodyToLocalVec3 } from './coords'

const up = new THREE.Vector3(0, 1, 0)
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const solarRadius = 2.9
const solarOffset = TIANWEN2_SPEC.solarArraySpanM / 2 - solarRadius
const samplerMountY = -0.82
const headHeight = 0.22
const linkLength = 0.39

function part(parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[],
  x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.position.set(x, y, z)
  mesh.castShadow = mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

function shell(profile: number[][], segments: number) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments)
}

export interface ProbeCameraPose {
  position: THREE.Vector3
  target: THREE.Vector3
  up: THREE.Vector3
}

/** 所有部件均以米建模，原点为物理质心。本体 +Z、+Y 分别对应局部 +Y、−Z。 */
export class Tianwen2Model {
  readonly object = new THREE.Group()
  private readonly arrayAxle = new THREE.Group()
  private readonly head = new THREE.Group()
  private readonly scratch = new THREE.Object3D()
  private readonly midSleeve: THREE.Mesh
  private readonly links: THREE.InstancedMesh
  private readonly pivots: THREE.InstancedMesh
  private readonly plumes: THREE.Mesh[] = []
  private readonly dust: THREE.Points
  private readonly grains = Array.from({length: 36}, (_, i) => ({
    angle: hash2(i, 0, 77) * Math.PI * 2, phase: hash2(i, 1, 77), speed: 0.12 + 0.15 * hash2(i, 2, 77),
  }))
  private compression = -1
  private readonly navLens = v(-0.8, -0.88, 0.48)
  private readonly samplerLens = probeBodyToLocalVec3({x: 0.95, y: 0.55, z: -0.75})
  private readonly samplerTarget = v(0, -TIANWEN2_SPEC.boomLengthM, 0)
  private readonly selfieLens = v(2.10, 4.05, 1.00)
  private readonly selfieTarget = v(0, 0.24, 0)

  constructor() {
    this.object.name = 'tianwen2'
    const foil = (tone: 'gold' | 'silver') => new THREE.MeshStandardMaterial({
      ...createMliFoilTextures(tone), metalness: 0.64, roughness: 0.39, normalScale: new THREE.Vector2(0.65, 0.65),
    })
    const gold = foil('gold'), silver = foil('silver')
    const aluminium = new THREE.MeshStandardMaterial({color: 0xaeb9c0, metalness: 0.68, roughness: 0.36})
    const graphite = new THREE.MeshStandardMaterial({color: 0x252831, metalness: 0.26, roughness: 0.69})
    const white = new THREE.MeshStandardMaterial({color: 0xeeeae0, metalness: 0.11, roughness: 0.42})
    this.buildBus(gold, silver, aluminium, graphite, white)
    this.buildArrays(aluminium, graphite)
    this.buildJets(graphite, aluminium)
    // 星载近距采样照明 LED（短程平方反比衰减，不投阴影）：避免采样臂进入探测器自身投影区时全黑不可辨。
    const samplerLamp = new THREE.PointLight(0xf3f7ff, 2.8, 7.5, 2)
    samplerLamp.name = 'sampler-led-lamp'
    samplerLamp.position.set(0.55, -1.05, 0.35)
    samplerLamp.castShadow = false
    this.object.add(samplerLamp)

    const sleeve = (parent: THREE.Group, name: string, r: number, length: number, y: number, material: THREE.Material) =>
      part(parent, name, new THREE.CylinderGeometry(r, r, length, 18), material, 0, y, 0)
    // 外筒固定，中筒半速、内杆随头部全速移动，压缩过程中始终保持套接。
    sleeve(this.object, 'boom-outer', 0.102, 0.56, samplerMountY - 0.25, aluminium)
    this.midSleeve = sleeve(this.object, 'boom-middle', 0.078, 0.57, -1.53, silver)
    sleeve(this.head, 'boom-inner', 0.053, 0.62, headHeight + 0.30, aluminium)
    this.head.name = 'sampler-tip'
    this.object.add(this.head)
    sleeve(this.head, 'sampler-drive', 0.159, 0.13, 0.157, graphite)
    sleeve(this.head, 'sampler-collar', 0.205, 0.052, 0.102, aluminium)
    const skirt = shell([[0.115,0.004],[0.241,0],[0.244,0.017],[0.218,0.061],[0.191,0.091]], 64)
    const skirtVertices = skirt.getAttribute('position')
    for (let i = 0; i < skirtVertices.count; i++) {
      const x = skirtVertices.getX(i), z = skirtVertices.getZ(i)
      const pleat = 1 + 0.035 * Math.cos(16 * Math.atan2(z, x))
      skirtVertices.setXYZ(i, x * pleat, skirtVertices.getY(i), z * pleat)
    }
    skirt.computeVertexNormals()
    part(this.head, 'sampler-skirt', skirt, silver)
    this.links = new THREE.InstancedMesh(new THREE.BoxGeometry(0.025, linkLength, 0.014), graphite, 32)
    this.links.name = 'four-stage-scissor-links'
    this.pivots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.019, 8, 6), aluminium, 16)
    for (const mesh of [this.links, this.pivots]) {
      mesh.castShadow = mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      this.object.add(mesh)
    }
    this.setCompression(0)

    const dustGeometry = new THREE.BufferGeometry()
    dustGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(this.grains.length * 3), 3)
      .setUsage(THREE.DynamicDrawUsage))
    dustGeometry.boundingSphere = new THREE.Sphere(v(0, 0, 0), 1.4)
    this.dust = new THREE.Points(dustGeometry, new THREE.PointsMaterial({color: 0xc5b6a6, size: 0.013,
      transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false}))
    this.dust.name = 'sample-ejecta'
    this.dust.visible = false
    this.head.add(this.dust)
  }

  private buildBus(gold: THREE.Material, silver: THREE.Material, aluminium: THREE.Material,
    graphite: THREE.Material, white: THREE.Material) {
    const bus = this.object
    // 八条棱切去箱角，八侧铺金箔，顶底仪器板铺银箔。
    const rim = [[0.77,0.9],[-0.77,0.9],[-0.95,0.72],[-0.95,-0.72],[-0.77,-0.9],[0.77,-0.9],[0.95,-0.72],[0.95,0.72]]
    const shape = new THREE.Shape(rim.map(([x,z]) => new THREE.Vector2(x, -z)))
    const hull = new THREE.ExtrudeGeometry(shape, {depth: 1.80, bevelEnabled: false}).rotateX(-Math.PI / 2)
    part(bus, 'octagonal-avionics-bus', hull, [silver, gold], 0, -0.75, 0)
    const frame: THREE.BufferGeometry[] = []
    const tube = (a: THREE.Vector3, b: THREE.Vector3, r: number) => frame.push(pipeGeometry(a, b, r))
    for (let i = 0; i < rim.length; i++) {
      const [x,z] = rim[i], [nx,nz] = rim[(i + 1) % rim.length]
      tube(v(x,-0.75,z), v(x,1.05,z), 0.022)
      for (const y of [-0.75,1.05]) tube(v(x,y,z), v(nx,y,nz), 0.024)
    }
    // 黑色蜂窝散热板与一侧银色安装面。
    part(bus, 'instrument-pallet', new THREE.BoxGeometry(0.94, 0.73, 0.038), silver, -0.13, 0.42, -0.906)
    part(bus, 'radiator', new THREE.BoxGeometry(1.16,0.78,0.045), graphite, 0,0.09,0.906)
    const grooves: number[] = []
    const radius = 0.050
    for (let col = 0; col < 13; col++) for (let row = 0; row < 8; row++) {
      const cx = (col - 6) * 1.5 * radius, cy = (row - 3.5 + (col % 2) / 2) * Math.sqrt(3) * radius + 0.07
      for (let i = 0; i < 6; i++) {
        for (const k of [i, i+1]) grooves.push(cx + radius * Math.cos(k*Math.PI/3), cy + radius * Math.sin(k*Math.PI/3), 0.930)
      }
    }
    const honeycomb = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(grooves, 3))
    bus.add(new THREE.LineSegments(honeycomb, new THREE.LineBasicMaterial({color: 0x424852})))
    const flag = new THREE.MeshStandardMaterial({map: createFlagTexture(), roughness: 0.53, metalness: 0.08})
    part(bus, 'flag-plaque', new THREE.BoxGeometry(0.028,0.42,0.62), aluminium, 0.96,0.31,0.12)
    part(bus, 'national-flag', new THREE.PlaneGeometry(0.60,0.40).rotateY(Math.PI/2), flag, 0.977,0.31,0.12)

    // 大底球冠从底部极点过渡到肩部，单锥后体收至暗色圆口盖。
    const capsule = new THREE.Group()
    capsule.position.set(0.56,1.03,-0.19)
    capsule.rotation.z = -0.17
    bus.add(capsule)
    const cap: number[][] = Array.from({length: 11}, (_, i) => {
      const a = 0.88*i/10
      return [0.69*Math.sin(a), 0.69*(1-Math.cos(a))]
    })
    part(capsule, 'return-capsule', shell([...cap,[0.535,0.27],[0.499,0.32],[0.205,0.68],[0.175,0.69],[0,0.69]], 48), white)
    part(capsule, 'capsule-separation-band', shell([[0.533,0.245],[0.54,0.25],[0.538,0.268]],48), aluminium)
    part(capsule, 'capsule-hatch', new THREE.CylinderGeometry(0.171,0.18,0.027,32), graphite, 0,0.697,0)
    const antenna = new THREE.Group()
    antenna.position.set(-0.40,1.12,0.24)
    antenna.rotation.z = -0.34
    antenna.rotation.x = 0.31
    bus.add(antenna)
    const dish: number[][] = Array.from({length: 14}, (_, i) => {
      const r = 0.84*i/13
      return [r,0.13+0.34*r*r]
    })
    const dishShell = [...dish, ...dish.slice().reverse().map(([r,y]) => [r, y+0.016])]
    part(antenna, 'high-gain-reflector', shell(dishShell,64), graphite)
    part(antenna, 'dish-gimbal', new THREE.CylinderGeometry(0.13,0.19,0.29,18), aluminium)
    const tripod = [0,1,2].map(i => pipeGeometry(v(0.75*Math.cos(2*Math.PI*i/3),0.34,0.75*Math.sin(2*Math.PI*i/3)),v(0,0.84,0),0.014))
    part(antenna, 'feed-tripod', mergeAll(tripod), aluminium)
    part(antenna, 'subreflector', new THREE.ConeGeometry(0.113,0.081,20), graphite,0,0.835,0)
    // 四条收拢的缓冲腿沿棱保持折叠，杆脚留在采样头接触面以上。
    const feet: THREE.BufferGeometry[] = []
    for (const sx of [-1,1]) for (const sz of [-1,1]) {
      const knee = v(sx*1.0,-0.60,sz*0.72), toe = v(sx*0.64,-0.93,sz*0.64)
      tube(v(sx*0.89,-0.26,sz*0.70), knee, 0.036)
      tube(knee,toe,0.026)
      feet.push(new THREE.CylinderGeometry(0.084,0.100,0.043,10).translate(toe.x,toe.y,toe.z))
    }
    part(bus,'stowed-footpads',mergeAll(feet),graphite)
    const dipoles = [-1,1].map(s => pipeGeometry(v(-0.86,0.51,s*0.67),v(-2.33,0.61,s*1.05),0.012))
    part(bus, 'radar-dipoles', mergeAll(dipoles), white)
    const mastElbow = v(2.70,3.65,1.55)
    tube(v(0.83,0.72,0.55), mastElbow, 0.021)
    tube(mastElbow, this.selfieLens.clone().add(v(0.07,0.13,0.04)), 0.021)
    tube(v(0.79,0.88,0.39), v(0.83,0.72,0.55).lerp(mastElbow,0.27),0.013)
    part(bus,'aluminium-frame-and-mast',mergeAll(frame),aluminium)
    const glass = new THREE.MeshStandardMaterial({color: 0x0c2033, metalness: 0.38, roughness: 0.14})
    // 局部光轴从镜筒后部指向开口；镜头和机位共用同一位置。
    for (const [name,lens,look,r] of [
      ['nav', this.navLens, this.navLens.clone().sub(up), 0.092],
      ['sampler', this.samplerLens, this.samplerTarget, 0.054],
      ['selfie',this.selfieLens,this.selfieTarget,0.044],
      ['star-tracker', v(-0.74,0.84,-0.94),v(-1.02,1.18,-1.33),0.084],
    ] as const) {
      const imager = new THREE.Group()
      imager.position.copy(lens)
      imager.quaternion.setFromUnitVectors(up, look.clone().sub(lens).normalize())
      bus.add(imager)
      part(imager,name+'-baffle',shell([[r*0.65,-0.18],[r,-0.024],[r,0],[r*0.85,0],[r*0.62,-0.07]],16),gold)
      part(imager,name+'-lens',new THREE.CylinderGeometry(r*0.68,r*0.68,0.01,18),glass,0,-0.064,0)
    }
  }

  private buildArrays(aluminium: THREE.Material, graphite: THREE.Material) {
    this.arrayAxle.name = 'solar-array-axle'
    this.object.add(this.arrayAxle)
    const solar = new THREE.MeshStandardMaterial({map: createSolarFanTexture(), side: THREE.DoubleSide,
      metalness: 0.34, roughness: 0.46})
    // 纹理 +U 与正十边形第一个顶点对齐，并把该顶点转到展向，保证两最远翼尖间距 15 m。
    const fan = new THREE.CircleGeometry(solarRadius, 10).rotateX(-Math.PI/2).rotateY(-Math.PI/2)
    const truss: THREE.BufferGeometry[] = []
    for (const side of [-1,1]) {
      part(this.arrayAxle, 'solar-fan-'+side, fan, solar, 0,0,-side*solarOffset)
      part(this.arrayAxle, 'solar-hub-'+side, new THREE.CylinderGeometry(0.215,0.215,0.085,24), graphite,0,0,-side*solarOffset)
      const rail = (k: number,j: number) => v(0.105*Math.cos(k*2*Math.PI/3),-0.087+0.095*Math.sin(k*2*Math.PI/3),
        -side*(0.88+j*(solarOffset-0.88)/7))
      for (let k = 0; k < 3; k++) {
        truss.push(pipeGeometry(rail(k,0),rail(k,7),0.021))
        for (let j = 0; j < 7; j++) truss.push(pipeGeometry(rail(k,j),rail((k+1)%3,j+1),0.012))
      }
    }
    part(this.arrayAxle,'deployment-trusses',mergeAll(truss),aluminium)
  }

  private buildJets(graphite: THREE.Material, aluminium: THREE.Material) {
    // 喷口唇缘平面为安装点，局部 +Y 表示废气流向。
    const bell = shell([[0.022,-0.115],[0.025,-0.075],[0.045,-0.035],[0.058,0],[0.052,0],[0.019,-0.066]],16)
    const plume = shell([[0.049,0],[0.074,0.09],[0.098,0.25],[0.115,0.44],[0.126,0.62]],16)
    const colors: number[] = []
    const positions = plume.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const glow = (1 - Math.min(1,positions.getY(i)/0.62)) ** 2
      colors.push(0.42*glow,0.69*glow,glow)
    }
    plume.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
    const gas = new THREE.MeshBasicMaterial({vertexColors: true, transparent: true, opacity: 0.32,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide})
    const mounts: THREE.BufferGeometry[] = []
    TIANWEN2_SPEC.thrusters.forEach((jet, i) => {
      const nozzle = part(this.object,'thruster-'+i,bell,graphite)
      probeBodyToLocalVec3(jet.positionBodyM,nozzle.position)
      const exhaustAxis = probeBodyToLocalVec3(jet.directionBody).negate()
      nozzle.quaternion.setFromUnitVectors(up, exhaustAxis)
      const throat = nozzle.position.clone().addScaledVector(exhaustAxis, -0.106)
      const base = throat.clone().clamp(v(-0.84,-0.74,-0.73),v(0.84,1.04,0.73))
      mounts.push(pipeGeometry(base, throat, 0.032))
      const exhaust = part(nozzle,'plume-'+i,plume,gas)
      exhaust.castShadow = exhaust.receiveShadow = exhaust.visible = false
      this.plumes.push(exhaust)
    })
    part(this.object, 'thruster-mounts', mergeAll(mounts), aluminium)
  }

  private setCompression(value: number) {
    const s = THREE.MathUtils.clamp(value,0,TIANWEN2_SPEC.boomStrokeM)
    if (s === this.compression) return
    this.compression = s
    this.head.position.y = -TIANWEN2_SPEC.boomLengthM+s
    this.midSleeve.position.y = -1.53+s/2
    const pitch = (samplerMountY-this.head.position.y-headHeight)/4
    const width = Math.sqrt(linkLength**2-pitch**2)
    const transform = this.scratch
    let bar = 0, pin = 0
    for (let face = 0; face < 4; face++) {
      const azimuth = face*Math.PI/2
      const radial = v(Math.cos(azimuth),0,Math.sin(azimuth))
      for (let stage = 0; stage < 4; stage++) {
        transform.position.set(0.14*Math.cos(azimuth),samplerMountY-(stage+0.5)*pitch,0.14*Math.sin(azimuth))
        transform.quaternion.identity()
        transform.updateMatrix()
        this.pivots.setMatrixAt(pin++, transform.matrix)
        for (const sign of [-1,1]) {
          const angle = sign*Math.atan2(width,pitch)
          transform.quaternion.setFromAxisAngle(radial,angle)
          transform.updateMatrix()
          this.links.setMatrixAt(bar++,transform.matrix)
        }
      }
    }
    for (const mesh of [this.links,this.pivots]) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
    }
  }

  update(state: Pick<ProbeState,'t'|'r'|'q'>,
    derived: Pick<ProbeDerivedState,'boomCompressionM'|'solarArrayGimbalRad'|'contactForceN'>,
    actuator: Pick<AsteroidActuatorState,'thrusterDuty'>): void {
    aciToThreeVec3(state.r,this.object.position)
    aciQuatToThree(state.q,this.object.quaternion)
    // BODY +Y = 局部 −Z：翼面上的 +X 分量转至 (cos g, −sin g, 0)。
    this.arrayAxle.rotation.z = -derived.solarArrayGimbalRad
    this.setCompression(derived.boomCompressionM)
    this.plumes.forEach((mesh,i) => {
      const duty = actuator.thrusterDuty[i] ?? 0
      mesh.visible = duty > 0
      mesh.scale.set(0.6+0.4*duty, duty, 0.6+0.4*duty)
    })
    this.dust.visible = derived.contactForceN > 1
    if (this.dust.visible) {
      const positions = this.dust.geometry.getAttribute('position')
      this.grains.forEach(({angle,phase,speed},i) => {
        const age = 3*THREE.MathUtils.euclideanModulo(state.t/3+phase,1)
        const r = 0.24+speed*age
        positions.setXYZ(i,r*Math.cos(angle),0.009+age*(0.13-0.012*age),r*Math.sin(angle))
      })
      positions.needsUpdate = true
    }
  }

  getSamplerTipWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.head.getWorldPosition(out)
  }

  private cameraPose(position: THREE.Vector3, target: THREE.Vector3, localUp: THREE.Vector3): ProbeCameraPose {
    return {position: this.object.localToWorld(position.clone()), target: this.object.localToWorld(target.clone()),
      up: localUp.clone().transformDirection(this.object.matrixWorld)}
  }

  getNavCameraPose(): ProbeCameraPose {
    return this.cameraPose(this.navLens,this.navLens.clone().sub(up),v(0,0,-1))
  }

  getSamplerCameraPose(): ProbeCameraPose {
    return this.cameraPose(this.samplerLens, this.samplerTarget, up)
  }

  getSelfieCameraPose(): ProbeCameraPose {
    return this.cameraPose(this.selfieLens,this.selfieTarget,up)
  }

  dispose(): void {
    const resources = new Set<{dispose(): void}>()
    this.object.traverse(obj => {
      if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.LineSegments)) return
      if (obj instanceof THREE.InstancedMesh) resources.add(obj)
      resources.add(obj.geometry)
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        resources.add(mat)
        for (const value of Object.values(mat)) if (value instanceof THREE.Texture) resources.add(value)
      }
    })
    for (const item of resources) item.dispose()
    this.object.clear()
    this.object.removeFromParent()
  }
}
