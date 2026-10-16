/** 演示轨迹的关键帧插值（demo.ts / demoStarship.ts 共用），仅供渲染层独立验证造数据。 */

export type Keyframe = [t: number, value: number]

/** 关键帧之间按 smoothstep 缓动插值，两端外钳。 */
export function sampleCurve(keyframes: readonly Keyframe[], t: number): number {
  if (t <= keyframes[0]![0]) return keyframes[0]![1]
  const last = keyframes[keyframes.length - 1]!
  if (t >= last[0]) return last[1]
  for (let i = 1; i < keyframes.length; i++) {
    const [t1, v1] = keyframes[i]!
    if (t <= t1) {
      const [t0, v0] = keyframes[i - 1]!
      const span = t1 - t0
      const ratio = span === 0 ? 0 : (t - t0) / span
      const eased = ratio * ratio * (3 - 2 * ratio)
      return v0 + (v1 - v0) * eased
    }
  }
  return last[1]
}

/** 简化指数大气模型，仅供 demo 造数据用；真正的大气模型属 physics/atmosphere.ts。 */
export function fakeAirDensity(altitudeM: number): number {
  return 1.225 * Math.exp(-Math.max(0, altitudeM) / 8500)
}
