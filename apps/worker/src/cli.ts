/** Writes one protocol value without mixing terminal diagnostics into stdout. */
export function writeWorkerOutput(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

/** Reports only caller-classified, credential-free failures. */
export function reportWorkerError(code: string): void {
  process.stderr.write(`${JSON.stringify({ error: code })}\n`)
  process.exitCode = 1
}

/** Owns foreground signal listeners and preserves conventional shell exit codes. */
export function createWorkerShutdown() {
  const controller = new AbortController()
  const listeners = Object.entries({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }).map(
    ([signal, code]) => {
      const listener = () => {
        process.exitCode = code
        controller.abort()
      }
      process.on(signal, listener)
      return { signal, listener }
    }
  )
  return {
    signal: controller.signal,
    close() {
      controller.abort()
      for (const { signal, listener } of listeners) process.off(signal, listener)
    },
  }
}
