import type { BilingualText } from '@/i18n'

export const CNSA_FOOTAGE_NOTICE: BilingualText = [
  '天问二号 256×256 WebP 实拍对照帧源自国家航天局（CNSA）与国防科工局 2026-12-05 公开报道视频。版权归原权利人所有，明确排除在本仓库 GPL-3.0 授权范围之外，仅供非营利科普研究对照。下游商业分发或纯 GPL 发行须删除整个 public/media/cnsa-ho3-rehearsal/ 目录。删除后应用可正常构建与运行，并自动使用 3D 模型对照，仍可导入本地 MP4。',
  'The Tianwen-2 256×256 WebP reference frames come from public footage released by CNSA and SASTIND on 2026-12-05. Copyright remains with the original rights holders. The frames are excluded from this repository’s GPL-3.0 license and provided solely for non-commercial educational and research comparison. Remove the entire public/media/cnsa-ho3-rehearsal/ directory for downstream commercial or GPL-only distributions. The app still builds and runs with 3D comparison and local MP4 import.',
]

export const TIANWEN2_REFERENCES = {
  note: [
    'CNSA／国防科工局实拍帧为非 GPL 影像。548 帧纯数值轨道与翻滚姿态反演索引源自 exoplanet5/tianwen-2 v2，Copyright (c) 2026 Zhuoxiao，按 MIT License 授权。',
    'CNSA/SASTIND reference frames are non-GPL imagery. The 548-frame numerical trajectory and tumbling pose index derives from exoplanet5/tianwen-2 v2, Copyright (c) 2026 Zhuoxiao, under the MIT License.',
  ],
  sources: [
    ['https://www.cnsa.gov.cn/n6758823/n6758838/c10820602/content.html',
      ['国家航天局 · 天问二号首次小行星采样通报（2026-12-05）', 'CNSA · First asteroid sampling by Tianwen-2 (2026-12-05)']],
    ['https://www.sastind.gov.cn/video/2026120502.mp4',
      ['国防科工局 · 采样监视影像（2026-12-05）', 'SASTIND · Sampling monitor footage (2026-12-05)']],
    ['https://link.springer.com/article/10.1007/s11214-026-01268-9',
      ['Zhang, R., Zhang, H. 等（2026）· 天问二号任务 · Space Science Reviews 222:11', 'Zhang, R., Zhang, H., et al. (2026) · Tianwen-2 Mission · Space Science Reviews 222:11']],
    ['https://github.com/exoplanet5/tianwen-2',
      ['Zhuoxiao · 2016 HO3 形状与翻滚重建（MIT）', 'Zhuoxiao · 2016 HO3 shape and tumbling reconstruction (MIT)']],
    ['https://mp.weixin.qq.com/s/tIq9hqq1SNBQhxEAlbdqSA',
      ['中国航天科技集团 · 天问二号 1:1 构型', 'CASC · Full-scale Tianwen-2 configuration']],
  ],
} as const
