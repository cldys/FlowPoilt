// Only affirmative parts of the request can authorize edits or outbound actions.
// Quoted copy is content for a message, not another instruction.
export function affirmativeClauses(instruction: string): string[] {
  const text = instruction
    .normalize('NFKC')
    .replace(/“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"|'[^']*'/g, ' ')
    .replace(/\s*\n\s*/g, ',')
    .replace(/\s/g, '')
  if (
    /^(?:请|帮我|请帮我)?(?:只需|仅需|只|仅)?(?:解释|说明|分析|检查|核对|介绍|讲解|查看|告诉我|请问)/.test(
      text,
    )
  )
    return []
  return text
    .split(/[。!?;,、]|并且|同时|然后/)
    .map((part) => {
      if (
        /(?:不动|别动|不变|照旧|保持原|维持原|不要改|不要动|不用改|不修改|不调整)$/.test(part)
      )
        return ''
      return part.split(
        /(?:请)?(?:不要|不得|无需|不必|禁止|别再|不再|不用|不需要|不允许|不可|不(?:推送|发|赠|送|奖|给|改|调|加|设|增|启用|执行)|别(?:发|送|改|动))/,
      )[0]!
    })
    .filter(Boolean)
}
