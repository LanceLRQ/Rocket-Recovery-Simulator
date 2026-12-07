import { clamp, lerp, Q, V } from '@/core/math'
import type { Quat, Vec3 } from '@/types'
import {
  HO3_REHEARSAL_BASE64, HO3_REHEARSAL_DURATION_S, HO3_REHEARSAL_EPOCH_UTC,
  HO3_REHEARSAL_FRAME_COUNT, HO3_REHEARSAL_PHASES,
} from './ho3RehearsalData'
import type { AsteroidPhase } from './types'

export interface Ho3RehearsalFrame {
  readonly t: number
  readonly seq: number
  readonly rangeM: number
  readonly gear: number
  readonly registered: boolean
  readonly exposureMs: number
  readonly altitudeM: number
  readonly radialSpeedMs: number
  readonly inertialSpeedMs: number
  readonly surfaceSpeedMs: number
  readonly spinRateDegMin: number
  readonly probeBody: Vec3
  readonly probeInertial: Vec3
  readonly asteroidQ: Quat
  /** 小行星固连系 → OpenCV 相机系。 */
  readonly cameraQBody: Quat
}

export function decodeHo3RehearsalFrames(): readonly Ho3RehearsalFrame[] {
  const binary = atob(HO3_REHEARSAL_BASE64)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  const view = new DataView(bytes.buffer)
  const count = view.getUint16(6, true)
  if (binary.slice(0, 4) !== 'HO3R' || view.getUint16(4, true) !== 1 ||
      count !== HO3_REHEARSAL_FRAME_COUNT || bytes.length !== 8 + count * 88) {
    throw new Error('Invalid HO3R v1 header or frame count')
  }
  const f = (offset: number) => view.getFloat32(offset, true)
  const vec = (offset: number): Vec3 => V.create(f(offset), f(offset + 4), f(offset + 8))
  const quat = (offset: number): Quat => ({ w: f(offset), ...vec(offset + 4) })
  return Array.from({ length: count }, (_, i) => {
    const o = 8 + i * 88
    return {
      t: view.getUint16(o, true), seq: view.getUint16(o + 2, true), rangeM: view.getUint16(o + 4, true),
      gear: view.getUint8(o + 6), registered: view.getUint8(o + 7) !== 0, exposureMs: f(o + 8),
      altitudeM: f(o + 12), radialSpeedMs: f(o + 16), inertialSpeedMs: f(o + 20),
      surfaceSpeedMs: f(o + 24), spinRateDegMin: f(o + 28),
      probeBody: vec(o + 32), probeInertial: vec(o + 44), asteroidQ: quat(o + 56), cameraQBody: quat(o + 72),
    }
  })
}

let cachedFrames: readonly Ho3RehearsalFrame[] | undefined
export function getHo3RehearsalFrames(): readonly Ho3RehearsalFrame[] {
  return cachedFrames ??= decodeHo3RehearsalFrames()
}

const epochMs = Date.parse(HO3_REHEARSAL_EPOCH_UTC)
export function formatRehearsalUtc(t: number): string {
  return new Date(epochMs + Math.floor(t) * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

let tangents: readonly Vec3[] | undefined
export function sampleRehearsalAt(time: number) {
  const t = clamp(Number.isNaN(time) ? 0 : time, 0, HO3_REHEARSAL_DURATION_S)
  const frames = getHo3RehearsalFrames()
  const slopes = tangents ??= frames.map((frame, i) => {
    const prev = frames[i - 1] ?? frame, next = frames[i + 1] ?? frame
    const h0 = frame.t - prev.t, h1 = next.t - frame.t
    // 对不等间距节点取局部二次插值的导数，两段在共享节点使用同一切线。
    const d0 = V.scale(V.sub(frame.probeInertial, prev.probeInertial), 1 / (h0 || h1))
    const d1 = V.scale(V.sub(next.probeInertial, frame.probeInertial), 1 / (h1 || h0))
    if (h0 === 0) return d1
    if (h1 === 0) return d0
    return V.add(V.scale(d0, h1 / (h0 + h1)), V.scale(d1, h0 / (h0 + h1)))
  })
  let lo = 0, hi = frames.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (frames[mid]!.t <= t) lo = mid
    else hi = mid
  }
  const a = frames[lo]!, b = frames[hi]!
  const dt = b.t - a.t, u = (t - a.t) / dt, u2 = u * u
  const delta = V.sub(b.probeInertial, a.probeInertial)
  const ma = slopes[lo]!, mb = slopes[hi]!
  const probeInertial = V.add(a.probeInertial, V.add(V.scale(delta, u2 * (3 - 2 * u)),
    V.scale(V.add(V.scale(ma, u * (1 - u) ** 2), V.scale(mb, u2 * (u - 1))), dt)))
  const velocityInertial = V.add(V.scale(delta, 6 * u * (1 - u) / dt),
    V.add(V.scale(ma, (1 - u) * (1 - 3 * u)), V.scale(mb, u * (3 * u - 2))))
  const frameIndex = u <= 0.5 ? lo : hi
  return {
    t, frameIndex, frame: frames[frameIndex]!, passedFrameCount: u === 1 ? hi + 1 : lo + 1,
    probeInertial, velocityInertial, asteroidQ: Q.slerp(a.asteroidQ, b.asteroidQ, u),
    altitudeM: lerp(a.altitudeM, b.altitudeM, u), radialSpeedMs: lerp(a.radialSpeedMs, b.radialSpeedMs, u),
    inertialSpeedMs: lerp(a.inertialSpeedMs, b.inertialSpeedMs, u), surfaceSpeedMs: lerp(a.surfaceSpeedMs, b.surfaceSpeedMs, u),
    spinRateDegMin: lerp(a.spinRateDegMin, b.spinRateDegMin, u),
    phaseSpan: HO3_REHEARSAL_PHASES.find(span => t < span.t1) ?? HO3_REHEARSAL_PHASES.at(-1)!, utc: formatRehearsalUtc(t),
  }
}

export function findClosestRehearsalFrame(phase: AsteroidPhase, rangeToComM: number, surfaceAltitudeM: number) {
  const frames = getHo3RehearsalFrames()
  const semanticPhase = phase === 'SAMPLING_CONTACT' ? 'CO_ROTATING_DESCENT' : phase === 'ABORT_ASCENT' ? 'ASCENT_RECOVERY' : phase
  const span = HO3_REHEARSAL_PHASES.find(s => s.phase === semanticPhase)
  let bestScore = Infinity, frameIndex = 0
  for (const [i, frame] of frames.entries()) {
    if (span && (frame.t < span.t0 || (frame.t >= span.t1 && span.t1 !== HO3_REHEARSAL_DURATION_S))) continue
    // 低空对照优先保持地表尺度，距离差和高度差仍以同一单位返回。
    const score = (frame.rangeM - rangeToComM) ** 2 + 2 * (frame.altitudeM - surfaceAltitudeM) ** 2
    if (score < bestScore) { bestScore = score; frameIndex = i }
  }
  const frame = frames[frameIndex]!
  return { frameIndex, frame, rangeDeltaM: frame.rangeM - rangeToComM, altDeltaM: frame.altitudeM - surfaceAltitudeM }
}
