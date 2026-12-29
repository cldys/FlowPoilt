// ZIP imports keep their relative path as the version key, including older documents.
export function knowledgeTitle(path: string) {
  return /\.md$/i.test(path) ? path.slice(path.lastIndexOf('/') + 1) : path
}

// Share the index's literal Chinese bigrams and alphanumeric terms across both query paths.
export function searchTerms(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const tokens = new Set<string>()
  for (const word of normalized.match(/[a-z0-9]{1,40}|[\p{Script=Han}]+/gu) ?? []) {
    if (!/\p{Script=Han}/u.test(word)) tokens.add(word)
    else {
      const chars = Array.from(word)
      for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1]! + chars[i]!)
    }
  }
  return tokens
}

// Keep legacy aliases and local feature hashing for the original-text search and indexer.
export function features(text: string) {
  const tokens = searchTerms(text)
  if (/券/.test(text)) tokens.add('礼券')
  if (/限领|只能领/.test(text)) tokens.add('限领')
  const vector = new Array<number>(384).fill(0)
  for (const token of tokens) {
    let hash = 2166136261
    for (const ch of token) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619)
    const slot = (hash >>> 0) % 384
    vector[slot] = vector[slot]! + (hash < 0 ? -1 : 1)
  }
  return { terms: [...tokens], vector: JSON.stringify(vector) }
}
// Stream the same paragraph boundaries for the indexer and citation lookup.
export function* passages(body: string) {
  let paragraph = 0
  for (const [p] of body.matchAll(/[^\n]+/g)) {
    if (p.trim()) paragraph++
    let block = ''
    for (const [sentence] of p.matchAll(/[^。！？!?]+[。！？!?]?/gu)) {
      if (block && block.length + sentence.length > 380) {
        yield { passage: block, paragraph }
        block = ''
      }
      block += sentence
      while (block.length > 480) {
        const cut = /[\uD800-\uDBFF]/.test(block[479]!) ? 479 : 480
        yield { passage: block.slice(0, cut), paragraph }
        block = block.slice(cut)
      }
    }
    if (block.trim()) yield { passage: block, paragraph }
  }
}
