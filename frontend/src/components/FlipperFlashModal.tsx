import React, { useState } from 'react'
import { AlertTriangle, CheckCircle2, Cpu, Download, Lock, Terminal, Usb } from 'lucide-react'
import { apiFetch, apiFetchBytes, formatBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import { flashPatchToFlipperWebSerial, isWebSerialSupported } from '../services/flipperWebSerial'
import type { ProjectFull } from '../types'
import { ModalDialog } from './ModalDialog'

interface FlipperFlashModalProps {
  open: boolean
  projectId: number
  projectName: string
  factoryRomAvailable?: boolean
  onOpenChipBackup?: () => void
  build: {
    id: number
    chip_size_mb: number
    patch_size_bytes: number
    patch_sectors: number
    patch_md5: string
    is_flashed: boolean
    tracks_custom?: Array<{
      song_number: number
      artist: string
      title: string
    }>
  } | null
  onClose: () => void
  onMarkedFlashed?: (project?: ProjectFull) => void
}

export const FlipperFlashModal: React.FC<FlipperFlashModalProps> = ({
  open,
  projectId,
  projectName,
  factoryRomAvailable = true,
  onOpenChipBackup,
  build,
  onClose,
  onMarkedFlashed,
}) => {
  const { lang, t } = useI18n()
  const [flashing, setFlashing] = useState(false)
  const [percent, setPercent] = useState(0)
  const [phase, setPhase] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [marking, setMarking] = useState(false)

  if (!build) return null
  const supported = isWebSerialSupported()

  const startFlash = async () => {
    if (!factoryRomAvailable) {
      setError(
        t(
          'Chip backup required: upload your stock 8 MB memory chip backup in Admin → Chip Backup before flashing or erasing the chip.',
          'Sauvegarde de la puce requise : téléversez la sauvegarde 8 Mo dans Admin → Sauvegarde puce avant de flasher ou effacer la puce.'
        )
      )
      return
    }
    setFlashing(true)
    setDone(false)
    setError('')
    setPercent(0)
    setLogs([
      t(
        'Downloading U2PT patch and u2_spi_patcher.fap from server...',
        'Téléchargement du patch U2PT et de u2_spi_patcher.fap depuis le serveur...'
      ),
    ])
    setPhase(t('Fetching files...', 'Récupération des fichiers...'))
    try {
      const patchRes = await apiFetchBytes(`/api/projects/${projectId}/builds/${build.id}/download/patch`)
      let fapBytes: Uint8Array | null = null
      let fapMd5: string | null = null
      try {
        const fapRes = await apiFetchBytes('/api/flipper/fap')
        fapBytes = fapRes.bytes
        fapMd5 = fapRes.md5 || null
      } catch {
        setLogs((prev) => [
          ...prev,
          t(
            '⚠ u2_spi_patcher.fap not found on server (assuming already installed on Flipper)',
            '⚠ u2_spi_patcher.fap non trouvé sur le serveur (on suppose déjà installé sur le Flipper)'
          ),
        ])
      }

      await flashPatchToFlipperWebSerial(
        patchRes.bytes,
        build.patch_md5,
        fapBytes,
        fapMd5,
        (p) => {
          setPhase(p.phase)
          setPercent(p.percent)
          if (p.log) setLogs((prev) => [...prev, p.log!])
        },
        lang,
        build.tracks_custom
      )
      setDone(true)
    } catch (err: any) {
      setError(
        err?.message ||
          t('Error during USB transfer to Flipper Zero', 'Erreur lors du transfert USB vers le Flipper Zero')
      )
    } finally {
      setFlashing(false)
    }
  }

  const markFlashed = async () => {
    setMarking(true)
    try {
      const res = await apiFetch<{ project: ProjectFull }>(
        `/api/projects/${projectId}/builds/${build.id}/mark-flashed`,
        { method: 'POST' }
      )
      onMarkedFlashed?.(res.project)
      onClose()
    } catch (err: any) {
      setError(err?.message || t('Unable to mark as flashed', 'Impossible de marquer comme flashé'))
    } finally {
      setMarking(false)
    }
  }

  return (
    <ModalDialog
      open={open}
      title={t(
        `Flipper Zero Flash (Direct USB) — ${projectName}`,
        `Flash Flipper Zero (USB Direct) — ${projectName}`
      )}
      subtitle={t(
        `Build #${build.id} • ${build.chip_size_mb} MB Chip • Patch ${formatBytes(build.patch_size_bytes)} (${build.patch_sectors} sectors)`,
        `Build #${build.id} • Puce ${build.chip_size_mb} Mo • Patch ${formatBytes(build.patch_size_bytes)} (${build.patch_sectors} secteurs)`
      )}
      onClose={onClose}
      maxWidthClass="w-[min(94vw,720px)]"
    >
      <div className="space-y-4">
        {!factoryRomAvailable && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-500/10 border border-red-500/35 text-red-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-red-100">
                  {t(
                    'Flipper Zero flashing is locked until a chip backup is uploaded',
                    'Le flash Flipper Zero est verrouillé tant que la sauvegarde de la puce n’est pas téléversée'
                  )}
                </div>
                <p className="text-red-200/90">
                  {t(
                    'To protect your player, erasing or flashing the SPI memory chip is disabled until your stock 8 MB chip backup (u2_dump_original.bin) is saved in Admin → Chip Backup.',
                    'Pour protéger votre lecteur, effacer ou flasher la puce mémoire SPI est désactivé tant que la sauvegarde 8 Mo d’origine (u2_dump_original.bin) n’est pas enregistrée dans Admin → Sauvegarde puce.'
                  )}
                </p>
              </div>
            </div>
            {onOpenChipBackup && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onOpenChipBackup()
                }}
                className="px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs shrink-0 cursor-pointer"
              >
                {t('Open Chip Backup', 'Ouvrir Sauvegarde puce')}
              </button>
            )}
          </div>
        )}

        {!supported ? (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-2">
            <div className="font-semibold">
              {t('Web Serial API unavailable in this browser', 'Web Serial API indisponible dans ce navigateur')}
            </div>
            <p>
              {t(
                'To connect the Flipper Zero directly from the browser, open this page in ',
                'Pour connecter le Flipper Zero directement depuis le navigateur, ouvrez cette page dans '
              )}
              <strong>Google Chrome</strong> {t('or', 'ou')} <strong>Microsoft Edge</strong>{' '}
              {t('(on ', '(en ')}
              <code>localhost</code> {t('or HTTPS).', 'ou HTTPS).')}
            </p>
            <a
              href={`/api/projects/${projectId}/builds/${build.id}/download/patch`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium"
            >
              <Download className="w-3.5 h-3.5" />{' '}
              {t('Download u2_patch.bin manually', 'Télécharger u2_patch.bin manuellement')}
            </a>
          </div>
        ) : (
          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-zinc-300 space-y-1">
                <div className="font-medium text-zinc-100 flex items-center gap-1.5">
                  <Cpu className="w-4 h-4 text-amber-400" />{' '}
                  {t('Web Serial Protocol (same as push_patch.py)', 'Protocole Web Serial (identique à push_patch.py)')}
                </div>
                <p className="text-zinc-400">
                  {t(
                    '1. Plug in Flipper Zero via USB (close qFlipper). 2. Click below to send ',
                    '1. Branchez le Flipper Zero en USB (fermez qFlipper). 2. Cliquez ci-dessous pour envoyer '
                  )}
                  <code>/ext/u2_patch.bin</code> {t('+ verify MD5 + launch ', '+ vérifier le MD5 + lancer ')}
                  <code>u2_spi_patcher</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={startFlash}
                disabled={flashing || !factoryRomAvailable}
                title={
                  !factoryRomAvailable
                    ? t(
                        'Upload your stock 8 MB chip backup first to unlock Flipper flashing',
                        'Téléversez d’abord la sauvegarde 8 Mo de la puce pour déverrouiller le flash Flipper'
                      )
                    : undefined
                }
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
              >
                {!factoryRomAvailable ? <Lock className="w-4 h-4" /> : <Usb className="w-4 h-4" />}
                {!factoryRomAvailable
                  ? t('Backup required to flash', 'Sauvegarde requise')
                  : flashing
                    ? t('Transferring...', 'Transfert en cours...')
                    : t('Connect Flipper & send', 'Connecter le Flipper & envoyer')}
              </button>
            </div>

            {(flashing || percent > 0) && (
              <div className="space-y-1.5 pt-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-300">{phase}</span>
                  <span className="font-mono text-amber-300">{percent}%</span>
                </div>
                <div className="h-2.5 rounded-full bg-zinc-900 border border-zinc-800 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${done ? 'bg-emerald-400' : 'bg-amber-400'}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {logs.length > 0 && (
          <div className="rounded-xl bg-black/70 border border-zinc-800 p-3 font-mono text-[11px] text-zinc-300 max-h-52 overflow-y-auto space-y-1">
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
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <div className="text-[11px] text-zinc-500 font-mono">
            {t('MD5:', 'MD5 :')} {build.patch_md5}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
            >
              {t('Close', 'Fermer')}
            </button>
            <button
              type="button"
              disabled={marking}
              onClick={markFlashed}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {marking
                ? t('Saving...', 'Enregistrement...')
                : t('Confirm "Flashed to chip"', 'Confirmer « Flashé sur la puce »')}
            </button>
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}
