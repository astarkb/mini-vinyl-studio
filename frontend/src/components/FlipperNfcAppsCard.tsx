import React, { useState } from 'react'
import { CheckCircle2, Disc3, Download, Radio, Tag, Terminal, Usb } from 'lucide-react'
import { apiFetchBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import {
  installFlipperNfcAppWebSerial,
  isWebSerialSupported,
  type FlipperCustomSongItem,
} from '../services/flipperWebSerial'

interface FlipperNfcAppsCardProps {
  customSongs?: FlipperCustomSongItem[]
  projectName?: string
}

export const FlipperNfcAppsCard: React.FC<FlipperNfcAppsCardProps> = ({
  customSongs = [],
  projectName,
}) => {
  const { lang, t } = useI18n()
  const [installing, setInstalling] = useState<'song_writer' | 'disc_reader' | null>(null)
  const [openOnFlipper, setOpenOnFlipper] = useState(true)
  const [percent, setPercent] = useState(0)
  const [phase, setPhase] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [error, setError] = useState('')
  const [doneApp, setDoneApp] = useState<'song_writer' | 'disc_reader' | null>(null)

  const supported = isWebSerialSupported()

  const handleInstall = async (appKind: 'song_writer' | 'disc_reader') => {
    setInstalling(appKind)
    setDoneApp(null)
    setError('')
    setPercent(0)
    const appTitle =
      appKind === 'song_writer'
        ? t('Write Song App (Mini Brands Writer)', 'Write Song App (Mini Brands Writer)')
        : t('Read Song App (Mini Brands Reader)', 'Read Song App (Mini Brands Reader)')
    setPhase(t(`Downloading ${appTitle}...`, `Téléchargement de ${appTitle}...`))
    setLogs([
      t(
        `Fetching ${appTitle} from server...`,
        `Récupération de ${appTitle} depuis le serveur...`
      ),
    ])

    try {
      const fapRes = await apiFetchBytes(`/api/flipper/apps/${appKind}`)
      const fapMd5 = fapRes.md5 || ''
      await installFlipperNfcAppWebSerial({
        appKind,
        fapBytes: fapRes.bytes,
        fapMd5,
        customSongs,
        openAfterInstall: openOnFlipper,
        lang,
        onProgress: (p) => {
          setPhase(p.phase)
          setPercent(p.percent)
          if (p.log) setLogs((prev) => [...prev, p.log!])
        },
      })
      setDoneApp(appKind)
    } catch (err: any) {
      if (err?.name !== 'NotFoundError' && err?.name !== 'AbortError') {
        setError(
          err?.message ||
            t(
              'Error installing NFC app onto Flipper Zero',
              'Erreur lors de l’installation de l’application NFC sur le Flipper Zero'
            )
        )
      } else {
        setPhase('')
        setPercent(0)
      }
    } finally {
      setInstalling(null)
    }
  }

  return (
    <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Radio className="w-4 h-4 text-amber-400" />
            {t('Flipper Zero NFC Disc Apps', 'Applications NFC Flipper Zero (Disques)')}
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            {t(
              `Install the NFC disc tools to Apps → NFC on your Flipper Zero. Includes all 45 factory songs plus ${customSongs.length} custom song(s)${projectName ? ` from "${projectName}"` : ''}.`,
              `Installez les outils NFC dans Apps → NFC sur votre Flipper Zero. Inclut les 45 chansons d’origine plus ${customSongs.length} chanson(s) personnalisée(s)${projectName ? ` du projet « ${projectName} »` : ''}.`
            )}
          </p>
        </div>

        {supported && (
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={openOnFlipper}
              onChange={(e) => setOpenOnFlipper(e.target.checked)}
            />
            <span>{t('Launch app after install', 'Ouvrir sur le Flipper après installation')}</span>
          </label>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Write Song App */}
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
              <Tag className="w-4 h-4 text-amber-400 shrink-0" />
              {t('Write Song App (Mini Brands Writer)', 'Application Write Song (Mini Brands Writer)')}
            </div>
            <p className="text-zinc-400 leading-relaxed">
              {t(
                `Pick any song (#1–#45 factory${customSongs.length > 0 ? ` + #46–#${45 + customSongs.length} custom` : ' + custom songs'}) right on the Flipper and tap a magic NTAG213 tag or Mini Brands disc to program its song number.`,
                `Choisissez n’importe quelle chanson (#1–#45 d’origine${customSongs.length > 0 ? ` + #46–#${45 + customSongs.length} personnalisées` : ' + chansons perso'}) sur le Flipper et approchez un tag NTAG213 ou un disque Mini Brands pour programmer son numéro.`
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {supported ? (
              <button
                type="button"
                disabled={installing !== null}
                onClick={() => handleInstall('song_writer')}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Usb className="w-3.5 h-3.5" />
                {installing === 'song_writer'
                  ? t('Installing...', 'Installation...')
                  : t('Install Write Song App', 'Installer Write Song App')}
              </button>
            ) : null}
            <a
              href="/api/flipper/apps/song_writer"
              className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              {t('.fap', '.fap')}
            </a>
          </div>
        </div>

        {/* Read Song App */}
        <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
              <Disc3 className="w-4 h-4 text-amber-400 shrink-0" />
              {t('Read Song App (Mini Brands Reader)', 'Application Read Song (Mini Brands Reader)')}
            </div>
            <p className="text-zinc-400 leading-relaxed">
              {t(
                'Hold any ZURU Mini Brands vinyl disc or custom NFC tag to the back of your Flipper Zero to immediately identify its song number, title, and artist.',
                'Approchez n’importe quel disque vinyle Mini Brands ou tag NFC personnalisé au dos du Flipper Zero pour afficher instantanément son numéro, son titre et son artiste.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {supported ? (
              <button
                type="button"
                disabled={installing !== null}
                onClick={() => handleInstall('disc_reader')}
                className="px-3.5 py-2 rounded-xl bg-zinc-100 hover:bg-white disabled:opacity-50 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Usb className="w-3.5 h-3.5" />
                {installing === 'disc_reader'
                  ? t('Installing...', 'Installation...')
                  : t('Install Read Song App', 'Installer Read Song App')}
              </button>
            ) : null}
            <a
              href="/api/flipper/apps/disc_reader"
              className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              {t('.fap', '.fap')}
            </a>
          </div>
        </div>
      </div>

      {!supported && (
        <div className="text-[11px] text-amber-300/90">
          {t(
            'Open this page in Chrome or Edge (localhost or HTTPS) for 1-click USB installation onto Flipper Zero, or download the .fap files above.',
            'Ouvrez cette page dans Chrome ou Edge (localhost ou HTTPS) pour l’installation USB en 1 clic sur le Flipper Zero, ou téléchargez les fichiers .fap ci-dessus.'
          )}
        </div>
      )}

      {(installing !== null || percent > 0) && (
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-300 flex items-center gap-1.5">
              {doneApp && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
              {phase}
            </span>
            <span className="font-mono text-amber-300">{percent}%</span>
          </div>
          <div className="h-2 rounded-full bg-zinc-900 border border-zinc-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${doneApp ? 'bg-emerald-400' : 'bg-amber-400'}`}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}

      {logs.length > 0 && (
        <div className="rounded-xl bg-black/70 border border-zinc-800 p-2.5 font-mono text-[11px] text-zinc-300 max-h-36 overflow-y-auto space-y-0.5">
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
    </div>
  )
}
