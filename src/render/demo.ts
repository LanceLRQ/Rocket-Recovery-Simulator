/**
 * 渲染层独立验证入口。
 *
 * 不依赖仿真层——自己脚本化生成一条从起飞到着陆的假轨迹（时间节点参考
 * docs/02-flight-profile.md 第 2 节的 RTLS 标称时间线，仅用于让渲染层的
 * 全部动作过一遍：姿态旋转、TVC 摆动、栅格翼展开+偏转、着陆腿展开、
 * 二级分离、羽流随大气密度变形、RCS 喷气、5 种相机模式、轨迹拖尾）。
 *
 * 由 demo.html 加载，main.ts 不受影响（阶段 2 装配点，禁止改动）。URL 参数
 * `?vehicle=SUPER_HEAVY` / `?vehicle=STARSHIP` 切到星舰基地的超重 / 飞船演示轨迹
 * （demoStarship.ts，docs/13 §6.7 外观验收）；`?t=<秒>` 从指定任务时刻开始播放，
 * `?speed=<倍速>` 设初始倍速，便于逐个时刻做截图与像素采样。
 */

import type { ActuatorState, DerivedState, EngineCount, Phase, SimConfig, VehicleState } from '@/types'
import { PHASES } from '@/types'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createRendererAsync } from './index'
import type { CameraMode, RenderSetup } from './index'
import { fakeAirDensity, sampleCurve, type Keyframe } from './demoCurves'
import { starshipDemo, superHeavyDemo, type DemoSample, type DemoScenario } from './demoStarship'

// ============================================================
// 假轨迹时间线（秒），参考 docs/02 第 2 节 RTLS 标称时间线
// ============================================================

const PHASE_START: Record<Phase, number> = {
  HYPERSONIC_ENTRY: 1e9,
  BELLY_FLOP: 1e9,
  LANDING_FLIP: 1e9,
  PRELAUNCH: -2,
  LIFTOFF: 0,
  PITCH_KICK: 10,
  GRAVITY_TURN: 20,
  BECO: Infinity,
  MECO: 150,
  HOT_STAGING: 1e9, // 猎鹰 9 号没有这两个阶段
  SEPARATION: 154,
  FLIP: 158,
  BOOSTBACK: 168,
  COAST: 224,
  ENTRY_BURN: 384,
  AERO_DESCENT: 410,
  LANDING_BURN: 458,
  LEG_DEPLOY: 472,
  TOUCHDOWN: 480,
  CATCH: 1e9,
  FAILED: 1e9, // demo 轨迹不触发失败分支
}

const TOTAL_DURATION = 484

function phaseAt(t: number): Phase {
  let current: Phase = 'PRELAUNCH'
  for (const phase of PHASES) {
    if (phase === 'FAILED') continue
    if (PHASE_START[phase] <= t) current = phase
  }
  return current
}

const ALTITUDE_KM: Keyframe[] = [
  [0, 0],
  [10, 0.08],
  [20, 0.7],
  [70, 13],
  [150, 75],
  [154, 78],
  [168, 92],
  [224, 140],
  [384, 68],
  [410, 40],
  [458, 5],
  [472, 0.6],
  [480, 0],
  [484, 0],
]

const DISTANCE_KM: Keyframe[] = [
  [0, 9],
  [10, 9],
  [20, 8.9],
  [70, 6],
  [150, 90],
  [154, 92],
  [168, 100],
  [224, 130],
  [384, 60],
  [410, 30],
  [458, 3],
  [472, 0.3],
  [480, 0],
  [484, 0],
]

const PITCH_DEG: Keyframe[] = [
  [0, 90],
  [10, 88],
  [20, 85],
  [70, 55],
  [150, 20],
  [154, 15],
  [158, 15],
  [168, -10],
  [224, -30],
  [384, -15],
  [410, -5],
  [458, 60],
  [472, 88],
  [480, 90],
  [484, 90],
]

function altitudeAt(t: number): number {
  return sampleCurve(ALTITUDE_KM, t) * 1000
}

function distanceAt(t: number): number {
  return sampleCurve(DISTANCE_KM, t) * 1000
}

function pitchAt(t: number): number {
  return (sampleCurve(PITCH_DEG, t) * Math.PI) / 180
}

function throttleAndEngines(phase: Phase, t: number): { throttle: number; engineCount: EngineCount } {
  switch (phase) {
    case 'LIFTOFF':
    case 'PITCH_KICK':
    case 'GRAVITY_TURN': {
      const maxQDip = Math.exp(-((t - 72) ** 2) / (2 * 20 * 20)) * 0.3
      return { throttle: Math.max(0.55, 1 - maxQDip), engineCount: 9 }
    }
    case 'BOOSTBACK':
      return { throttle: 0.65, engineCount: 3 }
    case 'ENTRY_BURN':
      return { throttle: 0.55, engineCount: 3 }
    case 'LANDING_BURN': {
      const progress = (t - PHASE_START.LANDING_BURN) / (PHASE_START.LEG_DEPLOY - PHASE_START.LANDING_BURN)
      return { throttle: Math.max(0.4, 0.95 - progress * 0.5), engineCount: 1 }
    }
    case 'LEG_DEPLOY':
      return { throttle: 0.4, engineCount: 1 }
    default:
      return { throttle: 0, engineCount: 0 }
  }
}

function gridfinDeployed(phase: Phase): boolean {
  const idx = PHASES.indexOf(phase)
  return idx >= PHASES.indexOf('SEPARATION') && phase !== 'FAILED'
}

/** 栅格翼展开比例，与 legDeployRatio 同构：分离后线性爬升，供渲染层展开动画使用。 */
function gridfinDeployRatioAt(t: number): number {
  const start = PHASE_START.SEPARATION
  const duration = 2.0 // [docs/01] 栅格翼展开耗时
  return Math.max(0, Math.min(1, (t - start) / duration))
}

function legDeployRatio(t: number): number {
  const start = PHASE_START.LEG_DEPLOY
  const duration = 5.0 // [docs/01] 着陆腿展开耗时
  return Math.max(0, Math.min(1, (t - start) / duration))
}

function rcsFiring(phase: Phase, t: number): boolean {
  if (phase === 'FLIP') return true
  if (phase === 'COAST') return t % 4 < 0.4
  return false
}

// ============================================================
// 组装成 VehicleState / DerivedState / ActuatorState
// ============================================================

function buildSample(t: number): { state: VehicleState; derived: DerivedState; actuator: ActuatorState } {
  const clampedT = Math.max(0, Math.min(TOTAL_DURATION, t))
  const phase = phaseAt(clampedT)

  const altitude = altitudeAt(clampedT)
  const distance = distanceAt(clampedT)
  const pitch = pitchAt(clampedT)

  const eps = 0.05
  const altitudeNext = altitudeAt(clampedT + eps)
  const distanceNext = distanceAt(clampedT + eps)
  const verticalSpeed = (altitudeNext - altitude) / eps
  const northSpeed = (distanceNext - distance) / eps

  const speed = Math.hypot(verticalSpeed, northSpeed)
  const airDensity = fakeAirDensity(altitude)
  const speedOfSound = 340.29
  const mach = speed / speedOfSound
  const dynamicPressure = 0.5 * airDensity * speed * speed

  const { throttle, engineCount } = throttleAndEngines(phase, clampedT)
  const deployed = gridfinDeployed(phase)
  const legRatio = legDeployRatio(clampedT)

  const gimbalPitch = throttle > 0 ? (3 * Math.PI) / 180 * Math.sin(clampedT * 1.3) : 0
  const gimbalYaw = throttle > 0 ? (2.5 * Math.PI) / 180 * Math.cos(clampedT * 0.9) : 0

  const finWiggle = (i: number): number =>
    deployed ? ((14 * Math.PI) / 180) * Math.sin(clampedT * 0.8 + i * 1.4) : 0

  const rcs = rcsFiring(phase, clampedT)

  const state: VehicleState = {
    t: clampedT,
    // 以下三项渲染层不消费（只读 DerivedState.enuPosition/enuVelocity 与
    // pitch/yaw/roll），此处仅为满足 VehicleState 类型占位。
    r: { x: 0, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: Math.max(0, 411_000 * (1 - clampedT / 480)),
    mRcs: 200,
    phase,
  }

  const derived: DerivedState = {
    altitude,
    terminalHeight: altitude,
    downrange: Math.abs(distance),
    speed,
    groundSpeed: speed,
    verticalSpeed,
    mach,
    dynamicPressure,
    axialAccel: throttle * 2,
    aoa: 0,
    mass: 25_600 + state.mProp,
    airDensity,
    pitch,
    yaw: distance >= 0 ? 0 : Math.PI, // 沿单一南北向轴的简化朝向：去程/回程各自朝向
    roll: 0.05 * Math.sin(clampedT * 0.3),
    enuPosition: { x: 0, y: distance, z: altitude },
    enuVelocity: { x: 0, y: northSpeed, z: verticalSpeed },
    // demo 轨迹不跑真实质量特性积分，取一个随推进剂消耗粗略线性插值的示意值，
    // 仅用于让渲染层跑通字段，不作为物理事实（真实值见 physics/rigidbody.ts）。
    comOffset: 21.3 - 11 * (1 - state.mProp / 411_000),
    inertia: { x: 700_000, y: 2_000_000 + 3.2e7 * (state.mProp / 411_000), z: 2_000_000 + 3.2e7 * (state.mProp / 411_000) },
  }

  const actuator: ActuatorState = {
    throttleActual: throttle,
    enginesFiring: engineCount,
    gimbalPitch,
    gimbalYaw,
    gridfinActual: [finWiggle(0), finWiggle(1), finWiggle(2), finWiggle(3)],
    rcsTorque: rcs ? { x: 0, y: 0, z: 500 } : { x: 0, y: 0, z: 0 },
    rcsFiring: rcs,
    legDeployRatio: legRatio,
    gridfinDeployRatio: gridfinDeployRatioAt(clampedT),
  }

  return { state, derived, actuator }
}

// ============================================================
// UI 装配
// ============================================================

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('demo.html 缺少 #app 容器')

app.style.cssText = 'position:fixed;inset:0;margin:0;overflow:hidden;background:#05070d;'

const viewport = document.createElement('div')
viewport.style.cssText = 'position:absolute;inset:0;'
app.appendChild(viewport)

const overlay = document.createElement('div')
overlay.style.cssText = `
  position:absolute;top:12px;left:12px;z-index:10;
  font:12px/1.6 ui-monospace,monospace;color:#eee;
  background:rgba(0,0,0,0.55);padding:10px 14px;border-radius:6px;
  display:flex;flex-direction:column;gap:6px;max-width:360px;
`
app.appendChild(overlay)

const modeRow = document.createElement('div')
modeRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;'
overlay.appendChild(modeRow)

const config: SimConfig = { ...defaultSimConfig(), recoveryMode: 'RTLS' }

const falconDemo: DemoScenario = {
  duration: TOTAL_DURATION,
  sample: (t) => ({
    ...buildSample(t),
    mechanism: { armOpenAngle: 0, carriageHeight: 100, quickDisconnectAngle: 0 },
  }),
}
const params = new URLSearchParams(window.location.search)
const vehicleParam = params.get('vehicle')
const scenario: { demo: DemoScenario; setup?: RenderSetup } =
  vehicleParam === 'SUPER_HEAVY'
    ? { demo: superHeavyDemo, setup: { vehicle: 'SUPER_HEAVY', site: 'STARBASE' } }
    : vehicleParam === 'STARSHIP'
      ? { demo: starshipDemo, setup: { vehicle: 'STARSHIP', site: 'STARBASE' } }
      : { demo: falconDemo }

const renderer = await createRendererAsync(viewport, config, { setup: scenario.setup })
if (params.get('night') === '1') renderer.setNightMode(true)

const modes: CameraMode[] = scenario.setup
  ? ['CHASE', 'ONBOARD', 'PAD', 'TOWER', 'ORBIT', 'SPLIT']
  : ['CHASE', 'ONBOARD', 'PAD', 'ORBIT', 'SPLIT']
for (const mode of modes) {
  const button = document.createElement('button')
  button.textContent = mode
  button.style.cssText = 'font:inherit;padding:3px 8px;cursor:pointer;'
  button.addEventListener('click', () => renderer.setCameraMode(mode))
  modeRow.appendChild(button)
}
renderer.setCameraMode('CHASE')

const speedRow = document.createElement('div')
speedRow.style.cssText = 'display:flex;gap:8px;align-items:center;'
const speedLabel = document.createElement('span')
speedRow.appendChild(speedLabel)
const speedSlider = document.createElement('input')
speedSlider.type = 'range'
speedSlider.min = '0.25'
speedSlider.max = '20'
speedSlider.step = '0.25'
speedSlider.value = params.get('speed') ?? '8'
speedRow.appendChild(speedSlider)
overlay.appendChild(speedRow)

const statusLine = document.createElement('div')
overlay.appendChild(statusLine)

const predictionButton = document.createElement('button')
predictionButton.textContent = '注入示例预测轨迹 / 落点误差圈'
predictionButton.style.cssText = 'font:inherit;padding:3px 8px;cursor:pointer;'
predictionButton.addEventListener('click', () => {
  const { derived } = scenario.demo.sample(missionTime)
  const points = Array.from({ length: 20 }, (_, i) => {
    const ratio = i / 19
    return {
      x: derived.enuPosition.x,
      y: derived.enuPosition.y * (1 - ratio),
      z: Math.max(0, derived.enuPosition.z * (1 - ratio * ratio)),
    }
  })
  renderer.setPredictedPath(points)
  renderer.setImpactError(35)
})
overlay.appendChild(predictionButton)

window.addEventListener('resize', () => renderer.resize())

// ============================================================
// 播放循环
// ============================================================

let missionTime = Number(params.get('t') ?? 0) || 0
let lastNowMs: number | null = null

function frame(nowMs: number): void {
  const wallDt = lastNowMs === null ? 0 : Math.min((nowMs - lastNowMs) / 1000, 0.1)
  lastNowMs = nowMs

  const playbackSpeed = Number(speedSlider.value)
  missionTime += wallDt * playbackSpeed
  if (missionTime > scenario.demo.duration + 4) {
    missionTime = 0
    renderer.resetTrajectory()
  }

  const { state, derived, actuator, mechanism }: DemoSample = scenario.demo.sample(missionTime)
  renderer.setCatchMechanism(mechanism)
  renderer.update(state, derived, actuator, undefined, null, wallDt)

  speedLabel.textContent = `播放倍速 ${playbackSpeed.toFixed(2)}x`
  statusLine.textContent =
    `T+ ${state.t.toFixed(1)}s  [${state.phase}]  ` +
    `h=${(derived.altitude / 1000).toFixed(2)}km  v=${derived.speed.toFixed(0)}m/s  ` +
    `throttle=${(actuator.throttleActual * 100).toFixed(0)}%  engines=${actuator.enginesFiring}`

  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
