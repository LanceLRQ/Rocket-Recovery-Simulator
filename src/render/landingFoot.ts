import * as THREE from 'three'

const UP = new THREE.Vector3(0, 1, 0)
const HINGE_AXIS = new THREE.Vector3(0, 0, 1)
const normal = new THREE.Vector3()
const rotation = new THREE.Quaternion()
const mount = new THREE.Vector3()

/** 先用主腿转角吸收行程，再由脚踝补齐脚垫的位置和地面法线。 */
export function plantLandingFoot(
  leg: THREE.Object3D, foot: THREE.Object3D, ankle: THREE.Vector3, footOffset: THREE.Vector3,
  soleDrop: number, surfaceY: number, upright: boolean, plane?: THREE.Plane,
): void {
  const hinge = leg.parent!
  normal.copy(plane?.normal ?? UP).applyQuaternion(hinge.getWorldQuaternion(rotation).invert())
  hinge.getWorldPosition(mount)
  const height = (plane ? -plane.distanceToPoint(mount) : surfaceY - mount.y) + soleDrop - footOffset.y
  const a = normal.x * ankle.x + normal.y * ankle.y
  const b = normal.y * ankle.x - normal.x * ankle.y
  const ankleHeight = (angle: number) => a * Math.cos(angle) + b * Math.sin(angle)
  const nominal = leg.rotation.z
  const nominalHeight = ankleHeight(nominal)
  // 倾覆时只收让下方受力的腿；高处的腿随箭体离地。
  if (!upright && nominalHeight >= height) return

  let low = nominalHeight < height ? nominal : 0
  let high = nominalHeight < height ? Math.PI : nominal
  for (let i = 0; i < 16; i++) {
    const angle = (low + high) / 2
    if (ankleHeight(angle) < height) low = angle
    else high = angle
  }
  const angle = (low + high) / 2
  leg.rotation.z = angle
  normal.applyAxisAngle(HINGE_AXIS, -angle)
  foot.quaternion.setFromUnitVectors(UP, normal)
  foot.position.copy(footOffset).applyQuaternion(foot.quaternion).add(ankle)
    .addScaledVector(normal, height - ankleHeight(angle))
}
