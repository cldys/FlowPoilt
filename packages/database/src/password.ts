import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    )
  })
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const hash = await derive(password, salt)
  return ['scrypt-v1', salt.toString('hex'), hash.toString('hex')].join('$')
}
export async function matchesPassword(password: string, encoded: string) {
  const match = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(encoded)
  const result = await derive(
    password,
    match ? Buffer.from(match[1]!, 'hex') : Buffer.alloc(16),
  )
  return !!match && timingSafeEqual(result, Buffer.from(match[2]!, 'hex'))
}
