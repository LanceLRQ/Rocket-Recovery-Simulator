import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { ACI_TO_THREE_QUAT, aciQuatToThree, aciToThreeVec3, probeBodyToLocalVec3, threeToAciVec3 } from './coords'

describe('ACI → Three', () => {
  it('preserves handedness, distances and the inverse on all three axes', () => {
    const basis = [V.create(1, 0, 0), V.create(0, 1, 0), V.create(0, 0, 1)]
    const [x, y, z] = basis.map(v => aciToThreeVec3(v))
    expect(x.clone().cross(y).dot(z)).toBe(1)
    expect(z.y).toBe(1)
    for (const v of basis) {
      const out = new Vector3()
      expect(aciToThreeVec3(v, out)).toBe(out)
      expect(threeToAciVec3(out)).toEqual(v)
      expect(out.distanceTo(new Vector3().copy(v).applyQuaternion(ACI_TO_THREE_QUAT))).toBeLessThan(1e-12)
    }
  })
  it('commutes with arbitrary body rotations and reuses the output quaternion', () => {
    const v = V.create(0.95, 0.55, -0.75)
    for (const angle of [-Math.PI, -0.14, 0, 1.7]) {
      const q = Q.fromAxisAngle(V.normalize(V.create(-3, 4, 2)), angle)
      const out = new Quaternion()
      expect(aciQuatToThree(q, out)).toBe(out)
      expect(probeBodyToLocalVec3(v).applyQuaternion(out).distanceTo(aciToThreeVec3(Q.rotate(q, v)))).toBeLessThan(1e-12)
    }
  })
})
