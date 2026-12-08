const CACHE_NAME = 'touchdownlab-ho3-footage-v1'
const DECODED_FRAME_LIMIT = 24

type Tw2Pack = Map<number, Uint8Array<ArrayBuffer>>

export function parseTw2Pack(buffer: ArrayBuffer): Tw2Pack {
  const view = new DataView(buffer)
  if (view.byteLength < 8 || view.getUint32(0) !== 0x54573250) throw new Error('Invalid TW2P header')
  if (view.getUint16(4, true) !== 1) throw new Error('Unsupported TW2P version')
  const tableEnd = 8 + view.getUint16(6, true) * 10
  if (tableEnd > view.byteLength) throw new Error('Truncated TW2P index')

  const frames: Tw2Pack = new Map()
  for (let entry = 8; entry < tableEnd; entry += 10) {
    const frameIndex = view.getUint16(entry, true)
    const offset = view.getUint32(entry + 2, true)
    const length = view.getUint32(entry + 6, true)
    if (offset < tableEnd || !length || offset + length > view.byteLength) throw new Error('TW2P frame out of bounds')
    if (frames.has(frameIndex)) throw new Error('Duplicate TW2P frame index')
    frames.set(frameIndex, new Uint8Array(buffer, offset, length))
  }
  return frames
}

interface FootageChunk {
  id: string
  file: string
  start: number
  end: number
  bytes: number
  sha256: string
}

interface FootageManifest {
  version: number
  format: string
  frameCount: number
  totalBytes: number
  chunks: FootageChunk[]
}

function readManifest(value: unknown): FootageManifest {
  const manifest = value as FootageManifest | null
  if (manifest?.version !== 1 || manifest.format !== 'TW2P' || !Array.isArray(manifest.chunks) || !manifest.chunks.length) {
    throw new Error('Invalid TW2P manifest')
  }
  let nextFrame = 0, totalBytes = 0
  const ids = new Set<string>()
  for (const chunk of manifest.chunks) {
    if (!chunk || typeof chunk.id !== 'string' || !chunk.id || ids.has(chunk.id) ||
        typeof chunk.file !== 'string' || !/^[\w-]+\.tw2pack$/.test(chunk.file) ||
        typeof chunk.sha256 !== 'string' || !/^[\da-f]{16,64}$/i.test(chunk.sha256) ||
        chunk.start !== nextFrame || !Number.isInteger(chunk.end) || chunk.end < chunk.start || chunk.end > 0xffff ||
        !Number.isSafeInteger(chunk.bytes) || chunk.bytes < 8 + (chunk.end - chunk.start + 1) * 11) {
      throw new Error('Invalid TW2P chunk descriptor')
    }
    ids.add(chunk.id)
    nextFrame = chunk.end + 1
    totalBytes += chunk.bytes
  }
  if (manifest.frameCount !== nextFrame || manifest.totalBytes !== totalBytes) throw new Error('Invalid TW2P manifest totals')
  return manifest
}

type DecodedFrame = { kind: 'image'; image: ImageBitmap | HTMLImageElement }
export type Ho3FootageFrame = DecodedFrame | { kind: 'video'; video: HTMLVideoElement }

export interface Ho3FootageStatus {
  state: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  activeChunkId?: string
  loadedChunks: number
  totalChunks: number
  loadedBytes: number
  totalBytes: number
  cachedBytes: number
  offlineReady: boolean
  localVideoName?: string
  targetChunkLoadedBytes?: number
  targetChunkTotalBytes?: number
}

interface Ho3FootageOptions {
  baseUrl?: string
  fetch?: typeof globalThis.fetch
  cache?: Pick<CacheStorage, 'open' | 'delete'> | null
}

function browserCacheStorage(): CacheStorage | undefined {
  try { return globalThis.caches } catch { return undefined }
}

function releaseImage(image: DecodedFrame['image']) {
  if ('close' in image) image.close()
  else image.removeAttribute('src')
}

async function decodeImage(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<DecodedFrame['image']> {
  const blob = new Blob([bytes], { type: 'image/webp' })
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob)

  const image = new Image()
  const url = URL.createObjectURL(blob)
  const abort = () => {
    image.removeAttribute('src')
    URL.revokeObjectURL(url)
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    image.src = url
    await image.decode()
    return image
  } finally {
    signal.removeEventListener('abort', abort)
    if (!signal.aborted) URL.revokeObjectURL(url)
  }
}

export function createHo3FootageStore(options: Ho3FootageOptions = {}) {
  const baseUrl = options.baseUrl !== undefined ? options.baseUrl : (import.meta.env.VITE_HO3_MEDIA_BASE_URL ?? '').trim()
  const base = baseUrl && !baseUrl.endsWith('/') ? `${baseUrl}/` : baseUrl
  const fetchMedia = options.fetch ?? globalThis.fetch.bind(globalThis)
  const storage = options.cache === undefined ? browserCacheStorage() : options.cache
  const subscribers = new Set<(status: Ho3FootageStatus) => void>()
  const packs = new Map<string, Tw2Pack>()
  const cachedChunks = new Set<string>()
  const failedChunks = new Set<string>()
  const pendingChunks = new Map<string, { progress: { bytes: number }; promise: Promise<Tw2Pack | undefined> }>()
  const decoded = new Map<number, DecodedFrame>()
  const pendingImages = new Map<number, Promise<DecodedFrame | undefined>>()
  const failedImages = new Set<number>()
  let controller = new AbortController()
  let openedCache: Promise<Cache | undefined> | undefined
  let clearing: Promise<void> | undefined
  let manifest: FootageManifest | undefined
  let manifestRequest: Promise<FootageManifest | undefined> | undefined
  let manifestFailure: 'missing' | 'offline' | 'error' | undefined
  let manifestCached = false
  let local: { kind: 'video'; video: HTMLVideoElement; url: string; name: string } | undefined
  let targetFrame: number | undefined
  let targetChunk: string | undefined
  let prefetch = false
  let cancelIdle: (() => void) | undefined
  let disposed = false

  function snapshot(): Ho3FootageStatus {
    const chunks = manifest?.chunks ?? []
    const cachedBytes = chunks.reduce((bytes, chunk) => bytes + (cachedChunks.has(chunk.id) ? chunk.bytes : 0), 0)
    const loadedBytes = chunks.reduce((bytes, chunk) => bytes + (packs.has(chunk.id)
      ? chunk.bytes : pendingChunks.get(chunk.id)?.progress.bytes ?? 0), 0)
    const failed = (targetChunk !== undefined && failedChunks.has(targetChunk)) ||
      (targetFrame !== undefined && failedImages.has(targetFrame))
    const state = !base ? 'unavailable' : manifestFailure ? (manifestFailure === 'error' ? 'error' : 'unavailable')
      : manifestRequest || pendingChunks.size ? 'loading' : failed ? 'error' : packs.size ? 'ready' : 'idle'
    const activeChunkId = targetChunk !== undefined && pendingChunks.has(targetChunk) ? targetChunk
      : pendingChunks.keys().next().value ?? targetChunk
    const targetDescriptor = targetChunk !== undefined ? chunks.find(chunk => chunk.id === targetChunk) : undefined
    const targetChunkTotalBytes = targetDescriptor?.bytes
    const targetChunkLoadedBytes = targetDescriptor
      ? (packs.has(targetDescriptor.id) ? targetDescriptor.bytes : pendingChunks.get(targetDescriptor.id)?.progress.bytes ?? 0)
      : undefined
    return {
      state, activeChunkId, loadedChunks: packs.size, totalChunks: chunks.length, loadedBytes,
      totalBytes: manifest?.totalBytes ?? 0, cachedBytes,
      offlineReady: manifestCached && chunks.length > 0 && cachedChunks.size === chunks.length,
      localVideoName: local?.name,
      targetChunkLoadedBytes,
      targetChunkTotalBytes,
    }
  }

  function publish() {
    const status = snapshot()
    for (const listener of subscribers) listener(status)
  }

  function openCache() {
    return openedCache ??= Promise.resolve().then(() => storage?.open(CACHE_NAME)).catch(() => undefined)
  }

  function findCached(url: string) {
    return openCache().then(cache => cache?.match(url)).catch(() => undefined)
  }

  function saveCached(url: string, response: Response, signal: AbortSignal) {
    return openCache().then(async cache => {
      if (!cache || signal.aborted) return false
      await cache.put(url, response)
      return true
    }).catch(() => false)
  }

  async function loadManifest(signal: AbortSignal) {
    const url = `${base}manifest.json`
    const network = await fetchMedia(url, { signal, cache: 'no-cache' }).catch(() => undefined)
    if (signal.aborted) return
    const response = network ?? await findCached(url)
    if (signal.aborted) return
    if (!response) {
      manifestFailure = 'offline'
      return
    }
    if (response.status === 404 || response.headers.get('content-type')?.includes('text/html')) {
      manifestFailure = 'missing'
      return
    }
    if (!response.ok) throw new Error('Unable to load TW2P manifest')
    const data = readManifest(await response.json())
    if (signal.aborted) return
    const cached = !network || await saveCached(url, Response.json(data), signal)
    if (signal.aborted) return
    manifestCached = cached
    return manifest = data
  }

  function getManifest(signal: AbortSignal) {
    if (manifest || manifestFailure) return Promise.resolve(manifest)
    if (!manifestRequest) {
      manifestRequest = loadManifest(signal).catch(() => {
        if (!signal.aborted) manifestFailure = 'error'
        return undefined
      }).finally(() => {
        if (!signal.aborted) {
          manifestRequest = undefined
          publish()
        }
      })
      publish()
    }
    return manifestRequest
  }

  function schedulePrefetch() {
    if (!prefetch || cancelIdle || !packs.size || pendingChunks.size || !manifest) return
    if (manifest.chunks.every(chunk => packs.has(chunk.id) || failedChunks.has(chunk.id))) return
    const run = () => {
      cancelIdle = undefined
      if (!pendingChunks.size && prefetch) {
        const chunk = manifest?.chunks.find(chunk => !packs.has(chunk.id) && !failedChunks.has(chunk.id))
        if (chunk) void loadChunk(chunk, controller.signal, 'low')
      }
    }
    if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      const id = requestIdleCallback(run)
      cancelIdle = () => cancelIdleCallback(id)
    } else {
      const timer = setTimeout(run, 60)
      cancelIdle = () => clearTimeout(timer)
    }
  }

  function loadChunk(chunk: FootageChunk, signal: AbortSignal, priority: 'high' | 'low') {
    const existing = pendingChunks.get(chunk.id)
    if (existing) return existing.promise
    const progress = { bytes: 0 }
    const url = `${base}${chunk.file}?v=${chunk.sha256}`
    const unpack = (buffer: ArrayBuffer) => {
      if (buffer.byteLength !== chunk.bytes) throw new Error('Unexpected TW2P chunk size')
      const pack = parseTw2Pack(buffer)
      if (pack.size !== chunk.end - chunk.start + 1 || [...pack.keys()].some(index => index < chunk.start || index > chunk.end)) {
        throw new Error('Unexpected TW2P frame range')
      }
      return pack
    }
    const promise = (async () => {
      const cached = await findCached(url)
      if (signal.aborted) return
      let pack = await cached?.arrayBuffer().then(unpack).catch(() => undefined)
      let persisted = Boolean(pack)
      if (!pack && !signal.aborted) {
        const response = await fetchMedia(url, { signal, priority })
        if (!response.ok) throw new Error('Unable to load TW2P chunk')
        const buffer = new ArrayBuffer(chunk.bytes)
        const bytes = new Uint8Array(buffer)
        const reader = response.body?.getReader()
        if (!reader) throw new Error('Missing TW2P response body')
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (signal.aborted) return
            if (done) break
            bytes.set(value, progress.bytes)
            progress.bytes += value.byteLength
            publish()
          }
        } finally {
          if (progress.bytes !== chunk.bytes) void reader.cancel().catch(() => {})
          reader.releaseLock()
        }
        if (progress.bytes !== chunk.bytes) throw new Error('Incomplete TW2P chunk')
        pack = unpack(buffer)
        persisted = await saveCached(url, new Response(buffer), signal)
      }
      if (!pack || signal.aborted) return
      if (persisted) cachedChunks.add(chunk.id)
      packs.set(chunk.id, pack)
      return pack
    })().catch(() => {
      if (!signal.aborted) failedChunks.add(chunk.id)
      return undefined
    }).finally(() => {
      if (!signal.aborted) {
        pendingChunks.delete(chunk.id)
        publish()
        schedulePrefetch()
      }
    })
    pendingChunks.set(chunk.id, { progress, promise })
    publish()
    return promise
  }

  function decode(index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
    if (failedImages.has(index)) return
    const existing = pendingImages.get(index)
    if (existing) return existing
    const promise = decodeImage(bytes, signal).then(image => {
      if (signal.aborted) {
        releaseImage(image)
        return
      }
      const frame: DecodedFrame = { kind: 'image', image }
      decoded.set(index, frame)
      if (decoded.size > DECODED_FRAME_LIMIT) {
        const oldest = decoded.keys().next().value!
        releaseImage(decoded.get(oldest)!.image)
        decoded.delete(oldest)
      }
      return frame
    }).catch(() => {
      if (!signal.aborted) {
        failedImages.add(index)
        if (index === targetFrame) publish()
      }
      return undefined
    }).finally(() => { if (!signal.aborted) pendingImages.delete(index) })
    pendingImages.set(index, promise)
    return promise
  }

  function requestFrame(index: number, consumer?: AbortSignal): Ho3FootageFrame | Promise<DecodedFrame | undefined> | undefined {
    if (disposed || clearing || consumer?.aborted) return
    if (local) return local
    if (!base || !Number.isInteger(index) || index < 0) return
    const previousFrame = targetFrame
    targetFrame = index
    const { signal } = controller
    const readFrame = (data: FootageManifest | undefined) => {
      if (signal.aborted || consumer?.aborted || !data) return
      const chunk = data.chunks.find(chunk => index >= chunk.start && index <= chunk.end)
      if (index === targetFrame) {
        const changed = targetChunk !== chunk?.id || failedImages.has(index) ||
          (previousFrame !== undefined && failedImages.has(previousFrame))
        targetChunk = chunk?.id
        if (changed) publish()
      }
      if (!chunk || failedChunks.has(chunk.id)) return
      const read = (pack: Tw2Pack | undefined) => {
        if (!pack || signal.aborted || consumer?.aborted) return
        const cached = decoded.get(index)
        if (cached) {
          decoded.delete(index)
          decoded.set(index, cached)
          return cached
        }
        const frame = decode(index, pack.get(index)!, signal)
        if (frame) void frame.then(image => {
          if (!image || signal.aborted || consumer?.aborted) return
          for (const neighbor of [index - 1, index + 1]) {
            const adjacentChunk = neighbor < chunk.start || neighbor > chunk.end
              ? data.chunks.find(candidate => neighbor >= candidate.start && neighbor <= candidate.end) : undefined
            const adjacent = adjacentChunk ? packs.get(adjacentChunk.id)?.get(neighbor) : pack.get(neighbor)
            if (adjacent && !decoded.has(neighbor)) void decode(neighbor, adjacent, signal)
          }
        })
        return frame
      }
      const pack = packs.get(chunk.id)
      return pack ? read(pack) : loadChunk(chunk, signal, 'high').then(read)
    }
    return manifest ? readFrame(manifest) : manifestFailure ? undefined : getManifest(signal).then(readFrame)
  }

  function pause() {
    prefetch = false
    cancelIdle?.()
    cancelIdle = undefined
    controller.abort()
    controller = new AbortController()
    manifestRequest = undefined
    if (manifestFailure !== 'missing') manifestFailure = undefined
    pendingChunks.clear()
    pendingImages.clear()
    failedChunks.clear()
    failedImages.clear()
    targetChunk = targetFrame = undefined
    publish()
  }

  function releaseLocalVideo() {
    if (!local) return
    const { video, url } = local
    local = undefined
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }

  function releaseMemory() {
    for (const { image } of decoded.values()) releaseImage(image)
    decoded.clear()
    packs.clear()
    cachedChunks.clear()
    releaseLocalVideo()
  }

  return {
    get status() { return snapshot() },
    subscribe(listener: (status: Ho3FootageStatus) => void) {
      subscribers.add(listener)
      listener(snapshot())
      return () => { subscribers.delete(listener) }
    },
    requestFrame, pause,
    prefetchRemaining() {
      if (disposed || clearing || local) return
      prefetch = true
      schedulePrefetch()
    },
    importLocalVideo(file: File) {
      if (disposed || clearing || typeof URL.createObjectURL !== 'function' ||
          (file.type !== 'video/mp4' && !/\.mp4$/i.test(file.name))) return false
      const url = URL.createObjectURL(file)
      pause()
      releaseLocalVideo()
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.src = url
      local = { kind: 'video', video, url, name: file.name }
      publish()
      return true
    },
    clearLocalVideo() {
      releaseLocalVideo()
      publish()
    },
    clearCache() {
      if (disposed || clearing) return clearing
      const oldCache = openedCache
      clearing = Promise.resolve(oldCache).then(() => storage?.delete(CACHE_NAME)).catch(() => {}).then(() => {
        clearing = undefined
        publish()
      })
      pause()
      releaseMemory()
      openedCache = manifest = manifestFailure = undefined
      manifestCached = false
      publish()
      return clearing
    },
    dispose() {
      if (disposed) return
      disposed = true
      subscribers.clear()
      pause()
      releaseMemory()
    },
  }
}
