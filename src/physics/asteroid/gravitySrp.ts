import { HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { Q, V } from '@/core/math'
import type { Quat, Vec3 } from '@/types'

/** 无归一化二阶重力势 μ/r + μR² [C20(3z²−r²)/2 + 3C22(x²−y²)]/r⁵ 的梯度。 */
export function asteroidGravityInertial(rInertial: Vec3, qAst: Quat): Vec3 {
  const p = Q.rotateInverse(qAst, rInertial)
  const r2 = V.lengthSq(p)
  const { mu, refRadiusM, c20, c22 } = HO3_PHYSICAL
  const coeff = { x: -c20 / 2 + 3 * c22, y: -c20 / 2 - 3 * c22, z: c20 }
  const weighted = V.mulComponents(coeff, p)
  if (r2 < refRadiusM ** 2) {
    // 内部仍有外露的凹陷采样区。外部 r⁻³ 球谐在此发散；以等密球单极势与
    // 正规二阶径向函数 F(s)=(7s²−5s⁴)/2 延拓，s=r/R。在 R 处势和引力均连续。
    const s2 = r2 / refRadiusM ** 2
    const radial = -1 - 5 * V.dot(p, weighted) / refRadiusM ** 2
    const field = V.add(V.scale(p, radial), V.scale(weighted, 7 - 5 * s2))
    return Q.rotate(qAst, V.scale(field, mu / refRadiusM ** 3))
  }
  const monopole = mu / (r2 * Math.sqrt(r2))
  const quadrupole = monopole * (refRadiusM * refRadiusM / r2)
  const radial = -monopole - 5 * quadrupole * V.dot(p, weighted) / r2
  return Q.rotate(qAst, V.add(V.scale(p, radial), V.scale(weighted, 2 * quadrupole)))
}

/** 1 AU 的等效受光面积模型；列入小行星背日柱影时光压严格为零。 */
export function solarRadiationPressureInertial(
  rInertial: Vec3, massKg: number, sunDirInertial: Vec3, areaM2: number,
  cr: number, srpScale: number, asteroidMaxRadiusM: number,
): Vec3 {
  const sun = V.normalize(sunDirInertial)
  const alongSun = V.dot(rInertial, sun)
  if (alongSun < 0 && V.lengthSq(V.cross(rInertial, sun)) <= asteroidMaxRadiusM ** 2) return V.zero()
  return V.scale(sun, -4.56e-6 * cr * areaM2 * srpScale / massKg)
}
