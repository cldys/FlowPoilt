import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const subject =
  /^(feat|fix|refactor|perf|docs|test|style|build|ci|chore|revert)(?:\([a-z][a-z0-9]*(?:-[a-z0-9]+)*\))?!?: (\S.*)$/u
const changePath = /^openspec\/changes\/(?:archive\/\d{4}-\d{2}-\d{2}-)?([a-z][a-z0-9-]+)\//
export function checkMessage(message, known, required = []) {
  const lines = message.replaceAll('\r\n', '\n').replace(/\n+$/, '').split('\n')
  const title = lines[0]
  const summary = subject.exec(title)?.[2]
  if (
    !summary ||
    !/\p{Script=Han}/u.test(summary) ||
    /[.。\s]$/.test(title) ||
    [...title].length > 72
  )
    throw Error('提交标题不符合中文摘要、范围或 72 码点约定')
  if (lines.length > 1 && lines[1] !== '') throw Error('提交正文或尾注前需要空行')
  const refs = new Set()
  const lastBlock = lines.lastIndexOf('') + 1
  for (const [index, line] of lines.entries()) {
    if (!/^\s*refs\b/i.test(line)) continue
    const id = /^Refs: ([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/.exec(line)?.[1]
    if (
      !id ||
      index < lastBlock ||
      !known.includes(id) ||
      refs.has(id) ||
      lines.slice(lastBlock).some((l) => !/^([A-Za-z-]+|BREAKING CHANGE): \S/.test(l))
    )
      throw Error('Refs 需要在尾注中逐行引用实际变更，且不可重复')
    refs.add(id)
  }
  for (const id of required) if (!refs.has(id)) throw Error('缺少 Refs: ' + id)
}
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
}
const changes = (paths) => [
  ...new Set(
    paths
      .split('\n')
      .map((p) => p.match(changePath)?.[1])
      .filter(Boolean),
  ),
]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  const range = base && !/^0+$/.test(base) ? base + '..' + head : head
  if (!/^(?:HEAD|[0-9a-f]{7,64})(?:\.\.(?:HEAD|[0-9a-f]{7,64}))?$/.test(range))
    throw Error('需要 Git 提交 ID')
  const commits = git('rev-list', '--no-merges', range).split('\n').filter(Boolean)
  for (const sha of commits) {
    const changed = changes(
      git('diff-tree', '--no-commit-id', '--root', '--name-only', '-r', sha),
    )
    const known = changes(git('ls-tree', '--name-only', '-r', sha, 'openspec/changes'))
    try {
      checkMessage(
        execFileSync('git', ['show', '-s', '--format=%B', sha], { encoding: 'utf8' }),
        known,
        changed,
      )
    } catch (e) {
      throw Error(sha + ' ' + e.message)
    }
  }
  console.log('已核查提交', commits.length)
}
