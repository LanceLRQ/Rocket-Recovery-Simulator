import * as THREE from 'three'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { HO3_INITIAL_STATES } from '@/core/asteroid/ho3Constants'
import { TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { aciToThreeVec3, threeToAciVec3 } from './coords'
import { Tianwen2Model } from './tianwen2Model'

const state = { t: 9.5, r: V.create(21.6, -5.3, 4.1), q: Q.fromAxisAngle(V.normalize(V.create(4, -2, 3)), 1.9) }
const base = { solarArrayGimbalRad: 0, boomCompressionM: 0, contactForceN: 0 }
const off = { thrusterDuty: Array<number>(16).fill(0) }
const world = (body: Parameters<typeof Q.rotate>[1]) => aciToThreeVec3(V.add(state.r, Q.rotate(state.q, body)))

describe('Tianwen2Model', () => {
  let model: Tianwen2Model
  beforeAll(() => { model = new Tianwen2Model() })
  afterAll(() => model.dispose())
  const mesh = (name: string) => model.object.getObjectByName(name) as THREE.Mesh

  it.each([0,0.18,0.45])('压缩 %s m 后，实际裙边底面和物理接触点共面', compression => {
    model.update(state, { ...base, boomCompressionM: compression }, off)
    expect(model.getSamplerTipWorld().distanceTo(world(V.create(0,0,-2.4+compression)))).toBeLessThan(1e-9)
    const skirt = mesh('sampler-skirt')
    const vertices = skirt.geometry.getAttribute('position')
    const inBody = Array.from({length: vertices.count}, (_, i) => {
      const point = skirt.localToWorld(new THREE.Vector3().fromBufferAttribute(vertices, i))
      return Q.rotateInverse(state.q, V.sub(threeToAciVec3(point), state.r))
    })
    expect(Math.min(...inBody.map(p => p.z))).toBeCloseTo(-2.4+compression, 9)
    const scissors = mesh('four-stage-scissor-links') as THREE.InstancedMesh
    expect(scissors.count).toBe(32)
    const bar = new THREE.Matrix4()
    scissors.getMatrixAt(0,bar)
    const deltaY = new THREE.Vector3(0,0.39,0).transformDirection(bar).y*0.39
    expect(deltaY*4).toBeCloseTo(2.4-compression-0.82-0.22, 6)
  })

  it.each([-0.87,0,1.26])('翼盘顶点与物理 gimbal=%s 的刚体变换一致', gimbal => {
    model.update(state, { ...base, solarArrayGimbalRad: gimbal }, off)
    for (const side of [-1,1]) {
      const disc = mesh('solar-fan-'+side)
      expect(disc.getWorldPosition(new THREE.Vector3()).distanceTo(world(V.create(0,side*4.6,0)))).toBeLessThan(1e-9)
      const vertices = disc.geometry.getAttribute('position'), uvs = disc.geometry.getAttribute('uv')
      expect(vertices.count).toBe(12) // 圆心、10 个顶点与闭合点
      for (let i = 1; i <= 10; i++) {
        const u = (uvs.getY(i)-0.5)*5.8, v = -(uvs.getX(i)-0.5)*5.8
        const expected = world(V.create(u*Math.cos(gimbal), side*4.6+v, -u*Math.sin(gimbal)))
        const actual = disc.localToWorld(new THREE.Vector3().fromBufferAttribute(vertices,i))
        expect(actual.distanceTo(expected)).toBeLessThan(1e-6)
      }
    }
    const a = mesh('solar-fan-1'), b = mesh('solar-fan--1')
    expect(a.localToWorld(new THREE.Vector3(0,0,-2.9)).distanceTo(b.localToWorld(new THREE.Vector3(0,0,2.9)))).toBeCloseTo(15,9)
  })

  it('16 个喷口唇缘、流向和逐喷口占空比与规格一致', () => {
    const thrusterDuty = Array.from({length:16}, (_,i) => i % 4 / 3)
    model.update(state,base,{thrusterDuty})
    TIANWEN2_SPEC.thrusters.forEach((thruster,i) => {
      const nozzle = mesh('thruster-'+i), plume = mesh('plume-'+i)
      const center = nozzle.getWorldPosition(new THREE.Vector3())
      expect(center.distanceTo(world(thruster.positionBodyM))).toBeLessThan(1e-9)
      const exhaust = nozzle.localToWorld(new THREE.Vector3(0,1,0)).sub(center)
      expect(exhaust.distanceTo(aciToThreeVec3(Q.rotate(state.q,V.negate(thruster.directionBody))))).toBeLessThan(1e-9)
      expect(plume.visible).toBe(thrusterDuty[i] > 0)
      expect(plume.scale.y).toBe(thrusterDuty[i])
      expect(plume.castShadow).toBe(false)
      expect((plume.material as THREE.Material).blending).toBe(THREE.AdditiveBlending)
    })
  })

  it.each([0, TIANWEN2_SPEC.boomStrokeM])('压缩 %s m 时监视相机沿镜筒固定光轴拍到完整裙边', compression => {
    model.update(state, { ...base, boomCompressionM: compression }, off)
    const pose = model.getSamplerCameraPose()
    expect(pose.position.distanceTo(world(V.create(0.95,0.55,-0.75)))).toBeLessThan(1e-9)
    const barrel = mesh('sampler-baffle')
    const opticalAxis = barrel.localToWorld(new THREE.Vector3(0, 1, 0)).sub(pose.position).normalize()
    expect(pose.target.clone().sub(pose.position).normalize().distanceTo(opticalAxis)).toBeLessThan(1e-9)
    const camera = new THREE.PerspectiveCamera(52, 4/3, 0.02, 2000)
    camera.position.copy(pose.position)
    camera.up.copy(pose.up)
    camera.lookAt(pose.target)
    camera.updateMatrixWorld()
    const skirt = mesh('sampler-skirt')
    const vertices = skirt.geometry.getAttribute('position')
    const bounds = new THREE.Box3()
    for (let i = 0; i < vertices.count; i++) {
      bounds.expandByPoint(skirt.localToWorld(new THREE.Vector3().fromBufferAttribute(vertices, i)).project(camera))
    }
    const clipVolume = new THREE.Box3(new THREE.Vector3(-1,-1,-1), new THREE.Vector3(1,1,1))
    expect(clipVolume.containsBox(bounds)).toBe(true)
    expect(bounds.max.x - bounds.min.x).toBeGreaterThan(0.25)
  })

  it('导航镜头与采样轴平行，自拍镜头近处无遮挡', () => {
    model.update(state, base, off)
    const nav = model.getNavCameraPose()
    expect(nav.target.clone().sub(nav.position).distanceTo(aciToThreeVec3(Q.rotate(state.q,V.create(0,0,-1))))).toBeLessThan(1e-9)
    const selfie = model.getSelfieCameraPose()
    model.object.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(selfie.position,selfie.target.clone().sub(selfie.position).normalize(),0.02,1)
    expect(ray.intersectObject(model.object).filter(hit => hit.object instanceof THREE.Mesh && hit.object.visible)).toHaveLength(0)
  })

  it.each(Object.entries(HO3_INITIAL_STATES))('%s 自拍画幅包含小行星、返回舱、国旗和高增益天线', (_, initial) => {
    const r = initial.probePosInertial
    model.update({r,t: 0,q: Q.fromVectors(V.create(0,0,1),r)},base,off)
    const pose = model.getSelfieCameraPose()
    const camera = new THREE.PerspectiveCamera(65,4/3,0.02,2000)
    camera.position.copy(pose.position)
    camera.up.copy(pose.up)
    camera.lookAt(pose.target)
    camera.updateMatrixWorld()
    const visible = new THREE.Frustum().setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse))
    for (const name of ['return-capsule','national-flag','high-gain-reflector','solar-fan--1']) {
      const item = mesh(name)
      item.updateWorldMatrix(true,false)
      expect(visible.intersectsObject(item),name).toBe(true)
    }
    expect(visible.containsPoint(new THREE.Vector3())).toBe(true)
  })

  it('触地微尘以仿真时间可重现，离地后关闭', () => {
    const cloud = model.object.getObjectByName('sample-ejecta') as THREE.Points
    const positions = cloud.geometry.getAttribute('position')
    model.update(state,{...base,contactForceN: 2},off)
    expect(cloud.visible).toBe(true)
    const initial = positions.array.slice()
    model.update({...state,t: state.t+0.4},{...base,contactForceN: 2},off)
    expect(positions.array).not.toEqual(initial)
    model.update(state,{...base,contactForceN: 2},off)
    expect(positions.array).toEqual(initial)
    model.update(state,{...base,contactForceN: 1},off)
    expect(cloud.visible).toBe(false)
  })
})
