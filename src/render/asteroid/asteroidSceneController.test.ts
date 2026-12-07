import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid'
import { Q, V } from '@/core/math'
import type { AsteroidActuatorState, ProbeDerivedState, ProbeState } from '@/core/asteroid/types'
import { ShadowRig } from '../shadowRig'
import { aciToThreeVec3 } from './coords'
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
      fillIntensity: 0.025, environmentIntensity: 0.035,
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
})
