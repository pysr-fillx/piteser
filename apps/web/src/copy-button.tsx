import { useEffect, useState } from 'react'
import { Check, Copy, TriangleAlert } from 'lucide-react'
import { Button } from '@piteser/ui'

export function CopyButton({
  text,
  label,
  disabled,
}: {
  text: string
  label: 'Copy reply' | 'Copy code'
  disabled?: boolean
}) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2200)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('Copied')
    } catch {
      setFeedback('Select text to copy')
    }
  }
  const Icon = !feedback ? Copy : feedback === 'Copied' ? Check : TriangleAlert
  return (
    <Button
      type="button"
      className="relative text-muted-foreground"
      variant="ghost"
      size="icon"
      disabled={disabled}
      aria-label={feedback || label}
      title={feedback || label}
      onClick={() => void copy()}
    >
      <Icon className="size-4" />
      {feedback && (
        <span
          role="status"
          className="absolute right-full z-10 rounded-lg bg-primary px-2 py-1 text-xs text-primary-foreground"
        >
          {feedback}
        </span>
      )}
    </Button>
  )
}
