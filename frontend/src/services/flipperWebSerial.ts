export interface FlipperProgress {
  phase: string
  percent: number
  log?: string
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator
}

/**
 * Single continuous read-pump over a Web Serial ReadableStreamDefaultReader.
 * Never races reader.read() against timers so zero incoming bytes are ever dropped!
 */
class SerialStreamPump {
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private decoder = new TextDecoder()
  private buffer = ''
  private closed = false
  private closedErr: Error | null = null
  private waiters: Array<() => void> = []
  private pumpDone: Promise<void>

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader
    this.pumpDone = this.runPump()
  }

  private notify() {
    const list = this.waiters
    this.waiters = []
    for (const fn of list) fn()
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
          this.buffer += this.decoder.decode(value, { stream: true })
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
    this.buffer = ''
  }

  async waitFor(needle: string, timeoutMs = 15000, isFr = false): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (!this.buffer.includes(needle)) {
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
        const preview = this.buffer.replace(/\r/g, '\\r').replace(/\n/g, '\\n').slice(-160)
        throw new Error(
          isFr
            ? `Délai expiré en attendant "${needle}" du Flipper (reçu: ${preview})`
            : `Timed out waiting for "${needle}" from Flipper (received: ${preview})`
        )
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== onData)
          resolve()
        }, remaining)
        const onData = () => {
          clearTimeout(timer)
          resolve()
        }
        this.waiters.push(onData)
      })
    }
    const idx = this.buffer.indexOf(needle) + needle.length
    const out = this.buffer.slice(0, idx)
    this.buffer = this.buffer.slice(idx)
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

export async function flashPatchToFlipperWebSerial(
  patchBytes: Uint8Array,
  patchMd5: string,
  fapBytes: Uint8Array | null,
  fapMd5: string | null,
  onProgress: (p: FlipperProgress) => void,
  lang: 'en' | 'fr' = 'en'
): Promise<void> {
  const isFr = lang === 'fr'
  const tr = (en: string, fr: string) => (isFr ? fr : en)

  if (!isWebSerialSupported()) {
    throw new Error(
      tr(
        'Web Serial API is not supported by this browser. Please use Google Chrome or Microsoft Edge.',
        'Web Serial API non supportée par ce navigateur. Utilisez Google Chrome ou Microsoft Edge.'
      )
    )
  }

  onProgress({
    phase: tr('Selecting Flipper Zero USB port...', 'Sélection du port USB Flipper Zero...'),
    percent: 2,
    log: tr('Opening USB port picker...', 'Ouverture du sélecteur USB...'),
  })

  const serialApi = (navigator as any).serial
  let port: any
  try {
    port = await serialApi.requestPort({ filters: [{ usbVendorId: 0x0483 }] })
  } catch {
    port = await serialApi.requestPort()
  }

  await port.open({ baudRate: 115200 })
  const writer: WritableStreamDefaultWriter<Uint8Array> = port.writable.getWriter()
  const reader: ReadableStreamDefaultReader<Uint8Array> = port.readable.getReader()
  const rx = new SerialStreamPump(reader)
  const enc = new TextEncoder()

  const writeRaw = async (data: Uint8Array) => {
    await writer.write(data)
  }

  const sendCmd = async (cmd: string, timeoutMs = 15000): Promise<string> => {
    rx.clear()
    await writeRaw(enc.encode(cmd + '\r'))
    return rx.waitFor('>: ', timeoutMs, isFr)
  }

  const pushFile = async (
    bytes: Uint8Array,
    expectedMd5: string,
    remotePath: string,
    pctStart: number,
    pctEnd: number,
    checkExistingMd5: boolean
  ) => {
    if (checkExistingMd5 && expectedMd5) {
      const existingMd5Out = await sendCmd(`storage md5 ${remotePath}`, 20000)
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
    await sendCmd(`storage remove ${remotePath}`, 15000)

    const chunkSize = 8192
    const total = bytes.length
    const t0 = performance.now()

    for (let off = 0; off < total; off += chunkSize) {
      const part = bytes.subarray(off, Math.min(total, off + chunkSize))
      rx.clear()
      await writeRaw(enc.encode(`storage write_chunk ${remotePath} ${part.length}\r`))
      await rx.waitFor('Ready', 8000, isFr)

      // Write in 4 KB pieces so USB CDC never stalls
      for (let woff = 0; woff < part.length; woff += 4096) {
        await writeRaw(part.subarray(woff, Math.min(part.length, woff + 4096)))
      }
      await rx.waitFor('>: ', 15000, isFr)

      const done = off + part.length
      const ratio = done / total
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

    onProgress({
      phase: tr(`Verifying MD5 of ${remotePath}...`, `Vérification MD5 de ${remotePath}...`),
      percent: pctEnd,
      log: tr(`Verifying MD5 (${remotePath})...`, `Vérification MD5 (${remotePath})...`),
    })
    const md5Out = await sendCmd(`storage md5 ${remotePath}`, 60000)
    if (expectedMd5 && !md5Out.toLowerCase().includes(expectedMd5.toLowerCase())) {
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

  try {
    onProgress({
      phase: tr('Initializing Flipper CLI...', 'Initialisation CLI Flipper...'),
      percent: 6,
      log: tr('Connected. Waking up Flipper CLI...', 'Connexion établie. Réveil du CLI...'),
    })
    await writeRaw(new Uint8Array([0x03]))
    try {
      await rx.waitFor('>: ', 2500, isFr)
    } catch {
      await writeRaw(enc.encode('\r'))
      await rx.waitFor('>: ', 5000, isFr)
    }

    await sendCmd('loader close', 10000)
    onProgress({
      phase: tr('Closed active app', 'Application active fermée'),
      percent: 10,
      log: '✓ loader close',
    })

    // Always write fresh /ext/u2_patch.bin (matches push_patch.py; avoids hashing a huge stale patch)
    await pushFile(patchBytes, patchMd5, '/ext/u2_patch.bin', 12, 85, false)

    if (fapBytes && fapMd5) {
      // Tiny 7 KB .fap: safe and instant to skip if MD5 already matches!
      await pushFile(fapBytes, fapMd5, '/ext/apps/GPIO/u2_spi_patcher.fap', 86, 95, true)
    }

    onProgress({
      phase: tr('Launching u2_spi_patcher on Flipper...', 'Lancement de u2_spi_patcher sur le Flipper...'),
      percent: 98,
      log: tr('Launching /ext/apps/GPIO/u2_spi_patcher.fap...', 'Lancement de /ext/apps/GPIO/u2_spi_patcher.fap...'),
    })
    const openOut = await sendCmd('loader open /ext/apps/GPIO/u2_spi_patcher.fap', 10000)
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
}
