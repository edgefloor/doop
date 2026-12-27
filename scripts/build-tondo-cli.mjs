import { mkdir } from 'node:fs/promises'
import { bundleCli } from './tondo-cli-bundle.mjs'
import { fileURLToPath } from 'node:url'

/* The Tondo CLI as the file Tondo serves at /cli/tondo.mjs, so a server hands out the CLI that
   matches its own tools. Behaviour: .context/reference/agents.md. */
const out = new URL('../public/cli/', import.meta.url)
await mkdir(out, { recursive: true })
await bundleCli(fileURLToPath(new URL('tondo.mjs', out)))
console.log('Built the Tondo CLI in public/cli')
