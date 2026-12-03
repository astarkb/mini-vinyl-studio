import React, { useEffect, useId, useMemo, useState } from 'react'
import { Disc3, FileDown, Grid3X3, Palette, Printer, SlidersHorizontal } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import type {
  CustomSheetConfig,
  CustomSong,
  FactorySong,
  LabelTemplateId,
  PaperSize,
  PrintConfig,
  ProjectFull,
} from '../types'
import { QuantityStepper } from './QuantityStepper'

const DEFAULT_PRINT_CONFIG: PrintConfig = {
  paper_size: 'letter',
  label_template: 'avery_5160',
  offset_x_mm: 0,
  offset_y_mm: 0,
  show_cut_guides: true,
  custom: {
    cols: 3,
    rows: 10,
    label_w_mm: 66.7,
    label_h_mm: 25.4,
    margin_left_mm: 4.8,
    margin_top_mm: 12.7,
    gap_h_mm: 3.2,
    gap_v_mm: 0,
  },
}

interface ResolvedGridMeta {
  cols: number
  rows: number
  totalCells: number
  perCell: number
  isFullSheet: boolean
  shortName: string
}

function resolveGridMeta(cfg: PrintConfig): ResolvedGridMeta {
  if (cfg.label_template === 'avery_5160') {
    return { cols: 3, rows: 10, totalCells: 30, perCell: 3, isFullSheet: false, shortName: 'Avery 5160' }
  }
  if (cfg.label_template === 'avery_l7160') {
    return { cols: 3, rows: 7, totalCells: 21, perCell: 3, isFullSheet: false, shortName: 'Avery L7160' }
  }
  if (cfg.label_template === 'full_sheet') {
    const rows = cfg.paper_size === 'a4' ? 13 : 12
    return {
      cols: 9,
      rows,
      totalCells: 9 * rows,
      perCell: 1,
      isFullSheet: true,
      shortName: cfg.paper_size === 'a4' ? 'Full Sheet A4' : 'Full Sheet Letter',
    }
  }
  const c = cfg.custom
  const cols = Math.max(1, Math.min(12, Math.round(c.cols || 3)))
  const rows = Math.max(1, Math.min(20, Math.round(c.rows || 10)))
  const w = Math.max(14, Math.min(200, Number(c.label_w_mm) || 66.7))
  const h = Math.max(14, Math.min(260, Number(c.label_h_mm) || 25.4))
  const pCols = w < 38 ? 1 : Math.max(1, Math.floor((w - 3.5) / 19.0))
  const pRows = h < 38 ? 1 : Math.max(1, Math.floor((h - 3.5) / 19.0))
  return {
    cols,
    rows,
    totalCells: cols * rows,
    perCell: pCols * pRows,
    isFullSheet: false,
    shortName: `Custom ${cols}×${rows}`,
  }
}

interface PrintablesPanelProps {
  project: ProjectFull
  factorySongs: FactorySong[]
  canEditFactoryArt?: boolean
  onUpdateAvery: (startCell: number, spares: number) => void
  onUpdatePrintConfig: (nextConfig: PrintConfig, nextStartCell?: number) => void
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
  onUpdatePrintConfig,
  onEditFactoryArt,
  onEditCustomArt,
  onToggleFactoryPrint,
  onToggleCustomPrint,
}) => {
  const { t } = useI18n()
  const [debugGrid, setDebugGrid] = useState(false)
  const [showCalibration, setShowCalibration] = useState(false)
  const idPrefix = useId()

  const printCfg: PrintConfig = useMemo(
    () => ({
      ...DEFAULT_PRINT_CONFIG,
      ...(project.print_config || {}),
      custom: {
        ...DEFAULT_PRINT_CONFIG.custom,
        ...(project.print_config?.custom || {}),
      },
    }),
    [project.print_config]
  )

  const [customDraft, setCustomDraft] = useState<CustomSheetConfig>(printCfg.custom)
  const [offsetXDraft, setOffsetXDraft] = useState<string>(String(printCfg.offset_x_mm))
  const [offsetYDraft, setOffsetYDraft] = useState<string>(String(printCfg.offset_y_mm))

  useEffect(() => {
    setCustomDraft(printCfg.custom)
    setOffsetXDraft(String(printCfg.offset_x_mm))
    setOffsetYDraft(String(printCfg.offset_y_mm))
  }, [project.id, project.print_config])

  const previewCfg: PrintConfig = useMemo(
    () => ({
      ...printCfg,
      custom: printCfg.label_template === 'custom' ? customDraft : printCfg.custom,
    }),
    [printCfg, customDraft]
  )

  const gridMeta = useMemo(() => resolveGridMeta(previewCfg), [previewCfg])
  const safeStartCell = Math.max(0, Math.min(gridMeta.totalCells - 1, project.avery_start_cell || 0))

  const checkedFactory = factorySongs.filter((s) => project.factory_prints[String(s.number)]?.print_checked)
  const checkedCustom = project.custom_songs.filter((s) => s.print_checked)
  const totalCopies =
    checkedFactory.reduce((acc, s) => acc + (project.factory_prints[String(s.number)]?.print_copies || 1), 0) +
    checkedCustom.reduce((acc, s) => acc + (s.print_copies || 1), 0)

  const estStickers =
    checkedFactory.reduce(
      (acc, s) => acc + (project.factory_prints[String(s.number)]?.print_copies || 1) + project.avery_spares,
      0
    ) + checkedCustom.reduce((acc, s) => acc + (s.print_copies || 1) + project.avery_spares, 0)
  const estCells = Math.ceil(estStickers / Math.max(1, gridMeta.perCell))

  const paperLabel = printCfg.paper_size === 'a4' ? 'A4' : 'US Letter'

  const handlePaperSizeChange = (nextPaper: PaperSize) => {
    if (nextPaper === printCfg.paper_size) return
    let nextTemplate: LabelTemplateId = printCfg.label_template
    if (nextPaper === 'a4' && nextTemplate === 'avery_5160') nextTemplate = 'avery_l7160'
    else if (nextPaper === 'letter' && nextTemplate === 'avery_l7160') nextTemplate = 'avery_5160'
    const nextCfg: PrintConfig = { ...printCfg, paper_size: nextPaper, label_template: nextTemplate }
    const nextMeta = resolveGridMeta(nextCfg)
    const clampedStart = Math.min(safeStartCell, nextMeta.totalCells - 1)
    onUpdatePrintConfig(nextCfg, clampedStart !== project.avery_start_cell ? clampedStart : undefined)
  }

  const handleTemplateChange = (nextTpl: LabelTemplateId) => {
    if (nextTpl === printCfg.label_template) return
    let nextPaper: PaperSize = printCfg.paper_size
    if (nextTpl === 'avery_5160') nextPaper = 'letter'
    else if (nextTpl === 'avery_l7160') nextPaper = 'a4'
    const nextCfg: PrintConfig = { ...printCfg, paper_size: nextPaper, label_template: nextTpl }
    const nextMeta = resolveGridMeta(nextCfg)
    const clampedStart = Math.min(safeStartCell, nextMeta.totalCells - 1)
    onUpdatePrintConfig(nextCfg, clampedStart !== project.avery_start_cell ? clampedStart : undefined)
  }

  const commitCustomSheet = (nextCustom: CustomSheetConfig) => {
    const cleaned: CustomSheetConfig = {
      cols: Math.max(1, Math.min(12, Math.round(Number(nextCustom.cols) || 1))),
      rows: Math.max(1, Math.min(20, Math.round(Number(nextCustom.rows) || 1))),
      label_w_mm: Math.max(14, Math.min(200, Number(nextCustom.label_w_mm) || 66.7)),
      label_h_mm: Math.max(14, Math.min(260, Number(nextCustom.label_h_mm) || 25.4)),
      margin_left_mm: Math.max(0, Math.min(50, Number(nextCustom.margin_left_mm) || 0)),
      margin_top_mm: Math.max(0, Math.min(50, Number(nextCustom.margin_top_mm) || 0)),
      gap_h_mm: Math.max(0, Math.min(30, Number(nextCustom.gap_h_mm) || 0)),
      gap_v_mm: Math.max(0, Math.min(30, Number(nextCustom.gap_v_mm) || 0)),
    }
    setCustomDraft(cleaned)
    const nextCfg: PrintConfig = { ...printCfg, custom: cleaned }
    const nextMeta = resolveGridMeta(nextCfg)
    const clampedStart = Math.min(safeStartCell, nextMeta.totalCells - 1)
    onUpdatePrintConfig(nextCfg, clampedStart !== project.avery_start_cell ? clampedStart : undefined)
  }

  const commitOffsets = () => {
    const parseOff = (raw: string, fallback: number) => {
      const n = parseFloat(raw.replace(',', '.'))
      return Number.isFinite(n) ? Math.max(-10, Math.min(10, Math.round(n * 10) / 10)) : fallback
    }
    const ox = parseOff(offsetXDraft, printCfg.offset_x_mm)
    const oy = parseOff(offsetYDraft, printCfg.offset_y_mm)
    setOffsetXDraft(String(ox))
    setOffsetYDraft(String(oy))
    if (ox !== printCfg.offset_x_mm || oy !== printCfg.offset_y_mm) {
      onUpdatePrintConfig({ ...printCfg, offset_x_mm: ox, offset_y_mm: oy })
    }
  }

  // Cache-busting signature reflecting active print selection, quantities, and sheet settings
  const printSig = [
    printCfg.paper_size,
    printCfg.label_template,
    printCfg.offset_x_mm,
    printCfg.offset_y_mm,
    printCfg.show_cut_guides ? '1' : '0',
    printCfg.label_template === 'custom'
      ? `${printCfg.custom.cols}x${printCfg.custom.rows}:${printCfg.custom.label_w_mm}x${printCfg.custom.label_h_mm}:${printCfg.custom.margin_left_mm},${printCfg.custom.margin_top_mm}:${printCfg.custom.gap_h_mm},${printCfg.custom.gap_v_mm}`
      : '',
    ...checkedCustom.map((s) => `c${s.id}:${s.print_copies}:${s.updated_ts}`),
    ...checkedFactory.map(
      (s) => `f${s.number}:${project.factory_prints[String(s.number)]?.print_copies || 1}:${s.cover_updated_ts}`
    ),
  ].join('|')

  const isDenseGrid = gridMeta.cols > 5 || gridMeta.totalCells > 42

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
                    ? `/api/projects/${project.id}/printables/sleeves.pdf?paper_size=${printCfg.paper_size}&v=${encodeURIComponent(printSig)}`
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
                {t(`1:1 Sleeves PDF (${paperLabel})`, `PDF Pochettes 1:1 (${paperLabel})`)}
              </a>
              <a
                href={
                  totalCopies > 0
                    ? `/api/projects/${project.id}/printables/labels.pdf?paper_size=${printCfg.paper_size}&template=${printCfg.label_template}&start_cell=${safeStartCell}&spares=${project.avery_spares}&debug_grid=${debugGrid ? 'true' : 'false'}&v=${encodeURIComponent(printSig)}`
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
                {t(`Stickers PDF (${gridMeta.shortName})`, `PDF Collants (${gridMeta.shortName})`)}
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

      {/* Right col: Paper Size (Sleeves + Labels) & Label Sheet Template + Dynamic Reuse Picker */}
      <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Grid3X3 className="w-4 h-4 text-amber-400" />
            {t('Paper & Label Sheet Setup', 'Format papier & planche collants')}
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            {t(
              'Paper size applies to both sleeves and stickers. Click any cell below to reuse a partial sheet.',
              'Le format papier s’applique aux pochettes et aux collants. Cliquez une case ci-dessous pour réutiliser une feuille entamée.'
            )}
          </p>
        </div>

        {/* Paper Size: US Letter vs A4 */}
        <fieldset className="space-y-1.5">
          <legend className="text-[11px] font-medium text-zinc-400">
            {t('Paper size (sleeves & labels)', 'Format papier (pochettes & collants)')}
          </legend>
          <div className="grid grid-cols-2 gap-1.5 bg-[#0e0f12] p-1 rounded-xl border border-zinc-800">
            {(
              [
                { id: 'letter' as const, label: 'US Letter', sub: '8.5" × 11"' },
                { id: 'a4' as const, label: 'A4', sub: '210 × 297 mm' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={printCfg.paper_size === opt.id}
                onClick={() => handlePaperSizeChange(opt.id)}
                className={`py-1.5 px-2 rounded-lg text-center transition-colors cursor-pointer ${
                  printCfg.paper_size === opt.id
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div className="text-[10px] opacity-80">{opt.sub}</div>
              </button>
            ))}
          </div>
        </fieldset>

        {/* Label Sheet Template */}
        <fieldset className="space-y-1.5">
          <legend className="text-[11px] font-medium text-zinc-400">
            {t('Sticker label sheet', 'Type de planche autocollante')}
          </legend>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                {
                  id: 'full_sheet' as const,
                  label: t('Full Sheet', 'Feuille pleine'),
                  sub: printCfg.paper_size === 'a4' ? 'A4 • 9×13' : 'Letter • 9×12',
                },
                {
                  id: 'avery_5160' as const,
                  label: 'Avery 5160',
                  sub: t('Letter • 3×10 (3/cell)', 'Letter • 3×10 (3/case)'),
                },
                {
                  id: 'avery_l7160' as const,
                  label: 'Avery L7160',
                  sub: t('A4 • 3×7 (3/cell)', 'A4 • 3×7 (3/case)'),
                },
                {
                  id: 'custom' as const,
                  label: t('Custom Sheet', 'Personnalisée'),
                  sub: `${gridMeta.cols}×${gridMeta.rows} (${gridMeta.perCell}/${t('cell', 'case')})`,
                },
              ] as const
            ).map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                aria-pressed={printCfg.label_template === tpl.id}
                onClick={() => handleTemplateChange(tpl.id)}
                className={`p-2 rounded-xl border text-left transition-colors cursor-pointer ${
                  printCfg.label_template === tpl.id
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                    : 'bg-[#0e0f12] border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                }`}
              >
                <div className="text-xs font-semibold truncate">{tpl.label}</div>
                <div className="text-[10px] opacity-80 truncate">{tpl.sub}</div>
              </button>
            ))}
          </div>
        </fieldset>

        {/* Custom Sheet Geometry Editor */}
        {printCfg.label_template === 'custom' && (
          <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-200">{t('Custom sheet dimensions (mm)', 'Dimensions personnalisées (mm)')}</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono">
                {gridMeta.perCell} {t('sticker(s)/cell', 'collant(s)/case')}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              {(
                [
                  { key: 'cols' as const, label: t('Columns', 'Colonnes'), step: 1, min: 1, max: 12 },
                  { key: 'rows' as const, label: t('Rows', 'Lignes'), step: 1, min: 1, max: 20 },
                  { key: 'label_w_mm' as const, label: t('Label width (mm)', 'Largeur (mm)'), step: 0.1, min: 14, max: 200 },
                  { key: 'label_h_mm' as const, label: t('Label height (mm)', 'Hauteur (mm)'), step: 0.1, min: 14, max: 260 },
                  { key: 'margin_left_mm' as const, label: t('Left margin (mm)', 'Marge gauche (mm)'), step: 0.1, min: 0, max: 50 },
                  { key: 'margin_top_mm' as const, label: t('Top margin (mm)', 'Marge haut (mm)'), step: 0.1, min: 0, max: 50 },
                  { key: 'gap_h_mm' as const, label: t('H gap (mm)', 'Écart H (mm)'), step: 0.1, min: 0, max: 30 },
                  { key: 'gap_v_mm' as const, label: t('V gap (mm)', 'Écart V (mm)'), step: 0.1, min: 0, max: 30 },
                ] as const
              ).map((f) => {
                const inputId = `${idPrefix}-${f.key}`
                return (
                  <div key={f.key}>
                    <label htmlFor={inputId} className="block text-zinc-400 mb-0.5">
                      {f.label}
                    </label>
                    <input
                      id={inputId}
                      type="number"
                      step={f.step}
                      min={f.min}
                      max={f.max}
                      value={customDraft[f.key]}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value)
                        setCustomDraft((prev) => ({ ...prev, [f.key]: Number.isFinite(val) ? val : 0 }))
                      }}
                      onBlur={() => commitCustomSheet(customDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          commitCustomSheet(customDraft)
                        }
                      }}
                      className="w-full px-2 py-1 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100 font-mono text-xs"
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Spares, Cut guides, Debug grid & Printer offset toggle */}
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`${idPrefix}-spares`} className="text-zinc-300">
              {t('Spare stickers / song:', 'Collants de secours / chanson :')}
            </label>
            <select
              id={`${idPrefix}-spares`}
              value={project.avery_spares}
              onChange={(e) => onUpdateAvery(safeStartCell, parseInt(e.target.value, 10))}
              className="px-2 py-1 rounded-lg bg-[#0e0f12] border border-zinc-700 text-zinc-100"
            >
              <option value={0}>0</option>
              <option value={1}>{t('+1 spare', '+1 secours')}</option>
              <option value={2}>{t('+2 spares', '+2 secours')}</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={printCfg.show_cut_guides}
                onChange={(e) => onUpdatePrintConfig({ ...printCfg, show_cut_guides: e.target.checked })}
              />
              {t('Cut circle & crosshairs', 'Cercle & repères de coupe')}
            </label>
            <label className="inline-flex items-center gap-1.5 text-zinc-400 cursor-pointer">
              <input type="checkbox" checked={debugGrid} onChange={(e) => setDebugGrid(e.target.checked)} />
              {t('Debug grid', 'Grille test')}
            </label>
          </div>

          <div>
            <button
              type="button"
              aria-expanded={showCalibration}
              onClick={() => setShowCalibration((v) => !v)}
              className="text-[11px] text-zinc-400 hover:text-amber-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              {t('Printer alignment offset (X / Y)', 'Décalage imprimante (X / Y)')}
              {(printCfg.offset_x_mm !== 0 || printCfg.offset_y_mm !== 0) && (
                <span className="font-mono text-amber-300">
                  ({printCfg.offset_x_mm >= 0 ? '+' : ''}
                  {printCfg.offset_x_mm}, {printCfg.offset_y_mm >= 0 ? '+' : ''}
                  {printCfg.offset_y_mm} mm)
                </span>
              )}
            </button>
            {showCalibration && (
              <div className="mt-2 p-2.5 rounded-xl bg-[#0e0f12] border border-zinc-800 grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <label htmlFor={`${idPrefix}-ox`} className="block text-zinc-400 mb-0.5">
                    {t('Offset X (mm)', 'Décalage X (mm)')}
                  </label>
                  <input
                    id={`${idPrefix}-ox`}
                    type="text"
                    inputMode="decimal"
                    value={offsetXDraft}
                    onChange={(e) => setOffsetXDraft(e.target.value)}
                    onBlur={commitOffsets}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        commitOffsets()
                      }
                    }}
                    className="w-full px-2 py-1 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100 font-mono"
                  />
                </div>
                <div>
                  <label htmlFor={`${idPrefix}-oy`} className="block text-zinc-400 mb-0.5">
                    {t('Offset Y (mm)', 'Décalage Y (mm)')}
                  </label>
                  <input
                    id={`${idPrefix}-oy`}
                    type="text"
                    inputMode="decimal"
                    value={offsetYDraft}
                    onChange={(e) => setOffsetYDraft(e.target.value)}
                    onBlur={commitOffsets}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        commitOffsets()
                      }
                    }}
                    className="w-full px-2 py-1 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100 font-mono"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Dynamic Visual Sheet Reuse Grid */}
        <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800">
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${gridMeta.cols}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: gridMeta.totalCells }).map((_, idx) => {
              const isSkipped = idx < safeStartCell
              const isUsed = !isSkipped && idx < safeStartCell + estCells
              const isStart = idx === safeStartCell
              const dots = gridMeta.perCell === 1 ? '●' : gridMeta.perCell <= 3 ? '● '.repeat(gridMeta.perCell).trim() : `${gridMeta.perCell}×`
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onUpdateAvery(idx, project.avery_spares)}
                  title={t(
                    `Cell #${idx + 1} (Row ${Math.floor(idx / gridMeta.cols) + 1}, Col ${(idx % gridMeta.cols) + 1})`,
                    `Case #${idx + 1} (Ligne ${Math.floor(idx / gridMeta.cols) + 1}, Col ${(idx % gridMeta.cols) + 1})`
                  )}
                  className={`${
                    isDenseGrid ? 'h-5 text-[9px]' : 'h-7 text-[10px]'
                  } rounded-md border font-mono transition-colors cursor-pointer ${
                    isStart
                      ? 'bg-amber-500 text-zinc-950 border-amber-300 font-bold'
                      : isUsed
                        ? 'bg-amber-500/25 text-amber-200 border-amber-500/50'
                        : isSkipped
                          ? 'bg-zinc-900/60 text-zinc-600 border-zinc-800/80 line-through'
                          : 'bg-zinc-800/40 text-zinc-400 border-zinc-700/60 hover:border-zinc-500'
                  }`}
                >
                  {isStart ? (isDenseGrid ? '▶' : `▶ ${idx + 1}`) : isUsed ? dots : idx + 1}
                </button>
              )
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-1 text-[11px] text-zinc-400">
            <span>{t(`Start: cell #${safeStartCell + 1}`, `Départ : case #${safeStartCell + 1}`)}</span>
            <span>
              {t(
                `~${estCells} cell(s) used (${gridMeta.perCell}/cell)`,
                `~${estCells} case(s) utilisée(s) (${gridMeta.perCell}/case)`
              )}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
