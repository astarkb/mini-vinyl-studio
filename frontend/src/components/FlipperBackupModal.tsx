import React, { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FolderSearch,
  HardDriveDownload,
  Radio,
  Terminal,
  Usb,
  XCircle,
} from 'lucide-react'
import { apiFetch, apiFetchBytes, formatBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import {
  isWebSerialSupported,
  pullExistingBackupFromFlipperWebSerial,
  readAndPullBackupFromFlipperWebSerial,
  type FlipperBackupResult,
  type FlipperSdCandidate,
} from '../services/flipperWebSerial'
import { ModalDialog } from './ModalDialog'

interface FlipperBackupModalProps {
  open: boolean
  hasExistingBackup?: boolean
  onClose: () => void
  onBackupSaved: (systemStatus?: any) => void
}

export const FlipperBackupModal: React.FC<FlipperBackupModalProps> = ({
  open,
  hasExistingBackup = false,
  onClose,
  onBackupSaved,
}) => {
  const { lang, t } = useI18n()
  const [busyMode, setBusyMode] = useState<'guided' | 'sd' | null>(null)
  const [waitingFlipperOk, setWaitingFlipperOk] = useState(false)
  const [percent, setPercent] = useState(0)
  const [phase, setPhase] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [error, setError] = useState('')
  const [savedToServer, setSavedToServer] = useState(false)
  const [pulledBackup, setPulledBackup] = useState<FlipperBackupResult | null>(null)
  const [sdCandidates, setSdCandidates] = useState<FlipperSdCandidate[] | null>(null)
  const [pendingPort, setPendingPort] = useState<any>(null)
  const abortRef = useRef<AbortController | null>(null)
  const logContainerRef = useRef<HTMLDivElement>(null)

  const supported = isWebSerialSupported()
  const busy = busyMode !== null

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight
    }
  }, [logs])

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      abortRef.current = null
      setBusyMode(null)
      setWaitingFlipperOk(false)
    }
  }, [open])

  const resetRunState = () => {
    setError('')
    setSavedToServer(false)
    setPulledBackup(null)
    setWaitingFlipperOk(false)
    setPercent(0)
  }

  const uploadPulledBackupToServer = async (result: FlipperBackupResult) => {
    setPulledBackup(result)
    setPhase(
      t(
        'Uploading & verifying 8 MB backup on server...',
        'Envoi & vérification de la sauvegarde 8 Mo sur le serveur...'
      )
    )
    setPercent(97)
    setLogs((prev) => [
      ...prev,
      t(
        `Uploading ${formatBytes(result.bytes.length)} (header tracks: ${result.trackCount}) to server...`,
        `Envoi de ${formatBytes(result.bytes.length)} (pistes en-tête : ${result.trackCount}) au serveur...`
      ),
    ])

    const blob = new Blob([result.bytes as unknown as BlobPart], { type: 'application/octet-stream' })
    const file = new File([blob], 'u2_dump_original.bin', { type: 'application/octet-stream' })
    const fd = new FormData()
    fd.append('file', file)

    const res = await apiFetch<{ ok: boolean; system: any }>('/api/admin/system/upload-rom', {
      method: 'POST',
      body: fd,
    })

    setPercent(100)
    setSavedToServer(true)
    setPhase(
      t(
        'Stock 8 MB chip backup saved & verified! Flipper flashing is unlocked.',
        'Sauvegarde 8 Mo enregistrée & vérifiée ! Le flash Flipper est déverrouillé.'
      )
    )
    setLogs((prev) => [
      ...prev,
      t(
        '✓ Server verified 8 MB size + 47 stock tracks and saved u2_dump_original.bin!',
        '✓ Serveur : taille 8 Mo + 47 pistes d’origine vérifiées et enregistrées sous u2_dump_original.bin !'
      ),
    ])
    onBackupSaved(res.system)
  }

  const handleStartGuidedRead = async () => {
    resetRunState()
    setSdCandidates(null)
    setPendingPort(null)
    setBusyMode('guided')
    const ac = new AbortController()
    abortRef.current = ac

    setLogs([
      t(
        'Fetching u2_spi_patcher.fap (with 8 MB Chip Backup mode) from server...',
        'Récupération de u2_spi_patcher.fap (avec mode Sauvegarde 8 Mo) depuis le serveur...'
      ),
    ])
    setPhase(t('Preparing Flipper Zero app...', 'Préparation de l’application Flipper Zero...'))

    try {
      let fapBytes: Uint8Array | null = null
      let fapMd5: string | null = null
      try {
        const fapRes = await apiFetchBytes('/api/flipper/fap?purpose=backup')
        fapBytes = fapRes.bytes
        fapMd5 = fapRes.md5 || null
      } catch {
        setLogs((prev) => [
          ...prev,
          t(
            '⚠ u2_spi_patcher.fap not found on server (using existing app on Flipper SD)',
            '⚠ u2_spi_patcher.fap absent sur le serveur (utilisation de l’application présente sur le Flipper)'
          ),
        ])
      }

      const result = await readAndPullBackupFromFlipperWebSerial({
        fapBytes,
        fapMd5,
        signal: ac.signal,
        lang,
        onProgress: (p) => {
          setPhase(p.phase)
          setPercent(p.percent)
          if (p.waitingForFlipperAction !== undefined) {
            setWaitingFlipperOk(p.waitingForFlipperAction)
          }
          if (p.log) setLogs((prev) => [...prev, p.log!])
        },
      })

      await uploadPulledBackupToServer(result)
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.name === 'NotFoundError') {
        setPhase(t('Cancelled', 'Annulé'))
      } else {
        setError(
          err?.message ||
            t(
              'Error while reading or pulling chip backup from Flipper Zero',
              'Erreur lors de la lecture ou récupération de la sauvegarde depuis le Flipper Zero'
            )
        )
      }
    } finally {
      setWaitingFlipperOk(false)
      setBusyMode(null)
      abortRef.current = null
    }
  }

  const handlePullFromSd = async (chosenPath?: string, reusePort?: any) => {
    resetRunState()
    if (!chosenPath) {
      setSdCandidates(null)
      setPendingPort(null)
    }
    setBusyMode('sd')
    const ac = new AbortController()
    abortRef.current = ac

    setLogs(
      chosenPath
        ? [t(`Pulling ${chosenPath} from Flipper SD...`, `Récupération de ${chosenPath} depuis la carte SD...`)]
        : [t('Connecting to Flipper Zero SD card...', 'Connexion à la carte SD du Flipper Zero...')]
    )

    try {
      const res = await pullExistingBackupFromFlipperWebSerial({
        remotePath: chosenPath,
        existingPort: reusePort,
        signal: ac.signal,
        lang,
        onProgress: (p) => {
          setPhase(p.phase)
          setPercent(p.percent)
          if (p.log) setLogs((prev) => [...prev, p.log!])
        },
      })

      if ('needsSelection' in res && res.needsSelection) {
        setSdCandidates(res.candidates)
        setPendingPort(res.port)
        return
      }

      setSdCandidates(null)
      setPendingPort(null)
      await uploadPulledBackupToServer(res)
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.name === 'NotFoundError') {
        setPhase(t('Cancelled', 'Annulé'))
      } else {
        setError(
          err?.message ||
            t(
              'Error pulling backup file from Flipper Zero SD card',
              'Erreur lors de la récupération du fichier depuis la carte SD du Flipper Zero'
            )
        )
      }
    } finally {
      setBusyMode(null)
      abortRef.current = null
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
  }

  const handleDownloadLocalCopy = () => {
    if (!pulledBackup) return
    const blob = new Blob([pulledBackup.bytes as unknown as BlobPart], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const baseName = pulledBackup.remotePath.split('/').pop() || 'u2_dump_original.bin'
    a.href = url
    a.download = baseName.endsWith('.bin') ? baseName : 'u2_dump_original.bin'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <ModalDialog
      open={open}
      title={t('Flipper Zero Chip Backup (Direct USB)', 'Sauvegarde puce Flipper Zero (USB Direct)')}
      subtitle={t(
        'Read the stock 8 MB U2 SPI flash chip and pull u2_dump_original.bin directly into Mini Vinyl Studio',
        'Lisez la puce SPI U2 8 Mo d’origine et récupérez u2_dump_original.bin directement dans Mini Vinyl Studio'
      )}
      onClose={() => {
        if (busy) handleCancel()
        onClose()
      }}
      maxWidthClass="w-[min(94vw,760px)]"
    >
      <div className="space-y-4">
        {hasExistingBackup && !savedToServer && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              {t(
                'A verified 8 MB chip backup is already saved on this server. Pulling a new stock dump will replace it (only valid 8 MB 47-track stock dumps are accepted).',
                'Une sauvegarde 8 Mo vérifiée est déjà enregistrée sur ce serveur. Récupérer un nouveau dump d’origine la remplacera (seuls les dumps 8 Mo de 47 pistes d’origine sont acceptés).'
              )}
            </span>
          </div>
        )}

        {!supported ? (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-2">
            <div className="font-semibold">
              {t('Web Serial API unavailable in this browser', 'Web Serial API indisponible dans ce navigateur')}
            </div>
            <p>
              {t(
                'To connect to your Flipper Zero directly from the browser, open this page in ',
                'Pour connecter votre Flipper Zero directement depuis le navigateur, ouvrez cette page dans '
              )}
              <strong>Google Chrome</strong> {t('or', 'ou')} <strong>Microsoft Edge</strong>{' '}
              {t('(on ', '(en ')}
              <code>localhost</code> {t('or HTTPS).', 'ou HTTPS).')}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Option 1: Guided Chip Read + Pull */}
            <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5 text-xs">
                <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                  <Cpu className="w-4 h-4 text-amber-400 shrink-0" />
                  {t('1. Read U2 Chip & Pull Backup', '1. Lire la puce U2 & récupérer')}
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  {t(
                    'Sends u2_spi_patcher to your Flipper in Backup Mode, waits while you press OK to read the 8 MB SPI chip, then pulls & verifies u2_dump_original.bin automatically.',
                    'Envoie u2_spi_patcher sur le Flipper en mode Sauvegarde, attend que vous appuyiez sur OK pour lire la puce SPI 8 Mo, puis récupère et vérifie u2_dump_original.bin automatiquement.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={handleStartGuidedRead}
                disabled={busy}
                className="w-full px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 font-semibold text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Usb className="w-4 h-4" />
                {busyMode === 'guided'
                  ? t('Connected to Flipper...', 'Connecté au Flipper...')
                  : t('Connect Flipper & Read Chip', 'Connecter le Flipper & lire la puce')}
              </button>
            </div>

            {/* Option 2: Pull existing .bin already on Flipper SD */}
            <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5 text-xs">
                <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                  <FolderSearch className="w-4 h-4 text-amber-400 shrink-0" />
                  {t('2. Pull Existing .bin from SD', '2. Récupérer un .bin déjà sur la SD')}
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  {t(
                    'Already dumped the chip onto your Flipper SD card? Scans /ext and SPI Mem Manager folders, verifies MD5 over USB, and imports the 8 MB dump.',
                    'La puce est déjà extraite sur la carte SD du Flipper ? Analyse /ext et les dossiers SPI Mem Manager, vérifie le MD5 via USB et importe les 8 Mo.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handlePullFromSd()}
                disabled={busy}
                className="w-full px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-100 font-semibold text-xs inline-flex items-center justify-center gap-2 border border-zinc-700 cursor-pointer"
              >
                <HardDriveDownload className="w-4 h-4 text-amber-400" />
                {busyMode === 'sd'
                  ? t('Pulling from SD...', 'Récupération SD en cours...')
                  : t('Pull Existing Backup from SD', 'Récupérer depuis la carte SD')}
              </button>
            </div>
          </div>
        )}

        {/* Candidate file picker when multiple .bin files exist on Flipper SD */}
        {sdCandidates && sdCandidates.length > 0 && !busy && (
          <div className="rounded-xl bg-[#0e0f12] border border-amber-500/40 p-4 space-y-2.5">
            <div className="text-xs font-semibold text-amber-200">
              {t(
                'Select which .bin file to pull from your Flipper SD card:',
                'Choisissez le fichier .bin à récupérer depuis la carte SD du Flipper :'
              )}
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {sdCandidates.map((c) => {
                const is8Mb = c.sizeBytes === 8 * 1024 * 1024
                return (
                  <div
                    key={c.path}
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-zinc-900/90 border border-zinc-800 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-zinc-100 truncate">{c.path}</div>
                      <div className="text-[11px] text-zinc-400">
                        {formatBytes(c.sizeBytes)} ({c.sizeBytes.toLocaleString()} B)
                        {is8Mb && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
                            {t('Exact 8 MB chip size', 'Taille exacte 8 Mo')}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handlePullFromSd(c.path, pendingPort)}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs shrink-0 cursor-pointer"
                    >
                      {t('Pull file', 'Récupérer')}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Live prompt when waiting for user to press OK on Flipper */}
        {waitingFlipperOk && (
          <div
            role="status"
            className="rounded-xl bg-amber-500/15 border border-amber-500/40 p-3.5 text-xs text-amber-100 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <Radio className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 animate-pulse" />
              <div className="space-y-1">
                <div className="font-semibold">
                  {t(
                    'Action on Flipper Zero: Read the 8 MB SPI chip',
                    'Action sur le Flipper Zero : Lecture de la puce SPI 8 Mo'
                  )}
                </div>
                <p className="text-amber-200/90">
                  {t(
                    '1. Seat the SOIC-8 clip on the U2 chip and press UP on the Flipper to verify ID (1C 71 17). 2. Press OK on the Flipper to dump 8 MB to SD — transfer to Mini Vinyl Studio will start automatically when done!',
                    '1. Placez la pince SOIC-8 sur la puce U2 et appuyez sur HAUT sur le Flipper pour vérifier l’ID (1C 71 17). 2. Appuyez sur OK pour lire les 8 Mo — le transfert vers Mini Vinyl Studio démarrera automatiquement dès la fin !'
                  )}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Progress Bar */}
        {(busy || percent > 0) && (
          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-zinc-200">{phase}</span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-amber-300">{percent}%</span>
                {busy && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-red-500/20 text-zinc-300 hover:text-red-300 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <XCircle className="w-3 h-3" />
                    {t('Cancel', 'Annuler')}
                  </button>
                )}
              </div>
            </div>
            <div className="h-2.5 rounded-full bg-zinc-900 border border-zinc-800 overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${savedToServer ? 'bg-emerald-400' : 'bg-amber-400'}`}
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Serial log */}
        {logs.length > 0 && (
          <div
            ref={logContainerRef}
            className="rounded-xl bg-black/70 border border-zinc-800 p-3 font-mono text-[11px] text-zinc-300 max-h-48 overflow-y-auto space-y-1"
          >
            <div className="text-zinc-500 flex items-center gap-1.5 pb-1 border-b border-zinc-800">
              <Terminal className="w-3.5 h-3.5" /> {t('Flipper Zero serial log', 'Journal série Flipper Zero')}
            </div>
            {logs.map((line, i) => (
              <div key={i} className={line.startsWith('✓') ? 'text-emerald-400' : 'text-zinc-300'}>
                {line}
              </div>
            ))}
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs space-y-2">
            <div>{error}</div>
            {pulledBackup && !savedToServer && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleDownloadLocalCopy}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  {t('Save pulled .bin locally anyway', 'Enregistrer quand même le .bin localement')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Verified success banner + local copy download */}
        {savedToServer && pulledBackup && (
          <div
            role="status"
            className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/35 text-emerald-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold text-emerald-100">
                  {t(
                    'Backup verified & saved on server — Flipper flashing unlocked!',
                    'Sauvegarde vérifiée & enregistrée — Flash Flipper déverrouillé !'
                  )}
                </div>
                <div className="text-emerald-200/85 font-mono text-[11px]">
                  {formatBytes(pulledBackup.bytes.length)} • {pulledBackup.trackCount}{' '}
                  {t('tracks', 'pistes')} • MD5: {pulledBackup.md5}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDownloadLocalCopy}
              className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-semibold text-xs inline-flex items-center gap-1.5 shrink-0 border border-zinc-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              {t('Download local copy (.bin)', 'Télécharger une copie locale (.bin)')}
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <div className="text-[11px] text-zinc-500">
            {t(
              'GPIO wiring: 2=MOSI, 3=MISO, 4=CS, 5=SCK, 9=3V3, 18=GND',
              'Câblage GPIO : 2=MOSI, 3=MISO, 4=CS, 5=SCK, 9=3V3, 18=GND'
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (busy) handleCancel()
              onClose()
            }}
            className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
          >
            {savedToServer ? t('Done', 'Terminé') : t('Close', 'Fermer')}
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}
