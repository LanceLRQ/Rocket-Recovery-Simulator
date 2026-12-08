import * as THREE from 'three'
import type { TrackResource } from './launchComplex'
import { annularCollarGeometry } from './rocketGeometry'
import { nightLampMaterial } from './siteLighting'
import { latticeTowerGeometry } from './structureGeometry'

export const LC36_APRON_DROP = 3

export function buildLc36(pad: THREE.Vector3, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'lc36-complex'
  group.position.copy(pad)
  const concrete = new THREE.MeshStandardMaterial({ color: 0x9a9b95, roughness: 0.93 })
  const steel = new THREE.MeshStandardMaterial({ color: 0xa6b7c4, roughness: 0.65 })
  const blue = new THREE.MeshStandardMaterial({ color: 0x28547e, roughness: 0.66 })
  const beacon = nightLampMaterial(0xff4539, 0.08, 2.2)
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name: string) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
    track(geometry, material)
    return mesh
  }

  const base = new THREE.BoxGeometry(10, LC36_APRON_DROP, 26)
  for (const x of [-9, 9]) add(base, concrete, 'lc36-pad-abutment').position.set(x, -LC36_APRON_DROP / 2, 0)
  add(annularCollarGeometry(3.95, 7.2, -0.5, 0, 32), steel, 'lc36-launch-mount')

  const strongback = add(new THREE.BoxGeometry(2.4, 69, 3), blue, 'lc36-strongback')
  strongback.position.set(-10, 31.6, 0)
  strongback.rotation.z = -0.12
  const umbilical = latticeTowerGeometry({ width: 7, depth: 7, height: 73, bayHeight: 8, columnSize: 0.5, braceSize: 0.28 })
  add(umbilical, steel, 'lc36-umbilical-tower').position.set(-19, -LC36_APRON_DROP, 3)

  const waterTower = latticeTowerGeometry({ width: 13, depth: 13, height: 50, bayHeight: 8, columnSize: 0.48, braceSize: 0.25 })
  add(waterTower, steel, 'lc36-water-tower-frame').position.set(45, -LC36_APRON_DROP, -31)
  add(new THREE.CylinderGeometry(8.6, 7.6, 12, 24), blue, 'lc36-water-tower').position.set(45, 53, -31)
  add(new THREE.CylinderGeometry(7, 8.6, 2, 24), steel, 'lc36-water-tower-roof').position.set(45, 60, -31)

  const mast = new THREE.CylinderGeometry(0.17, 0.68, 96, 8)
  const beaconGeometry = new THREE.BoxGeometry(0.38, 0.35, 0.38)
  for (const x of [-55, 55]) {
    for (const z of [-53, 53]) {
      add(mast, steel, 'lc36-lightning-mast').position.set(x, 48 - LC36_APRON_DROP, z)
      add(beaconGeometry, beacon, 'lc36-lightning-beacon').position.set(x, 96 - LC36_APRON_DROP, z)
    }
  }
  return group
}
