import { maxConcurrency } from './settings.js'

// One window per page task. Count actual requests, including retries, but never cache hits.
export class PageWindow {
  running = 0
  generation = 0
  saturated = false
  samples = []
  waiters = new Set()
  constructor({ concurrency, adaptive }) {
    this.limit = concurrency
    this.adaptive = adaptive
  }
  wait(signal) {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiters.delete(wake)
        reject(signal.reason)
      }
      const wake = () => {
        this.waiters.delete(wake)
        signal.removeEventListener('abort', abort)
        resolve()
      }
      this.waiters.add(wake)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  enter() {
    const generation = this.generation
    this.running++
    if (this.running === this.limit) this.saturated = true
    return (outcome, latency) => {
      this.running--
      if (this.adaptive && generation === this.generation) this.observe(outcome, latency)
      if (this.running < this.limit) for (const wake of this.waiters) wake()
    }
  }
  reduce(factor) {
    this.limit = Math.max(1, Math.floor(this.limit * factor))
    // Late responses from the same burst must neither cut twice nor undo a cut.
    this.generation++
    this.samples = []
    this.saturated = false
  }
  observe(outcome, latency) {
    if (outcome === 'pressure') return this.reduce(0.5)
    if (outcome !== 'success' || !this.saturated) return
    this.samples.push(latency)
    if (this.samples.length < Math.max(2, this.limit)) return
    const sorted = this.samples.sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    this.samples = []
    this.saturated = false
    // Time to first text avoids penalizing long translations. Compare whole waves,
    // so an isolated slow response does not change the limit.
    const baseline = this.baseline ?? median
    this.baseline = 0.75 * baseline + 0.25 * median
    if (median > 6000 || median > Math.max(1400, baseline * 1.8)) return this.reduce(0.75)
    if (median <= Math.max(900, baseline * 1.3)) {
      const step = median < 2000 ? Math.ceil(this.limit / 2) : 1
      this.limit = Math.min(maxConcurrency, this.limit + step)
    }
  }
}
