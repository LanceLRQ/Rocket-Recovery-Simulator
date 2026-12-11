import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LUNAR_FOOT_ANGLES, LUNAR_LANDER } from '@/core/lunar/lunarConstants'
import { CHANGE4_GLB_NODES, CHANGE4_MAIN_NOZZLE_Y, CHANGE4_RCS_NOZZLES, Change4Model } from './change4Model'

const asset = new URL('../../../public/models/change4-lander.glb', import.meta.url)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CE-4 flight hardware', () => {
  it.each(['GLB', 'scaffold'])('%s joins the twelve gear links to their own pads through a full stroke', async variant => {
    const model = new Change4Model()
    try {
      if (variant === 'GLB') {
        const bytes = readFileSync(asset)
        expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024)
        vi.stubGlobal('document', {})
        vi.stubGlobal('self', globalThis)
        // The loader parses the actual shipped geometry. Only bitmap decoding requires a browser.
        vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
        const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementationOnce(() => new GLTFLoader().parseAsync(file, ''))
        expect(await model.loadGlb('change4-lander.glb')).toBe(true)
      }
      const pos = new THREE.Vector3()
      const q = new THREE.Quaternion()
      const main = model.object.getObjectByName(CHANGE4_GLB_NODES.mainNozzle)!
      expect(main.getWorldPosition(pos).distanceTo(new THREE.Vector3(0, CHANGE4_MAIN_NOZZLE_Y, 0))).toBeLessThan(1e-6)
      const camera = model.getLandingCameraPose()
      expect(camera.direction.toArray()).toEqual([0, -1, 0])
      expect(camera.up.toArray()).toEqual([0, 0, -1])
      expect(CHANGE4_RCS_NOZZLES.filter(port => port.paired)).toHaveLength(4)
      for (const port of CHANGE4_RCS_NOZZLES) {
        const mount = model.object.getObjectByName(port.name)!
        expect(mount.getWorldPosition(pos).distanceTo(port.position)).toBeLessThan(1e-6)
        expect(mount.getWorldQuaternion(q).angleTo(port.rotation)).toBeLessThan(1e-6)
      }
      for (const strokes of [[0, 0, 0, 0], [0, 0.11, 0.25, 0.21], [0.25, 0.25, 0, 0], [0, 0, 0, 0]]) {
        model.update({ position: { x: 0, y: 0, z: 0 }, attitude: { x: 0, y: 0, z: 0, w: 1 }, legCompression: strokes })
        for (const [i, angle] of LUNAR_FOOT_ANGLES.entries()) {
          const pad = model.object.getObjectByName(CHANGE4_GLB_NODES.footpads[i])!
          const expected = new THREE.Vector3(LUNAR_LANDER.footpadRadiusM * Math.cos(angle),
            LUNAR_LANDER.footpadZ + strokes[i], -LUNAR_LANDER.footpadRadiusM * Math.sin(angle))
          expect(pad.getWorldPosition(pos).distanceTo(expected)).toBeLessThan(1e-6)
          expected.y += 0.105
          for (const prefix of ['CE4_STRUT_', 'CE4_BRACE_', 'CE4_BRACE_B_']) {
            const rod = model.object.getObjectByName(prefix + i)!
            expect(rod.localToWorld(pos.set(0, rod.userData.restLengthM, 0)).distanceTo(expected)).toBeLessThan(1e-6)
          }
        }
      }
    } finally { model.dispose() }
  })
})
