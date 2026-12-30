// Drop the whole entry when it looks like a credential. Truncating first can
// otherwise leak a prefix, especially for multiline keys and signed URLs.
export function excerpt(value: string, limit = 500) {
  if (
    /(?:authorization|password|passwd|secret|aws_secret_access_key|(?:access|refresh|session|api)[_-]?(?:key|token)|token)["']?\s*[:=]|\b(?:bearer|basic)\s+\S|-----BEGIN .*PRIVATE KEY|:\/\/[^/\s]*:[^/\s]*@|[?&](?:sig(?:nature)?|x-amz-signature)=/i.test(
      value,
    ) ||
    /\b(?:xox[a-z]-|xapp-|gh[pousr]_|github_pat_|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-[\w-]{15}|eyJ[\w-]+\.eyJ)/.test(
      value,
    )
  )
    return '[redacted]'
  return value.length > limit ? value.slice(0, limit) + '…' : value
}
