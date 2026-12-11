import { runLunarTrial, type LunarTrial, type LunarTrialResult } from './lunarMonteCarlo'

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  const worker = self as unknown as {
    onmessage: (event: MessageEvent<LunarTrial>) => void
    postMessage(result: LunarTrialResult): void
  }
  worker.onmessage = event => worker.postMessage(runLunarTrial(event.data))
}
