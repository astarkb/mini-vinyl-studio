export interface FlipperProgress {
  phase: string
  percent: number
  log?: string
  waitingForFlipperAction?: boolean
}

export interface FlipperSdCandidate {
  path: string
  name: string
  sizeBytes: number
}

export interface FlipperBackupResult {
  bytes: Uint8Array
  md5: string
  remotePath: string
  trackCount: number
}

export interface FlipperCustomSongItem {
  song_number: number
  artist: string
  title: string
}

export function toFlipperAscii(input: string): string {
  return (input || '')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/ß/g, 'ss')
    .replace(/[’‘`]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildFlipperSongsTxt(customSongs: FlipperCustomSongItem[]): Uint8Array {
  const lines = ['# Mini Vinyl Studio custom song list (#46+)']
  const sorted = customSongs.toSorted((a, b) => a.song_number - b.song_number)
  for (const s of sorted) {
    if (s.song_number <= 45 || s.song_number > 251) continue
    const artist = toFlipperAscii(s.artist) || 'Custom'
    const title = toFlipperAscii(s.title) || `Song #${s.song_number}`
    lines.push(`${s.song_number}\t${artist}\t${title}\tCustom`)
  }
  return new TextEncoder().encode(lines.join('\n') + '\n')
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator
}

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]

const MD5_K = new Uint32Array(64)
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
}

/**
 * Streaming-style RFC 1321 MD5 over a Uint8Array with zero full-buffer copy.
 */
export function computeMd5Hex(data: Uint8Array): string {
  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  const M = new Uint32Array(16)
  const processBlock = (view: DataView, byteOffset: number) => {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(byteOffset + j * 4, true)
    }
    let a = a0
    let b = b0
    let c = c0
    let d = d0

    for (let i = 0; i < 64; i++) {
      let f = 0
      let g = 0
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const tmp = d
      d = c
      c = b
      const sum = (a + f + MD5_K[i] + M[g]) | 0
      const s = MD5_S[i]
      b = (b + ((sum << s) | (sum >>> (32 - s)))) | 0
      a = tmp
    }

    a0 = (a0 + a) | 0
    b0 = (b0 + b) | 0
    c0 = (c0 + c) | 0
    d0 = (d0 + d) | 0
  }

  const len = data.length
  const fullEnd = len & ~63
  if (fullEnd > 0) {
    const mainView = new DataView(data.buffer, data.byteOffset, fullEnd)
    for (let off = 0; off < fullEnd; off += 64) {
      processBlock(mainView, off)
    }
  }

  const rem = len - fullEnd
  const tailLen = rem < 56 ? 64 : 128
  const tail = new Uint8Array(tailLen)
  if (rem > 0) {
    tail.set(data.subarray(fullEnd), 0)
  }
  tail[rem] = 0x80

  const tailView = new DataView(tail.buffer)
  const bitLenLo = (len * 8) >>> 0
  const bitLenHi = Math.floor((len * 8) / 0x100000000) >>> 0
  tailView.setUint32(tailLen - 8, bitLenLo, true)
  tailView.setUint32(tailLen - 4, bitLenHi, true)

  for (let off = 0; off < tailLen; off += 64) {
    processBlock(tailView, off)
  }

  const out = new Uint8Array(16)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, a0, true)
  outView.setUint32(4, b0, true)
  outView.setUint32(8, c0, true)
  outView.setUint32(12, d0, true)
  let hex = ''
  for (let i = 0; i < 16; i++) {
    hex += out[i].toString(16).padStart(2, '0')
  }
  return hex
}

/**
 * Single continuous binary-safe read-pump over a Web Serial ReadableStreamDefaultReader.
 * Preserves raw bytes (0x00..0xFF) without UTF-8 mangling so both CLI prompts and
 * binary `storage read_chunks` streams work on one reader with zero dropped bytes.
 */
class SerialStreamPump {
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private buf = new Uint8Array(65536)
  private head = 0
  private tail = 0
  private closed = false
  private closedErr: Error | null = null
  private waiters: Array<() => void> = []
  private pumpDone: Promise<void>
  private encoder = new TextEncoder()
  private decoder = new TextDecoder()

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader
    this.pumpDone = this.runPump()
  }

  private notify() {
    const list = this.waiters
    this.waiters = []
    for (const fn of list) fn()
  }

  private appendBytes(chunk: Uint8Array) {
    const avail = this.tail - this.head
    if (this.tail + chunk.length > this.buf.length) {
      if (avail + chunk.length <= this.buf.length) {
        if (avail > 0) {
          this.buf.copyWithin(0, this.head, this.tail)
        }
        this.head = 0
        this.tail = avail
      } else {
        const nextCap = Math.max(this.buf.length * 2, avail + chunk.length + 16384)
        const next = new Uint8Array(nextCap)
        if (avail > 0) {
          next.set(this.buf.subarray(this.head, this.tail), 0)
        }
        this.buf = next
        this.head = 0
        this.tail = avail
      }
    }
    this.buf.set(chunk, this.tail)
    this.tail += chunk.length
  }

  private async runPump() {
    try {
      while (true) {
        const { value, done } = await this.reader.read()
        if (done) {
          this.closed = true
          this.notify()
          break
        }
        if (value && value.length > 0) {
          this.appendBytes(value)
          this.notify()
        }
      }
    } catch (err: any) {
      this.closed = true
      this.closedErr = err instanceof Error ? err : new Error(String(err))
      this.notify()
    }
  }

  clear() {
    this.head = 0
    this.tail = 0
  }

  private findSubsequence(needle: Uint8Array, searchFrom = this.head): number {
    const nLen = needle.length
    if (nLen === 0) return searchFrom
    const limit = this.tail - nLen
    const first = needle[0]
    for (let i = Math.max(this.head, searchFrom); i <= limit; i++) {
      if (this.buf[i] !== first) continue
      let match = true
      for (let j = 1; j < nLen; j++) {
        if (this.buf[i + j] !== needle[j]) {
          match = false
          break
        }
      }
      if (match) return i
    }
    return -1
  }

  private waitForWakeup(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const cleanup = () => {
        clearTimeout(timer)
        this.waiters = this.waiters.filter((w) => w !== onWake)
        signal?.removeEventListener('abort', onWake)
      }
      const onWake = () => {
        cleanup()
        resolve()
      }
      const timer = setTimeout(onWake, ms)
      this.waiters.push(onWake)
      if (signal) {
        if (signal.aborted) {
          cleanup()
          resolve()
          return
        }
        signal.addEventListener('abort', onWake, { once: true })
      }
    })
  }

  async waitFor(needle: string, timeoutMs = 15000, isFr = false, signal?: AbortSignal): Promise<string> {
    const needleBytes = this.encoder.encode(needle)
    const deadline = Date.now() + timeoutMs
    let scanPos = this.head

    while (true) {
      if (signal?.aborted) {
        throw new DOMException(isFr ? 'Opération annulée' : 'Operation cancelled', 'AbortError')
      }
      const idx = this.findSubsequence(needleBytes, scanPos)
      if (idx >= 0) {
        const end = idx + needleBytes.length
        const slice = this.buf.subarray(this.head, end)
        const out = this.decoder.decode(slice)
        this.head = end
        if (this.head === this.tail) {
          this.head = 0
          this.tail = 0
        }
        return out
      }
      scanPos = Math.max(this.head, this.tail - needleBytes.length + 1)

      if (this.closed) {
        throw (
          this.closedErr ||
          new Error(
            isFr
              ? 'Connexion série interrompue avec le Flipper Zero'
              : 'Serial connection to Flipper Zero was interrupted'
          )
        )
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        const previewStart = Math.max(this.head, this.tail - 160)
        const preview = this.decoder
          .decode(this.buf.subarray(previewStart, this.tail))
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
        throw new Error(
          isFr
            ? `Délai expiré en attendant "${needle}" du Flipper (reçu: ${preview})`
            : `Timed out waiting for "${needle}" from Flipper (received: ${preview})`
        )
      }
      await this.waitForWakeup(remaining, signal)
    }
  }

  async readExactBytes(length: number, timeoutMs = 20000, isFr = false, signal?: AbortSignal): Promise<Uint8Array> {
    let deadline = Date.now() + timeoutMs
    let lastAvail = this.tail - this.head

    while (this.tail - this.head < length) {
      if (signal?.aborted) {
        throw new DOMException(isFr ? 'Opération annulée' : 'Operation cancelled', 'AbortError')
      }
      if (this.closed) {
        throw (
          this.closedErr ||
          new Error(
            isFr
              ? 'Connexion série interrompue pendant la lecture binaire'
              : 'Serial connection interrupted during binary read'
          )
        )
      }
      const curAvail = this.tail - this.head
      if (curAvail > lastAvail) {
        lastAvail = curAvail
        deadline = Date.now() + timeoutMs
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(
          isFr
            ? `Délai expiré pendant la lecture binaire (${curAvail}/${length} octets reçus)`
            : `Timed out reading binary chunk from Flipper (${curAvail}/${length} bytes received)`
        )
      }
      await this.waitForWakeup(remaining, signal)
    }

    const out = this.buf.slice(this.head, this.head + length)
    this.head += length
    if (this.head === this.tail) {
      this.head = 0
      this.tail = 0
    }
    return out
  }

  async stop() {
    try {
      await this.reader.cancel()
    } catch {
      // ignore
    }
    try {
      await this.pumpDone
    } catch {
      // ignore
    }
    try {
      this.reader.releaseLock()
    } catch {
      // ignore
    }
  }
}

interface FlipperCliSession {
  port: any
  rx: SerialStreamPump
  writeRaw: (data: Uint8Array) => Promise<void>
  sendCmd: (cmd: string, timeoutMs?: number, signal?: AbortSignal) => Promise<string>
  pushFile: (
    bytes: Uint8Array,
    expectedMd5: string,
    remotePath: string,
    pctStart: number,
    pctEnd: number,
    checkExistingMd5: boolean,
    onProgress: (p: FlipperProgress) => void
  ) => Promise<void>
  pullFile: (
    remotePath: string,
    pctStart: number,
    pctEnd: number,
    onProgress: (p: FlipperProgress) => void,
    signal?: AbortSignal
  ) => Promise<{ bytes: Uint8Array; md5: string }>
  close: () => Promise<void>
}

async function requestFlipperSerialPort(isFr: boolean): Promise<any> {
  if (!isWebSerialSupported()) {
    throw new Error(
      isFr
        ? 'Web Serial API non supportée par ce navigateur. Utilisez Google Chrome ou Microsoft Edge.'
        : 'Web Serial API is not supported by this browser. Please use Google Chrome or Microsoft Edge.'
    )
  }
  const serialApi = (navigator as any).serial
  try {
    return await serialApi.requestPort({ filters: [{ usbVendorId: 0x0483 }] })
  } catch (err: any) {
    if (err?.name === 'NotFoundError' || err?.name === 'NotAllowedError') {
      throw err
    }
    return await serialApi.requestPort()
  }
}

async function openFlipperCliSession(port: any, isFr: boolean): Promise<FlipperCliSession> {
  const tr = (en: string, fr: string) => (isFr ? fr : en)
  await port.open({ baudRate: 115200 })
  const writer: WritableStreamDefaultWriter<Uint8Array> = port.writable.getWriter()
  const reader: ReadableStreamDefaultReader<Uint8Array> = port.readable.getReader()
  const rx = new SerialStreamPump(reader)
  const enc = new TextEncoder()

  const writeRaw = async (data: Uint8Array) => {
    await writer.write(data)
  }

  const sendCmd = async (cmd: string, timeoutMs = 15000, signal?: AbortSignal): Promise<string> => {
    rx.clear()
    await writeRaw(enc.encode(cmd + '\r'))
    return rx.waitFor('>: ', timeoutMs, isFr, signal)
  }

  const pushFile = async (
    bytes: Uint8Array,
    expectedMd5: string,
    remotePath: string,
    pctStart: number,
    pctEnd: number,
    checkExistingMd5: boolean,
    onProgress: (p: FlipperProgress) => void
  ) => {
    if (checkExistingMd5 && expectedMd5) {
      const existingMd5Out = await sendCmd(`storage md5 "${remotePath}"`, 20000)
      if (existingMd5Out.toLowerCase().includes(expectedMd5.toLowerCase())) {
        onProgress({
          phase: tr(`${remotePath} already up to date`, `${remotePath} déjà à jour`),
          percent: pctEnd,
          log: tr(
            `✓ ${remotePath} already present with matching MD5 (${expectedMd5.slice(0, 10)}...)`,
            `✓ ${remotePath} déjà présent avec MD5 identique (${expectedMd5.slice(0, 10)}...)`
          ),
        })
        return
      }
    }

    onProgress({
      phase: tr(`Preparing ${remotePath}...`, `Préparation de ${remotePath}...`),
      percent: pctStart,
      log: tr(`Removing previous ${remotePath}...`, `Suppression ancienne version ${remotePath}...`),
    })
    await sendCmd(`storage remove "${remotePath}"`, 15000)

    const chunkSize = 8192
    const total = bytes.length
    const t0 = performance.now()

    for (let off = 0; off < total; off += chunkSize) {
      const part = bytes.subarray(off, Math.min(total, off + chunkSize))
      rx.clear()
      await writeRaw(enc.encode(`storage write_chunk "${remotePath}" ${part.length}\r`))
      await rx.waitFor('Ready', 8000, isFr)

      // Write in 4 KB pieces so USB CDC never stalls
      for (let woff = 0; woff < part.length; woff += 4096) {
        await writeRaw(part.subarray(woff, Math.min(part.length, woff + 4096)))
      }
      await rx.waitFor('>: ', 15000, isFr)

      const done = off + part.length
      const ratio = done / Math.max(1, total)
      const pct = Math.round(pctStart + ratio * (pctEnd - pctStart))
      const elapsedSec = Math.max(0.1, (performance.now() - t0) / 1000)
      const kbps = Math.round(done / 1024 / elapsedSec)
      if (done % (64 * 1024) === 0 || done === total) {
        onProgress({
          phase: tr(
            `Transferring ${remotePath} (${Math.round(done / 1024)} / ${Math.round(total / 1024)} KB — ${kbps} KB/s)`,
            `Transfert ${remotePath} (${Math.round(done / 1024)} / ${Math.round(total / 1024)} Ko — ${kbps} Ko/s)`
          ),
          percent: pct,
          log: tr(
            `  ${remotePath}: ${Math.round(done / 1024)}/${Math.round(total / 1024)} KB (${kbps} KB/s)`,
            `  ${remotePath} : ${Math.round(done / 1024)}/${Math.round(total / 1024)} Ko (${kbps} Ko/s)`
          ),
        })
      }
    }

    if (expectedMd5) {
      onProgress({
        phase: tr(`Verifying MD5 of ${remotePath}...`, `Vérification MD5 de ${remotePath}...`),
        percent: pctEnd,
        log: tr(`Verifying MD5 (${remotePath})...`, `Vérification MD5 (${remotePath})...`),
      })
      const md5Out = await sendCmd(`storage md5 "${remotePath}"`, 60000)
      if (!md5Out.toLowerCase().includes(expectedMd5.toLowerCase())) {
        throw new Error(
          tr(
            `MD5 mismatch on ${remotePath}! Expected: ${expectedMd5}, Received: ${md5Out.trim()}`,
            `Erreur MD5 sur ${remotePath} ! Attendu: ${expectedMd5}, Reçu: ${md5Out.trim()}`
          )
        )
      }
      onProgress({
        phase: tr(`${remotePath} verified ✓`, `${remotePath} vérifié ✓`),
        percent: pctEnd,
        log: tr(
          `✓ ${remotePath} transferred and verified (${total.toLocaleString('en-US')} B, MD5 OK)`,
          `✓ ${remotePath} transféré et vérifié (${total.toLocaleString('fr-CA')} o, MD5 OK)`
        ),
      })
    }
  }

  const pullFile = async (
    remotePath: string,
    pctStart: number,
    pctEnd: number,
    onProgress: (p: FlipperProgress) => void,
    signal?: AbortSignal
  ): Promise<{ bytes: Uint8Array; md5: string }> => {
    const chunkSize = 8192

    onProgress({
      phase: tr(`Checking ${remotePath} on Flipper SD...`, `Vérification de ${remotePath} sur la carte SD...`),
      percent: pctStart,
      log: tr(`Reading metadata for ${remotePath}...`, `Lecture des métadonnées de ${remotePath}...`),
    })

    // Compute MD5 on Flipper SD first so we can verify integrity right after pulling
    const md5Out = await sendCmd(`storage md5 "${remotePath}"`, 60000, signal)
    if (md5Out.includes('Storage error:')) {
      const errDetail = md5Out.split('Storage error:')[1]?.split(/\r|\n/)[0]?.trim() || 'not found'
      throw new Error(
        tr(
          `Cannot read ${remotePath} on Flipper SD (${errDetail})`,
          `Impossible de lire ${remotePath} sur la carte SD du Flipper (${errDetail})`
        )
      )
    }
    const md5Match = md5Out.match(/\b([0-9a-fA-F]{32})\b/)
    const remoteMd5 = md5Match ? md5Match[1].toLowerCase() : ''

    rx.clear()
    await writeRaw(enc.encode(`storage read_chunks "${remotePath}" ${chunkSize}\r`))
    // Consume echoed command line
    await rx.waitFor('\r\n', 10000, isFr, signal)
    // Next line is either `Size: <bytes>\r\n` or `Storage error: ...\r\n`
    const headerLine = await rx.waitFor('\r\n', 15000, isFr, signal)
    if (headerLine.includes('Storage error:')) {
      await rx.waitFor('>: ', 5000, isFr).catch(() => {})
      const errDetail = headerLine.split('Storage error:')[1]?.trim() || headerLine.trim()
      throw new Error(
        tr(
          `Flipper SD error on ${remotePath}: ${errDetail}`,
          `Erreur carte SD Flipper sur ${remotePath} : ${errDetail}`
        )
      )
    }

    const sizeMatch = headerLine.match(/Size:\s*(\d+)/i)
    if (!sizeMatch) {
      await rx.waitFor('>: ', 5000, isFr).catch(() => {})
      throw new Error(
        tr(
          `Unexpected response from Flipper read_chunks: ${headerLine.trim()}`,
          `Réponse inattendue de read_chunks sur le Flipper : ${headerLine.trim()}`
        )
      )
    }

    const total = parseInt(sizeMatch[1], 10)
    if (!Number.isFinite(total) || total <= 0) {
      await rx.waitFor('>: ', 5000, isFr).catch(() => {})
      throw new Error(
        tr(`File ${remotePath} on Flipper SD is empty (0 bytes).`, `Le fichier ${remotePath} sur le Flipper est vide (0 octet).`)
      )
    }

    const out = new Uint8Array(total)
    const t0 = performance.now()
    const ackByte = new Uint8Array([0x79]) // 'y'
    let lastLoggedKb = -1

    try {
      for (let off = 0; off < total; ) {
        await rx.waitFor('Ready?\r\n', 15000, isFr, signal)
        await writeRaw(ackByte)
        const want = Math.min(chunkSize, total - off)
        const chunk = await rx.readExactBytes(want, 20000, isFr, signal)
        out.set(chunk, off)
        off += want

        const ratio = off / total
        const pct = Math.round(pctStart + ratio * (pctEnd - pctStart))
        const elapsedSec = Math.max(0.1, (performance.now() - t0) / 1000)
        const kbps = Math.round(off / 1024 / elapsedSec)
        const doneKb = Math.round(off / 1024)
        const totalKb = Math.round(total / 1024)

        if (off % (64 * 1024) === 0 || off === total) {
          const shouldAppendLog = off === total || doneKb - lastLoggedKb >= 512
          if (shouldAppendLog) lastLoggedKb = doneKb
          onProgress({
            phase: tr(
              `Pulling ${remotePath} (${doneKb.toLocaleString('en-US')} / ${totalKb.toLocaleString('en-US')} KB — ${kbps} KB/s)`,
              `Récupération ${remotePath} (${doneKb.toLocaleString('fr-CA')} / ${totalKb.toLocaleString('fr-CA')} Ko — ${kbps} Ko/s)`
            ),
            percent: pct,
            log: shouldAppendLog
              ? tr(
                  `  ${remotePath}: ${doneKb}/${totalKb} KB (${kbps} KB/s)`,
                  `  ${remotePath} : ${doneKb}/${totalKb} Ko (${kbps} Ko/s)`
                )
              : undefined,
          })
        }
      }
    } catch (err) {
      // Send Ctrl+C so CLI exits read_chunks cleanly if interrupted
      await writeRaw(new Uint8Array([0x03])).catch(() => {})
      throw err
    }

    await rx.waitFor('>: ', 10000, isFr, signal)

    const localMd5 = computeMd5Hex(out)
    if (remoteMd5 && localMd5 !== remoteMd5) {
      throw new Error(
        tr(
          `MD5 mismatch while pulling ${remotePath}! Flipper SD: ${remoteMd5}, Received: ${localMd5}`,
          `Erreur MD5 lors du transfert de ${remotePath} ! Flipper SD : ${remoteMd5}, Reçu : ${localMd5}`
        )
      )
    }

    onProgress({
      phase: tr(`${remotePath} pulled & verified ✓`, `${remotePath} récupéré & vérifié ✓`),
      percent: pctEnd,
      log: tr(
        `✓ Pulled ${total.toLocaleString('en-US')} bytes (MD5 ${localMd5.slice(0, 12)}… verified)`,
        `✓ ${total.toLocaleString('fr-CA')} octets récupérés (MD5 ${localMd5.slice(0, 12)}… vérifié)`
      ),
    })

    return { bytes: out, md5: localMd5 }
  }

  const close = async () => {
    await rx.stop()
    try {
      writer.releaseLock()
    } catch {
      // ignore
    }
    try {
      await port.close()
    } catch {
      // ignore
    }
  }

  // Wake CLI prompt
  await writeRaw(new Uint8Array([0x03]))
  try {
    await rx.waitFor('>: ', 2500, isFr)
  } catch {
    await writeRaw(enc.encode('\r'))
    await rx.waitFor('>: ', 5000, isFr)
  }

  return { port, rx, writeRaw, sendCmd, pushFile, pullFile, close }
}

function parseTrackCountHeader(bytes: Uint8Array): number {
  if (bytes.length < 0x14) return 0
  return bytes[0x12] | (bytes[0x13] << 8)
}

async function listSdDirectoryBins(session: FlipperCliSession, dirPath: string): Promise<FlipperSdCandidate[]> {
  const out = await session.sendCmd(`storage list "${dirPath}"`, 10000)
  if (out.includes('Storage error:')) return []
  const items: FlipperSdCandidate[] = []
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim()
    const m = line.match(/^\[F\]\s+(.+)\s+(\d+)b$/i)
    if (!m) continue
    const name = m[1].trim()
    const sizeBytes = parseInt(m[2], 10)
    if (!name.toLowerCase().endsWith('.bin')) continue
    if (name.toLowerCase() === 'u2_patch.bin') continue
    const fullPath = `${dirPath.replace(/\/+$/, '')}/${name}`
    items.push({ path: fullPath, name, sizeBytes })
  }
  return items
}

export async function flashPatchToFlipperWebSerial(
  patchBytes: Uint8Array,
  patchMd5: string,
  fapBytes: Uint8Array | null,
  fapMd5: string | null,
  onProgress: (p: FlipperProgress) => void,
  lang: 'en' | 'fr' = 'en',
  customSongs?: FlipperCustomSongItem[]
): Promise<void> {
  const isFr = lang === 'fr'
  const tr = (en: string, fr: string) => (isFr ? fr : en)

  onProgress({
    phase: tr('Selecting Flipper Zero USB port...', 'Sélection du port USB Flipper Zero...'),
    percent: 2,
    log: tr('Opening USB port picker...', 'Ouverture du sélecteur USB...'),
  })

  const port = await requestFlipperSerialPort(isFr)
  onProgress({
    phase: tr('Initializing Flipper CLI...', 'Initialisation CLI Flipper...'),
    percent: 6,
    log: tr('Connected. Waking up Flipper CLI...', 'Connexion établie. Réveil du CLI...'),
  })

  const session = await openFlipperCliSession(port, isFr)
  try {
    await session.sendCmd('loader close', 10000)
    onProgress({
      phase: tr('Closed active app', 'Application active fermée'),
      percent: 10,
      log: '✓ loader close',
    })

    // Ensure GPIO directory exists before pushing .fap
    await session.sendCmd('storage mkdir "/ext/apps"', 8000).catch(() => {})
    await session.sendCmd('storage mkdir "/ext/apps/GPIO"', 8000).catch(() => {})
    await session.sendCmd('storage remove "/ext/u2_dump_mode.flag"', 8000).catch(() => {})

    // Always write fresh /ext/u2_patch.bin
    await session.pushFile(patchBytes, patchMd5, '/ext/u2_patch.bin', 12, 84, false, onProgress)

    if (fapBytes && fapMd5) {
      await session.pushFile(fapBytes, fapMd5, '/ext/apps/GPIO/u2_spi_patcher.fap', 85, 92, true, onProgress)
    }

    if (customSongs) {
      await session.sendCmd('storage mkdir "/ext/apps_data"', 8000).catch(() => {})
      await session.sendCmd('storage mkdir "/ext/apps_data/mini_brands_vinyl"', 8000).catch(() => {})
      const songsTxt = buildFlipperSongsTxt(customSongs)
      const songsMd5 = computeMd5Hex(songsTxt)
      await session.pushFile(
        songsTxt,
        songsMd5,
        '/ext/apps_data/mini_brands_vinyl/songs.txt',
        93,
        96,
        true,
        onProgress
      )
    }

    onProgress({
      phase: tr('Launching u2_spi_patcher on Flipper...', 'Lancement de u2_spi_patcher sur le Flipper...'),
      percent: 98,
      log: tr('Launching /ext/apps/GPIO/u2_spi_patcher.fap...', 'Lancement de /ext/apps/GPIO/u2_spi_patcher.fap...'),
    })
    const openOut = await session.sendCmd('loader open /ext/apps/GPIO/u2_spi_patcher.fap', 10000)
    onProgress({
      phase: tr(
        'Ready on Flipper Zero! Press OK on the Flipper to flash the SPI chip.',
        'Prêt sur le Flipper Zero ! Appuyez sur OK pour flasher la puce SPI.'
      ),
      percent: 100,
      log: tr(
        `✓ App opened (${openOut.replace(/\s+/g, ' ').trim() || 'OK'}). Start flashing on the Flipper screen!`,
        `✓ Application ouverte (${openOut.replace(/\s+/g, ' ').trim() || 'OK'}). Lancez le flash sur l'écran du Flipper !`
      ),
    })
  } finally {
    await session.close()
  }
}

export async function installFlipperNfcAppWebSerial(options: {
  appKind: 'song_writer' | 'disc_reader'
  fapBytes: Uint8Array
  fapMd5: string
  customSongs?: FlipperCustomSongItem[]
  openAfterInstall?: boolean
  onProgress: (p: FlipperProgress) => void
  lang?: 'en' | 'fr'
}): Promise<void> {
  const {
    appKind,
    fapBytes,
    fapMd5,
    customSongs = [],
    openAfterInstall = true,
    onProgress,
    lang = 'en',
  } = options
  const isFr = lang === 'fr'
  const tr = (en: string, fr: string) => (isFr ? fr : en)

  const remoteFap =
    appKind === 'song_writer'
      ? '/ext/apps/NFC/mini_brands_song_writer.fap'
      : '/ext/apps/NFC/mini_brands_vinyl.fap'
  const appLabel =
    appKind === 'song_writer'
      ? tr('Write Song App (Mini Brands Writer)', 'Application Écriture NFC (Mini Brands Writer)')
      : tr('Read Song App (Mini Brands Reader)', 'Application Lecture NFC (Mini Brands Reader)')

  onProgress({
    phase: tr('Selecting Flipper Zero USB port...', 'Sélection du port USB Flipper Zero...'),
    percent: 4,
    log: tr('Opening USB port picker...', 'Ouverture du sélecteur USB...'),
  })

  const port = await requestFlipperSerialPort(isFr)
  onProgress({
    phase: tr('Initializing Flipper CLI...', 'Initialisation CLI Flipper...'),
    percent: 10,
    log: tr('Connected. Waking up Flipper CLI...', 'Connexion établie. Réveil du CLI...'),
  })

  const session = await openFlipperCliSession(port, isFr)
  try {
    await session.sendCmd('loader close', 10000)
    await session.sendCmd('storage mkdir "/ext/apps"', 8000).catch(() => {})
    await session.sendCmd('storage mkdir "/ext/apps/NFC"', 8000).catch(() => {})
    await session.sendCmd('storage mkdir "/ext/apps_data"', 8000).catch(() => {})
    await session.sendCmd('storage mkdir "/ext/apps_data/mini_brands_vinyl"', 8000).catch(() => {})

    await session.pushFile(fapBytes, fapMd5, remoteFap, 15, 72, true, onProgress)

    const songsTxt = buildFlipperSongsTxt(customSongs)
    const songsMd5 = computeMd5Hex(songsTxt)
    await session.pushFile(
      songsTxt,
      songsMd5,
      '/ext/apps_data/mini_brands_vinyl/songs.txt',
      74,
      90,
      true,
      onProgress
    )
    onProgress({
      phase: tr(
        `Synced song list (45 factory + ${customSongs.length} custom)`,
        `Liste synchronisée (45 d'origine + ${customSongs.length} personnalisée(s))`
      ),
      percent: 92,
      log: tr(
        `✓ Song list synced: 45 factory songs + ${customSongs.length} custom song(s)`,
        `✓ Liste synchronisée : 45 chansons d'origine + ${customSongs.length} chanson(s) personnalisée(s)`
      ),
    })

    if (openAfterInstall) {
      onProgress({
        phase: tr(`Opening ${appLabel} on Flipper...`, `Ouverture de ${appLabel} sur le Flipper...`),
        percent: 96,
        log: tr(`Launching ${remoteFap}...`, `Lancement de ${remoteFap}...`),
      })
      const openOut = await session.sendCmd(`loader open "${remoteFap}"`, 10000)
      onProgress({
        phase: tr(
          `${appLabel} installed & opened on Flipper Zero!`,
          `${appLabel} installée & ouverte sur le Flipper Zero !`
        ),
        percent: 100,
        log: tr(
          `✓ Installed at ${remoteFap} (${openOut.replace(/\s+/g, ' ').trim() || 'OK'})`,
          `✓ Installée dans ${remoteFap} (${openOut.replace(/\s+/g, ' ').trim() || 'OK'})`
        ),
      })
    } else {
      onProgress({
        phase: tr(
          `${appLabel} installed in Apps → NFC on Flipper Zero!`,
          `${appLabel} installée dans Apps → NFC sur le Flipper Zero !`
        ),
        percent: 100,
        log: tr(`✓ Installed at ${remoteFap}`, `✓ Installée dans ${remoteFap}`),
      })
    }
  } finally {
    await session.close()
  }
}

/**
 * Guided 2-step flow over a single Web Serial connection:
 * 1. Pushes `u2_spi_patcher.fap` + `/ext/u2_dump_mode.flag` and opens the Flipper app in Backup Mode.
 * 2. Waits for the user to clip onto the U2 SPI chip and press OK on the Flipper to dump 8 MB to SD.
 * 3. Automatically closes the app, pulls `/ext/u2_dump_original.bin` with chunked progress, and verifies MD5.
 */
export async function readAndPullBackupFromFlipperWebSerial(options: {
  fapBytes: Uint8Array | null
  fapMd5: string | null
  onProgress: (p: FlipperProgress) => void
  signal?: AbortSignal
  lang?: 'en' | 'fr'
}): Promise<FlipperBackupResult> {
  const { fapBytes, fapMd5, onProgress, signal, lang = 'en' } = options
  const isFr = lang === 'fr'
  const tr = (en: string, fr: string) => (isFr ? fr : en)

  onProgress({
    phase: tr('Selecting Flipper Zero USB port...', 'Sélection du port USB Flipper Zero...'),
    percent: 2,
    log: tr('Opening USB port picker...', 'Ouverture du sélecteur USB...'),
  })

  const port = await requestFlipperSerialPort(isFr)
  onProgress({
    phase: tr('Initializing Flipper CLI...', 'Initialisation CLI Flipper...'),
    percent: 5,
    log: tr('Connected. Waking up Flipper CLI...', 'Connexion établie. Réveil du CLI...'),
  })

  const session = await openFlipperCliSession(port, isFr)
  try {
    await session.sendCmd('loader close', 10000, signal)
    await session.sendCmd('storage remove "/ext/u2_dump_done.ok"', 8000, signal)
    await session.sendCmd('storage remove "/ext/u2_dump_original.bin.tmp"', 8000, signal)
    await session.sendCmd('storage mkdir "/ext/apps"', 8000, signal).catch(() => {})
    await session.sendCmd('storage mkdir "/ext/apps/GPIO"', 8000, signal).catch(() => {})

    if (fapBytes && fapMd5) {
      await session.pushFile(fapBytes, fapMd5, '/ext/apps/GPIO/u2_spi_patcher.fap', 6, 12, true, onProgress)
    }

    // Set dump mode flag so u2_spi_patcher opens directly in "OK=Read 8MB Backup" mode
    const modeFlag = new Uint8Array([0x31])
    await session.pushFile(modeFlag, '', '/ext/u2_dump_mode.flag', 12, 14, false, () => {})

    onProgress({
      phase: tr('Launching Chip Backup app on Flipper...', 'Lancement du mode Sauvegarde sur le Flipper...'),
      percent: 15,
      log: tr(
        'Opening /ext/apps/GPIO/u2_spi_patcher.fap in Backup Mode...',
        'Ouverture de /ext/apps/GPIO/u2_spi_patcher.fap en mode Sauvegarde...'
      ),
    })
    const openOut = await session.sendCmd('loader open /ext/apps/GPIO/u2_spi_patcher.fap', 10000, signal)
    if (openOut.toLowerCase().includes('error') || openOut.toLowerCase().includes('cannot')) {
      throw new Error(
        tr(
          `Unable to launch u2_spi_patcher.fap on Flipper: ${openOut.trim()}`,
          `Impossible de lancer u2_spi_patcher.fap sur le Flipper : ${openOut.trim()}`
        )
      )
    }

    onProgress({
      phase: tr(
        'On your Flipper Zero: clip onto the U2 chip (UP=Probe) and press OK to read the 8 MB backup...',
        'Sur le Flipper Zero : placez la pince sur la puce U2 (HAUT=Sonder) puis appuyez sur OK pour lire les 8 Mo...'
      ),
      percent: 18,
      waitingForFlipperAction: true,
      log: tr(
        '⏳ Waiting for chip read on Flipper Zero (press OK on the Flipper screen)...',
        '⏳ En attente de la lecture sur le Flipper Zero (appuyez sur OK sur le Flipper)...'
      ),
    })

    // Poll until Flipper finishes writing /ext/u2_dump_done.ok (up to 10 minutes)
    const waitDeadline = Date.now() + 10 * 60 * 1000
    let startedDumpingLogged = false
    while (true) {
      if (signal?.aborted) {
        await session.sendCmd('loader close', 5000).catch(() => {})
        throw new DOMException(isFr ? 'Opération annulée' : 'Operation cancelled', 'AbortError')
      }
      if (Date.now() > waitDeadline) {
        throw new Error(
          tr(
            'Timed out waiting for chip backup on Flipper Zero.',
            'Délai expiré en attendant la sauvegarde sur le Flipper Zero.'
          )
        )
      }

      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1400)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t)
            resolve()
          },
          { once: true }
        )
      })
      if (signal?.aborted) continue

      const doneStat = await session.sendCmd('storage stat "/ext/u2_dump_done.ok"', 8000, signal)
      if (doneStat.includes('File, size:')) {
        break
      }

      // Check if .tmp exists so we can inform the user that SPI reading is actively in progress
      const tmpStat = await session.sendCmd('storage stat "/ext/u2_dump_original.bin.tmp"', 8000, signal)
      if (tmpStat.includes('File, size:') && !startedDumpingLogged) {
        startedDumpingLogged = true
        onProgress({
          phase: tr(
            'Flipper Zero is reading the 8 MB SPI chip to SD card... Hold clip steady!',
            'Le Flipper Zero lit la puce SPI 8 Mo vers la carte SD... Maintenez la pince stable !'
          ),
          percent: 24,
          waitingForFlipperAction: true,
          log: tr(
            '📡 SPI read in progress on Flipper Zero...',
            '📡 Lecture SPI en cours sur le Flipper Zero...'
          ),
        })
      }
    }

    onProgress({
      phase: tr('Chip read complete! Pulling 8 MB backup over USB...', 'Lecture terminée ! Récupération des 8 Mo via USB...'),
      percent: 28,
      waitingForFlipperAction: false,
      log: tr(
        '✓ SPI chip saved to /ext/u2_dump_original.bin on Flipper. Closing app and starting USB pull...',
        '✓ Puce sauvegardée dans /ext/u2_dump_original.bin sur le Flipper. Fermeture de l’app et transfert USB...'
      ),
    })

    await session.sendCmd('storage remove "/ext/u2_dump_done.ok"', 8000, signal).catch(() => {})
    await session.sendCmd('loader close', 10000, signal).catch(() => {})

    const remotePath = '/ext/u2_dump_original.bin'
    const pulled = await session.pullFile(remotePath, 30, 95, onProgress, signal)
    return {
      bytes: pulled.bytes,
      md5: pulled.md5,
      remotePath,
      trackCount: parseTrackCountHeader(pulled.bytes),
    }
  } finally {
    await session.close()
  }
}

/**
 * Connects to Flipper Zero SD card over Web Serial and pulls an existing `.bin` dump.
 * Scans `/ext`, `/ext/apps_data/spi_mem_manager`, and `/ext/spi_mem` if `remotePath` is omitted:
 * - If a single 8 MB `.bin` candidate exists, pulls it immediately.
 * - If multiple `.bin` candidates exist, returns `{ needsSelection: true, port, candidates }` so the user can choose without re-picking the USB port.
 */
export async function pullExistingBackupFromFlipperWebSerial(options: {
  remotePath?: string
  existingPort?: any
  onProgress: (p: FlipperProgress) => void
  signal?: AbortSignal
  lang?: 'en' | 'fr'
}): Promise<
  | ({ needsSelection?: false } & FlipperBackupResult)
  | { needsSelection: true; port: any; candidates: FlipperSdCandidate[] }
> {
  const { remotePath, existingPort, onProgress, signal, lang = 'en' } = options
  const isFr = lang === 'fr'
  const tr = (en: string, fr: string) => (isFr ? fr : en)

  let port = existingPort
  if (!port) {
    onProgress({
      phase: tr('Selecting Flipper Zero USB port...', 'Sélection du port USB Flipper Zero...'),
      percent: 2,
      log: tr('Opening USB port picker...', 'Ouverture du sélecteur USB...'),
    })
    port = await requestFlipperSerialPort(isFr)
  }

  onProgress({
    phase: tr('Connecting to Flipper Zero SD card...', 'Connexion à la carte SD du Flipper Zero...'),
    percent: 6,
    log: tr('Connected. Waking up Flipper CLI...', 'Connexion établie. Réveil du CLI...'),
  })

  const session = await openFlipperCliSession(port, isFr)
  try {
    await session.sendCmd('loader close', 10000, signal)

    let targetPath = remotePath?.trim() || ''
    if (!targetPath) {
      onProgress({
        phase: tr('Scanning Flipper SD card for 8 MB chip backups...', 'Recherche de sauvegardes 8 Mo sur la carte SD...'),
        percent: 10,
        log: tr(
          'Scanning /ext, /ext/apps_data/spi_mem_manager, and /ext/spi_mem...',
          'Analyse de /ext, /ext/apps_data/spi_mem_manager et /ext/spi_mem...'
        ),
      })

      const dirs = ['/ext', '/ext/apps_data/spi_mem_manager', '/ext/spi_mem']
      const seen = new Set<string>()
      const allBins: FlipperSdCandidate[] = []
      for (const dir of dirs) {
        const found = await listSdDirectoryBins(session, dir)
        for (const item of found) {
          if (!seen.has(item.path)) {
            seen.add(item.path)
            allBins.push(item)
          }
        }
      }

      // Prioritize exact 8 MB (8,388,608 B) dumps first, with u2_dump_original.bin at the top
      const sorted = allBins.toSorted((a, b) => {
        const aExact = a.sizeBytes === 8 * 1024 * 1024 ? 1 : 0
        const bExact = b.sizeBytes === 8 * 1024 * 1024 ? 1 : 0
        if (aExact !== bExact) return bExact - aExact
        const aDefault = a.name.toLowerCase().includes('u2_dump') ? 1 : 0
        const bDefault = b.name.toLowerCase().includes('u2_dump') ? 1 : 0
        if (aDefault !== bDefault) return bDefault - aDefault
        return a.path.localeCompare(b.path)
      })

      const exact8Mb = sorted.filter((c) => c.sizeBytes === 8 * 1024 * 1024)
      if (sorted.length === 0) {
        throw new Error(
          tr(
            'No .bin backup found on Flipper SD card (/ext or /ext/apps_data/spi_mem_manager). Use "Read Chip & Pull Backup" to dump the U2 chip first.',
            'Aucun fichier .bin trouvé sur la carte SD du Flipper (/ext ou /ext/apps_data/spi_mem_manager). Utilisez « Lire la puce & récupérer » pour extraire la puce U2.'
          )
        )
      }

      if (exact8Mb.length === 1) {
        targetPath = exact8Mb[0].path
        onProgress({
          phase: tr(`Found 8 MB backup: ${targetPath}`, `Sauvegarde 8 Mo détectée : ${targetPath}`),
          percent: 14,
          log: tr(`✓ Found ${targetPath} (8.00 MB)`, `✓ Détecté : ${targetPath} (8,00 Mo)`),
        })
      } else {
        onProgress({
          phase: tr(
            `Found ${sorted.length} .bin files on Flipper SD — select the backup to pull`,
            `${sorted.length} fichiers .bin trouvés sur le Flipper — choisissez la sauvegarde à récupérer`
          ),
          percent: 14,
          log: tr(
            `Found ${sorted.length} .bin file(s) on SD card. Waiting for file selection...`,
            `${sorted.length} fichier(s) .bin trouvé(s) sur la carte SD. Sélectionnez le fichier...`
          ),
        })
        return { needsSelection: true, port, candidates: sorted }
      }
    }

    const pulled = await session.pullFile(targetPath, 15, 95, onProgress, signal)
    return {
      bytes: pulled.bytes,
      md5: pulled.md5,
      remotePath: targetPath,
      trackCount: parseTrackCountHeader(pulled.bytes),
    }
  } finally {
    await session.close()
  }
}
