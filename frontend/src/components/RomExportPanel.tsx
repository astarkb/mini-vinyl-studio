import React, { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Cpu, Download, Hammer, HardDriveUpload, Lock, PackageCheck, Save, Tag, Usb } from 'lucide-react'
import { apiFetch, formatBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { BuildInfo, ProjectFull, User } from '../types'
import { FlipperBackupModal } from './FlipperBackupModal'
import { FlipperFlashModal } from './FlipperFlashModal'
import { FlipperNfcAppsCard } from './FlipperNfcAppsCard'

interface RomExportPanelProps {
  project: ProjectFull
  user: User
  onProjectUpdated: (proj: ProjectFull) => void
  onOpenChipBackup?: () => void
  onSystemRomUpdated?: () => void
}

export const RomExportPanel: React.FC<RomExportPanelProps> = ({
  project,
  user,
  onProjectUpdated,
  onOpenChipBackup,
  onSystemRomUpdated,
}) => {
  const { t } = useI18n()
  const [baseline, setBaseline] = useState<'auto' | 'factory_8mb' | 'blank_chip' | 'previous_build'>('auto')
  const [notes, setNotes] = useState(project.notes || '')
  const [building, setBuilding] = useState(false)
  const [savingNotes, setSavingNotes] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [flashBuild, setFlashBuild] = useState<BuildInfo | null>(null)
  const [backupModalOpen, setBackupModalOpen] = useState(false)

  useEffect(() => {
    setNotes(project.notes || '')
  }, [project.id, project.notes])

  const statusLabel = (s: string) => {
    if (s === 'draft') return t('Draft', 'En préparation')
    if (s === 'flashed') return t('Flashed', 'Programmé')
    if (s === 'completed') return t('Completed', 'Terminé')
    return s
  }

  const handleBuild = async () => {
    setBuilding(true)
    setError('')
    setSuccess('')
    try {
      const res = await apiFetch<{ build: BuildInfo; project: ProjectFull }>(`/api/projects/${project.id}/build`, {
        method: 'POST',
        body: JSON.stringify({
          baseline_type: baseline === 'auto' ? null : baseline,
        }),
      })
      onProjectUpdated(res.project)
      setSuccess(
        t(
          `ROM #${res.build.id} built and verified 100% bit-exact (${res.build.track_count} tracks, patch ${formatBytes(res.build.patch_size_bytes)}).`,
          `ROM #${res.build.id} générée et vérifiée 100 % bit-exact (${res.build.track_count} pistes, patch ${formatBytes(res.build.patch_size_bytes)}).`
        )
      )
    } catch (err: any) {
      setError(err?.message || t('Error building ROM', 'Erreur lors de la génération de la ROM'))
    } finally {
      setBuilding(false)
    }
  }

  const handleSaveNotes = async () => {
    setSavingNotes(true)
    setError('')
    setSuccess('')
    try {
      const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ notes }),
      })
      onProjectUpdated(res.project)
      setSuccess(t('Project notes saved.', 'Notes du projet enregistrées.'))
    } catch (err: any) {
      setError(err?.message || t('Error saving project', "Erreur lors de l'enregistrement du projet"))
    } finally {
      setSavingNotes(false)
    }
  }

  const counts = project.counts
  const hasChipBackup = project.memory.factory_rom_available

  return (
    <div className="space-y-6">
      {!hasChipBackup && (
        <div
          role="alert"
          className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-start gap-2.5 text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-amber-100">
                {t(
                  'No stock 8 MB memory chip backup uploaded yet',
                  "Aucune sauvegarde 8 Mo de la puce mémoire d'origine n'a encore été téléversée"
                )}
              </div>
              <p className="text-amber-200/90">
                {t(
                  'Building a ROM requires your stock 8 MB SPI dump (u2_dump_original.bin). Flashing or erasing the chip with Flipper Zero is disabled until a chip backup is uploaded.',
                  "La génération d'une ROM nécessite votre dump SPI 8 Mo d'origine (u2_dump_original.bin). Le flash et l'effacement de la puce via Flipper Zero sont désactivés tant qu'une sauvegarde de la puce n'est pas téléversée."
                )}
              </p>
            </div>
          </div>
          {user.role === 'admin' ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setBackupModalOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Usb className="w-4 h-4" />
                {t('Pull from Flipper (USB)', 'Récupérer du Flipper (USB)')}
              </button>
              {onOpenChipBackup && (
                <button
                  type="button"
                  onClick={onOpenChipBackup}
                  className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <HardDriveUpload className="w-4 h-4 text-amber-400" />
                  {t('Upload .bin', 'Importer .bin')}
                </button>
              )}
            </div>
          ) : (
            <span className="text-[11px] text-amber-300/90 shrink-0">
              {t('Ask an Admin to upload it in Admin → Chip Backup.', 'Demandez à un administrateur de le téléverser dans Admin → Sauvegarde puce.')}
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Build Controls */}
        <div className="lg:col-span-2 rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <Cpu className="w-4 h-4 text-amber-400" />
                {t(`SPI ROM Builder (${project.chip_size_mb} MB)`, `Génération de la ROM SPI (${project.chip_size_mb} Mo)`)}
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                {t(
                  'Encodes modified tracks, assembles the full',
                  'Encode les pistes modifiées, assemble l\'image complète'
                )}{' '}
                <code>.bin</code> {t('image and delta patch', 'et le patch delta')}{' '}
                <code>u2_patch.bin</code>
                {t(', then verifies every track bit-for-bit.', ', puis vérifie chaque piste bit à bit.')}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-zinc-800 border border-zinc-700 text-zinc-200">
              {t('Status:', 'Statut :')} {statusLabel(project.status)}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="baseline-select" className="block text-xs text-zinc-400 mb-1.5">
                {t('Delta patch baseline', 'Base du patch delta')} (<code>u2_patch.bin</code>)
              </label>
              <select
                id="baseline-select"
                value={baseline}
                onChange={(e) => setBaseline(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100"
              >
                <option value="auto">{t('Automatic (recommended)', 'Automatique (recommandé)')}</option>
                {project.chip_size_mb === 8 && (
                  <option value="factory_8mb">{t('Original 8 MB factory chip', "Puce d'origine 8 Mo (usine)")}</option>
                )}
                <option value="blank_chip">
                  {t(`Blank / new chip (${project.chip_size_mb} MB)`, `Puce neuve / vierge (${project.chip_size_mb} Mo)`)}
                </option>
                {project.last_flashed_build_id && (
                  <option value="previous_build">
                    {t(
                      `Last flashed build (#${project.last_flashed_build_id})`,
                      `Dernier build flashé (#${project.last_flashed_build_id})`
                    )}
                  </option>
                )}
              </select>
            </div>
            <div>
              <label htmlFor="project-notes" className="block text-xs text-zinc-400 mb-1.5">
                {t('Project notes (vinyl color, instructions...)', 'Notes du projet (couleur de vinyle, instructions...)')}
              </label>
              <input
                id="project-notes"
                name="notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('e.g. 2 black vinyls to reprogram...', 'Ex. 2 vinyles noirs à reprogrammer...')}
                className="w-full px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100"
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
              {error}
            </div>
          )}
          {success && (
            <div role="status" className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{success}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleBuild}
              disabled={building || project.memory.over_capacity}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <Hammer className="w-4 h-4" />
              {building
                ? t('Building & verifying...', 'Assemblage & vérification en cours...')
                : t(`Build ${project.chip_size_mb} MB ROM`, `Générer la ROM ${project.chip_size_mb} Mo`)}
            </button>

            <button
              type="button"
              onClick={handleSaveNotes}
              disabled={savingNotes || building}
              className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-100 font-medium text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {savingNotes ? t('Saving...', 'Enregistrement...') : t('Save notes', 'Enregistrer les notes')}
            </button>
          </div>
        </div>

        {/* Project Summary Card */}
        <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100 mb-3">{t('Project summary', 'Récapitulatif du projet')}</h3>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{t('Flash chip', 'Puce mémoire')}</span>
                <span className="text-zinc-200 font-medium">
                  {project.chip_size_mb} {t('MB', 'Mo')}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{t('Custom songs (#46+)', 'Chansons personnalisées (#46+)')}</span>
                <span className="text-zinc-200 font-medium">{counts.custom_songs}</span>
              </div>
              {counts.factory_overrides > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{t('Factory track overrides', 'Pistes usine remplacées')}</span>
                  <span className="text-amber-300 font-medium">{counts.factory_overrides}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{t('Sleeves & stickers to print', 'Pochettes & collants à imprimer')}</span>
                <span className="text-zinc-200 font-medium">{counts.total_prints}</span>
              </div>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-zinc-800 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-400">{t('Chip memory used', 'Mémoire puce utilisée')}</span>
              <span className={project.memory.over_capacity ? 'text-red-400 font-semibold' : 'text-amber-400 font-semibold'}>
                {formatBytes(project.memory.used_bytes)} ({project.memory.percent_used.toFixed(1)}%)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Flipper Zero NFC Disc Apps (Write Song & Read Song) */}
      <FlipperNfcAppsCard
        projectName={project.name}
        customSongs={project.custom_songs.map((cs) => ({
          song_number: cs.song_number,
          artist: cs.artist,
          title: cs.title,
        }))}
      />

      {/* Build history */}
      <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5">
        <h3 className="text-sm font-semibold text-zinc-100 mb-3 flex items-center gap-2">
          <PackageCheck className="w-4 h-4 text-amber-400" />
          {t(`ROM build history (${project.builds.length})`, `Historique des ROM générées (${project.builds.length})`)}
        </h3>
        {project.builds.length === 0 ? (
          <p className="text-xs text-zinc-500">
            {t('No ROM built for this project yet.', "Aucune ROM générée pour ce projet pour l'instant.")}
          </p>
        ) : (
          <div className="space-y-3">
            {project.builds.map((b) => (
              <div
                key={b.id}
                className="p-4 rounded-xl bg-[#0e0f12] border border-zinc-800 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100">Build #{b.id}</span>
                    <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-300 text-[11px] font-medium">
                      {b.chip_size_mb} {t('MB', 'Mo')}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-400 text-[11px]">
                      {b.track_count - 2} {t('songs', 'chansons')} ({formatBytes(b.used_bytes)})
                    </span>
                    {b.not_like_us_uncensored && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[11px]">
                        {t('#18 Uncensored', '#18 Non censurée')}
                      </span>
                    )}
                    {b.is_flashed && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 text-[11px] font-medium">
                        {t('✓ Flashed', '✓ Flashé')}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {t('Delta patch:', 'Patch delta :')} <strong>{formatBytes(b.patch_size_bytes)}</strong> (
                    {t(`${b.patch_sectors} × 4 KB sectors`, `${b.patch_sectors} secteurs de 4 Ko`)}) •{' '}
                    {t('Patch MD5:', 'MD5 patch :')} <code className="text-zinc-300">{b.patch_md5.slice(0, 12)}…</code>
                  </div>
                  {b.tracks_custom.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {b.tracks_custom.map((tr) => (
                        <span
                          key={tr.song_number}
                          className="text-[10px] px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300"
                        >
                          <Tag className="w-2.5 h-2.5 inline mr-1 text-amber-400" />
                          #{tr.song_number} (0x{tr.hex}) {tr.title}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <a
                    href={`/api/projects/${project.id}/builds/${b.id}/download/rom`}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> ROM .bin
                  </a>
                  <a
                    href={`/api/projects/${project.id}/builds/${b.id}/download/patch`}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> u2_patch.bin
                  </a>
                  <a
                    href={`/api/projects/${project.id}/builds/${b.id}/download/nfc_zip`}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5"
                  >
                    <Tag className="w-3.5 h-3.5" /> .nfc (ZIP)
                  </a>
                  {user.can_flash_flipper && (
                    <button
                      type="button"
                      disabled={!hasChipBackup}
                      onClick={() => setFlashBuild(b)}
                      title={
                        !hasChipBackup
                          ? t(
                              'Upload your stock 8 MB chip backup in Admin → Chip Backup before flashing or erasing the chip',
                              "Téléversez votre sauvegarde 8 Mo dans Admin → Sauvegarde puce avant de flasher ou effacer la puce"
                            )
                          : undefined
                      }
                      className={`px-3.5 py-1.5 rounded-lg font-semibold text-xs inline-flex items-center gap-1.5 ${
                        hasChipBackup
                          ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950 cursor-pointer'
                          : 'bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed'
                      }`}
                    >
                      {hasChipBackup ? <Usb className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      {hasChipBackup
                        ? t('Flash Flipper', 'Flasher Flipper')
                        : t('Backup required', 'Sauvegarde requise')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {user.role === 'admin' && (
        <FlipperBackupModal
          open={backupModalOpen}
          hasExistingBackup={hasChipBackup}
          onClose={() => setBackupModalOpen(false)}
          onBackupSaved={() => {
            onSystemRomUpdated?.()
            setSuccess(
              t(
                'Stock 8 MB chip backup pulled from Flipper Zero and verified! You can now build and flash ROMs.',
                'Sauvegarde 8 Mo récupérée du Flipper Zero et vérifiée ! Vous pouvez maintenant générer et flasher vos ROM.'
              )
            )
          }}
        />
      )}

      <FlipperFlashModal
        open={Boolean(flashBuild)}
        projectId={project.id}
        projectName={project.name}
        factoryRomAvailable={hasChipBackup}
        onOpenChipBackup={
          user.role === 'admin'
            ? () => {
                setFlashBuild(null)
                setBackupModalOpen(true)
              }
            : undefined
        }
        build={flashBuild}
        onClose={() => setFlashBuild(null)}
        onMarkedFlashed={(updated) => {
          if (updated) onProjectUpdated(updated)
        }}
      />
    </div>
  )
}
