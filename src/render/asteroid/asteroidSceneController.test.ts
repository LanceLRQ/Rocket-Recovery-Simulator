import * as THREE from 'three'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { getHo3RehearsalFrames, HO3_PHYSICAL, HO3_SAMPLING_SITE, sampleRehearsalAt } from '@/core/asteroid'
import { Q, V } from '@/core/math'
import type { AsteroidActuatorState, ProbeDerivedState, ProbeState } from '@/core/asteroid/types'
import { ShadowRig } from '../shadowRig'
import { aciQuatToThree, aciToThreeVec3, threeToAciVec3 } from './coords'
import { AsteroidSceneController, getNavCameraHudTelemetry } from './asteroidSceneController'

const site = HO3_SAMPLING_SITE
const state: ProbeState = {
  r: V.add(site.positionBody, V.scale(site.normalBody, 2.3)), q: Q.fromVectors(V.create(0, 0, 1), site.normalBody),
  t: 25, v: V.zero(), w: V.zero(), mProp: 80, phase: 'SAMPLING_CONTACT',
  asteroidQ: Q.identity(), asteroidOmegaBody: V.zero(), sampleMassG: 0,
}
const derived: ProbeDerivedState = {
  rangeToComM: V.length(state.r), surfaceAltitudeM: 2.3, samplerClearanceM: -0.1,
  solarArrayMinClearanceM: 1, busMinClearanceM: 1, inertialSpeedMs: 0, surfaceRelVelocityInertial: V.zero(),
  radialSpeedMs: 0, lateralSlipMs: 0, tipNormalSpeedMs: 0, tipSlipMs: 0,
  sitePosInertial: site.positionBody, siteNormalInertial: site.normalBody, tiltAngleRad: 0,
  solarPhaseDeg: 30, solarArrayGimbalRad: 0.25, massKg: 1710, contactForceN: 100, boomCompressionM: 0.1,
  sampleMassG: 0, gravityAccelInertial: V.zero(), srpAccelInertial: V.zero(), gravityAccelMs2: 0, srpAccelMs2: 0,
  asteroid: { q: Q.identity(), omegaBody: V.zero(), omegaInertial: V.zero(), alphaInertial: V.zero(),
    spinRateDegMin: 8.2, nutationAngleDeg: 62, kineticEnergy: 1, angularMomentumNorm: 1 },
}
const actuator: AsteroidActuatorState = { thrusterDuty: Array(16).fill(0), thrustBodyN: V.zero(),
  torqueBodyNm: V.zero(), firing: false, massFlowKgS: 0, saturated: false }

describe('深空控制器', () => {
  it('在两个视口渲染前同步星场，并把 2048² 阴影的焦点放在接触区', () => {
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const shadowRig = new ShadowRig(sun, aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial))
    const context = {
      scene, sun, shadowRig, renderer: { shadowMap: {} } as THREE.WebGLRenderer,
      setLightingProfile: vi.fn(), dispose: vi.fn(), resize: vi.fn(),
      setNightMode: vi.fn(), setQuality: vi.fn(), steelEnvironment: vi.fn(),
    }
    const pipeline = { setQuality: vi.fn(), renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), dispose: vi.fn() }
    const controller = new AsteroidSceneController(context, pipeline)
    expect(context.setLightingProfile).toHaveBeenCalledWith('DEEP_SPACE', {
      sunDirection: aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial), sunIntensity: 3.8,
      fillIntensity: 0.11, environmentIntensity: 0.08,
    })
    controller.setQuality('balanced')
    expect(pipeline.setQuality).toHaveBeenCalledWith('balanced')
    expect(context.setQuality).toHaveBeenCalledWith('balanced')
    controller.resize(900, 500)
    controller.setCameraMode('ASTEROID_SPLIT')
    controller.setTrajectoryFrame('BODY')
    const stars = scene.getObjectByName('deep-space-stars')!
    pipeline.renderViewport.mockImplementation((_slot: number, camera: THREE.Camera) => {
      expect(stars.position.distanceTo(camera.position)).toBeLessThan(1e-10)
    })
    controller.render(state, derived, actuator, 1 / 60)
    expect(pipeline.renderViewport).toHaveBeenCalledTimes(2)
    expect(sun.shadow.camera.right).toBe(4)
    expect(sun.shadow.normalBias).toBe(8 / 2048)
    const midpoint = controller.model.getSamplerTipWorld().lerp(aciToThreeVec3(site.positionBody), 0.5)
    expect(sun.target.position.distanceTo(midpoint)).toBeLessThan(8 / 2048)
    expect(pipeline.releaseSlotsFrom).toHaveBeenLastCalledWith(2)
    controller.renderShowcase(1)
    expect(controller.trajectory.object.visible).toBe(false)
    expect(pipeline.releaseSlotsFrom).toHaveBeenLastCalledWith(1)
    controller.render(state, derived, actuator, 0)
    expect(controller.trajectory.object.visible).toBe(true)
    expect(controller.getActiveCameras()).toHaveLength(2)
    controller.setGuidesVisible(false)
    expect(scene.getObjectByName('angular-momentum')?.visible).toBe(false)
    controller.rewindTo(0)
    controller.reset()
    controller.dispose()
    expect(scene.children).toHaveLength(0)
    expect(pipeline.dispose).toHaveBeenCalledOnce()
    expect(context.dispose).toHaveBeenCalledOnce()
  })

  it('导航遥测随仿真时间回放，12 m 边界只在近侧提示失焦', () => {
    for (const [height, setting] of [[11.99, 'F3'], [12, 'F4'], [35, 'F5'], [100, 'F6']] as const) {
      const telemetry = getNavCameraHudTelemetry(state, { ...derived, surfaceAltitudeM: height })
      expect(telemetry).toMatchObject({ frameNumber: 625, focusSetting: setting, nearDefocus: height < 12,
        rangeToComM: derived.rangeToComM, surfaceAltitudeM: height, spinRateDegMin: 8.2 })
      expect(telemetry.exposureMs).toBeGreaterThan(0)
    }
  })

  it('在同一渲染器中以实拍相机正交基出图，恢复主场景并释放两个目标', () => {
    const frame = getHo3RehearsalFrames()[0]!
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const shadowRig = new ShadowRig(sun, aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial))
    const priorTarget = new THREE.WebGLRenderTarget(1, 1)
    const targets = new Set<THREE.WebGLRenderTarget>()
    let contextTarget: THREE.WebGLRenderTarget | null = priorTarget
    const renderer = {
      shadowMap: { enabled: true }, autoClear: false,
      getRenderTarget: () => contextTarget, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (target: THREE.WebGLRenderTarget | null) => { contextTarget = target },
      render: vi.fn(),
      readRenderTargetPixels(target: THREE.WebGLRenderTarget, _x: number, _y: number,
        width: number, height: number, pixels: Uint8Array) {
        targets.add(target)
        pixels[0] = 19
        pixels[(height - 1) * width * 4] = 73
      },
    }
    const context = { scene, sun, shadowRig, renderer: renderer as unknown as THREE.WebGLRenderer,
      setLightingProfile: vi.fn(), dispose: vi.fn(), resize: vi.fn(), setNightMode: vi.fn(),
      setQuality: vi.fn(), steelEnvironment: vi.fn() }
    const pipeline = { setQuality: vi.fn(), renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), dispose: vi.fn() }
    const controller = new AsteroidSceneController(context, pipeline)
    const drawing = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: vi.fn() }
    const canvas = { isConnected: true, getClientRects: () => [1], getContext: () => drawing } as unknown as HTMLCanvasElement
    renderer.render.mockImplementationOnce((root: THREE.Scene, camera: THREE.PerspectiveCamera) => {
      expect(root).toBe(scene)
      expect(controller.model.object.visible).toBe(false)
      expect(controller.trajectory.object.visible).toBe(false)
      expect(scene.getObjectByName('deep-space-stars')!.visible).toBe(false)
      const q = Q.normalize(frame.asteroidQ)
      expect(controller.world.asteroid.quaternion.angleTo(aciQuatToThree(q))).toBeLessThan(1e-7)
      expect(camera.fov).toBeCloseTo(6.4577, 3)
      expect(camera.aspect).toBe(1)
      expect(camera.position.distanceTo(aciToThreeVec3(Q.rotate(q, frame.probeBody)))).toBeLessThan(1e-8)
      const forward = camera.getWorldDirection(new THREE.Vector3())
      expect(camera.up.dot(forward)).toBeCloseTo(0, 10)
      const toOpenCv = (v: THREE.Vector3) => Q.rotate(Q.normalize(frame.cameraQBody), Q.rotateInverse(q, threeToAciVec3(v)))
      expect(toOpenCv(forward)).toEqual({ x: expect.closeTo(0, 9), y: expect.closeTo(0, 9), z: expect.closeTo(1, 9) })
      expect(toOpenCv(camera.up)).toEqual({ x: expect.closeTo(0, 9), y: expect.closeTo(-1, 9), z: expect.closeTo(0, 9) })
    })
    controller.renderModelView(canvas, { state, frame, useReconstructedPose: true })
    controller.renderModelView(canvas, { state, frame, useReconstructedPose: true })
    expect(renderer.render).toHaveBeenCalledOnce()
    expect(drawing.putImageData.mock.calls[0]![0].data[0]).toBe(73)
    expect(contextTarget).toBe(priorTarget)
    expect(renderer.shadowMap.enabled).toBe(true)
    expect(renderer.autoClear).toBe(false)
    expect(controller.model.object.visible).toBe(true)
    expect(controller.world.asteroid.quaternion.angleTo(new THREE.Quaternion())).toBe(0)

    // 物理仿真中星体按采样面法向调姿偏离小行星质心时，对照小窗仍保持光学指向质心。
    const offAxisState: ProbeState = {
      ...state,
      r: { x: 142.255, y: -138.638, z: 221.403 },
      q: Q.fromAxisAngle({ x: 1, y: 0, z: 0 }, 1.2),
    }
    controller.model.update(offAxisState, derived, actuator)
    renderer.render.mockImplementationOnce((_root: THREE.Scene, camera: THREE.PerspectiveCamera) => {
      const toOrigin = new THREE.Vector3().sub(camera.position).normalize()
      const forward = camera.getWorldDirection(new THREE.Vector3())
      expect(forward.dot(toOrigin)).toBeGreaterThan(0.999999)
      expect(Math.abs(camera.up.dot(forward))).toBeLessThan(1e-6)
    })
    controller.renderModelView(canvas, { state: offAxisState, useReconstructedPose: false })
    expect(renderer.render).toHaveBeenCalledTimes(2)

    controller.renderTumbleInset(canvas, frame.asteroidQ, { azimuth: 0.6, elevation: 0.2 })
    expect(renderer.render).toHaveBeenCalledTimes(3)
    expect([...targets].map(target => target.width)).toEqual([256, 160])
    const disposals = [...targets].map(target => vi.fn().mockImplementation(() => expect(target.width).toBeGreaterThan(0)))
    ;[...targets].forEach((target, i) => target.addEventListener('dispose', disposals[i]!))
    controller.dispose()
    disposals.forEach(dispose => expect(dispose).toHaveBeenCalledOnce())
    expect(context.dispose).toHaveBeenCalledOnce()
    priorTarget.dispose()
  })

  it('只切换图例所选辅助线，并支持来回调整复盘轨迹分界', () => {
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const shadowRig = new ShadowRig(sun, aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial))
    const context = { scene, sun, shadowRig, renderer: { shadowMap: {} } as THREE.WebGLRenderer,
      setLightingProfile: vi.fn(), dispose: vi.fn(), resize: vi.fn(), setNightMode: vi.fn(),
      setQuality: vi.fn(), steelEnvironment: vi.fn() }
    const pipeline = { setQuality: vi.fn(), renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), dispose: vi.fn() }
    const controller = new AsteroidSceneController(context, pipeline)
    controller.setGuideVisibility({ sun: false, los: true })
    expect(scene.getObjectByName('sun-direction')?.visible).toBe(false)
    expect(scene.getObjectByName('probe-los')?.visible).toBe(true)
    expect(scene.getObjectByName('angular-momentum')?.visible).toBe(true)
    const points = [V.create(22, 0, 0), V.create(25, 0, 0), V.create(29, 0, 0)]
    controller.setReplayPath(points, points)
    controller.render(state, derived, actuator, 0, 2)
    const flown = scene.getObjectByName('replay-inertial-flown') as THREE.Line
    const upcoming = scene.getObjectByName('replay-inertial-upcoming') as THREE.Line
    expect(flown.geometry.drawRange).toEqual({ start: 0, count: 3 })
    expect(upcoming.geometry.drawRange).toEqual({ start: 2, count: 2 })
    controller.render({ ...state, t: 10 }, derived, actuator, 0, 1)
    expect(flown.geometry.drawRange).toEqual({ start: 0, count: 2 })
    expect(upcoming.geometry.drawRange).toEqual({ start: 1, count: 3 })
    expect(upcoming.geometry.getAttribute('position').getX(2)).toBe(25)
    controller.dispose()
  })

  it.each([16, 100])('512× 回放连续 100 帧，墙钟帧间隔 %i ms 时两个小窗都持续读回', wallMs => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    onTestFinished(() => clock.mockRestore())
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const shadowRig = new ShadowRig(sun, aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial))
    const readback = vi.fn()
    const context = { scene, sun, shadowRig, renderer: { shadowMap: {}, getRenderTarget: () => null,
      getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, setRenderTarget() {}, render() {},
      readRenderTargetPixels: readback } as unknown as THREE.WebGLRenderer,
      setLightingProfile: vi.fn(), dispose: vi.fn(), resize: vi.fn(),
      setNightMode: vi.fn(), setQuality: vi.fn(), steelEnvironment: vi.fn() }
    const pipeline = { setQuality: vi.fn(), renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), dispose: vi.fn() }
    const controller = new AsteroidSceneController(context, pipeline)
    onTestFinished(() => controller.dispose())
    const drawing = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }
    const canvas = () => ({ isConnected: true, getClientRects: () => [1], getContext: () => drawing }) as unknown as HTMLCanvasElement
    const model = canvas(), tumble = canvas()
    const wallDt = wallMs / 1000
    let replayTime = wallMs === 16 ? 13310 : 0
    const times = new Map([[256, [] as number[]], [160, [] as number[]]])
    for (let tick = 0; tick < 100; tick++) {
      now += wallMs
      replayTime += wallDt * 512
      const { frame, t, probeInertial, velocityInertial, asteroidQ, phaseSpan } = sampleRehearsalAt(replayTime)
      const probe = { ...state, t, r: probeInertial, v: velocityInertial, asteroidQ, phase: phaseSpan.phase }
      controller.render(probe, derived, actuator, wallDt)
      controller.renderModelView(model, { frame, state: probe, useReconstructedPose: true })
      controller.renderTumbleInset(tumble, asteroidQ, { azimuth: 0.6, elevation: 0.2 })
      if (tick > 0) expect(readback.mock.calls.length).toBeLessThanOrEqual(1)
      for (const [target] of readback.mock.calls) times.get(target.width)!.push(now)
      readback.mockClear()
    }
    for (const [width, reads] of times) {
      expect(reads.length).toBeGreaterThan(100 * wallMs / 250)
      expect(now - reads.at(-1)!).toBeLessThanOrEqual(250)
      const gaps = reads.slice(1).map((time, i) => time - reads[i]!)
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(width === 256 ? 85 : 100)
      expect(Math.max(...gaps)).toBeLessThanOrEqual(300)
    }
  })
})
