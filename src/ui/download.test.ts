// @vitest-environment jsdom
/**
 * triggerDownload 的行为测试。
 *
 * jsdom 不实现 URL.createObjectURL/revokeObjectURL，测试里手动 stub；
 * 断言只关心"构造了正确的下载 <a>、点击过、清理过"，不关心 Blob 内部字节。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { triggerDownload } from './download'

describe('triggerDownload', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('构造 <a download> 触发点击后立即从 DOM 移除，并 revoke URL', () => {
    let capturedAnchor: HTMLAnchorElement | null = null
    const clickSpy = vi.fn()
    const originalCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const node = originalCreateElement(tag)
      if (tag === 'a') {
        capturedAnchor = node as HTMLAnchorElement
        node.click = clickSpy
      }
      return node
    })

    triggerDownload('run.json', 'application/json', '{"ok":true}')

    expect(capturedAnchor).not.toBeNull()
    expect(capturedAnchor!.download).toBe('run.json')
    expect(capturedAnchor!.href).toBe('blob:mock-url')
    expect(clickSpy).toHaveBeenCalledOnce()
    expect(document.body.contains(capturedAnchor)).toBe(false)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url')
  })

  it('用传入的 mime 类型构造 Blob', () => {
    let capturedBlob: Blob | null = null
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      capturedBlob = obj as Blob
      return 'blob:mock-url'
    })

    triggerDownload('samples.csv', 'text/csv', 't,alt\n0,0\n')

    expect(capturedBlob).not.toBeNull()
    expect(capturedBlob!.type).toBe('text/csv')
  })
})
