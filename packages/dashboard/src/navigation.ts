// A filter change edits the current entry in place. It must not remount the
// page, discard a search in progress, or make Back step through every filter.
export function replaceSearch(fields: Record<string, string | undefined>) {
  const url = new URL(location.href)
  url.search = ''
  for (const [key, value] of Object.entries(fields)) {
    if (value) url.searchParams.set(key, value)
  }
  if (url.href !== location.href) history.replaceState(history.state, '', url)
}
