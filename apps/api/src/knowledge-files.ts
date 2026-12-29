import { createHash } from 'node:crypto'
import { BadRequestException } from '@nestjs/common'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js'
import { knowledgeTitle } from '@flowpilot/database'
import { readFile } from 'node:fs/promises'

type Upload = { originalname: string } & ({ path: string } | { buffer: Uint8Array })
const markdown = /\.md$/i
const zipLimit = 20 * 1024 * 1024

async function bytes(file: Upload) {
  return 'path' in file ? readFile(file.path) : file.buffer
}

async function* unpack(file: Upload) {
  const reader = new ZipReader(new Uint8ArrayReader(await bytes(file)), {
    strictness: 'strict',
    checkCrc32: true,
    checkOverlappingEntry: true,
    normalizeFilename: (path) => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''),
  })
  let size = 0
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      // zip.js enforces each declared output size during decompression.
      size += entry.uncompressedSize
      if (size > zipLimit) throw new BadRequestException('ZIP 解压总量不能超过 20 MB。')
      if (entry.directory || !markdown.test(entry.filename)) continue
      if (entry.encrypted || entry.symlink) {
        throw new BadRequestException('ZIP 中的 Markdown 不能加密或使用符号链接。')
      }
      yield {
        originalname: entry.filename,
        buffer: await entry.getData(new Uint8ArrayWriter()),
      }
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error
    throw new BadRequestException('ZIP 损坏、路径无效或格式不支持，请检查后重试。')
  } finally {
    await reader.close()
  }
}

async function text(file: Upload) {
  const data = await bytes(file)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return null
  }
}

export type Source = {
  path: string
  title: string
  digest: string
  read: () => Promise<string>
}
export async function readKnowledgeFiles(files: Upload[]) {
  if (!files?.length) throw new BadRequestException('请选择 Markdown 文件或一个 ZIP。')
  const zipped = files.length === 1 && /\.zip$/i.test(files[0]!.originalname)
  const names = new Set<string>()
  const sources: Source[] = []
  const rejected: string[] = []
  for await (const file of zipped ? unpack(files[0]!) : files) {
    if (names.size >= 200) throw new BadRequestException('每批最多导入 200 篇 Markdown。')
    const path = file.originalname.normalize('NFC')
    if (!markdown.test(path))
      throw new BadRequestException('请选择 Markdown 文件或单独上传一个 ZIP。')
    if (/[\p{Cc}\uFFFD]/u.test(path) || (!zipped && /[\\/]|^[a-z]:/i.test(path))) {
      throw new BadRequestException('文件名无效，请重命名后重试。')
    }
    if (names.has(path))
      throw new BadRequestException('同一批次中存在同名文件，请重命名后重试。')
    names.add(path)
    const title = knowledgeTitle(path)
    const body = await text(file)
    if (body === null || body.includes('\0')) {
      rejected.push(title + '  请使用有效的 UTF-8 文本。')
    } else if (!body.trim()) {
      rejected.push(title + '  Markdown 文件内容不能为空。')
    } else {
      // Only hold the digest between preview checks. Direct uploads can exceed the ZIP budget.
      const digest = createHash('sha256').update(body).digest('hex')
      sources.push({
        path,
        title,
        digest,
        read: async () => {
          const content = await text(file)
          if (content === null || createHash('sha256').update(content).digest('hex') !== digest)
            throw new BadRequestException('临时文件已变化，请重新选择。')
          return content
        },
      })
    }
  }
  if (!sources.length)
    throw new BadRequestException(rejected.join('；') || 'ZIP 内未找到 Markdown 文件。')
  return { sources, rejected }
}
