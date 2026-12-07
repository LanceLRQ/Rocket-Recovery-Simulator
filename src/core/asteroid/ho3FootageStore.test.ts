import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHo3FootageStore, parseTw2Pack } from './ho3FootageStore'

const BASE = '/test-media/'
const CACHE = 'touchdownlab-ho3-footage-v1'

function makePack(start: number, end: number) {
  const count = end - start + 1
  const tableEnd = 8 + count * 10
  const buffer = new ArrayBuffer(tableEnd + count)
  new Uint8Array(buffer).set([84, 87, 50, 80])
  const view = new DataView(buffer)
  view.setUint16(4, 1, true)
  view.setUint16(6, count, true)
  for (let i = 0; i < count; i++) {
    const entry = 8 + i * 10
    view.setUint16(entry, start + i, true)
    view.setUint32(entry + 2, tableEnd + i, true)
    view.setUint32(entry + 6, 1, true)
    view.setUint8(tableEnd + i, start + i)
  }
  return buffer
}

function scenario() {
  const packs = [makePack(0, 29), makePack(30, 39), makePack(40, 49)]
  const chunks = ['300m', '34m', 'final'].map((id, i) => ({
    id, file: `pack-${id}.tw2pack`, start: [0, 30, 40][i]!, end: [29, 39, 49][i]!,
    bytes: packs[i]!.byteLength, sha256: String(i + 1).repeat(16),
  }))
  const totalBytes = packs.reduce((sum, pack) => sum + pack.byteLength, 0)
  const manifest = { version: 1, format: 'TW2P', frameCount: 50, totalBytes, chunks }
  const urls = chunks.map(chunk => `${BASE}${chunk.file}?v=${chunk.sha256}`)
  const fetch = vi.fn<typeof globalThis.fetch>(async url => url === `${BASE}manifest.json`
    ? Response.json(manifest) : new Response(packs[urls.indexOf(String(url))]!))
  return { fetch, chunks, urls, packs, totalBytes }
}

function cacheStorage() {
  const entries = new Map<string, Response>()
  const match = vi.fn(async (url: string) => entries.get(url)?.clone())
  const put = vi.fn(async (url: string, response: Response) => { entries.set(url, response.clone()) })
  const cache = {
    open: vi.fn(async () => ({ match, put }) as unknown as Cache),
    delete: vi.fn(async () => { entries.clear(); return true }),
  }
  return { cache, match, put }
}

function stubBitmaps() {
  const bitmaps: { close: ReturnType<typeof vi.fn> }[] = []
  const decode = vi.fn(async () => {
    const bitmap = { close: vi.fn() }
    bitmaps.push(bitmap)
    return bitmap
  })
  vi.stubGlobal('createImageBitmap', decode)
  return { decode, bitmaps }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TW2P', () => {
  it('按小端索引返回共享原始缓冲的帧切片', () => {
    const buffer = makePack(96, 98)
    const frames = parseTw2Pack(buffer)
    expect([...frames.keys()]).toEqual([96, 97, 98])
    expect(frames.get(97)?.buffer).toBe(buffer)
    expect(frames.get(97)).toEqual(Uint8Array.of(97))
    new Uint8Array(buffer)[39] = 42
    expect(frames.get(97)?.[0]).toBe(42)
  })

  it('拒绝损坏的魔数、版本、截断索引和越界帧', () => {
    const buffer = makePack(0, 1)
    const view = new DataView(buffer)
    view.setUint8(0, 0)
    expect(() => parseTw2Pack(buffer)).toThrow(/header/i)
    view.setUint8(0, 84)
    view.setUint16(4, 2, true)
    expect(() => parseTw2Pack(buffer)).toThrow(/version/i)
    view.setUint16(4, 1, true)
    expect(() => parseTw2Pack(buffer.slice(0, 17))).toThrow(/index/i)
    view.setUint32(10, 8, true)
    expect(() => parseTw2Pack(buffer)).toThrow(/bounds/i)
    view.setUint32(10, buffer.byteLength - 1, true)
    view.setUint32(14, 4, true)
    expect(() => parseTw2Pack(buffer)).toThrow(/bounds/i)
  })
})

describe('HO3 footage store', () => {
  it.each([undefined, '', '  '])('未配置远程地址 %j 时不发请求，清缓存后仍可用本地入口', async base => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', base)
    const fetch = vi.fn<typeof globalThis.fetch>()
    const { cache } = cacheStorage()
    const store = createHo3FootageStore({ fetch, cache })
    expect(store.requestFrame(0)).toBeUndefined()
    expect(store.status.state).toBe('unavailable')
    store.prefetchRemaining()
    await store.clearCache()
    expect(cache.delete).toHaveBeenCalledWith(CACHE)
    expect(store.requestFrame(1)).toBeUndefined()
    expect(store.status.state).toBe('unavailable')
    expect(fetch).not.toHaveBeenCalled()
    store.dispose()
  })

  it.each(['env', 'override'] as const)('从 %s 延迟读取清单和分包并缓存', async source => {
    const base = 'https://media.example.com/cnsa-ho3-rehearsal'
    const pack = makePack(0, 0)
    const file = 'pack-300m.tw2pack'
    const sha256 = '1234567890abcdef'
    const manifest = { version: 1, format: 'TW2P', frameCount: 1, totalBytes: pack.byteLength,
      chunks: [{ id: '300m', file, sha256, start: 0, end: 0, bytes: pack.byteLength }] }
    const fetch = vi.fn<typeof globalThis.fetch>(async url => String(url).endsWith('manifest.json')
      ? Response.json(manifest) : new Response(pack))
    const { cache, put } = cacheStorage()
    stubBitmaps()
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', source === 'env' ? ` ${base} ` : 'https://unused.example.com/')
    const store = createHo3FootageStore({ baseUrl: source === 'override' ? base : undefined, fetch, cache })
    expect(fetch).not.toHaveBeenCalled()
    expect(await store.requestFrame(0)).toMatchObject({ kind: 'image' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${base}/manifest.json`, `${base}/${file}?v=${sha256}`])
    expect(put).toHaveBeenCalledTimes(2)
    expect(store.status.state).toBe('ready')
    store.dispose()
  })

  it('显式传入空地址覆盖环境变量', () => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', BASE)
    const fetch = vi.fn<typeof globalThis.fetch>()
    const store = createHo3FootageStore({ baseUrl: '', fetch, cache: null })
    expect(store.requestFrame(0)).toBeUndefined()
    expect(store.status.state).toBe('unavailable')
    expect(fetch).not.toHaveBeenCalled()
    store.dispose()
  })

  it('优先请求当前阶段，去重同包请求，在空闲时串行预取余包', async () => {
    const { fetch, urls, totalBytes } = scenario()
    const { decode } = stubBitmaps()
    vi.useFakeTimers()
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    const listener = vi.fn()
    store.subscribe(listener)
    expect(fetch).not.toHaveBeenCalled()
    await Promise.all([store.requestFrame(41), store.requestFrame(41)])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BASE}manifest.json`, urls[2]])
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ state: 'loading', activeChunkId: 'final' }))
    expect(store.requestFrame(41)).toMatchObject({ kind: 'image' })
    await Promise.resolve()
    expect(decode).toHaveBeenCalledTimes(3)
    store.prefetchRemaining()
    expect(fetch).toHaveBeenCalledTimes(2)
    await vi.runAllTimersAsync()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BASE}manifest.json`, urls[2], urls[0], urls[1]])
    expect(store.status).toMatchObject({ state: 'ready', loadedChunks: 3, loadedBytes: totalBytes, cachedBytes: 0 })
    store.dispose()
  })

  it('跨实例复用带版本的 CacheStorage，并在断网时读取已保存的清单', async () => {
    const { fetch, urls, chunks } = scenario()
    const { cache, put } = cacheStorage()
    stubBitmaps()
    const first = createHo3FootageStore({ baseUrl: BASE, fetch, cache })
    await first.requestFrame(31)
    await vi.waitFor(() => expect(first.status.cachedBytes).toBe(chunks[1]!.bytes))
    expect(put).toHaveBeenCalledWith(urls[1], expect.any(Response))
    expect(cache.open).toHaveBeenCalledWith(CACHE)
    first.dispose()

    const offline = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('offline'))
    const second = createHo3FootageStore({ baseUrl: BASE, fetch: offline, cache })
    await expect(second.requestFrame(32)).resolves.toMatchObject({ kind: 'image' })
    expect(offline.mock.calls.map(([url]) => url)).toEqual([`${BASE}manifest.json`])
    expect(second.status).toMatchObject({ state: 'ready', cachedBytes: chunks[1]!.bytes })
    second.dispose()
  })

  it('流式读取分包时先报告已接收字节，读完才计为已加载', async () => {
    const { fetch, packs, chunks } = scenario()
    stubBitmaps()
    let input!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(controller) { input = controller } })
    const load = fetch.getMockImplementation()!
    fetch.mockImplementation((url, options) => String(url).includes('.tw2pack')
      ? Promise.resolve(new Response(stream)) : load(url, options))
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    const bytes = new Uint8Array(packs[2]!)
    const pending = store.requestFrame(41)
    input.enqueue(bytes.subarray(0, 20))
    await vi.waitFor(() => expect(store.status).toMatchObject({ state: 'loading', activeChunkId: 'final', loadedBytes: 20, loadedChunks: 0 }))
    input.enqueue(bytes.subarray(20))
    input.close()
    expect(await pending).toMatchObject({ kind: 'image' })
    expect(store.status).toMatchObject({ state: 'ready', loadedBytes: chunks[2]!.bytes, loadedChunks: 1 })
    store.dispose()
  })

  it.each([404, 'network', 'spa'])('清单缺失（%s）时只尝试一次，进入 unavailable', async reason => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      if (reason === 'network') throw new TypeError('offline')
      return reason === 'spa' ? new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })
        : new Response(null, { status: 404 })
    })
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    expect(await store.requestFrame(1)).toBeUndefined()
    expect(await store.requestFrame(41)).toBeUndefined()
    if (reason !== 'network') {
      store.pause()
      expect(await store.requestFrame(42)).toBeUndefined()
    }
    expect(store.status.state).toBe('unavailable')
    expect(fetch).toHaveBeenCalledOnce()
    store.dispose()
  })

  it('首次断网时停止自动重试，重新打开后可以恢复请求', async () => {
    const { fetch } = scenario()
    stubBitmaps()
    fetch.mockRejectedValueOnce(new TypeError('offline'))
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    expect(await store.requestFrame(0)).toBeUndefined()
    expect(store.status.state).toBe('unavailable')
    expect(await store.requestFrame(41)).toBeUndefined()
    expect(fetch).toHaveBeenCalledOnce()
    store.pause()
    expect(await store.requestFrame(41)).toMatchObject({ kind: 'image' })
    expect(store.status.state).toBe('ready')
    store.dispose()
  })

  it('LRU 命中同步返回，并关闭超出 24 帧的最久未用位图', async () => {
    const { fetch } = scenario()
    const { bitmaps } = stubBitmaps()
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    const first = await store.requestFrame(0)
    expect(store.requestFrame(0)).toBe(first)
    for (let index = 3; index < 29; index += 3) await store.requestFrame(index)
    expect(bitmaps[0]!.close).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(bitmaps.filter(bitmap => bitmap.close.mock.calls.length === 0)).toHaveLength(24))
    store.dispose()
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('暂停时取消进行中请求和后续预取，重新请求可以恢复', async () => {
    const { fetch, urls } = scenario()
    stubBitmaps()
    fetch.mockImplementationOnce(async (_url, options) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
    }))
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache: null })
    const pending = store.requestFrame(41)
    store.pause()
    expect(await pending).toBeUndefined()
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(await store.requestFrame(41)).toMatchObject({ kind: 'image' })
    store.prefetchRemaining()
    store.pause()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BASE}manifest.json`, `${BASE}manifest.json`, urls[2]])
    store.dispose()
  })

  it('清空命名缓存和内存帧，并关闭释放期间才完成解码的位图', async () => {
    const { fetch } = scenario()
    const { cache } = cacheStorage()
    const { decode, bitmaps } = stubBitmaps()
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache })
    await store.requestFrame(0)
    let complete!: (bitmap: Awaited<ReturnType<typeof decode>>) => void
    decode.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const pending = store.requestFrame(7)
    await store.clearCache()
    expect(cache.delete).toHaveBeenCalledWith(CACHE)
    expect(store.status).toMatchObject({ state: 'idle', loadedChunks: 0, loadedBytes: 0, cachedBytes: 0 })
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
    const late = { close: vi.fn() }
    complete(late)
    expect(await pending).toBeUndefined()
    expect(late.close).toHaveBeenCalledOnce()
    expect(await store.requestFrame(0)).toMatchObject({ kind: 'image' })
    store.dispose()
    expect(store.requestFrame(1)).toBeUndefined()
  })

  it('CacheStorage 拒绝访问时退回内存，并回收 HTMLImageElement 的对象 URL', async () => {
    const { fetch } = scenario()
    const { cache } = cacheStorage()
    cache.open.mockRejectedValue(new Error('not allowed'))
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal('Image', class {
      decode = vi.fn().mockResolvedValue(undefined)
      removeAttribute = vi.fn()
    })
    const createUrl = vi.spyOn(URL, 'createObjectURL')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL')
    const store = createHo3FootageStore({ baseUrl: BASE, fetch, cache })
    expect(await store.requestFrame(0)).toMatchObject({ kind: 'image' })
    expect(createUrl).toHaveBeenCalled()
    expect(revokeUrl).toHaveBeenCalledWith(createUrl.mock.results[0]!.value)
    expect(store.status.cachedBytes).toBe(0)
    store.dispose()
  })
})
