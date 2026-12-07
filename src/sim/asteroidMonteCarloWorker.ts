/// <reference lib="webworker" />

import { asteroidMonteCarloRuns, summarizeAsteroidRuns, type AsteroidMonteCarloRequest, type AsteroidMonteCarloRun } from './asteroidMonteCarlo'

export interface AsteroidBatchProgress {
  run: AsteroidMonteCarloRun
  summary: ReturnType<typeof summarizeAsteroidRuns>
}

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = ({ data }: MessageEvent<AsteroidMonteCarloRequest>) => {
  const completed: AsteroidMonteCarloRun[] = []
  const batch = asteroidMonteCarloRuns(data)
  function nextRun() {
    const next = batch.next()
    if (next.done) return
    completed.push(next.value)
    scope.postMessage({ run: next.value, summary: summarizeAsteroidRuns(completed) } satisfies AsteroidBatchProgress)
    if (completed.length < data.samples) setTimeout(nextRun, 0)
  }
  nextRun()
}
