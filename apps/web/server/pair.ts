import { homedir } from 'node:os'
import { join } from 'node:path'
import { Pairing, pairingSettings } from './pairing.ts'

const directory =
  process.env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest')
const pairing = new Pairing(pairingSettings(directory, process.env))
try {
  // Only the interactive owner command prints a one-time code.
  console.log('Pair at ' + pairing.origin + ' within five minutes.')
  console.log(pairing.issue())
} finally {
  pairing.close()
}
