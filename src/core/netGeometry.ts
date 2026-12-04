/** 领航者网系几何。坐标为甲板中心 ENU，x 沿船宽、y 沿船长、z 向上。 */
export const NET_GANTRY = {
  deckLength: 144,
  deckWidth: 50,
  hullWidth: 38,
  freeboard: 5.5,
  gantryHeight: 70,
  innerSpan: 46,
  pillarSize: 5.4,
  netPlaneHeight: 56,
  openBoxSize: 44.6,
  cinchedBoxSize: 10.6,
  mainRopeRadius: 0.20,
  maxTrackingOffset: 4.5,
  cinchTimeS: 2.4,
  settleDurationS: 8.5,
  staticSagM: 12.8,
} as const

export function netBoxSizeFor(cinchRatio: number): number {
  const ratio = Math.max(0, Math.min(1, cinchRatio))
  return NET_GANTRY.openBoxSize + (NET_GANTRY.cinchedBoxSize - NET_GANTRY.openBoxSize) * ratio
}

export function netContactSurfaceHeight(x: number, y: number): number {
  return Math.abs(x) <= NET_GANTRY.deckWidth / 2 && Math.abs(y) <= NET_GANTRY.deckLength / 2
    ? 0 : -NET_GANTRY.freeboard
}

type Bounds = readonly [number, number]

const inner = NET_GANTRY.innerSpan / 2
const outer = inner + NET_GANTRY.pillarSize
const top = NET_GANTRY.gantryHeight
const sides: readonly Bounds[] = [[-outer, -inner], [inner, outer]]
const fullSpan: Bounds = [-outer, outer]
const beamHeight: Bounds = [top - NET_GANTRY.pillarSize, top]

/** 沿箭轴裁剪立柱与顶梁的包络盒，包含斜置箭体的截面投影。 */
export function strikesNetGantry(
  x: number, y: number, baseHeightAboveDeck: number,
  vehicleRadius: number, vehicleLength: number, axisEnu: { x: number; y: number; z: number },
): boolean {
  const z = baseHeightAboveDeck
  const axis = axisEnu
  const rz = vehicleRadius * Math.sqrt(Math.max(0, 1 - axis.z ** 2))
  const topOfAxis = z + axis.z * vehicleLength
  if (Math.min(z, topOfAxis) - rz > top || Math.max(z, topOfAxis) + rz < 0) return false

  const rx = vehicleRadius * Math.sqrt(Math.max(0, 1 - axis.x ** 2))
  const ry = vehicleRadius * Math.sqrt(Math.max(0, 1 - axis.y ** 2))
  function overlaps(bx: Bounds, by: Bounds, bz: Bounds): boolean {
    let enter = 0
    let exit = vehicleLength
    for (const [origin, direction, radius, [min, max]] of [
      [x, axis.x, rx, bx], [y, axis.y, ry, by], [z, axis.z, rz, bz],
    ] as const) {
      if (Math.abs(direction) < 1e-9) {
        if (origin < min - radius || origin > max + radius) return false
        continue
      }
      const a = (min - radius - origin) / direction
      const b = (max + radius - origin) / direction
      enter = Math.max(enter, Math.min(a, b))
      exit = Math.min(exit, Math.max(a, b))
      if (enter > exit) return false
    }
    return true
  }

  for (const side of sides) {
    if (overlaps(side, fullSpan, beamHeight) || overlaps(fullSpan, side, beamHeight)) return true
    for (const other of sides) {
      if (overlaps(side, other, [0, top])) return true
    }
  }
  return false
}
