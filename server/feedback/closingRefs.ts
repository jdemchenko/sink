/**
 * Extract issue numbers from GitHub closing keywords and "(#N)" title markers.
 * Examples: Fixes #37, Closes #38, resolve #30, fix(#41), title "… (#38)".
 */
export function parseClosingIssueNumbers(...chunks: Array<string | null | undefined>): number[] {
  const text = chunks.filter(Boolean).join('\n')
  if (!text.trim()) return []
  const found = new Set<number>()

  const keywordRe =
    /\b(?:fixes?|fixed|closes?|closed|resolves?|resolved)\s*[:(]?\s*#(\d+)\b/gi
  for (const m of text.matchAll(keywordRe)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) found.add(n)
  }

  // Trailing / inline "(#38)" used in many Sink PR titles.
  const parenRe = /\(#(\d+)\)/g
  for (const m of text.matchAll(parenRe)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) found.add(n)
  }

  return [...found].sort((a, b) => a - b)
}
