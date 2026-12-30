import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { listen } from './listen.ts'

// Only the database location is used. Never copy the bot environment into Vite.
const configured =
  process.env.PITESER_DATA_DIR ??
  (existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')).PITESER_DATA_DIR : undefined)
listen(configured?.trim() || join(homedir(), '.local/share/piteser/ingest'))
