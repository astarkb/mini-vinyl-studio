import React, { useEffect, useId, useRef, useState } from 'react'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import TimelinePlugin from 'wavesurfer.js/dist/plugins/timeline.esm.js'
import {
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Disc3,
  Focus,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Trash2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { apiFetch, formatBytes, formatTime } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { CustomSong, LibrarySong, ProjectFull } from '../types'
import { ModalDialog } from './ModalDialog'

interface TrimmerModalProps {
  open: boolean
  project?: ProjectFull | null
  song?: CustomSong | null
  librarySong?: LibrarySong | null
  onClose: () => void
  onProjectUpdated?: (project: ProjectFull) => void
  onLibraryUpdated?: (song?: LibrarySong) => void
  onLiveDeltaBytes?: (delta: number) => void
}

function estimateBytes(durS: number, bitrateKbps: number): number {
  if (durS <= 0) return 8192
  return Math.max(8192, Math.round(((durS * bitrateKbps * 1000) / 8) * 1.015) + 64)
}

export const TrimmerModal: React.FC<TrimmerModalProps> = ({
  open,
  project = null,
  song = null,
  librarySong = null,
  onClose,
  onProjectUpdated,
  onLibraryUpdated,
  onLiveDeltaBytes,
}) => {
  const { t } = useI18n()
  const waveContainerRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const regionRef = useRef<any>(null)
  const saveTrimCheckboxId = useId()

  const isLibraryMode = Boolean(librarySong && !song)

  const [artist, setArtist] = useState('')
  const [title, setTitle] = useState('')
  const [album, setAlbum] = useState('')
  const [startS, setStartS] = useState(0)
  const [endS, setEndS] = useState(20)
  const [startInput, setStartInput] = useState('0')
  const [endInput, setEndInput] = useState('20')
  const [bitrate, setBitrate] = useState<24 | 36 | 48>(36)
  const [autoNormalize, setAutoNormalize] = useState(true)
  const [gainDb, setGainDb] = useState(0)
  const [saveTrimToLibrary, setSaveTrimToLibrary] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [waveReady, setWaveReady] = useState(false)
  const [zoomPx, setZoomPx] = useState(0)
  const [saving, setSaving] = useState(false)
  const [encoding, setEncoding] = useState(false)
  const [clearingLibTrim, setClearingLibTrim] = useState(false)
  const [error, setError] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [tritanVersion, setTritanVersion] = useState(0)
  const [updatedSong, setUpdatedSong] = useState<CustomSong | null>(null)
  const [updatedLibSong, setUpdatedLibSong] = useState<LibrarySong | null>(null)

  const activeSong = updatedSong && song && updatedSong.id === song.id ? updatedSong : song
  const activeLibSong =
    updatedLibSong && librarySong && updatedLibSong.id === librarySong.id ? updatedLibSong : librarySong

  const targetKey = isLibraryMode
    ? activeLibSong
      ? `lib-${activeLibSong.id}`
      : ''
    : activeSong
      ? `proj-${project?.id}-${activeSong.id}`
      : ''

  const sourceDurationS = isLibraryMode
    ? activeLibSong?.source_duration_s || 0
    : activeSong?.source_duration_s || 0

  const audioUrl = isLibraryMode
    ? activeLibSong
      ? `/api/library/songs/${activeLibSong.id}/audio`
      : ''
    : project && activeSong
      ? `/api/projects/${project.id}/songs/${activeSong.id}/audio/source`
      : ''

  useEffect(() => {
    setUpdatedSong(null)
    setUpdatedLibSong(null)
    setStatusMsg('')
    setError('')
    if (librarySong && !song) {
      const dur = librarySong.source_duration_s || 20
      const initS =
        librarySong.has_saved_trim && librarySong.saved_trim_start_s !== null
          ? librarySong.saved_trim_start_s
          : 0
      const initE =
        librarySong.has_saved_trim && librarySong.saved_trim_end_s !== null
          ? librarySong.saved_trim_end_s
          : Number(Math.min(20, dur).toFixed(2))
      setArtist(librarySong.artist)
      setTitle(librarySong.title)
      setAlbum(librarySong.album || '')
      setStartS(initS)
      setEndS(initE)
      setStartInput(String(initS))
      setEndInput(String(initE))
      setSaveTrimToLibrary(true)
    } else if (song) {
      setArtist(song.artist)
      setTitle(song.title)
      setAlbum(song.album || '')
      setStartS(song.trim_start_s)
      setEndS(song.trim_end_s)
      setStartInput(String(song.trim_start_s))
      setEndInput(String(song.trim_end_s))
      setBitrate(song.bitrate_kbps)
      setAutoNormalize(song.auto_normalize)
      setGainDb(song.gain_db)
      setSaveTrimToLibrary(Boolean(song.library_has_saved_trim))
      setTritanVersion((v) => v + 1)
    }
  }, [song?.id, librarySong?.id, open])

  // Notify live memory gauge as user moves trim cursors or changes bitrate (project mode only)
  useEffect(() => {
    if (!onLiveDeltaBytes) return
    if (!open || isLibraryMode || !activeSong) {
      onLiveDeltaBytes(0)
      return
    }
    const est = estimateBytes(Math.max(1, endS - startS), bitrate)
    onLiveDeltaBytes(est - activeSong.effective_bytes)
    return () => onLiveDeltaBytes(0)
  }, [open, isLibraryMode, activeSong?.id, activeSong?.effective_bytes, startS, endS, bitrate])

  useEffect(() => {
    if (!open || !audioUrl || !waveContainerRef.current) return
    setWaveReady(false)
    setIsPlaying(false)
    setZoomPx(0)
    setError('')

    const regions = RegionsPlugin.create()
    const timeline = TimelinePlugin.create({
      height: 20,
      style: {
        fontSize: '10px',
        color: '#a1a1aa',
      },
    })
    const ws = WaveSurfer.create({
      container: waveContainerRef.current,
      waveColor: '#52525b',
      progressColor: '#e5a93c',
      cursorColor: '#f4f4f5',
      height: 118,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      autoScroll: true,
      autoCenter: false,
      hideScrollbar: false,
      url: audioUrl,
      fetchParams: { credentials: 'include' },
      plugins: [regions, timeline],
    })
    wsRef.current = ws

    ws.on('ready', () => {
      setWaveReady(true)
      const dur = ws.getDuration() || sourceDurationS || 20
      const rawStart = isLibraryMode
        ? activeLibSong?.has_saved_trim && activeLibSong.saved_trim_start_s !== null
          ? activeLibSong.saved_trim_start_s
          : 0
        : activeSong?.trim_start_s ?? 0
      const rawEnd = isLibraryMode
        ? activeLibSong?.has_saved_trim && activeLibSong.saved_trim_end_s !== null
          ? activeLibSong.saved_trim_end_s
          : Math.min(20, dur)
        : activeSong?.trim_end_s || Math.min(20, dur)

      const initStart = Math.max(0, Math.min(rawStart, Math.max(0, dur - 1)))
      const initEnd = Math.max(initStart + 1, Math.min(rawEnd, dur))
      const reg = regions.addRegion({
        start: initStart,
        end: initEnd,
        color: 'rgba(229, 169, 60, 0.24)',
        drag: true,
        resize: true,
      })
      regionRef.current = reg
      const sVal = Number(initStart.toFixed(2))
      const eVal = Number(initEnd.toFixed(2))
      setStartS(sVal)
      setEndS(eVal)
      setStartInput(String(sVal))
      setEndInput(String(eVal))

      reg.on('update', () => {
        const rs = Number(reg.start.toFixed(2))
        const re = Number(reg.end.toFixed(2))
        setStartS(rs)
        setEndS(re)
        setStartInput(String(rs))
        setEndInput(String(re))
      })
      reg.on('update-end', () => {
        const rs = Number(reg.start.toFixed(2))
        const re = Number(reg.end.toFixed(2))
        setStartS(rs)
        setEndS(re)
        setStartInput(String(rs))
        setEndInput(String(re))
      })
    })

    ws.on('error', (err: any) => {
      setError(
        t(
          `Unable to load audio waveform: ${err?.message || String(err)}`,
          `Impossible de charger la forme d'onde audio : ${err?.message || String(err)}`
        )
      )
    })

    ws.on('play', () => setIsPlaying(true))
    ws.on('pause', () => setIsPlaying(false))
    ws.on('finish', () => setIsPlaying(false))

    // Stop playback when reaching end of selected region
    ws.on('timeupdate', (curTime: number) => {
      if (regionRef.current && curTime >= regionRef.current.end && ws.isPlaying()) {
        ws.pause()
        ws.setTime(regionRef.current.start)
      }
    })

    return () => {
      ws.destroy()
      wsRef.current = null
      regionRef.current = null
    }
  }, [open, targetKey])

  const syncRegion = (newStart: number, newEnd: number) => {
    const dur = sourceDurationS || 600
    const s = Number(Math.max(0, Math.min(newStart, Math.max(0, dur - 1))).toFixed(2))
    const e = Number(Math.max(s + 1, Math.min(newEnd, dur)).toFixed(2))
    setStartS(s)
    setEndS(e)
    setStartInput(String(s))
    setEndInput(String(e))
    if (regionRef.current) {
      regionRef.current.setOptions({ start: s, end: e })
    }
  }

  const commitStartInput = () => {
    const parsed = parseFloat(startInput.replace(',', '.'))
    if (Number.isFinite(parsed)) {
      syncRegion(parsed, endS)
    } else {
      setStartInput(String(startS))
    }
  }

  const commitEndInput = () => {
    const parsed = parseFloat(endInput.replace(',', '.'))
    if (Number.isFinite(parsed)) {
      syncRegion(startS, parsed)
    } else {
      setEndInput(String(endS))
    }
  }

  const applyZoom = (targetPxPerSec: number, centerTimeS?: number) => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    const clamped = Math.max(0, Math.min(200, Math.round(targetPxPerSec)))
    setZoomPx(clamped)
    ws.zoom(clamped)
    if (clamped > 0 && waveContainerRef.current) {
      const mid = centerTimeS !== undefined ? centerTimeS : (startS + endS) / 2
      const viewportW = waveContainerRef.current.clientWidth || 760
      const visibleSec = viewportW / clamped
      const leftTime = Math.max(0, mid - visibleSec / 2)
      requestAnimationFrame(() => {
        try {
          ws.setScrollTime(leftTime)
        } catch {
          // ignore if destroyed
        }
      })
    }
  }

  const zoomToSelection = () => {
    const viewportW = waveContainerRef.current?.clientWidth || 760
    const selDur = Math.max(1, endS - startS)
    const target = Math.max(12, Math.min(200, Math.round((viewportW * 0.72) / selDur)))
    applyZoom(target, (startS + endS) / 2)
  }

  const handleWaveWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!waveReady || (!e.ctrlKey && !e.metaKey)) return
    e.preventDefault()
    const base = zoomPx === 0 ? 15 : zoomPx
    const next = e.deltaY < 0 ? Math.min(200, Math.round(base * 1.35)) : Math.max(0, Math.round(base / 1.35))
    applyZoom(next < 8 ? 0 : next, (startS + endS) / 2)
  }

  const playEndPreview = () => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    const previewStart = Math.max(startS, endS - 3.0)
    ws.setTime(previewStart)
    ws.play()
  }

  const togglePlaySelection = () => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    if (ws.isPlaying()) {
      ws.pause()
    } else if (regionRef.current) {
      ws.setTime(regionRef.current.start)
      ws.play()
    } else {
      ws.play()
    }
  }

  const saveProjectSong = async (doEncode: boolean) => {
    if (!activeSong || !project) return
    setError('')
    setStatusMsg('')
    if (doEncode) setEncoding(true)
    else setSaving(true)
    try {
      const upd = await apiFetch<{ song: CustomSong; project: ProjectFull }>(
        `/api/projects/${project.id}/songs/${activeSong.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            artist,
            title,
            album,
            trim_start_s: startS,
            trim_end_s: endS,
            bitrate_kbps: bitrate,
            auto_normalize: autoNormalize,
            gain_db: gainDb,
            save_trim_to_library: saveTrimToLibrary,
          }),
        }
      )
      setUpdatedSong(upd.song)
      onProjectUpdated?.(upd.project)
      onLibraryUpdated?.()

      if (doEncode) {
        const enc = await apiFetch<{ song: CustomSong; project: ProjectFull }>(
          `/api/projects/${project.id}/songs/${activeSong.id}/encode`,
          { method: 'POST' }
        )
        setUpdatedSong(enc.song)
        onProjectUpdated?.(enc.project)
        setTritanVersion((v) => v + 1)
        setStatusMsg(
          saveTrimToLibrary
            ? t(
                'Clip encoded and start/end saved to your library.',
                'Extrait encodé et début/fin sauvegardés dans votre bibliothèque.'
              )
            : t('Clip encoded and ready for the chip.', 'Extrait encodé et prêt pour la puce.')
        )
      } else {
        setStatusMsg(
          saveTrimToLibrary
            ? t(
                'Trim saved and start/end saved to your library.',
                'Découpe enregistrée et début/fin sauvegardés dans votre bibliothèque.'
              )
            : t('Trim saved for this project.', 'Découpe enregistrée pour ce projet.')
        )
      }
    } catch (err: any) {
      setError(err?.message || t('Error while saving', 'Erreur lors de la sauvegarde'))
    } finally {
      setSaving(false)
      setEncoding(false)
    }
  }

  const clearSavedTrimFromProject = async () => {
    if (!activeSong || !project) return
    setError('')
    setStatusMsg('')
    setClearingLibTrim(true)
    try {
      const upd = await apiFetch<{ song: CustomSong; project: ProjectFull }>(
        `/api/projects/${project.id}/songs/${activeSong.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ clear_library_trim: true }),
        }
      )
      setUpdatedSong(upd.song)
      setSaveTrimToLibrary(false)
      onProjectUpdated?.(upd.project)
      onLibraryUpdated?.()
      setStatusMsg(
        t(
          'Start and end removed from your library (this project keeps its clip).',
          'Début et fin retirés de votre bibliothèque (ce projet conserve son extrait).'
        )
      )
    } catch (err: any) {
      setError(err?.message || t('Unable to clear saved clip', "Impossible d'effacer l'extrait sauvegardé"))
    } finally {
      setClearingLibTrim(false)
    }
  }

  const saveLibrarySong = async (saveTrim: boolean) => {
    if (!activeLibSong) return
    setError('')
    setStatusMsg('')
    setSaving(true)
    try {
      const payload = saveTrim
        ? {
            artist,
            title,
            album,
            has_saved_trim: true,
            saved_trim_start_s: startS,
            saved_trim_end_s: endS,
          }
        : {
            artist,
            title,
            album,
            has_saved_trim: false,
          }
      const res = await apiFetch<{ song: LibrarySong }>(`/api/library/songs/${activeLibSong.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      setUpdatedLibSong(res.song)
      onLibraryUpdated?.(res.song)
      setStatusMsg(
        saveTrim
          ? t(
              `Start (${formatTime(startS)}) and end (${formatTime(endS)}) saved to your library.`,
              `Début (${formatTime(startS)}) et fin (${formatTime(endS)}) sauvegardés dans votre bibliothèque.`
            )
          : t(
              'Start and end cleared: future projects will use the default 20 s.',
              'Début et fin effacés : vos prochains projets utiliseront les 20 s par défaut.'
            )
      )
    } catch (err: any) {
      setError(err?.message || t('Error while saving', 'Erreur lors de la sauvegarde'))
    } finally {
      setSaving(false)
    }
  }

  if (!isLibraryMode && (!activeSong || !project)) return null
  if (isLibraryMode && !activeLibSong) return null

  const clipDur = Math.max(0, endS - startS)
  const estBytes = estimateBytes(clipDur, bitrate)
  const projectedFree =
    !isLibraryMode && project && activeSong
      ? project.memory.free_bytes - (estBytes - activeSong.effective_bytes)
      : 0

  const savedStart = isLibraryMode
    ? activeLibSong?.saved_trim_start_s ?? null
    : activeSong?.library_saved_trim_start_s ?? null
  const savedEnd = isLibraryMode
    ? activeLibSong?.saved_trim_end_s ?? null
    : activeSong?.library_saved_trim_end_s ?? null
  const hasSavedLibTrim = isLibraryMode
    ? Boolean(activeLibSong?.has_saved_trim && savedStart !== null && savedEnd !== null)
    : Boolean(activeSong?.library_has_saved_trim && savedStart !== null && savedEnd !== null)
  const differsFromSaved =
    hasSavedLibTrim &&
    savedStart !== null &&
    savedEnd !== null &&
    (Math.abs(startS - savedStart) > 0.05 || Math.abs(endS - savedEnd) > 0.05)

  return (
    <ModalDialog
      open={open}
      title={
        isLibraryMode
          ? t(
              `Saved Start & End (Library) — ${activeLibSong?.title}`,
              `Début & fin sauvegardés (Bibliothèque) — ${activeLibSong?.title}`
            )
          : t(
              `Trimmer & Encoding — Track #${activeSong?.song_number} (0x${activeSong?.hex})`,
              `Découpeur & Encodage — Piste #${activeSong?.song_number} (0x${activeSong?.hex})`
            )
      }
      subtitle={
        isLibraryMode
          ? t(
              'Drag the gold handles to save a default start and end point in your library.',
              'Glissez les curseurs dorés pour mémoriser un point de début et de fin par défaut dans votre bibliothèque.'
            )
          : t(
              'Drag the gold handles on the waveform to pick your exact clip.',
              "Glissez les curseurs dorés sur la forme d'onde pour choisir exactement votre extrait."
            )
      }
      onClose={onClose}
      maxWidthClass="w-[min(95vw,920px)]"
    >
      <div className="space-y-5">
        {/* Metadata fields */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="trim-artist" className="block text-xs text-zinc-400 mb-1">
              {t('Artist', 'Artiste')}
            </label>
            <input
              id="trim-artist"
              type="text"
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label htmlFor="trim-title" className="block text-xs text-zinc-400 mb-1">
              {t('Title', 'Titre')}
            </label>
            <input
              id="trim-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label htmlFor="trim-album" className="block text-xs text-zinc-400 mb-1">
              {t('Album (optional)', 'Album (optionnel)')}
            </label>
            <input
              id="trim-album"
              type="text"
              value={album}
              onChange={(e) => setAlbum(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-sm text-zinc-100"
            />
          </div>
        </div>

        {/* Waveform box */}
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={togglePlaySelection}
                disabled={!waveReady}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isPlaying ? t('Pause', 'Pause') : t('Play selection', 'Écouter la sélection')}
              </button>
              <button
                type="button"
                onClick={playEndPreview}
                disabled={!waveReady}
                title={t(
                  'Play the last 3 seconds of your clip to check the end cut',
                  'Écouter les 3 dernières secondes de votre extrait pour vérifier la coupure de fin'
                )}
                className="px-2.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-xs font-medium cursor-pointer"
              >
                {t('End (-3 s)', 'Fin (-3 s)')}
              </button>
              <span className="text-xs text-zinc-400">
                {t('Clip:', 'Extrait :')} <strong className="text-amber-300">{clipDur.toFixed(1)} s</strong>{' '}
                ({t('total:', 'total :')} {formatTime(sourceDurationS)})
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-zinc-500">{t('Length:', 'Durée :')}</span>
              {[15, 20, 30, 60].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => syncRegion(startS, startS + d)}
                  className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  {d}s
                </button>
              ))}
              <button
                type="button"
                onClick={() => syncRegion(0, sourceDurationS)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
              >
                {t('All', 'Tout')}
              </button>
            </div>
          </div>

          {/* Zoom toolbar around selection */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#15171c] border border-zinc-800/90 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!waveReady}
                onClick={zoomToSelection}
                className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Focus className="w-3.5 h-3.5" /> {t('Zoom to selection', 'Zoomer sur la sélection')}
              </button>
              <button
                type="button"
                disabled={!waveReady}
                onClick={() => applyZoom(Math.max(zoomPx, 80), startS)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                title={t('Zoom in closely on the start point', 'Zoomer finement sur le point de début')}
              >
                {t('Zoom start', 'Zoom début')}
              </button>
              <button
                type="button"
                disabled={!waveReady}
                onClick={() => applyZoom(Math.max(zoomPx, 80), endS)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                title={t('Zoom in closely on the end point', 'Zoomer finement sur le point de fin')}
              >
                {t('Zoom end', 'Zoom fin')}
              </button>
              <button
                type="button"
                disabled={!waveReady || zoomPx === 0}
                onClick={() => applyZoom(0)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                title={t('Return to full song view', 'Revenir à la chanson complète')}
              >
                <Maximize2 className="w-3 h-3" /> {t('Full view', 'Vue complète')}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!waveReady || zoomPx === 0}
                onClick={() => applyZoom(zoomPx <= 15 ? 0 : Math.round(zoomPx / 1.5))}
                aria-label={t('Zoom out', 'Dézoomer')}
                className="p-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <input
                type="range"
                aria-label={t('Zoom level', 'Niveau de zoom')}
                min={0}
                max={200}
                step={5}
                disabled={!waveReady}
                value={zoomPx}
                onChange={(e) => applyZoom(parseInt(e.target.value, 10))}
                className="w-24 sm:w-32"
              />
              <button
                type="button"
                disabled={!waveReady || zoomPx >= 200}
                onClick={() => applyZoom(zoomPx === 0 ? 25 : Math.min(200, Math.round(zoomPx * 1.5)))}
                aria-label={t('Zoom in', 'Zoomer')}
                className="p-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-zinc-400 w-14 text-right">
                {zoomPx === 0 ? 'Auto' : `${zoomPx} px/s`}
              </span>
            </div>
          </div>

          <div onWheel={handleWaveWheel} className="w-full min-h-[138px]">
            <div ref={waveContainerRef} className="w-full" />
          </div>
          {!waveReady && (
            <div className="text-xs text-zinc-500 text-center py-2">
              {t('Loading waveform...', "Chargement de la forme d'onde...")}
            </div>
          )}

          {/* Precise numeric start / end */}
          <div
            className={`grid grid-cols-2 ${isLibraryMode ? 'sm:grid-cols-3' : 'sm:grid-cols-4'} gap-3 pt-2 border-t border-zinc-800/80 text-xs`}
          >
            <div>
              <label htmlFor="trim-start" className="block text-zinc-400 mb-1">
                {t('Start', 'Début')} ({formatTime(startS)})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => syncRegion(startS - 0.1, endS)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                  title="-0,1 s"
                >
                  −
                </button>
                <input
                  id="trim-start"
                  type="text"
                  inputMode="decimal"
                  value={startInput}
                  onChange={(e) => setStartInput(e.target.value)}
                  onBlur={commitStartInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      commitStartInput()
                    }
                  }}
                  className="w-full px-2 py-1.5 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100 text-center font-mono"
                />
                <button
                  type="button"
                  onClick={() => syncRegion(startS + 0.1, endS)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                  title="+0,1 s"
                >
                  +
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="trim-end" className="block text-zinc-400 mb-1">
                {t('End', 'Fin')} ({formatTime(endS)})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => syncRegion(startS, endS - 0.1)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                  title="-0,1 s"
                >
                  −
                </button>
                <input
                  id="trim-end"
                  type="text"
                  inputMode="decimal"
                  value={endInput}
                  onChange={(e) => setEndInput(e.target.value)}
                  onBlur={commitEndInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      commitEndInput()
                    }
                  }}
                  className="w-full px-2 py-1.5 rounded-lg bg-[#15171c] border border-zinc-700 text-zinc-100 text-center font-mono"
                />
                <button
                  type="button"
                  onClick={() => syncRegion(startS, endS + 0.1)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                  title="+0,1 s"
                >
                  +
                </button>
              </div>
            </div>
            {isLibraryMode ? (
              <div className="col-span-2 sm:col-span-1">
                <div className="text-zinc-400 mb-1">{t('Library status', 'Statut bibliothèque')}</div>
                <div className="px-2.5 py-1.5 rounded-lg bg-[#15171c] border border-zinc-800 font-medium text-zinc-200">
                  {hasSavedLibTrim && savedStart !== null && savedEnd !== null ? (
                    <span className="text-emerald-400">
                      ✓ {formatTime(savedStart)} → {formatTime(savedEnd)}
                    </span>
                  ) : (
                    <span className="text-zinc-400">{t('Not saved', 'Non sauvegardé')}</span>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div className="text-zinc-400 mb-1">{t('Estimated size (.trd)', 'Taille estimée (.trd)')}</div>
                  <div className="px-2.5 py-1.5 rounded-lg bg-[#15171c] border border-zinc-800 font-semibold text-amber-300">
                    {formatBytes(estBytes)}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400 mb-1">{t('Free space after clip', 'Espace libre après extrait')}</div>
                  <div
                    className={`px-2.5 py-1.5 rounded-lg bg-[#15171c] border border-zinc-800 font-semibold ${
                      projectedFree < 0 ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {formatBytes(projectedFree)}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Option to save start & stop time to user's personal library right on this selection screen */}
          {!isLibraryMode && (
            <div className="pt-2.5 border-t border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex items-start gap-2.5">
                <input
                  id={saveTrimCheckboxId}
                  type="checkbox"
                  checked={saveTrimToLibrary}
                  onChange={(e) => setSaveTrimToLibrary(e.target.checked)}
                  className="mt-0.5 shrink-0 cursor-pointer"
                />
                <div className="space-y-0.5">
                  <label
                    htmlFor={saveTrimCheckboxId}
                    className="font-medium text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {saveTrimToLibrary ? (
                      <BookmarkCheck className="w-3.5 h-3.5 text-amber-400" />
                    ) : (
                      <Bookmark className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    {t(
                      `Save start and end (${formatTime(startS)} → ${formatTime(endS)}) to my library`,
                      `Sauvegarder le début et la fin (${formatTime(startS)} → ${formatTime(endS)}) dans ma bibliothèque`
                    )}
                  </label>
                  <p className="text-[11px] text-zinc-400">
                    {hasSavedLibTrim && savedStart !== null && savedEnd !== null
                      ? t(
                          `Already saved in library: ${formatTime(savedStart)} → ${formatTime(savedEnd)}. Check to update when saving.`,
                          `Déjà mémorisé en bibliothèque : ${formatTime(savedStart)} → ${formatTime(savedEnd)}. Cochez pour mettre à jour lors de l'enregistrement.`
                        )
                      : t(
                          'Optional: automatically reuses this start and end next time you add this song to a project.',
                          'Optionnel : réutilise automatiquement ce début et cette fin la prochaine fois que vous ajoutez cette chanson à un projet.'
                        )}
                  </p>
                </div>
              </div>

              {hasSavedLibTrim && savedStart !== null && savedEnd !== null && (
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {differsFromSaved && (
                    <button
                      type="button"
                      onClick={() => syncRegion(savedStart, savedEnd)}
                      className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> {t('Restore', 'Rétablir')} ({formatTime(savedStart)}–{formatTime(savedEnd)})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={clearingLibTrim || saving || encoding}
                    onClick={clearSavedTrimFromProject}
                    className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-red-500/20 hover:text-red-300 text-zinc-400 text-[11px] inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    title={t(
                      'Clear the start and end saved in your library',
                      'Effacer le début et la fin mémorisés dans votre bibliothèque'
                    )}
                  >
                    <Trash2 className="w-3 h-3" /> {t('Clear from library', 'Effacer de la bibliothèque')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Encoding presets & loudness (project mode only) */}
        {!isLibraryMode && activeSong && project && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl bg-[#0e0f12] border border-zinc-800 p-4">
              <div className="space-y-2">
                <div className="text-xs font-medium text-zinc-300">
                  {t('Tritan TRD16 quality (24 kHz, 32 sub-bands 0xA9)', 'Qualité Tritan TRD16 (24 kHz, 32 sous-bandes 0xA9)')}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { br: 24 as const, label: t('Compact', 'Compact'), sub: '24 kbps' },
                      { br: 36 as const, label: t('Standard ★', 'Standard ★'), sub: '36 kbps' },
                      { br: 48 as const, label: t('High', 'Haute'), sub: '48 kbps' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.br}
                      type="button"
                      onClick={() => setBitrate(opt.br)}
                      className={`p-2 rounded-xl border text-center transition-colors cursor-pointer ${
                        bitrate === opt.br
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                          : 'bg-[#15171c] border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="text-[11px] opacity-80">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoNormalize}
                    onChange={(e) => setAutoNormalize(e.target.checked)}
                  />
                  {t('Automatic volume normalization (recommended for U1)', 'Normalisation automatique du volume (recommandé pour U1)')}
                </label>
                <div>
                  <div className="flex items-center justify-between text-xs text-zinc-400 mb-1">
                    <span className="inline-flex items-center gap-1">
                      <Volume2 className="w-3.5 h-3.5" /> {t('Manual gain adjustment', 'Ajustement gain manuel')}
                    </span>
                    <span className="font-mono text-zinc-200">{gainDb >= 0 ? `+${gainDb}` : gainDb} dB</span>
                  </div>
                  <input
                    type="range"
                    min={-8}
                    max={6}
                    step={0.5}
                    value={gainDb}
                    onChange={(e) => setGainDb(parseFloat(e.target.value))}
                    className="w-full"
                  />
                </div>
              </div>
            </div>

            {/* Tritan preview player */}
            <div className="rounded-xl bg-[#191c22] border border-zinc-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                  <Disc3 className="w-4 h-4 text-amber-400" />
                  {t('Real Vinyl player playback preview (Tritan TRD16)', 'Aperçu du rendu réel lecteur Vinyle (Tritan TRD16)')}
                </div>
                {activeSong.has_tritan_preview && !activeSong.encode_dirty ? (
                  <div className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {t('Encoded & bit-exact verified:', 'Encodé & vérifié bit-exact :')} {formatBytes(activeSong.trd_size_bytes)} •{' '}
                    {activeSong.encoded_duration_s} s
                    {activeSong.encode_stats?.max_G !== undefined && (
                      <span className="text-zinc-400 ml-1">
                        ({t('U1 gain:', 'gain U1 :')} {activeSong.encode_stats.min_G}–{activeSong.encode_stats.max_G})
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="text-[11px] text-zinc-400">
                    {t(
                      'Click "Encode & preview playback" to hear the exact chip audio.',
                      'Cliquez sur « Encoder & écouter le rendu » pour entendre exactement le son de la puce.'
                    )}
                  </div>
                )}
              </div>

              {activeSong.has_tritan_preview && (
                <audio
                  key={`${activeSong.id}-${tritanVersion}`}
                  controls
                  src={`/api/projects/${project.id}/songs/${activeSong.id}/audio/tritan?v=${tritanVersion}`}
                  className="h-9 max-w-full sm:w-72"
                />
              )}
            </div>
          </>
        )}

        {statusMsg && (
          <div
            role="status"
            aria-live="polite"
            className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs"
          >
            ✓ {statusMsg}
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
          >
            {t('Close', 'Fermer')}
          </button>

          {isLibraryMode ? (
            <>
              {hasSavedLibTrim && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => saveLibrarySong(false)}
                  className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-50 text-zinc-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t('Clear saved start/end', 'Effacer début/fin sauvegardés')}
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => saveLibrarySong(true)}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookmarkCheck className="w-3.5 h-3.5" />
                {saving ? t('Saving...', 'Enregistrement...') : t('Save start and end', 'Sauvegarder début et fin')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={saving || encoding}
                onClick={() => saveProjectSong(false)}
                className="px-4 py-2 rounded-xl bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Scissors className="w-3.5 h-3.5" />
                {saving ? t('Saving...', 'Enregistrement...') : t('Save trim', 'Enregistrer la découpe')}
              </button>
              <button
                type="button"
                disabled={saving || encoding || projectedFree < 0}
                onClick={() => saveProjectSong(true)}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${encoding ? 'animate-spin' : ''}`} />
                {encoding ? t('Encoding Tritan...', 'Encodage Tritan...') : t('Encode & preview playback', 'Encoder & écouter le rendu')}
              </button>
            </>
          )}
        </div>
      </div>
    </ModalDialog>
  )
}
