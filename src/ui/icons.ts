/**
 * 开源图标封装（lucide，ISC 协议）。
 * 按需引入单图标树节点，由 Vite/Rollup 自动 tree-shake。
 */

import { createElement, type IconNode } from 'lucide'

export {
  Activity,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleHelp,
  Crosshair,
  Download,
  Eye,
  FastForward,
  FileText,
  Info,
  Keyboard,
  Languages,
  Layers,
  Loader2,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Rewind,
  Rocket,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  StepForward,
  Sun,
  Trash2,
  TriangleAlert,
  Vibrate,
  Video,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from 'lucide'

export interface IconOptions {
  size?: number
  strokeWidth?: number
  className?: string
}

/** 创建可继承 currentColor 的内联 SVG 图标节点。 */
export function createIcon(node: IconNode, options: IconOptions = {}): SVGElement {
  const { size = 15, strokeWidth = 1.85, className } = options
  const svg = createElement(node, {
    width: size,
    height: size,
    'stroke-width': strokeWidth,
    'aria-hidden': 'true',
    focusable: 'false',
    class: className ? `ui-icon ${className}` : 'ui-icon',
  })
  return svg
}
