import { notifyManager } from '@tanstack/react-query'
import { z } from 'zod'

// Set this before importing the shared schemas. The web app disallows eval.
z.config({ jitless: true })
notifyManager.setScheduler(queueMicrotask)
