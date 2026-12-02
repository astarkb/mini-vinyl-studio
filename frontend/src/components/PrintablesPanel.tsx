import React, { useState } from 'react'
import { Disc3, FileDown, Grid3X3, Palette, Printer } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import type { CustomSong, FactorySong, ProjectFull } from '../types'
import { QuantityStepper } from './QuantityStepper'

interface PrintablesPanelProps {
  project: ProjectFull
  factorySongs: FactorySong[]
  canEditFactoryArt?: boolean
  onUpdateAvery: (startCell: number, spares: number) => void
  onEditFactoryArt: (song: FactorySong) => void
  onEditCustomArt: (song: CustomSong) => void
  onToggleFactoryPrint: (songNum: number, checked: boolean, copies: number) => void
  onToggleCustomPrint: (song: CustomSong, checked: boolean, copies: number) => void
}

export const PrintablesPanel: React.FC<PrintablesPanelProps> = ({
  project,
  factorySongs,
  canEditFactoryArt = false,
  onUpdateAvery,
  onEditFactoryArt,
  onEditCustomArt,
  onToggleFactoryPrint,
  onToggleCustomPrint,
}) => {
  const { t } = useI18n()
  const [debugGrid, setDebugGrid] = useState(false)

  const checkedFactory = factorySongs.filter((s) => project.factory_prints[String(s.number)]?.print_checked)
  const checkedCustom = project.custom_songs.filter((s) => s.print_checked)
  const totalCopies =
    checkedFactory.reduce((acc, s) => acc + (project.factory_prints[String(s.number)]?.print_copies || 1), 0) +
    checkedCustom.reduce((acc, s) => acc + (s.print_copies || 1), 0)

  // Estimate Avery cells used (3 stickers per cell)
  const estStickers =
    checkedFactory.reduce((acc, s) => acc + (project.factory_prints[String(s.number)]?.print_copies || 1) + project.avery_spares, 0) +
    checkedCustom.reduce((acc, s) => acc + (s.print_copies || 1) + project.avery_spares, 0)
  const estCells = Math.ceil(estStickers / 3)

  // Cache-busting signature reflecting active print selection & quantities
  const printSig = [
    ...checkedCustom.map((s) => `c${s.id}:${s.print_copies}:${s.updated_ts}`),
    ...checkedFactory.map((s) => `f${s.number}:${project.factory_prints[String(s.number)]?.print_copies || 1}:${s.cover_updated_ts}`),
  ].join(',')

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Left 2 cols: Selected songs to print */}
      <div className="lg:col-span-2 space-y-4">
        <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <Printer className="w-4 h-4 text-amber-400" />
                {t(
                  `Print queue (${totalCopies} ${totalCopies === 1 ? 'copy' : 'copies'})`,
                  `File d'impression (${totalCopies} copie${totalCopies > 1 ? 's' : ''})`
                )}
              </h2>
              <p className="text-xs text-zinc-400">
                {t(
                  'Check any song in the Studio (45 factory or custom) to include it here.',
                  "Cochez n'importe quelle chanson dans le Studio (45 d'origine ou personnalisées) pour l'inclure ici."
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href={
                  totalCopies > 0
                    ? `/api/projects/${project.id}/printables/sleeves.pdf?v=${encodeURIComponent(printSig)}`
                    : undefined
                }
                target="_blank"
                rel="noreferrer"
                className={`px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  totalCopies > 0
                    ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                    : 'bg-zinc-800 text-zinc-500 pointer-events-none'
                }`}
              >
                <FileDown className="w-4 h-4" />
                {t('1:1 Sleeves PDF', 'PDF Pochettes 1:1')}
              </a>
              <a
                href={
                  totalCopies > 0
                    ? `/api/projects/${project.id}/printables/labels.pdf?start_cell=${project.avery_start_cell}&spares=${project.avery_spares}&debug_grid=${debugGrid ? 'true' : 'false'}&v=${encodeURIComponent(printSig)}`
                    : undefined
                }
                target="_blank"
                rel="noreferrer"
                className={`px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  totalCopies > 0
                    ? 'bg-zinc-100 hover:bg-white text-zinc-950'
                    : 'bg-zinc-800 text-zinc-500 pointer-events-none'
                }`}
              >
                <Disc3 className="w-4 h-4" />
                {t('Avery 5160 Stickers PDF', 'PDF Collants Avery 5160')}
              </a>
            </div>
          </div>

          {totalCopies === 0 ? (
            <div className="py-12 text-center text-sm text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
              {t(
                'No songs selected for printing. Check the Print box next to songs in the Vinyl Studio tab.',
                "Aucune chanson cochée pour impression. Cochez la case imprimable à côté des chansons dans l'onglet Studio Vinyle."
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {checkedCustom.map((cs) => (
                <div
                  key={`c-${cs.id}`}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0e0f12] border border-zinc-800"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={`/api/projects/${project.id}/songs/${cs.id}/cover/front?v=${cs.updated_ts}`}
                      alt=""
                      className="w-11 h-11 rounded-lg object-cover border border-zinc-700 shrink-0"
                    />
                    <img
                      src={`/api/projects/${project.id}/songs/${cs.id}/label-preview?v=${cs.updated_ts}`}
                      alt=""
                      className="w-11 h-11 rounded-full shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-100 truncate">
                        <span className="text-amber-400 mr-1.5">#{cs.song_number}</span>
                        {cs.title}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {cs.artist} • {cs.auto_back ? t('Auto back', 'Dos auto') : t('Custom back', 'Dos perso')}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onEditCustomArt(cs)}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Palette className="w-3.5 h-3.5" /> {t('Artwork', 'Visuels')}
                    </button>
                    <QuantityStepper
                      value={cs.print_copies}
                      min={1}
                      max={20}
                      ariaLabel={t(`Copies for ${cs.title}`, `Copies pour ${cs.title}`)}
                      onChange={(nextCopies) => onToggleCustomPrint(cs, true, nextCopies)}
                    />
                    <button
                      type="button"
                      onClick={() => onToggleCustomPrint(cs, false, cs.print_copies)}
                      className="text-xs text-zinc-500 hover:text-red-400 px-1.5 cursor-pointer"
                    >
                      {t('Remove', 'Retirer')}
                    </button>
                  </div>
                </div>
              ))}

              {checkedFactory.map((fs) => {
                const copies = project.factory_prints[String(fs.number)]?.print_copies || 1
                return (
                  <div
                    key={`f-${fs.number}`}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0e0f12] border border-zinc-800"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={`/api/factory/songs/${fs.number}/cover/front?v=${fs.cover_updated_ts}`}
                        alt=""
                        className="w-11 h-11 rounded-lg object-cover border border-zinc-700 shrink-0"
                      />
                      <img
                        src={`/api/factory/songs/${fs.number}/label-preview?v=${fs.cover_updated_ts}`}
                        alt=""
                        className="w-11 h-11 rounded-full shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 truncate">
                          <span className="text-zinc-400 mr-1.5">#{String(fs.number).padStart(2, '0')}</span>
                          {fs.title}
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {fs.artist} • {fs.has_front_cover ? t('Real cover ✓', 'Vraie pochette ✓') : t('Cover needed', 'Pochette à rechercher')}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {canEditFactoryArt && (
                        <button
                          type="button"
                          onClick={() => onEditFactoryArt(fs)}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Palette className="w-3.5 h-3.5" /> {t('Artwork', 'Visuels')}
                        </button>
                      )}
                      <QuantityStepper
                        value={copies}
                        min={1}
                        max={20}
                        ariaLabel={t(`Copies for ${fs.title}`, `Copies pour ${fs.title}`)}
                        onChange={(nextCopies) => onToggleFactoryPrint(fs.number, true, nextCopies)}
                      />
                      <button
                        type="button"
                        onClick={() => onToggleFactoryPrint(fs.number, false, copies)}
                        className="text-xs text-zinc-500 hover:text-red-400 px-1.5 cursor-pointer"
                      >
                        {t('Remove', 'Retirer')}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right col: Interactive Avery 5160 3x10 Sheet Reuse Picker */}
      <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Grid3X3 className="w-4 h-4 text-amber-400" />
            {t('Avery 5160 Sheet (3 × 10)', 'Planche Avery 5160 (3 × 10)')}
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            {t(
              'Click the first unused label on your partially used sheet to avoid waste.',
              'Cliquez sur la première étiquette libre de votre feuille déjà entamée pour ne rien gaspiller.'
            )}
          </p>
        </div>

        <div className="flex items-center justify-between text-xs gap-2">
          <label className="text-zinc-300 flex items-center gap-1.5">
            {t('Spare stickers / song:', 'Collants de secours / chanson :')}
            <select
              value={project.avery_spares}
              onChange={(e) => onUpdateAvery(project.avery_start_cell, parseInt(e.target.value, 10))}
              className="px-2 py-1 rounded-lg bg-[#0e0f12] border border-zinc-700 text-zinc-100"
            >
              <option value={0}>0</option>
              <option value={1}>{t('+1 spare', '+1 secours')}</option>
              <option value={2}>{t('+2 spares', '+2 secours')}</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5 text-zinc-400 cursor-pointer">
            <input type="checkbox" checked={debugGrid} onChange={(e) => setDebugGrid(e.target.checked)} />
            {t('Debug grid', 'Grille test')}
          </label>
        </div>

        {/* Visual 3x10 grid */}
        <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800">
          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: 30 }).map((_, idx) => {
              const isSkipped = idx < project.avery_start_cell
              const isUsed = !isSkipped && idx < project.avery_start_cell + estCells
              const isStart = idx === project.avery_start_cell
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onUpdateAvery(idx, project.avery_spares)}
                  title={t(
                    `Label #${idx + 1} (Row ${Math.floor(idx / 3) + 1}, Col ${(idx % 3) + 1})`,
                    `Étiquette #${idx + 1} (Ligne ${Math.floor(idx / 3) + 1}, Col ${(idx % 3) + 1})`
                  )}
                  className={`h-7 rounded-md border text-[10px] font-mono transition-colors cursor-pointer ${
                    isStart
                      ? 'bg-amber-500 text-zinc-950 border-amber-300 font-bold'
                      : isUsed
                        ? 'bg-amber-500/25 text-amber-200 border-amber-500/50'
                        : isSkipped
                          ? 'bg-zinc-900/60 text-zinc-600 border-zinc-800/80 line-through'
                          : 'bg-zinc-800/40 text-zinc-400 border-zinc-700/60 hover:border-zinc-500'
                  }`}
                >
                  {isStart ? `▶ ${idx + 1}` : isUsed ? '● ● ●' : idx + 1}
                </button>
              )
            })}
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-zinc-400">
            <span>{t(`Start: cell #${project.avery_start_cell + 1}`, `Départ : case #${project.avery_start_cell + 1}`)}</span>
            <span>{t(`~${estCells} label(s) used`, `~${estCells} étiquette(s) utilisée(s)`)}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
