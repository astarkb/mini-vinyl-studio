import React, { useEffect, useRef, useState } from 'react'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import TimelinePlugin from 'wavesurfer.js/dist/plugins/timeline.esm.js'
import {
  CheckCircle2,
  Disc3,
  Focus,
  Headphones,
  Maximize2,
  Music,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
  Youtube,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { apiFetch, formatBytes, formatTime } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { FactorySongVersionOptions, FactoryVersionKey } from '../types'

interface FactoryOverridesStudioProps {
  overrides: FactorySongVersionOptions[]
  onUpdated: () => void
}

export const FactoryOverridesStudio: React.FC<FactoryOverridesStudioProps> = ({ overrides, onUpdated }) => {
  const { t } = useI18n()
  const variantLabel = (key: FactoryVersionKey): string => {
    if (key === 'censored') return t('Censored', 'Censurée')
    if (key === 'clean_radio') return t('Radio edit', 'Édition radio')
    return t('Uncensored', 'Non censurée')
  }
  const [selectedSongNum, setSelectedSongNum] = useState<number>(() => overrides[0]?.song_number ?? 2)
  const selectedSong = overrides.find((o) => o.song_number === selectedSongNum) || overrides[0] || null

  const defaultEditableVariant = (song: FactorySongVersionOptions | null): FactoryVersionKey => {
    if (!song) return 'uncensored'
    return song.factory_version === 'uncensored' ? 'clean_radio' : 'uncensored'
  }

  const [selectedVariant, setSelectedVariant] = useState<FactoryVersionKey>(() =>
    defaultEditableVariant(overrides[0] || null)
  )

  const activeVariantInfo = selectedSong ? selectedSong.variants[selectedVariant] : null
  const factoryDur = selectedSong?.factory_duration_s ?? 24.048
  const stockSlotBytes = selectedSong?.stock_slot_bytes ?? 103907

  const waveContainerRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const regionRef = useRef<any>(null)
  const factoryAudioRef = useRef<HTMLAudioElement>(null)
  const tritanAudioRef = useRef<HTMLAudioElement>(null)

  const [ytUrl, setYtUrl] = useState('')
  const [importing, setImporting] = useState(false)
  const [encoding, setEncoding] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const [sourceVer, setSourceVer] = useState(1)
  const [tritanVer, setTritanVer] = useState(1)
  const [waveReady, setWaveReady] = useState(false)
  const [isPlayingWave, setIsPlayingWave] = useState(false)
  const [isPlayingFactory, setIsPlayingFactory] = useState(false)
  const [zoomPx, setZoomPx] = useState(0)

  const [startS, setStartS] = useState<number>(activeVariantInfo?.trim_start_s ?? 0)
  const [endS, setEndS] = useState<number>(activeVariantInfo?.trim_end_s ?? factoryDur)
  const [startInput, setStartInput] = useState<string>(String(activeVariantInfo?.trim_start_s ?? 0))
  const [endInput, setEndInput] = useState<string>(String(activeVariantInfo?.trim_end_s ?? factoryDur))
  const [totalDur, setTotalDur] = useState<number>(activeVariantInfo?.source_duration_s ?? 0)
  const [autoNormalize, setAutoNormalize] = useState(true)
  const [gainDb, setGainDb] = useState(0)

  // Keep selectedSongNum valid if overrides load asynchronously
  useEffect(() => {
    if (overrides.length > 0 && !overrides.some((o) => o.song_number === selectedSongNum)) {
      const first = overrides[0]
      setSelectedSongNum(first.song_number)
      setSelectedVariant(defaultEditableVariant(first))
    }
  }, [overrides, selectedSongNum])

  const handleSelectSong = (song: FactorySongVersionOptions) => {
    factoryAudioRef.current?.pause()
    tritanAudioRef.current?.pause()
    wsRef.current?.pause()
    setSelectedSongNum(song.song_number)
    setSelectedVariant(defaultEditableVariant(song))
    setErr('')
    setMsg('')
  }

  useEffect(() => {
    if (!activeVariantInfo) return
    const nextStart = activeVariantInfo.trim_start_s ?? 0
    const nextEnd = activeVariantInfo.trim_end_s || factoryDur
    setTotalDur(activeVariantInfo.source_duration_s || 0)
    setStartS(nextStart)
    setEndS(nextEnd)
    setStartInput(String(nextStart))
    setEndInput(String(nextEnd))
  }, [
    selectedSong?.song_number,
    selectedVariant,
    activeVariantInfo?.source_available,
    activeVariantInfo?.source_label,
    activeVariantInfo?.trim_start_s,
    activeVariantInfo?.trim_end_s,
  ])

  // Initialize WaveSurfer whenever source audio is available for current song + variant
  useEffect(() => {
    if (!selectedSong || !activeVariantInfo?.source_available || !waveContainerRef.current) return
    setWaveReady(false)
    setIsPlayingWave(false)
    setZoomPx(0)
    setErr('')

    const regions = RegionsPlugin.create()
    const timeline = TimelinePlugin.create({
      height: 20,
      style: { fontSize: '10px', color: '#a1a1aa' },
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
      url: `/api/admin/overrides/${selectedSong.song_number}/${selectedVariant}/source-audio?v=${sourceVer}`,
      fetchParams: { credentials: 'include' },
      plugins: [regions, timeline],
    })
    wsRef.current = ws

    ws.on('ready', () => {
      setWaveReady(true)
      const dur = ws.getDuration() || activeVariantInfo.source_duration_s || factoryDur
      setTotalDur(dur)
      const initStart = Math.max(0, Math.min(activeVariantInfo.trim_start_s ?? 0, Math.max(0, dur - 1)))
      const initEnd = Math.max(initStart + 1, Math.min(activeVariantInfo.trim_end_s || initStart + factoryDur, dur))
      const reg = regions.addRegion({
        start: initStart,
        end: initEnd,
        color: 'rgba(229, 169, 60, 0.25)',
        drag: true,
        resize: true,
      })
      regionRef.current = reg
      const sVal = Number(initStart.toFixed(3))
      const eVal = Number(initEnd.toFixed(3))
      setStartS(sVal)
      setEndS(eVal)
      setStartInput(String(sVal))
      setEndInput(String(eVal))

      const onRegUpdate = () => {
        const rs = Number(reg.start.toFixed(3))
        const re = Number(reg.end.toFixed(3))
        setStartS(rs)
        setEndS(re)
        setStartInput(String(rs))
        setEndInput(String(re))
      }
      reg.on('update', onRegUpdate)
      reg.on('update-end', onRegUpdate)
    })

    ws.on('error', (e: any) => {
      setErr(t(`Error loading source audio: ${e?.message || String(e)}`, `Erreur chargement audio source : ${e?.message || String(e)}`))
    })
    ws.on('play', () => {
      factoryAudioRef.current?.pause()
      tritanAudioRef.current?.pause()
      setIsPlayingWave(true)
    })
    ws.on('pause', () => setIsPlayingWave(false))
    ws.on('finish', () => setIsPlayingWave(false))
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
  }, [selectedSong?.song_number, selectedVariant, activeVariantInfo?.source_available, sourceVer])

  const syncRegion = (newStart: number, newEnd: number) => {
    const dur = totalDur || 600
    const s = Number(Math.max(0, Math.min(newStart, Math.max(0, dur - 1))).toFixed(3))
    const e = Number(Math.max(s + 0.5, Math.min(newEnd, dur)).toFixed(3))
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

  const applyZoom = (targetPx: number, centerTime?: number) => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    const clamped = Math.max(0, Math.min(200, Math.round(targetPx)))
    setZoomPx(clamped)
    ws.zoom(clamped)
    if (clamped > 0 && waveContainerRef.current) {
      const mid = centerTime !== undefined ? centerTime : (startS + endS) / 2
      const viewportW = waveContainerRef.current.clientWidth || 720
      const visibleSec = viewportW / clamped
      const leftTime = Math.max(0, mid - visibleSec / 2)
      requestAnimationFrame(() => {
        try {
          ws.setScrollTime(leftTime)
        } catch {
          // ignore
        }
      })
    }
  }

  const zoomToSelection = () => {
    const viewportW = waveContainerRef.current?.clientWidth || 720
    const selDur = Math.max(1, endS - startS)
    const target = Math.max(12, Math.min(200, Math.round((viewportW * 0.72) / selDur)))
    applyZoom(target, (startS + endS) / 2)
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!waveReady || (!e.ctrlKey && !e.metaKey)) return
    e.preventDefault()
    const base = zoomPx === 0 ? 15 : zoomPx
    const next = e.deltaY < 0 ? Math.min(200, Math.round(base * 1.35)) : Math.max(0, Math.round(base / 1.35))
    applyZoom(next < 8 ? 0 : next, (startS + endS) / 2)
  }

  const playFactoryAt = (fromSec: number) => {
    wsRef.current?.pause()
    tritanAudioRef.current?.pause()
    const fa = factoryAudioRef.current
    if (!fa) return
    fa.currentTime = Math.max(0, fromSec)
    fa.play().catch(() => {})
  }

  const toggleFactoryPlay = () => {
    const fa = factoryAudioRef.current
    if (!fa) return
    if (!fa.paused) fa.pause()
    else playFactoryAt(0)
  }

  const toggleWavePlay = () => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    if (ws.isPlaying()) {
      ws.pause()
    } else {
      factoryAudioRef.current?.pause()
      tritanAudioRef.current?.pause()
      ws.setTime(startS)
      ws.play()
    }
  }

  const playWaveEnd = () => {
    const ws = wsRef.current
    if (!ws || !waveReady) return
    factoryAudioRef.current?.pause()
    tritanAudioRef.current?.pause()
    ws.setTime(Math.max(startS, endS - 3.0))
    ws.play()
  }

  const uploadSource = async (file: File | null) => {
    if (!file || !selectedSong) return
    setImporting(true)
    setErr('')
    setMsg('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      await apiFetch(`/api/admin/overrides/${selectedSong.song_number}/${selectedVariant}/source-upload`, {
        method: 'POST',
        body: fd,
      })
      setSourceVer((v) => v + 1)
      setMsg(
        t(
          `Source imported for #${String(selectedSong.song_number).padStart(2, '0')} (${variantLabel(selectedVariant)})! You can adjust start/end below or let me auto-align it.`,
          `Source importée pour #${String(selectedSong.song_number).padStart(2, '0')} (${variantLabel(selectedVariant)}) ! Vous pouvez caler le début/fin ci-dessous ou me laisser faire l'alignement automatique.`
        )
      )
      onUpdated()
    } catch (e: any) {
      setErr(e?.message || t('Error importing file', "Erreur d'importation du fichier"))
    } finally {
      setImporting(false)
    }
  }

  const importYoutubeSource = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ytUrl.trim() || !selectedSong) return
    setImporting(true)
    setErr('')
    setMsg('')
    try {
      await apiFetch(`/api/admin/overrides/${selectedSong.song_number}/${selectedVariant}/source-youtube`, {
        method: 'POST',
        body: JSON.stringify({ url: ytUrl.trim() }),
      })
      setYtUrl('')
      setSourceVer((v) => v + 1)
      setMsg(
        t(
          `YouTube track imported for #${String(selectedSong.song_number).padStart(2, '0')} (${variantLabel(selectedVariant)})!`,
          `Piste YouTube importée pour #${String(selectedSong.song_number).padStart(2, '0')} (${variantLabel(selectedVariant)}) !`
        )
      )
      onUpdated()
    } catch (e: any) {
      setErr(e?.message || t('Error during YouTube import', "Erreur lors de l'import YouTube"))
    } finally {
      setImporting(false)
    }
  }

  const handleEncodeInstall = async () => {
    if (!selectedSong) return
    setEncoding(true)
    setErr('')
    setMsg('')
    try {
      await apiFetch(`/api/admin/overrides/${selectedSong.song_number}/${selectedVariant}/encode`, {
        method: 'POST',
        body: JSON.stringify({
          start_s: startS,
          end_s: endS,
          bitrate_kbps: 36,
          auto_normalize: autoNormalize,
          gain_db: gainDb,
        }),
      })
      setTritanVer((v) => v + 1)
      setMsg(
        t(
          `"${variantLabel(selectedVariant)}" version of #${String(selectedSong.song_number).padStart(2, '0')} ${selectedSong.title} encoded and enabled!`,
          `Version « ${variantLabel(selectedVariant)} » de #${String(selectedSong.song_number).padStart(2, '0')} ${selectedSong.title} encodée et activée !`
        )
      )
      onUpdated()
    } catch (e: any) {
      setErr(e?.message || t('Tritan encoding error', "Erreur d'encodage Tritan"))
    } finally {
      setEncoding(false)
    }
  }

  const handleDeleteOverride = async () => {
    if (!selectedSong) return
    if (
      !window.confirm(
        t(
          `Delete the "${variantLabel(selectedVariant)}" version (and its source) for #${selectedSong.song_number} ${selectedSong.title}?`,
          `Supprimer la version « ${variantLabel(selectedVariant)} » (et sa source) pour #${selectedSong.song_number} ${selectedSong.title} ?`
        )
      )
    )
      return
    setErr('')
    setMsg('')
    try {
      await apiFetch(`/api/admin/overrides/${selectedSong.song_number}/${selectedVariant}`, { method: 'DELETE' })
      setMsg(t('Variant deleted.', 'Variante supprimée.'))
      onUpdated()
    } catch (e: any) {
      setErr(e?.message || t('Error while deleting', 'Erreur lors de la suppression'))
    }
  }

  if (!selectedSong) {
    return (
      <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 text-xs text-zinc-400">
        {t('Loading alternative tracks...', 'Chargement des pistes alternatives...')}
      </div>
    )
  }

  const clipDur = Math.max(0, endS - startS)

  return (
    <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-5">
      <div>
        <h3 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
          <Music className="w-4 h-4 text-amber-400" />
          {t(
            'Uncensored versions — Censored / radio edit factory tracks',
            "Versions non censurées — Pistes d'origine censurées / édition radio"
          )}
        </h3>
        <p className="text-xs text-zinc-400 mt-0.5">
          {t(
            'Select one of the 4 tracks (#02, #18 Censored • #20, #21 Radio edit) to upload its',
            'Sélectionnez une des 4 pistes (#02, #18 Censurées • #20, #21 Édition radio) pour téléverser sa version'
          )}{' '}
          <strong>{t('Uncensored', 'Non censurée')}</strong>{t(' version.', '.')}
        </p>
      </div>

      {/* Song selector grid (4 songs) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {overrides.map((song) => {
          const active = song.song_number === selectedSong.song_number
          const unc = song.variants.uncensored
          return (
            <button
              key={song.song_number}
              type="button"
              onClick={() => handleSelectSong(song)}
              className={`text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                active
                  ? 'bg-amber-500/15 border-amber-500/60'
                  : 'bg-[#0e0f12] border-zinc-800 hover:border-zinc-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-amber-300 font-semibold">
                  #{String(song.song_number).padStart(2, '0')}
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                  {t('Orig.:', 'Orig. :')} {song.factory_version_label}
                </span>
              </div>
              <div className="font-semibold text-xs text-zinc-100 truncate mt-1">{song.title}</div>
              <div className="text-[11px] text-zinc-400 truncate">{song.artist}</div>
              <div className="mt-2 flex flex-wrap gap-1">
                {unc?.available ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300">
                    {t('✓ Uncensored ready', '✓ Non censurée prête')}
                  </span>
                ) : unc?.source_available ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-300">
                    {t('Source uploaded', 'Source téléversée')}
                  </span>
                ) : (
                  <span className="text-[10px] text-zinc-500">{t('Uncensored missing', 'Non censurée manquante')}</span>
                )}
              </div>
            </button>
          )
        })}
      </div>

      {/* Selected song header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-zinc-200">
            #{String(selectedSong.song_number).padStart(2, '0')} {selectedSong.artist} — {selectedSong.title}
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded-lg bg-zinc-800 text-zinc-300">
            {t('ROM origin:', 'Origine ROM :')} {selectedSong.factory_version_label}
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 font-medium">
            {t('Option: Uncensored', 'Option : Non censurée')}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {activeVariantInfo?.available && (
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                activeVariantInfo.in_place_fit
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
              }`}
            >
              ✓ {t('Active', 'Active')} ({formatBytes(activeVariantInfo.size_bytes)} • {activeVariantInfo.duration_s} s
              {activeVariantInfo.in_place_fit ? t(' • in-place 8 MB', ' • sur place 8 Mo') : ''})
            </span>
          )}
          {(activeVariantInfo?.available || activeVariantInfo?.source_available) && (
            <button
              type="button"
              onClick={handleDeleteOverride}
              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-300 cursor-pointer"
              title={t('Delete this variant', 'Supprimer cette variante')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Step 1: Upload Source Audio (file or YouTube) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <label className="py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer">
          <Upload className="w-4 h-4" />
          {importing
            ? t('Uploading...', 'Téléversement...')
            : t(`Upload file (${variantLabel(selectedVariant)})`, `Téléverser fichier (${variantLabel(selectedVariant)})`)}
          <input
            type="file"
            accept="audio/*"
            className="sr-only"
            disabled={importing}
            onChange={(e) => {
              uploadSource(e.target.files?.[0] || null)
              e.target.value = ''
            }}
          />
        </label>

        <form onSubmit={importYoutubeSource} className="lg:col-span-2 flex gap-2">
          <input
            type="url"
            value={ytUrl}
            onChange={(e) => setYtUrl(e.target.value)}
            disabled={importing}
            placeholder={t(
              `Paste a YouTube / YouTube Music link for ${selectedSong.title} (${variantLabel(selectedVariant)})...`,
              `Coller un lien YouTube / YouTube Music pour ${selectedSong.title} (${variantLabel(selectedVariant)})...`
            )}
            className="flex-1 px-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100"
          />
          <button
            type="submit"
            disabled={importing || !ytUrl.trim()}
            className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-50 text-zinc-100 font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Youtube className="w-4 h-4 text-red-400" />
            {importing ? t('Downloading...', 'Téléchargement...') : t('Load YouTube', 'Charger YouTube')}
          </button>
        </form>
      </div>

      {activeVariantInfo?.source_available && (
        <div className="px-3.5 py-2 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs flex flex-wrap items-center justify-between gap-2">
          <span>
            {t('Saved source:', 'Source enregistrée :')} <strong className="font-mono">{activeVariantInfo.source_filename}</strong> (
            {formatTime(activeVariantInfo.source_duration_s)})
          </span>
          <span className="text-[11px] text-sky-300/80">
            {activeVariantInfo.available
              ? t('Already encoded — you can readjust below.', 'Déjà encodée — vous pouvez réajuster ci-dessous.')
              : t(
                  'Ready for start/end alignment (manual below or automatic via chat).',
                  'Prête pour le calage début/fin (manuel ci-dessous ou automatique via chat).'
                )}
          </span>
        </div>
      )}

      {/* A/B Quick Comparison Bar: Original Factory Track vs Installed Variant */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Headphones className="w-4 h-4 text-sky-400" />
              {t(
                `Version A — Player original (${selectedSong.factory_version_label})`,
                `Version A — Originale du lecteur (${selectedSong.factory_version_label})`
              )}
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              {factoryDur.toFixed(3)} s • {formatBytes(stockSlotBytes)}
            </span>
          </div>
          <audio
            key={`factory-${selectedSong.song_number}`}
            ref={factoryAudioRef}
            controls
            src={`/api/factory/songs/${selectedSong.song_number}/audio`}
            onPlay={() => {
              wsRef.current?.pause()
              tritanAudioRef.current?.pause()
              setIsPlayingFactory(true)
            }}
            onPause={() => setIsPlayingFactory(false)}
            onEnded={() => setIsPlayingFactory(false)}
            className="w-full h-9"
          />
          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={toggleFactoryPlay}
              className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              {isPlayingFactory ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlayingFactory ? t('Pause', 'Pause') : t('Original start', 'Début origine')}
            </button>
            <button
              type="button"
              onClick={() => playFactoryAt(Math.max(0, factoryDur - 3.0))}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
            >
              {t('Original end (-3 s)', 'Fin origine (-3 s)')}
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Disc3 className="w-4 h-4 text-amber-400" />
              {t(
                `Version B — Installed ${variantLabel(selectedVariant)} (Tritan output)`,
                `Version B — ${variantLabel(selectedVariant)} installée (rendu Tritan)`
              )}
            </div>
            {activeVariantInfo?.available && (
              <span className="text-[11px] font-mono text-emerald-400">
                {activeVariantInfo.duration_s} s • {formatBytes(activeVariantInfo.size_bytes)}
              </span>
            )}
          </div>
          {activeVariantInfo?.available ? (
            <audio
              key={`tritan-${selectedSong.song_number}-${selectedVariant}-${tritanVer}`}
              ref={tritanAudioRef}
              controls
              src={`/api/factory/songs/${selectedSong.song_number}/audio?variant=${selectedVariant}&v=${tritanVer}`}
              onPlay={() => {
                wsRef.current?.pause()
                factoryAudioRef.current?.pause()
              }}
              className="w-full h-9"
            />
          ) : (
            <div className="h-9 flex items-center text-xs text-zinc-500">
              {t(
                `No "${variantLabel(selectedVariant)}" version encoded yet for #${selectedSong.song_number}.`,
                `Aucune version « ${variantLabel(selectedVariant)} » encore encodée pour #${selectedSong.song_number}.`
              )}
            </div>
          )}
          <div className="text-[11px] text-zinc-400">
            {t(
              'Starting one player automatically pauses the other for A ↔ B comparison.',
              "Lancer l'un des lecteurs met automatiquement l'autre en pause pour comparer A ↔ B."
            )}
          </div>
        </div>
      </div>

      {/* Step 2: Interactive Waveform Trimmer with Zoom */}
      {activeVariantInfo?.source_available && (
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleWavePlay}
                disabled={!waveReady}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isPlayingWave ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isPlayingWave ? t('Pause', 'Pause') : t('Play my selection', 'Écouter ma sélection')}
              </button>
              <button
                type="button"
                onClick={playWaveEnd}
                disabled={!waveReady}
                className="px-2.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-xs cursor-pointer"
              >
                {t('Selection end (-3 s)', 'Fin sélection (-3 s)')}
              </button>
              <button
                type="button"
                onClick={() => syncRegion(startS, startS + factoryDur)}
                disabled={!waveReady}
                className="px-2.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 text-xs font-medium cursor-pointer"
              >
                {t(`Exact factory length (${factoryDur.toFixed(3)} s)`, `Durée usine exacte (${factoryDur.toFixed(3)} s)`)}
              </button>
            </div>
            <span className="text-xs text-zinc-400">
              {t('Selection:', 'Sélection :')} <strong className="text-amber-300">{clipDur.toFixed(3)} s</strong>
              {totalDur > 0 && ` / ${formatTime(totalDur)}`}
            </span>
          </div>

          {/* Zoom Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#15171c] border border-zinc-800 text-xs">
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
                onClick={() => applyZoom(Math.max(zoomPx, 90), startS)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
              >
                {t('Zoom start', 'Zoom début')}
              </button>
              <button
                type="button"
                disabled={!waveReady}
                onClick={() => applyZoom(Math.max(zoomPx, 90), endS)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
              >
                {t('Zoom end', 'Zoom fin')}
              </button>
              <button
                type="button"
                disabled={!waveReady || zoomPx === 0}
                onClick={() => applyZoom(0)}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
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
                aria-label={t('Zoom', 'Zoom')}
                min={0}
                max={200}
                step={5}
                disabled={!waveReady}
                value={zoomPx}
                onChange={(e) => applyZoom(parseInt(e.target.value, 10))}
                className="w-28"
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

          <div onWheel={handleWheel} className="w-full min-h-[138px]">
            <div ref={waveContainerRef} className="w-full" />
          </div>
          {!waveReady && (
            <div className="text-xs text-zinc-500 text-center py-2">
              {t('Loading waveform...', "Chargement de la forme d'onde...")}
            </div>
          )}

          {/* Fine start/end & gain controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-zinc-800 text-xs">
            <div>
              <label htmlFor="ov-wave-start" className="block text-zinc-400 mb-1">
                {t('Start', 'Début')} ({formatTime(startS)})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => syncRegion(startS - 0.1, endS)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                >
                  −
                </button>
                <input
                  id="ov-wave-start"
                  type="text"
                  inputMode="decimal"
                  value={startInput}
                  onChange={(e) => setStartInput(e.target.value)}
                  onBlur={commitStartInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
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
                >
                  +
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="ov-wave-end" className="block text-zinc-400 mb-1">
                {t('End', 'Fin')} ({formatTime(endS)})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => syncRegion(startS, endS - 0.1)}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                >
                  −
                </button>
                <input
                  id="ov-wave-end"
                  type="text"
                  inputMode="decimal"
                  value={endInput}
                  onChange={(e) => setEndInput(e.target.value)}
                  onBlur={commitEndInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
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
                >
                  +
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoNormalize}
                  onChange={(e) => setAutoNormalize(e.target.checked)}
                />
                {t('Auto U1 normalization', 'Normalisation auto U1')}
              </label>
              <div className="flex items-center gap-2">
                <Volume2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  type="range"
                  min={-8}
                  max={6}
                  step={0.5}
                  value={gainDb}
                  onChange={(e) => setGainDb(parseFloat(e.target.value))}
                  className="w-full"
                />
                <span className="font-mono text-zinc-300 w-12 text-right">
                  {gainDb >= 0 ? `+${gainDb}` : gainDb} dB
                </span>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={handleEncodeInstall}
              disabled={encoding || !waveReady}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${encoding ? 'animate-spin' : ''}`} />
              {encoding
                ? t('Encoding Tritan...', 'Encodage Tritan en cours...')
                : t(
                    `Encode & install (#${String(selectedSong.song_number).padStart(2, '0')} — ${variantLabel(selectedVariant)})`,
                    `Encoder & installer (#${String(selectedSong.song_number).padStart(2, '0')} — ${variantLabel(selectedVariant)})`
                  )}
            </button>
          </div>
        </div>
      )}

      {err && (
        <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
          {err}
        </div>
      )}
      {msg && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{msg}</span>
        </div>
      )}
    </div>
  )
}
