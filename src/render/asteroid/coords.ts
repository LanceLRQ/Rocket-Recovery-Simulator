import { Quaternion, Vector3 } from 'three'
import type { Quat, Vec3 } from '@/types'

export const ACI_TO_THREE_QUAT = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2)

export function aciToThreeVec3(v: Vec3, out = new Vector3()): Vector3 {
  return out.set(v.x, v.z, -v.y)
}

export function threeToAciVec3(v: Vector3): Vec3 {
  return { x: v.x, y: -v.z, z: v.y }
}

// 正交右手基的相似变换只旋转四元数的向量部，标量部不变。
export function aciQuatToThree(q: Quat, out = new Quaternion()): Quaternion {
  return out.set(q.x, q.z, -q.y, q.w)
}

export const probeBodyToLocalVec3 = aciToThreeVec3
