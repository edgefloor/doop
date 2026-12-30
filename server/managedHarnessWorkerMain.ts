import { createManagedHarnessWorker } from './managedHarnessWorker.ts'

const provider = process.env.HARNESS_PROVIDER ?? 'gemini-cloud'
if (provider !== 'codex-cloud' && provider !== 'claude-cloud' && provider !== 'gemini-cloud')
  throw new Error('Invalid HARNESS_PROVIDER')
const worker = createManagedHarnessWorker({
  provider,
  token: process.env.HARNESS_TOKEN ?? (provider === 'gemini-cloud' ? process.env.GEMINI_WORKER_TOKEN : undefined) ?? '',
  origin: process.env.TONDO_ORIGIN ?? '',
})
/* Express 5 hands a listen error (a port in use) to this callback instead of throwing it */
const server = worker.app.listen(Number(process.env.PORT || 4401), '0.0.0.0', (error) => {
  if (error) throw error
  console.log('Managed harness listening', provider)
})
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    worker.stop()
    server.close()
  })
}
