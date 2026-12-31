import { spawn } from 'node:child_process'

// The parent owns the approval. An IPC disconnect also covers the listener
// dying without running its shutdown handlers. This process exclusively owns
// the process group, so recovery never signals a PID saved in the journal.
if (import.meta.main) {
  const executable = process.argv[2]
  if (!process.connected || !executable) process.exit(1)
  const runner = spawn(executable, process.argv.slice(3), { detached: true, stdio: 'inherit' })
  function stop() {
    if (!runner.pid) return
    try {
      process.kill(-runner.pid, 'SIGKILL')
    } catch {
      // The process group may already be gone.
    }
  }
  process.once('disconnect', stop)
  runner.once('error', () => process.exit(1))
  runner.once('exit', (code) => {
    stop()
    process.exit(code ?? 1)
  })
}
