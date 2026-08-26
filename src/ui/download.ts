/**
 * 浏览器文件下载工具。
 *
 * 内容生成（JSON 全量 / 采样 CSV / 决策 CSV 具体怎么序列化）不归本模块管——
 * 那是导出逻辑自己的职责，本模块只做"把一段已经生成好的文本存成文件"这件
 * 与内容无关的浏览器操作，供调用方在拿到序列化字符串后统一调用。
 */

/**
 * 触发浏览器下载一段文本内容。
 */
export function triggerDownload(filename: string, mime: string, content: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)

  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  // 必须先挂进 DOM 才能在所有浏览器里可靠触发下载（部分浏览器对游离节点的
  // click() 不生效），随即立刻移除，不在页面上留下痕迹。
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
