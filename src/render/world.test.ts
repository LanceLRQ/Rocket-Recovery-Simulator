import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  WorldScenery,
  groundEnuZ,
  launchPadWorldPosition,
  LAND_TEXTURE_FINE_FREQUENCY,
  LAND_TEXTURE_MID_FREQUENCY,
  LAND_TEXTURE_COARSE_FREQUENCY,
  buildEarthSurfaceTextures,
} from './world'
import { SITES } from '@/core/constants'

describe('groundEnuZ', () => {
  it('目标点自身（d=0，海拔与目标点相同）恒为 0——ENU 原点锚定在目标点地表', () => {
    expect(groundEnuZ(0, 3, 3)).toBeCloseTo(0, 9)
    expect(groundEnuZ(0, 0, 0)).toBeCloseTo(0, 9)
  })

  it('RTLS：发射场距着陆区 14.85 km，曲率下沉约 17.28 m [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，LZ-1（RTLS 目标）海拔 3 m
    const z = groundEnuZ(14_850, 3, 3)
    expect(z).toBeCloseTo(-17.28, 1)
  })

  it('ASDS：发射场距驳船 403 km，曲率下沉约 12.7 km [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，驳船（ASDS 目标）海拔 0 m
    const z = groundEnuZ(403_000, 3, 0)
    expect(z).toBeCloseTo(-12_727.5, -2)
  })

  it('目标点与地标海拔不同、距离为 0 时，退化为纯海拔差', () => {
    expect(groundEnuZ(0, 5, 2)).toBeCloseTo(3, 9)
  })

  it('曲率下沉随距离单调递增（幅值），保证越远地形沉得越深', () => {
    const near = groundEnuZ(1_000, 3, 3)
    const far = groundEnuZ(10_000, 3, 3)
    expect(far).toBeLessThan(near)
  })
})

describe('WorldScenery 场景几何', () => {
  // 浮点曲率计算允许的容差
  const EPSILON = 1e-3

  function findLandPatchMesh(world: WorldScenery): THREE.Mesh {
    const mesh = world.object.children.find((child) => child.name === 'land-patch')
    if (!(mesh instanceof THREE.Mesh)) throw new Error('land-patch mesh 未找到')
    return mesh
  }

  it('发射场建筑群：每个 mesh 的包围盒底面都不低于其所在位置的 groundEnuZ（不许陷入地里）', () => {
    const world = new WorldScenery('RTLS')
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('launch-pad-complex')
    expect(group).toBeTruthy()

    const targetElevationM = SITES.landingZone.elevation
    let meshCount = 0

    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      meshCount += 1

      const box = new THREE.Box3().setFromObject(child)
      const worldPos = new THREE.Vector3()
      child.getWorldPosition(worldPos)
      const distanceM = Math.hypot(worldPos.x, worldPos.z)
      const groundY = groundEnuZ(distanceM, SITES.launchPad.elevation, targetElevationM)

      expect(box.min.y).toBeGreaterThanOrEqual(groundY - EPSILON)
    })

    // 防止「组是空的所以断言全部空过」——见派工契约：测试必须能在改坏后真正变红
    expect(meshCount).toBeGreaterThan(5)
  })

  it('LZ-1 附属建筑：包围盒底面不低于着陆区地面高度', () => {
    const world = new WorldScenery('RTLS')
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('target-site-complex')
    expect(group).toBeTruthy()

    const groundY = -SITES.landingZone.elevation
    let meshCount = 0

    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      meshCount += 1
      const box = new THREE.Box3().setFromObject(child)
      expect(box.min.y).toBeGreaterThanOrEqual(groundY - EPSILON)
    })

    expect(meshCount).toBeGreaterThan(3)
  })

  it('建筑群整体水平位置落在发射台附近', () => {
    const world = new WorldScenery('RTLS')
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('launch-pad-complex')!
    const box = new THREE.Box3().setFromObject(group)
    const center = box.getCenter(new THREE.Vector3())
    const padPos = launchPadWorldPosition('RTLS')

    const horizontalDistanceM = Math.hypot(center.x - padPos.x, center.z - padPos.z)
    // 建筑群跨度约几百米（HIF 在发射台西南约 300 m），500 m 足以确认它「就在
    // 发射台附近」而非散落到别处（比如着陆区，13.5 km 外）
    expect(horizontalDistanceM).toBeLessThan(500)
  })

  it('陆地色块顶点高度仍满足曲率下沉公式（几何逻辑未被材质改动破坏）', () => {
    const world = new WorldScenery('RTLS')
    const mesh = findLandPatchMesh(world)

    const targetElevationM = SITES.landingZone.elevation
    const position = mesh.geometry.getAttribute('position')
    expect(position.count).toBeGreaterThan(300) // 1 圆心 + 8 环 * 48 段

    // 圆心顶点（index 0）：distanceM = 到 ENU 原点的水平距离，海拔用发射场海拔
    const centerX = position.getX(0)
    const centerZ = position.getZ(0)
    const centerY = position.getY(0)
    const distanceM = Math.hypot(centerX, centerZ)
    const expectedCenterY = groundEnuZ(distanceM, SITES.launchPad.elevation, targetElevationM)
    // position 用 Float32BufferAttribute 存储，只有约 7 位有效数字，容差放宽到
    // 厘米级（对 17 m 量级的下沉值而言足够严格）
    expect(centerY).toBeCloseTo(expectedCenterY, 2)

    // 随机取最外环上一个顶点，核对同一公式仍然成立
    const lastIndex = position.count - 1
    const x = position.getX(lastIndex)
    const z = position.getZ(lastIndex)
    const y = position.getY(lastIndex)
    const d = Math.hypot(x, z)
    // 最外环上仿真地面海拔按 simGroundElevation 在发射场海拔与 0 间线性插值，
    // 这里只核对下沉幅值随距离增大（不重复实现 simGroundElevation 的插值细节）
    expect(y).toBeLessThan(expectedCenterY)
    void d
  })

  it('陆地色块着色改为片元级 GLSL 注入：不再有顶点色 attribute，onBeforeCompile 真的往内置着色器里写代码', () => {
    const world = new WorldScenery('RTLS')
    const mesh = findLandPatchMesh(world)
    const material = mesh.material as THREE.MeshStandardMaterial

    // 顶点色曾是这次返工要修的根因（385 个顶点插值在近距离视角下被抹平成
    // 纯色，见 buildLandPatch 注释）——它不该再存在
    expect(mesh.geometry.getAttribute('color')).toBeUndefined()
    expect(typeof material.onBeforeCompile).toBe('function')

    // 用带锚点的最小 GLSL 片段模拟 three 内置模板，验证 onBeforeCompile
    // 真的执行了字符串替换、而不是只声明了一个空函数
    const fakeShader = {
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <color_fragment>\n}',
      uniforms: {} as Record<string, { value: unknown }>,
    }
    material.onBeforeCompile(
      fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    )

    // 顶点着色器：按世界坐标（不是 UV）算出的世界位置被传给片元着色器
    expect(fakeShader.vertexShader).toContain(
      'vLandWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    )

    // 片元着色器：diffuseColor 被替换成按世界坐标算出的颜色，而不是保留 three
    // 默认的常量 diffuse 或退回顶点色插值
    expect(fakeShader.fragmentShader).toContain(
      'diffuseColor.rgb = landPatchSurfaceColor(vLandWorldPosition.xz);',
    )

    // 多尺度地貌噪声：三个独立频率项都要出现在片元着色器里，少一个就是退回
    // 单一尺度（回到"整块纯色"问题的根因——采样点太稀被插值/被单一低频噪声抹平）
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uFineFrequency)')
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uMidFrequency)')
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uCoarseFrequency)')

    // uniform 真的被赋值了对应的频率常量，不是只在 GLSL 文本里声明了却没接线
    expect(fakeShader.uniforms.uFineFrequency?.value).toBeCloseTo(LAND_TEXTURE_FINE_FREQUENCY, 12)
    expect(fakeShader.uniforms.uMidFrequency?.value).toBeCloseTo(LAND_TEXTURE_MID_FREQUENCY, 12)
    expect(fakeShader.uniforms.uCoarseFrequency?.value).toBeCloseTo(LAND_TEXTURE_COARSE_FREQUENCY, 12)
  })

  it('多尺度地貌噪声的三个频率分别落在几十米/几百米/公里量级，且从细到粗单调递减', () => {
    const fineWavelengthM = 1 / LAND_TEXTURE_FINE_FREQUENCY
    const midWavelengthM = 1 / LAND_TEXTURE_MID_FREQUENCY
    const coarseWavelengthM = 1 / LAND_TEXTURE_COARSE_FREQUENCY

    expect(fineWavelengthM).toBeGreaterThanOrEqual(10)
    expect(fineWavelengthM).toBeLessThan(100)

    expect(midWavelengthM).toBeGreaterThanOrEqual(100)
    expect(midWavelengthM).toBeLessThan(1_000)

    expect(coarseWavelengthM).toBeGreaterThanOrEqual(1_000)
    expect(coarseWavelengthM).toBeLessThan(100_000)

    expect(LAND_TEXTURE_FINE_FREQUENCY).toBeGreaterThan(LAND_TEXTURE_MID_FREQUENCY)
    expect(LAND_TEXTURE_MID_FREQUENCY).toBeGreaterThan(LAND_TEXTURE_COARSE_FREQUENCY)
  })

  it('地球材质关闭场景雾，陆地色块材质保留雾——雾密度按箭体轨迹 0~140 km 尺度整定，套到 6378 km 的地球上会被整片糊成雾色', () => {
    const world = new WorldScenery('RTLS')
    const earthMesh = world.object.children.find((child) => child.name === 'earth') as THREE.Mesh
    const landMesh = findLandPatchMesh(world)

    expect((earthMesh.material as THREE.MeshStandardMaterial).fog).toBe(false)
    // MeshStandardMaterial 默认 fog=true，陆地色块（半径 30 km，与雾的整定
    // 尺度同量级）应保持默认，不能被一起关掉
    expect((landMesh.material as THREE.MeshStandardMaterial).fog).not.toBe(false)
  })

  it('dispose() 后不残留未释放的 disposables（仅回归性冒烟，不重复验证 three.js 内部行为）', () => {
    const world = new WorldScenery('ASDS')
    expect(() => world.dispose()).not.toThrow()
  })
})

/**
 * 回归：地球贴图的字节必须是 sRGB 编码值，不能是 THREE.Color 的线性分量。
 *
 * three r152 起 ColorManagement 默认开启，`new THREE.Color(hex)` 把十六进制按
 * sRGB 解释后转成**线性**存进 .r/.g/.b。若直接 `color.r * 255` 写字节、又把
 * 贴图标成 SRGBColorSpace，同一段数据会被线性化两次，albedo 暗约 11 倍——
 * 实机表现是整个地球黑掉（采样 #000105），贴图算得再准也看不见。
 *
 * 这条断言盯的是「字节值域」而不是某个具体像素：像素落在海还是陆由噪声决定，
 * 但只要转换正确，整张图的分量峰值就必然接近四个基色里最亮的那个 sRGB 分量。
 */
describe('地球贴图的色彩空间编码', () => {
  it('贴图字节是 sRGB 值，不是被二次线性化的暗值', () => {
    const { colorMap } = buildEarthSurfaceTextures()
    const data = colorMap.image.data as Uint8Array

    let maxR = 0
    let maxG = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > maxR) maxR = data[i]
      if (data[i + 1] > maxG) maxG = data[i + 1]
    }

    // 四个基色里红分量最大的是陆地高地 0x6b5a3f（0x6b = 107）；绿分量最大的
    // 是浅海 0x1f5570（0x55 = 85）。双重线性化会把它们压到 40 / 24 上下，
    // 阈值取真值的 ~75% 既能抓住这个量级的错误，又不会因噪声阈值微调而误报。
    expect(maxR).toBeGreaterThan(80)
    expect(maxG).toBeGreaterThan(60)
  })

  it('粗糙度贴图不做色彩空间转换（它是标量，不是颜色）', () => {
    const { roughnessMap } = buildEarthSurfaceTextures()
    expect(roughnessMap.colorSpace).toBe(THREE.NoColorSpace)
  })
})
