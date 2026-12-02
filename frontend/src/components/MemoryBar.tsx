import React from 'react'
import { AlertTriangle, Cpu, HardDrive } from 'lucide-react'
import { formatBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { ProjectFull } from '../types'

interface MemoryBarProps {
  project: ProjectFull
  liveExtraBytes?: number
  onChangeChip: (mb: 8 | 16) => void
}

export const MemoryBar: React.FC<MemoryBarProps> = ({
  project,
  liveExtraBytes = 0,
  onChangeChip,
}) => {
  const { t } = useI18n()
  const mem = project.memory
  const usedBytes = mem.used_bytes + liveExtraBytes
  const freeBytes = mem.chip_bytes - usedBytes
  const overCapacity = freeBytes < 0 || mem.total_songs > 251
  const pctFactory = Math.min(100, (mem.factory_bytes / mem.chip_bytes) * 100)
  const pctCustom = Math.min(
    100 - pctFactory,
    (Math.max(0, mem.custom_bytes + liveExtraBytes) / mem.chip_bytes) * 100
  )
  const remMin = Math.max(0, freeBytes / (((36 * 1000) / 8) * 1.015) / 60)

  return (
    <div className="sticky top-0 z-30 bg-[#12141a]/95 backdrop-blur border-b border-zinc-800">
      <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col lg:flex-row lg:items-center gap-3">
        {/* Chip selector */}
        <div className="flex items-center gap-1.5 bg-[#0e0f12] p-1 rounded-xl border border-zinc-800 shrink-0">
          <button
            type="button"
            onClick={() => onChangeChip(8)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              project.chip_size_mb === 8
                ? 'bg-zinc-800 text-zinc-100 border border-zinc-700'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            {t('8 MB (stock)', '8 Mo (origine)')}
          </button>
          <button
            type="button"
            onClick={() => onChangeChip(16)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              project.chip_size_mb === 16
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            {t('16 MB (W25Q128)', '16 Mo (W25Q128)')}
          </button>
        </div>

        {/* Real-time memory gauge */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="inline-flex items-center gap-1.5 text-zinc-300 font-medium">
              <HardDrive className="w-3.5 h-3.5 text-zinc-400" />
              {t('Flash memory:', 'Mémoire flash :')}{' '}
              <strong className={overCapacity ? 'text-red-400' : 'text-zinc-100'}>
                {formatBytes(usedBytes)} / {project.chip_size_mb}.00 {t('MB', 'Mo')}
              </strong>
              {mem.has_estimates && (
                <span className="text-[11px] text-zinc-500">
                  {t('(live estimate)', '(estimation en direct)')}
                </span>
              )}
            </span>
            <span className={`font-medium ${overCapacity ? 'text-red-400' : 'text-emerald-400'}`}>
              {overCapacity ? (
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {t('Over capacity by', 'Dépassement de')} {formatBytes(Math.abs(freeBytes))}
                </span>
              ) : (
                `${formatBytes(freeBytes)} ${t('free', 'libre')} (~${remMin.toFixed(1)} min @ 36 kbps)`
              )}
            </span>
          </div>
          <div
            className="h-2.5 w-full rounded-full bg-zinc-900 border border-zinc-800 overflow-hidden flex"
            role="progressbar"
            aria-valuenow={Math.min(100, Math.round((usedBytes / mem.chip_bytes) * 100))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('Flash memory usage', 'Utilisation de la mémoire flash')}
          >
            <div
              className="h-full bg-zinc-500 transition-all duration-200"
              style={{ width: `${pctFactory}%` }}
              title={`${t('45 stock songs', "45 chansons d'origine")} (${formatBytes(mem.factory_bytes)})`}
            />
            <div
              className={`h-full transition-all duration-200 ${
                overCapacity ? 'bg-red-500' : 'bg-amber-400'
              }`}
              style={{ width: `${Math.max(0, overCapacity ? 100 - pctFactory : pctCustom)}%` }}
              title={`${t('Custom songs', 'Chansons ajoutées')} (${formatBytes(mem.custom_bytes + liveExtraBytes)})`}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-zinc-500 mt-1">
            <span>
              45 {t('stock', 'usine')} ({formatBytes(mem.factory_bytes)}) + {mem.custom_song_count}{' '}
              {t('custom', 'perso')} ({formatBytes(mem.custom_bytes + liveExtraBytes)})
            </span>
            <span>
              {mem.total_songs} / 251 {t('tracks', 'pistes')}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
