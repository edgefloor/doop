import { rmSync } from 'node:fs'
// Vite copies the entire public directory, including packages from an earlier desktop build.
for (const folder of ['cli', 'claude-extension'])
  rmSync(new URL('../dist/' + folder, import.meta.url), { recursive: true, force: true })
