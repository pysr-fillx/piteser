import { z } from 'zod'

// Keep parsing compatible with the PWA's strict script policy.
z.config({ jitless: true })
