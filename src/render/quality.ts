export type RenderQuality = 'high' | 'balanced'

export function defaultRenderQuality({
  innerWidth = Infinity, innerHeight = Infinity, coarsePointer,
}: { innerWidth?: number; innerHeight?: number; coarsePointer?: boolean } = {}): RenderQuality {
  return coarsePointer && Math.min(innerWidth, innerHeight) <= 844 ? 'balanced' : 'high'
}
