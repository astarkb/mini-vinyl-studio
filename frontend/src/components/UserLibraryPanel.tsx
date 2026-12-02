import React, { useId, useMemo, useState } from 'react'
import {
  BookmarkCheck,
  Check,
  Image as ImageIcon,
  Library,
  Palette,
  Pause,
  Play,
  Plus,
  Scissors,
  Search,
  Trash2,
  Upload,
  Youtube,
} from 'lucide-react'
import { formatTime } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { LibrarySong, ProjectFull } from '../types'

interface UserLibraryPanelProps {
  songs: LibrarySong[]
  activeProject: ProjectFull | null
  playingKey: string | null
  addingSong: boolean
  addError: string
  addingFromLibId: number | null
  onTogglePlay: (key: string, url: string) => void
  onUploadToLibrary: (file: File | null) => Promise<void>
  onImportYoutubeToLibrary: (url: string) => Promise<void>
  onAddToProject: (song: LibrarySong) => Promise<void>
  onEditTrim: (song: LibrarySong) => void
  onEditArtwork: (song: LibrarySong) => void
  onDeleteSong: (song: LibrarySong) => Promise<void>
}

type LibraryFilter = 'all' | 'with_trim' | 'with_art'

export const UserLibraryPanel: React.FC<UserLibraryPanelProps> = ({
  songs,
  activeProject,
  playingKey,
  addingSong,
  addError,
  addingFromLibId,
  onTogglePlay,
  onUploadToLibrary,
  onImportYoutubeToLibrary,
  onAddToProject,
  onEditTrim,
  onEditArtwork,
  onDeleteSong,
}) => {
  const { t } = useI18n()
  const [ytUrl, setYtUrl] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [filterMode, setFilterMode] = useState<LibraryFilter>('all')
  const [statusMsg, setStatusMsg] = useState('')
  const searchInputId = useId()
  const ytInputId = useId()

  const projectLibCounts = useMemo(() => {
    const map = new Map<number, number>()
    if (activeProject) {
      for (const cs of activeProject.custom_songs) {
        if (cs.library_song_id) {
          map.set(cs.library_song_id, (map.get(cs.library_song_id) || 0) + 1)
        }
      }
    }
    return map
  }, [activeProject])

  const filteredSongs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return songs.filter((s) => {
      if (filterMode === 'with_trim' && !s.has_saved_trim) return false
      if (filterMode === 'with_art' && !s.has_front_cover) return false
      if (!q) return true
      return (
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        (s.album || '').toLowerCase().includes(q)
      )
    })
  }, [songs, searchQuery, filterMode])

  const handleYoutubeSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ytUrl.trim()) return
    setStatusMsg('')
    await onImportYoutubeToLibrary(ytUrl.trim())
    setYtUrl('')
  }

  const handleAddClick = async (song: LibrarySong) => {
    setStatusMsg('')
    await onAddToProject(song)
    setStatusMsg(
      t(
        `"${song.artist} – ${song.title}" added to project "${activeProject?.name || ''}".`,
        `« ${song.artist} – ${song.title} » ajoutée au projet « ${activeProject?.name || ''} ».`
      )
    )
  }

  return (
    <div className="space-y-6">
      {/* Upload & YouTube Import Section */}
      <section className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
              <Library className="w-4 h-4 text-amber-400" />
              {t('My personal library', 'Ma bibliothèque personnelle')} ({songs.length})
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              {t(
                'All songs you import are kept here with their artwork and, if you wish, their saved start and end points so you can reuse them in one click across your vinyl projects.',
                'Toutes les chansons que vous importez sont conservées ici avec leur pochette et, si vous le souhaitez, leur point de début et de fin sauvegardés pour les réutiliser en un clic dans vos projets vinyles.'
              )}
            </p>
          </div>
          {activeProject && (
            <div className="text-xs px-3 py-1.5 rounded-xl bg-[#0e0f12] border border-zinc-800 text-zinc-300">
              {t('Active project:', 'Projet actif :')} <strong className="text-amber-300">{activeProject.name}</strong>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <form onSubmit={handleYoutubeSubmit} className="lg:col-span-2 flex gap-2" aria-label={t('Import from YouTube', 'Importer depuis YouTube')}>
            <div className="relative flex-1">
              <label htmlFor={ytInputId} className="sr-only">
                {t('YouTube or YouTube Music link', 'Lien YouTube ou YouTube Music')}
              </label>
              <Youtube className="w-4 h-4 text-red-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id={ytInputId}
                type="url"
                value={ytUrl}
                onChange={(e) => setYtUrl(e.target.value)}
                disabled={addingSong}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t('Add a YouTube or YouTube Music link to my library...', 'Ajouter un lien YouTube ou YouTube Music à ma bibliothèque...')}
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-amber-400"
              />
            </div>
            <button
              type="submit"
              disabled={addingSong || !ytUrl.trim()}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs shrink-0 cursor-pointer"
            >
              {addingSong ? t('Downloading...', 'Téléchargement...') : t('Import YouTube', 'Importer YouTube')}
            </button>
          </form>

          <label className="py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4 text-amber-400" />
            {addingSong ? t('Importing...', 'Import en cours...') : t('Upload to my library', 'Téléverser dans ma bibliothèque')}
            <input
              type="file"
              accept="audio/*"
              className="sr-only"
              disabled={addingSong}
              onChange={(e) => {
                onUploadToLibrary(e.target.files?.[0] || null)
                e.target.value = ''
              }}
            />
          </label>
        </div>

        {statusMsg && (
          <div
            role="status"
            aria-live="polite"
            className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs"
          >
            ✓ {statusMsg}
          </div>
        )}

        {addError && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            {addError}
          </div>
        )}
      </section>

      {/* Search & Cards Grid */}
      <section className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
        <search className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <label htmlFor={searchInputId} className="sr-only">
              {t('Filter my library', 'Filtrer ma bibliothèque')}
            </label>
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id={searchInputId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={t('Search artist, title, album...', 'Rechercher artiste, titre, album...')}
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 bg-[#0e0f12] p-1 rounded-xl border border-zinc-800 text-xs">
            {(
              [
                { id: 'all' as const, label: `${t('All', 'Toutes')} (${songs.length})` },
                {
                  id: 'with_trim' as const,
                  label: `${t('Saved trim', 'Début/fin sauvegardés')} (${songs.filter((s) => s.has_saved_trim).length})`,
                },
                {
                  id: 'with_art' as const,
                  label: `${t('With artwork', 'Avec pochette')} (${songs.filter((s) => s.has_front_cover).length})`,
                },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  filterMode === f.id
                    ? 'bg-zinc-800 text-amber-300 border border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </search>

        {songs.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl space-y-1.5">
            <div>{t('Your library is empty.', 'Votre bibliothèque est encore vide.')}</div>
            <div>
              {t(
                'Upload an audio file or paste a YouTube link above — or from the Vinyl Studio!',
                'Téléversez un fichier audio ou collez un lien YouTube ci-dessus — ou depuis le Studio Vinyle !'
              )}
            </div>
          </div>
        ) : filteredSongs.length === 0 ? (
          <div className="py-10 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
            {t('No songs match your filter.', 'Aucune chanson ne correspond à votre filtre.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {filteredSongs.map((s) => {
              const pKey = `library-${s.id}`
              const isPlaying = playingKey === pKey
              const inProjectCount = projectLibCounts.get(s.id) || 0
              const clipDur =
                s.has_saved_trim && s.saved_trim_start_s !== null && s.saved_trim_end_s !== null
                  ? Math.max(0, s.saved_trim_end_s - s.saved_trim_start_s)
                  : null
              return (
                <article
                  key={s.id}
                  className="library-card p-3.5 rounded-xl bg-[#0e0f12] border border-zinc-800 hover:border-zinc-700 transition-colors"
                >
                  {/* Media region */}
                  <div className="library-card-media relative">
                    <img
                      src={`/api/library/songs/${s.id}/cover/front?v=${s.updated_ts}`}
                      alt=""
                      className="w-full aspect-square rounded-lg object-cover border border-zinc-700 bg-zinc-900"
                    />
                    <button
                      type="button"
                      onClick={() => onTogglePlay(pKey, `/api/library/songs/${s.id}/audio`)}
                      aria-label={
                        isPlaying
                          ? t(`Pause ${s.title}`, `Mettre en pause ${s.title}`)
                          : t(`Play ${s.title}`, `Écouter ${s.title}`)
                      }
                      className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-zinc-950/85 hover:bg-amber-500 hover:text-zinc-950 text-zinc-100 border border-zinc-700 flex items-center justify-center shadow-lg transition-colors cursor-pointer"
                    >
                      {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
                    </button>
                  </div>

                  {/* Header region */}
                  <header className="min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-zinc-100 truncate">{s.title}</h3>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0">
                        {s.source_type === 'youtube' ? 'YouTube' : t('File', 'Fichier')} • {formatTime(s.source_duration_s)}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 truncate">
                      {s.artist}
                      {s.album ? ` • ${s.album}` : ''}
                    </p>
                  </header>

                  {/* Content region */}
                  <div className="space-y-1.5 text-[11px]">
                    {s.has_saved_trim && s.saved_trim_start_s !== null && s.saved_trim_end_s !== null ? (
                      <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-medium">
                        <BookmarkCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {t('Saved clip:', 'Extrait sauvegardé :')} {formatTime(s.saved_trim_start_s)} → {formatTime(s.saved_trim_end_s)} (
                          {clipDur?.toFixed(1)} s)
                        </span>
                      </div>
                    ) : (
                      <div className="text-zinc-500">
                        {t('No saved start/end (20 s default)', 'Aucun début/fin sauvegardé (20 s par défaut)')}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <ImageIcon className="w-3 h-3 text-amber-400/80" />
                        {s.has_front_cover ? t('Saved artwork', 'Pochette sauvegardée') : t('Default artwork', 'Pochette par défaut')}
                      </span>
                      {inProjectCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300">
                          <Check className="w-3 h-3" /> {t('In this project', 'Dans ce projet')} ({inProjectCount})
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Footer region: independent native actions */}
                  <footer className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {activeProject && (
                        <button
                          type="button"
                          disabled={addingFromLibId === s.id}
                          onClick={() => handleAddClick(s)}
                          className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {addingFromLibId === s.id ? t('Adding...', 'Ajout...') : t('Add to project', 'Ajouter au projet')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditTrim(s)}
                        className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Scissors className="w-3.5 h-3.5" />
                        {t('Start / End', 'Début / Fin')}
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditArtwork(s)}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Palette className="w-3.5 h-3.5" />
                        {t('Artwork', 'Pochette')}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onDeleteSong(s)}
                      aria-label={t(`Remove ${s.title} from my library`, `Supprimer ${s.title} de ma bibliothèque`)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </footer>
                </article>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
