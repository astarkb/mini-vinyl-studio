import React, { useEffect, useState } from 'react'
import { Disc3, Image as ImageIcon, RefreshCw, Search, Sparkles, Upload } from 'lucide-react'
import { apiFetch } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { CoverSearchResult, CustomSong, FactorySong, LabelConfig, LibrarySong } from '../types'
import { ModalDialog } from './ModalDialog'

export interface ArtworkTarget {
  kind: 'factory' | 'custom' | 'library'
  projectId?: number
  songNumber?: number
  customSongId?: number
  librarySongId?: number
  artist: string
  title: string
  album?: string
  auto_back: boolean
  label_mode: 'preset' | 'parametric' | 'cover_art'
  label_preset_slug: string | null
  label_config: LabelConfig
}

interface ArtworkLabelModalProps {
  open: boolean
  target: ArtworkTarget | null
  presets: Array<{ slug: string; name: string }>
  styles: Array<{ id: string; name: string }>
  onClose: () => void
  onSaved: () => void
}

export function factoryToArtworkTarget(s: FactorySong): ArtworkTarget {
  return {
    kind: 'factory',
    songNumber: s.number,
    artist: s.artist,
    title: s.title,
    album: '',
    auto_back: s.auto_back,
    label_mode: s.label_mode,
    label_preset_slug: s.label_preset_slug,
    label_config: s.label_config || {},
  }
}

export function customToArtworkTarget(projectId: number, s: CustomSong): ArtworkTarget {
  return {
    kind: 'custom',
    projectId,
    songNumber: s.song_number,
    customSongId: s.id,
    artist: s.artist,
    title: s.title,
    album: s.album || '',
    auto_back: s.auto_back,
    label_mode: s.label_mode,
    label_preset_slug: s.label_preset_slug,
    label_config: s.label_config || {},
  }
}

export function libraryToArtworkTarget(s: LibrarySong): ArtworkTarget {
  return {
    kind: 'library',
    librarySongId: s.id,
    artist: s.artist,
    title: s.title,
    album: s.album || '',
    auto_back: s.auto_back,
    label_mode: s.label_mode,
    label_preset_slug: s.label_preset_slug,
    label_config: s.label_config || {},
  }
}

export const ArtworkLabelModal: React.FC<ArtworkLabelModalProps> = ({
  open,
  target,
  presets,
  styles,
  onClose,
  onSaved,
}) => {
  const { t } = useI18n()
  const [autoBack, setAutoBack] = useState(true)
  const [labelMode, setLabelMode] = useState<'preset' | 'parametric' | 'cover_art'>('parametric')
  const [presetSlug, setPresetSlug] = useState<string>('')
  const [labelCfg, setLabelCfg] = useState<LabelConfig>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [searchSide, setSearchSide] = useState<'front' | 'back'>('front')
  const [searchResults, setSearchResults] = useState<CoverSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [imgVersion, setImgVersion] = useState(0)

  useEffect(() => {
    if (!target) return
    setAutoBack(target.auto_back)
    setLabelMode(target.label_mode || 'parametric')
    setPresetSlug(target.label_preset_slug || presets[0]?.slug || 'sweet_caroline')
    setLabelCfg(target.label_config || {})
    // Prioritize album name when available!
    const defaultQuery = target.album?.trim()
      ? `${target.artist} ${target.album}`.trim()
      : `${target.artist} ${target.title}`.trim()
    setSearchQuery(defaultQuery)
    setSearchSide('front')
    setSearchResults([])
    setError('')
    setImgVersion((v) => v + 1)
  }, [target?.kind, target?.songNumber, target?.customSongId, target?.librarySongId, open])

  if (!target) return null

  const basePath =
    target.kind === 'factory'
      ? `/api/factory/songs/${target.songNumber}`
      : target.kind === 'library'
        ? `/api/library/songs/${target.librarySongId}`
        : `/api/projects/${target.projectId}/songs/${target.customSongId}`

  const runSearchCovers = async (sideOverride?: 'front' | 'back') => {
    const activeSide = sideOverride || searchSide
    if (sideOverride) setSearchSide(sideOverride)
    setSearching(true)
    setError('')
    try {
      const res = await apiFetch<{ results: CoverSearchResult[] }>(
        `/api/factory/search-covers?q=${encodeURIComponent(searchQuery)}&side=${activeSide}`
      )
      setSearchResults(res.results)
      if (res.results.length === 0) {
        setError(
          activeSide === 'back'
            ? t(
                'No back cover found on Cover Art Archive for this search. Try the exact album name or upload an image.',
                "Aucun dos de pochette trouvé sur Cover Art Archive pour cette recherche. Essayez avec le nom exact de l'album ou téléversez une image."
              )
            : t(
                'No cover art found. Try another term or upload an image.',
                'Aucune pochette trouvée. Essayez un autre terme ou téléversez une image.'
              )
        )
      }
    } catch (err: any) {
      setError(err?.message || t('Error while searching', 'Erreur lors de la recherche'))
    } finally {
      setSearching(false)
    }
  }

  const handleSearchCovers = async (e?: React.FormEvent) => {
    e?.preventDefault()
    await runSearchCovers()
  }

  const handlePickCoverUrl = async (url: string, side: 'front' | 'back' = 'front', albumHint?: { artist?: string; album?: string }) => {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch<{ palette?: Record<string, string> }>(`${basePath}/fetch-cover`, {
        method: 'POST',
        body: JSON.stringify({ url, side }),
      })
      if (side === 'front' && res.palette) {
        setLabelCfg((prev) => ({ ...prev, ...res.palette }))
      }
      if (side === 'front' && albumHint?.album?.trim()) {
        setSearchQuery(`${albumHint.artist || target.artist} ${albumHint.album}`.trim())
      }
      if (side === 'back') setAutoBack(false)
      setImgVersion((v) => v + 1)
      onSaved()
    } catch (err: any) {
      setError(err?.message || t('Unable to download image', "Impossible de télécharger l'image"))
    } finally {
      setBusy(false)
    }
  }

  const handleUploadCover = async (side: 'front' | 'back', file: File | null) => {
    if (!file) return
    setBusy(true)
    setError('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await apiFetch<{ palette?: Record<string, string> }>(`${basePath}/upload-cover/${side}`, {
        method: 'POST',
        body: fd,
      })
      if (side === 'front' && res.palette) {
        setLabelCfg((prev) => ({ ...prev, ...res.palette }))
      }
      if (side === 'back') setAutoBack(false)
      setImgVersion((v) => v + 1)
      onSaved()
    } catch (err: any) {
      setError(err?.message || t('Error uploading image', "Erreur d'envoi de l'image"))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveDesign = async () => {
    setBusy(true)
    setError('')
    try {
      const payload = {
        auto_back: autoBack,
        label_mode: labelMode,
        label_preset_slug: labelMode === 'preset' ? presetSlug : null,
        label_config: labelCfg,
      }
      if (target.kind === 'factory') {
        await apiFetch(`${basePath}/assets`, { method: 'PUT', body: JSON.stringify(payload) })
      } else {
        await apiFetch(basePath, { method: 'PATCH', body: JSON.stringify(payload) })
      }
      setImgVersion((v) => v + 1)
      onSaved()
    } catch (err: any) {
      setError(err?.message || t('Error saving design', 'Erreur lors de la sauvegarde du design'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalDialog
      open={open}
      title={
        target.kind === 'library'
          ? t(
              `Artwork & Vinyl Label (Library) — ${target.artist} – ${target.title}`,
              `Pochette & Collant (Bibliothèque) — ${target.artist} – ${target.title}`
            )
          : t(
              `Artwork & Vinyl Label — #${target.songNumber} ${target.artist} – ${target.title}`,
              `Pochette & Collant Vinyle — #${target.songNumber} ${target.artist} – ${target.title}`
            )
      }
      subtitle={t(
        'Search for the real album cover, upload your own images, or auto-generate the back cover and round center label.',
        "Recherchez la vraie pochette d'album, téléversez vos images, ou générez le dos et le collant rond automatiquement."
      )}
      onClose={onClose}
      maxWidthClass="w-[min(95vw,940px)]"
    >
      <div className="space-y-6">
        {/* Visual Preview Row: Front Cover | Back Cover | Vinyl Label */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Front */}
          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-3.5 flex flex-col items-center gap-3">
            <div className="text-xs font-medium text-zinc-300 self-start flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 text-amber-400" /> {t('Front Cover', 'Pochette Avant')}
            </div>
            <img
              src={`${basePath}/cover/front?v=${imgVersion}`}
              alt={t('Front cover', 'Pochette avant')}
              className="w-44 h-44 rounded-lg object-cover border border-zinc-700 bg-zinc-900"
            />
            <label className="w-full py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium text-center inline-flex items-center justify-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> {t('Upload front', "Téléverser l'avant")}
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => handleUploadCover('front', e.target.files?.[0] || null)}
              />
            </label>
          </div>

          {/* Back */}
          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-3.5 flex flex-col items-center gap-3">
            <div className="w-full flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300">{t('Back Cover', 'Pochette Arrière')}</span>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoBack}
                  onChange={(e) => setAutoBack(e.target.checked)}
                />
                {t('Auto back', 'Dos auto')}
              </label>
            </div>
            <img
              src={`${basePath}/cover/back?v=${imgVersion}&auto=${autoBack ? 1 : 0}`}
              alt={t('Back cover', 'Pochette arrière')}
              className="w-44 h-44 rounded-lg object-cover border border-zinc-700 bg-zinc-900"
            />
            <label className="w-full py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium text-center inline-flex items-center justify-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> {t('Upload back', 'Téléverser le dos')}
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => handleUploadCover('back', e.target.files?.[0] || null)}
              />
            </label>
          </div>

          {/* Round center label preview */}
          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-3.5 flex flex-col items-center gap-3">
            <div className="text-xs font-medium text-zinc-300 self-start flex items-center gap-1.5">
              <Disc3 className="w-3.5 h-3.5 text-amber-400" /> {t('Center label (Ø 14.3 mm)', 'Collant central (Ø 14,3 mm)')}
            </div>
            <img
              src={`${basePath}/label-preview?v=${imgVersion}`}
              alt={t('Round vinyl center label preview', 'Aperçu du collant rond sur disque vinyle')}
              className="w-44 h-44 rounded-full object-cover"
            />
            <button
              type="button"
              onClick={handleSaveDesign}
              disabled={busy}
              className="w-full py-2 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              {t('Apply & refresh preview', "Appliquer & actualiser l'aperçu")}
            </button>
          </div>
        </div>

        {/* Real Cover Search (Front via iTunes Albums & Back via Cover Art Archive) */}
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-amber-400" />
              {t('Search real cover art (uses album if available)', "Rechercher une vraie pochette (utilise l'album si disponible)")}
            </div>
            <div className="flex gap-1 bg-[#15171c] p-1 rounded-xl border border-zinc-800 text-xs">
              <button
                type="button"
                onClick={() => runSearchCovers('front')}
                className={`px-3 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  searchSide === 'front' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t('Front Cover', 'Face Avant')}
              </button>
              <button
                type="button"
                onClick={() => runSearchCovers('back')}
                className={`px-3 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  searchSide === 'back' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t('Back Cover', 'Dos de pochette')}
              </button>
            </div>
          </div>
          <form onSubmit={handleSearchCovers} className="flex gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('Artist + Album name (or title)...', "Artiste + Nom de l'album (ou titre)...")}
              className="flex-1 px-3 py-2 rounded-xl bg-[#15171c] border border-zinc-700 text-xs text-zinc-100"
            />
            <button
              type="submit"
              disabled={searching}
              className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium cursor-pointer"
            >
              {searching
                ? t('Searching...', 'Recherche...')
                : searchSide === 'back'
                  ? t('Search back', 'Chercher le dos')
                  : t('Search front', "Chercher l'avant")}
            </button>
          </form>
          {searchResults.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
              {searchResults.map((item) => (
                <div
                  key={item.url}
                  className="p-2 rounded-xl bg-[#15171c] border border-zinc-800 hover:border-zinc-600 flex flex-col gap-1.5"
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePickCoverUrl(item.url, searchSide, { artist: item.artist, album: item.album })}
                    className="w-full text-left cursor-pointer"
                    title={
                      searchSide === 'back'
                        ? t('Apply as back cover', 'Appliquer comme dos de pochette')
                        : t('Apply as front cover', 'Appliquer comme pochette avant')
                    }
                  >
                    <img
                      src={item.preview_url}
                      alt={`${item.artist} - ${item.title}`}
                      className="w-full aspect-square rounded-lg object-cover mb-1.5 bg-zinc-900"
                    />
                    <div className="text-[11px] font-medium text-zinc-200 truncate">{item.title || item.album}</div>
                    <div className="text-[10px] text-zinc-400 truncate">
                      {item.artist} • {item.source}
                    </div>
                  </button>
                  <div className="grid grid-cols-2 gap-1 pt-0.5 mt-auto">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handlePickCoverUrl(item.url, 'front', { artist: item.artist, album: item.album })}
                      className="py-1 rounded-md bg-zinc-800 hover:bg-amber-500 hover:text-zinc-950 text-zinc-200 text-[10px] font-medium transition-colors cursor-pointer"
                    >
                      {t('Front', 'Avant')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handlePickCoverUrl(item.url, 'back', { artist: item.artist, album: item.album })}
                      className="py-1 rounded-md bg-zinc-800 hover:bg-amber-500 hover:text-zinc-950 text-zinc-200 text-[10px] font-medium transition-colors cursor-pointer"
                    >
                      {t('Back', 'Dos')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Center Label Designer */}
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              {t('Vinyl center label design', 'Design du collant central du vinyle')}
            </div>
            <div className="flex gap-1.5 bg-[#15171c] p-1 rounded-xl border border-zinc-800 text-xs">
              {(
                [
                  { id: 'parametric' as const, label: t('Custom generated', 'Généré sur mesure') },
                  { id: 'cover_art' as const, label: t('Round mini cover', 'Mini pochette ronde') },
                  { id: 'preset' as const, label: t('Pre-made template', 'Modèle pré-fait') },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLabelMode(tab.id)}
                  className={`px-3 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                    labelMode === tab.id ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {labelMode === 'preset' && (
            <div>
              <label htmlFor="label-preset-select" className="block text-xs text-zinc-400 mb-1.5">
                {t('Pre-made vector label library', "Bibliothèque d'étiquettes vectorielles pré-faites")}
              </label>
              <select
                id="label-preset-select"
                value={presetSlug}
                onChange={(e) => setPresetSlug(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#15171c] border border-zinc-700 text-xs text-zinc-100"
              >
                {presets.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {labelMode === 'cover_art' && (
            <p className="text-xs text-zinc-400">
              {t(
                'Directly uses the front cover cropped into a Ø 14.3 mm circle with the pressing ring and center spindle dot.',
                "Utilise directement la pochette avant recadrée en cercle Ø 14,3 mm avec l'anneau de pressage et le point central de broche."
              )}
            </p>
          )}

          {labelMode === 'parametric' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label htmlFor="lbl-style" className="block text-zinc-400 mb-1">
                  {t('Label style', "Style d'étiquette")}
                </label>
                <select
                  id="lbl-style"
                  value={labelCfg.style || 'classic'}
                  onChange={(e) => setLabelCfg({ ...labelCfg, style: e.target.value as any })}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100"
                >
                  {styles.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="lbl-bg" className="block text-zinc-400 mb-1">
                  {t('Background color', 'Couleur de fond')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="lbl-bg"
                    type="color"
                    value={labelCfg.bg_color || '#1c2028'}
                    onChange={(e) => setLabelCfg({ ...labelCfg, bg_color: e.target.value })}
                    className="h-9 w-12 rounded bg-transparent border border-zinc-700 cursor-pointer"
                  />
                  <span className="font-mono text-zinc-400">{labelCfg.bg_color || 'auto'}</span>
                </div>
              </div>
              <div>
                <label htmlFor="lbl-acc" className="block text-zinc-400 mb-1">
                  {t('Accent color', "Couleur d'accent")}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="lbl-acc"
                    type="color"
                    value={labelCfg.accent_color || '#e5a93c'}
                    onChange={(e) => setLabelCfg({ ...labelCfg, accent_color: e.target.value })}
                    className="h-9 w-12 rounded bg-transparent border border-zinc-700 cursor-pointer"
                  />
                  <span className="font-mono text-zinc-400">{labelCfg.accent_color || 'auto'}</span>
                </div>
              </div>
              <div>
                <label htmlFor="lbl-txt" className="block text-zinc-400 mb-1">
                  {t('Text color', 'Couleur du texte')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="lbl-txt"
                    type="color"
                    value={labelCfg.text_color || '#f5f5f5'}
                    onChange={(e) => setLabelCfg({ ...labelCfg, text_color: e.target.value })}
                    className="h-9 w-12 rounded bg-transparent border border-zinc-700 cursor-pointer"
                  />
                  <span className="font-mono text-zinc-400">{labelCfg.text_color || 'auto'}</span>
                </div>
              </div>
              <div>
                <label htmlFor="lbl-side" className="block text-zinc-400 mb-1">
                  {t('Side', 'Face')}
                </label>
                <input
                  id="lbl-side"
                  type="text"
                  value={labelCfg.side ?? t('SIDE A', 'FACE A')}
                  onChange={(e) => setLabelCfg({ ...labelCfg, side: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100"
                />
              </div>
              <div>
                <label htmlFor="lbl-rpm" className="block text-zinc-400 mb-1">
                  {t('Speed', 'Vitesse')}
                </label>
                <input
                  id="lbl-rpm"
                  type="text"
                  value={labelCfg.rpm ?? '33⅓ RPM'}
                  onChange={(e) => setLabelCfg({ ...labelCfg, rpm: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100"
                />
              </div>
            </div>
          )}
        </div>

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
          >
            {t('Close', 'Fermer')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              await handleSaveDesign()
              onClose()
            }}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold cursor-pointer"
          >
            {t('Save and close', 'Enregistrer et fermer')}
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}
