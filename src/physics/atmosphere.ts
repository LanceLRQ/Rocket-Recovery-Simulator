/**
 * US Standard Atmosphere 1976。
 *
 * 分层解析式，覆盖 0~86 km，超出上界后密度按指数律外推（一级最高飞到约 140 km，
 * 那里气动力已可忽略，但外推能避免数值断裂）。分层参数见 core/constants.ts。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type { Vec3, AtmosphereState, SimConfig } from '@/types'
import { clamp, smoothstep, DEG } from '@/core/math'
import { ATMOSPHERE, G0 } from '@/core/constants'

export const SURFACE_WIND_HEADING_DEG = 75

type AtmosphereLayer = (typeof ATMOSPHERE.layers)[number]

// 预计算 86 km 顶层边界常量，高空外推跳过分层查表、Math.pow 与 Math.sqrt（逐位等价）
const CEILING_H = (ATMOSPHERE.geopotentialRadius * ATMOSPHERE.ceiling) / (ATMOSPHERE.geopotentialRadius + ATMOSPHERE.ceiling)
const CEILING_LAYER = ATMOSPHERE.layers[ATMOSPHERE.layers.length - 1]!
const CEILING_DH = CEILING_H - CEILING_LAYER.baseAltitude
const CEILING_TEMP = CEILING_LAYER.baseTemperature + CEILING_LAYER.lapseRate * CEILING_DH
const CEILING_PRESSURE =
  Math.abs(CEILING_LAYER.lapseRate) < 1e-12
    ? CEILING_LAYER.basePressure * Math.exp((-G0 * CEILING_DH) / (ATMOSPHERE.gasConstant * CEILING_LAYER.baseTemperature))
    : CEILING_LAYER.basePressure *
      Math.pow(CEILING_TEMP / CEILING_LAYER.baseTemperature, -G0 / (ATMOSPHERE.gasConstant * CEILING_LAYER.lapseRate))
const CEILING_DENSITY0 = CEILING_PRESSURE / (ATMOSPHERE.gasConstant * CEILING_TEMP)
const CEILING_SCALE_HEIGHT = (ATMOSPHERE.gasConstant * CEILING_TEMP) / G0
const CEILING_SOUND_SPEED = Math.sqrt(ATMOSPHERE.gamma * ATMOSPHERE.gasConstant * CEILING_TEMP)

/**
 * 给定海拔的大气状态（US1976 分层解析式，几何高度转位势高度后查表，0~86 km，以上等温外推）。
 * 实现要求：0/11/20/32/47/51/71 km 各分层边界处与 US1976 标准表的偏差小于 0.5%。
 */
export function atmosphereAt(altitude: number, densityScale = 1): AtmosphereState {
  if (altitude > ATMOSPHERE.ceiling) {
    const decay = Math.exp(-(altitude - ATMOSPHERE.ceiling) / CEILING_SCALE_HEIGHT)
    let density = CEILING_DENSITY0 * decay
    let finalPressure = CEILING_PRESSURE * decay
    if (!Number.isFinite(densityScale) || densityScale <= 0) densityScale = 1
    if (densityScale !== 1) {
      density *= densityScale
      finalPressure *= densityScale
    }
    return { density, pressure: finalPressure, temperature: CEILING_TEMP, speedOfSound: CEILING_SOUND_SPEED }
  }

  // ceiling 是几何高度上界，钳位必须在几何高度域做；分层查表与气压公式
  // 则要用位势高度（见 geopotentialAltitude 注释），两者不能混用同一个量。
  const r0 = ATMOSPHERE.geopotentialRadius
  const h = (r0 * altitude) / (r0 + altitude)
  const layers = ATMOSPHERE.layers
  let layer: AtmosphereLayer = layers[0]!
  for (let i = 1; i < layers.length; i++) {
    const l = layers[i]!
    if (h >= l.baseAltitude) layer = l
    else break
  }
  const dh = h - layer.baseAltitude
  const temperature = layer.baseTemperature + layer.lapseRate * dh
  const pressure =
    Math.abs(layer.lapseRate) < 1e-12
      ? layer.basePressure * Math.exp((-G0 * dh) / (ATMOSPHERE.gasConstant * layer.baseTemperature))
      : layer.basePressure *
        Math.pow(temperature / layer.baseTemperature, -G0 / (ATMOSPHERE.gasConstant * layer.lapseRate))
  let finalPressure = pressure
  let density = pressure / (ATMOSPHERE.gasConstant * temperature)

  if (!Number.isFinite(densityScale) || densityScale <= 0) densityScale = 1
  if (densityScale !== 1) {
    density *= densityScale
    finalPressure *= densityScale
  }
  const speedOfSound = Math.sqrt(ATMOSPHERE.gamma * ATMOSPHERE.gasConstant * temperature)
  return { density, pressure: finalPressure, temperature, speedOfSound }
}

/**
 * 给定海拔的风矢量 (m/s，ENU 系)。
 *
 * 用于鲁棒性验收（docs/05 第 4.2 节要求地面 15 m/s + 高空剪切下仍能着陆）。
 * 必须是确定性函数——不能用随机数，否则破坏仿真可复现性；
 * 需要变化时用海拔的确定性函数构造剪切剖面。
 */
export function windAt(altitude: number, config: SimConfig): Vec3 {
  if (!config.windEnabled) return { x: 0, y: 0, z: 0 }

  const h = Math.max(altitude, 0)
  const surfaceSpeed = config.windSpeed

  // 对流层顶（约 11 km）附近是典型急流高度，风速可达地面风速数倍；
  // 用 smoothstep 构造无突变的确定性剖面，峰值钳位到 60 m/s 避免无界增长。
  const jetAltitude = 11_000
  const jetMultiplier = 3
  const riseToJet = smoothstep(0, jetAltitude, h)
  let speedFactor = 1 + (jetMultiplier - 1) * riseToJet

  // 平流层内切变减弱，风速回落到地面量级；70~90 km 过渡到近乎静风，
  // 与大气密度在此高度已趋于可忽略一致。
  const fallFromJet = smoothstep(jetAltitude, 50_000, h)
  speedFactor *= 1 - fallFromJet * (1 - 1 / jetMultiplier)
  const highAltitudeCutoff = smoothstep(70_000, 90_000, h)
  speedFactor *= 1 - highAltitudeCutoff

  const speed = clamp(surfaceSpeed * speedFactor, 0, 60)

  // 盛行西风，风矢量方位取罗盘方位角 75°（近乎正东、略偏北），
  // 对应中纬度急流的典型流向，与站点纬度（28.6°N）处于同一气候带。
  const headingRad = SURFACE_WIND_HEADING_DEG * DEG
  return {
    x: speed * Math.sin(headingRad),
    y: speed * Math.cos(headingRad),
    z: 0,
  }
}
