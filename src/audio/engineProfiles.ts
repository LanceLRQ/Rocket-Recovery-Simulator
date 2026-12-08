import type { VehicleId } from '@/types'

export interface EngineAcousticProfile {
  subHz: number
  subGain: number
  roarGain: number
  roarLpfHz: number
  crackleGain: number
  turbineHz: number
  turbineGain: number
}

export const ENGINE_ACOUSTIC_PROFILES: Readonly<Record<VehicleId, EngineAcousticProfile>> = {
  // 33 台高压甲烷 Raptor，低频体量最大，喷流爆裂密集。
  SUPER_HEAVY: { subHz: 36, subGain: 1.40, roarGain: 1.05, roarLpfHz: 5400, crackleGain: 0.72, turbineHz: 2200, turbineGain: 0.13 },
  // 3 台 Raptor，轰鸣更紧致，高压甲烷喷射啸叫突出。
  STARSHIP: { subHz: 61, subGain: 0.64, roarGain: 0.70, roarLpfHz: 7200, crackleGain: 0.32, turbineHz: 3500, turbineGain: 0.28 },
  // 9 台燃气发生器循环煤油 Merlin，偏中低频，爆裂颗粒清晰。
  FALCON9: { subHz: 53, subGain: 0.82, roarGain: 0.84, roarLpfHz: 4400, crackleGain: 0.56, turbineHz: 1700, turbineGain: 0.11 },
  // 27 台 Merlin 1D 三芯并联，极低频隆鸣更浑厚，激波爆裂层叠。
  FALCON_HEAVY: { subHz: 40, subGain: 1.28, roarGain: 1.02, roarLpfHz: 4700, crackleGain: 0.70, turbineHz: 1750, turbineGain: 0.13 },
  // 9 台甲烷 TQ-12A，宽频轰鸣圆润，高频射流细密。
  zhuque3: { subHz: 68, subGain: 0.69, roarGain: 0.75, roarLpfHz: 8000, crackleGain: 0.24, turbineHz: 3000, turbineGain: 0.23 },
  // 7 台高压补燃煤油 YF-100 系列，低频压迫感和激波喷流突出。
  CZ10B: { subHz: 44, subGain: 1.05, roarGain: 0.96, roarLpfHz: 4900, crackleGain: 0.60, turbineHz: 2000, turbineGain: 0.16 },
  // 7 台大推力富氧补燃 BE-4，低频隆鸣配合清亮的甲烷射流。
  NEW_GLENN: { subHz: 46, subGain: 1.08, roarGain: 0.97, roarLpfHz: 6900, crackleGain: 0.39, turbineHz: 2850, turbineGain: 0.23 },
  // 单台 BE-3PM 氢氧发动机。
  NEW_SHEPARD: { subHz: 58, subGain: 0.80, roarGain: 0.79, roarLpfHz: 7600, crackleGain: 0.24, turbineHz: 3400, turbineGain: 0.27 },
}
