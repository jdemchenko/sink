export const MAX_LYRICS_LENGTH = 20_000

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) {
      out += input[i]
    }
  }
  return out
}

/** Normalize plain-text lyrics: unify newlines, strip control chars, cap length, trim outer space. */
export function normalizeLyrics(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = stripControlChars(value.replace(/\r\n?/g, '\n')).trim()
  if (!cleaned) return undefined
  return cleaned.length > MAX_LYRICS_LENGTH ? cleaned.slice(0, MAX_LYRICS_LENGTH).trimEnd() : cleaned
}
