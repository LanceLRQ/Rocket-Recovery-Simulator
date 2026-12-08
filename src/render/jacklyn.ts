import * as THREE from 'three'
import { JACKLYN_DECK } from '@/core/sites'
import type { TrackResource } from './launchComplex'
import { nightLampMaterial } from './siteLighting'

export const JACKLYN_FREEBOARD_M = 5

export function buildJacklyn(deckTopY: number, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'jacklyn-complex'
  group.position.y = deckTopY
  const { length, width } = JACKLYN_DECK
  const navy = new THREE.MeshStandardMaterial({ color: 0x112d50, roughness: 0.7 })
  const white = new THREE.MeshStandardMaterial({ color: 0xe1e7ed, roughness: 0.68 })
  const steel = new THREE.MeshStandardMaterial({ color: 0x65727a, roughness: 0.86 })
  const lamp = nightLampMaterial(0xf0f5ff, 0.12, 3)
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name: string, castShadow = true) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = castShadow
    mesh.receiveShadow = true
    group.add(mesh)
    track(geometry, material)
    return mesh
  }

  const hullHeight = JACKLYN_FREEBOARD_M + 1
  add(new THREE.BoxGeometry(length - 0.8, hullHeight, width - 0.8), navy, 'jacklyn-hull')
    .position.y = -hullHeight / 2
  add(new THREE.BoxGeometry(length - 0.2, 0.38, width - 0.2), white, 'jacklyn-sheer-stripe')
    .position.y = -0.7
  add(new THREE.BoxGeometry(length, 0.25, width), steel, 'jacklyn-deck', false).position.y = -0.125

  add(new THREE.RingGeometry(10, 12.4, 48).rotateX(-Math.PI / 2), navy, 'jacklyn-target', false).position.y = 0.025
  add(new THREE.RingGeometry(9.6, 10, 48).rotateX(-Math.PI / 2), white, 'jacklyn-target-ring', false).position.y = 0.025
  add(new THREE.BoxGeometry(5, 0.03, 0.25), white, 'jacklyn-target-cross', false).position.y = 0.03
  add(new THREE.BoxGeometry(0.25, 0.03, 5), white, 'jacklyn-target-cross', false).position.y = 0.03

  const bow = length / 2 - 9
  add(new THREE.BoxGeometry(13, 5.8, width - 3), navy, 'jacklyn-bow-deckhouse').position.set(bow, 2.9, 0)
  add(new THREE.BoxGeometry(9, 3, 18), white, 'jacklyn-bridge').position.set(bow + 1, 7.3, 0)
  add(new THREE.BoxGeometry(1, 10.4, width - 4), navy, 'jacklyn-flame-shield').position.set(bow - 7.5, 5.2, 0)
  for (const z of [-14, 14]) {
    add(new THREE.BoxGeometry(0.32, 0.37, 1.2), lamp, 'jacklyn-deck-light').position.set(bow - 8.1, 9.6, z)
  }
  return group
}
