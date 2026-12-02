import React, { useEffect, useState } from 'react'
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  Usb,
  Users,
} from 'lucide-react'
import { apiFetch } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { AdminProjectItem, User } from '../types'
import { FactoryOverridesStudio } from './FactoryOverridesStudio'
import { FlipperFlashModal } from './FlipperFlashModal'

interface AdminPanelProps {
  currentUser: User
  onOpenProjectInStudio: (projectId: number) => void
  onUncensoredUpdated: () => void
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  currentUser,
  onOpenProjectInStudio,
  onUncensoredUpdated,
}) => {
  const { t } = useI18n()
  const [subTab, setSubTab] = useState<'orders' | 'users' | 'system'>('orders')
  const [orders, setOrders] = useState<AdminProjectItem[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [sysStatus, setSysStatus] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [uploadingSystemFile, setUploadingSystemFile] = useState<'rom' | 'fap' | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  // Flipper modal state
  const [flashTarget, setFlashTarget] = useState<{
    projectId: number
    projectName: string
    build: NonNullable<AdminProjectItem['latest_build']>
  } | null>(null)

  const loadAll = async () => {
    setLoading(true)
    setErr('')
    try {
      const [oRes, uRes, sRes] = await Promise.all([
        apiFetch<{ projects: AdminProjectItem[] }>('/api/admin/projects'),
        apiFetch<{ users: User[] }>('/api/admin/users'),
        apiFetch<any>('/api/admin/system-status'),
      ])
      setOrders(oRes.projects)
      setUsers(uRes.users)
      setSysStatus(sRes)
    } catch (e: any) {
      setErr(e?.message || t('Error loading admin data', 'Erreur de chargement admin'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadAll()
  }, [])

  const updateUser = async (uid: number, patch: { role?: string; can_flash_flipper?: boolean }) => {
    setErr('')
    try {
      await apiFetch(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify(patch) })
      loadAll()
    } catch (e: any) {
      setErr(e?.message || t('Unable to update this user', 'Impossible de modifier cet utilisateur'))
    }
  }

  const deleteUser = async (uid: number, uname: string) => {
    if (
      !window.confirm(
        t(
          `Delete account "${uname}" and all of its projects?`,
          `Supprimer le compte « ${uname} » et tous ses projets ?`
        )
      )
    )
      return
    setErr('')
    try {
      await apiFetch(`/api/admin/users/${uid}`, { method: 'DELETE' })
      loadAll()
    } catch (e: any) {
      setErr(e?.message || t('Delete error', 'Erreur suppression'))
    }
  }

  const updateOrderStatus = async (pid: number, status: string) => {
    try {
      await apiFetch(`/api/projects/${pid}`, { method: 'PATCH', body: JSON.stringify({ status }) })
      loadAll()
    } catch (e: any) {
      setErr(e?.message || t('Status update error', 'Erreur statut'))
    }
  }

  const buildOrderRom = async (pid: number) => {
    setErr('')
    setMsg('')
    try {
      await apiFetch(`/api/projects/${pid}/build`, { method: 'POST', body: JSON.stringify({}) })
      setMsg(t(`ROM generated for project #${pid}.`, `ROM générée pour le projet #${pid}.`))
      loadAll()
    } catch (e: any) {
      setErr(e?.message || t('ROM generation error', 'Erreur génération ROM'))
    }
  }

  const handleSystemUpload = async (kind: 'rom' | 'fap', file: File | null) => {
    if (!file) return
    setUploadingSystemFile(kind)
    setErr('')
    setMsg('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await apiFetch<{ system: any }>(`/api/admin/system/upload-${kind}`, {
        method: 'POST',
        body: fd,
      })
      setSysStatus(res.system)
      if (kind === 'rom') {
        onUncensoredUpdated()
        setMsg(
          t(
            'Stock 8 MB SPI flash dump (u2_dump_original.bin) uploaded and verified.',
            "Dump flash SPI 8 Mo d'origine (u2_dump_original.bin) téléversé et vérifié."
          )
        )
      } else {
        setMsg(
          t(
            'Flipper Zero app (u2_spi_patcher.fap) uploaded.',
            'Application Flipper Zero (u2_spi_patcher.fap) téléversée.'
          )
        )
      }
    } catch (e: any) {
      setErr(e?.message || t('Upload failed', 'Échec du téléversement'))
    } finally {
      setUploadingSystemFile(null)
    }
  }

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5 bg-[#15171c] p-1 rounded-xl border border-zinc-800">
          {(
            [
              { id: 'orders' as const, label: `${t('Projects', 'Projets')} (${orders.length})`, icon: Usb },
              { id: 'users' as const, label: `${t('Users', 'Utilisateurs')} (${users.length})`, icon: Users },
              {
                id: 'system' as const,
                label: t('Uncensored Versions & System', 'Versions non censurées & Système'),
                icon: Shield,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  subTab === tab.id ? 'bg-amber-500 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            )
          })}
        </div>
        <button
          type="button"
          onClick={loadAll}
          disabled={loading}
          className="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('Refresh', 'Actualiser')}
        </button>
      </div>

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

      {/* PROJECTS */}
      {subTab === 'orders' && (
        <div className="rounded-2xl bg-[#15171c] border border-zinc-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-800 bg-[#191c22] text-zinc-400">
                  <th className="py-3 px-4 font-medium">{t('User / Project', 'Utilisateur / Projet')}</th>
                  <th className="py-3 px-3 font-medium">{t('Chip & Tracks', 'Puce & Pistes')}</th>
                  <th className="py-3 px-3 font-medium">{t('Prints & Vinyls', 'Impressions & Vinyles')}</th>
                  <th className="py-3 px-3 font-medium">{t('Status', 'Statut')}</th>
                  <th className="py-3 px-4 font-medium text-right">
                    {t('Actions (ROM / Flipper / PDF)', 'Actions (ROM / Flipper / PDF)')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {orders.map((o) => (
                  <tr key={o.id} className="hover:bg-zinc-900/40">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-zinc-100">{o.name}</div>
                      <div className="text-[11px] text-zinc-400">
                        {o.owner_username} ({o.owner_email})
                      </div>
                      {o.notes && (
                        <div className="text-[11px] text-amber-300/90 mt-0.5">
                          {t(`"${o.notes}"`, `« ${o.notes} »`)}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                            o.touches_memory_chip
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {o.touches_memory_chip
                            ? t(`${o.chip_size_mb} MB Chip`, `Puce ${o.chip_size_mb} Mo`)
                            : t('NFC Vinyls only', 'Vinyles NFC seul.')}
                        </span>
                        {o.touches_memory_chip && <span className="text-zinc-400">({o.memory_percent}%)</span>}
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-0.5">
                        +{o.custom_song_count} {t('song(s)', 'chanson(s)')}
                        {o.factory_overrides && Object.keys(o.factory_overrides).length > 0
                          ? ` • ${Object.entries(o.factory_overrides)
                              .map(
                                ([num, v]) =>
                                  `#${String(num).padStart(2, '0')} ${
                                    v === 'uncensored'
                                      ? t('Uncensored', 'Non censurée')
                                      : v === 'clean_radio'
                                        ? t('Radio', 'Radio')
                                        : t('Censored', 'Censurée')
                                  }`
                              )
                              .join(', ')}`
                          : o.use_uncensored_not_like_us
                            ? ` • #18 ${t('Uncensored', 'Non censurée')}`
                            : ''}
                      </div>
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="text-zinc-200">
                        {o.total_vinyls_to_write} {t('NFC vinyl(s)', 'vinyle(s) NFC')} • {o.total_prints}{' '}
                        {t('print(s)', 'impr.')}
                      </div>
                    </td>
                    <td className="py-3.5 px-3">
                      <select
                        aria-label={t(`Status of ${o.name}`, `Statut de ${o.name}`)}
                        value={o.status}
                        onChange={(e) => updateOrderStatus(o.id, e.target.value)}
                        className="px-2 py-1 rounded-lg bg-[#0e0f12] border border-zinc-700 text-zinc-100 text-xs"
                      >
                        <option value="draft">{t('Draft', 'Brouillon')}</option>
                        <option value="flashed">{t('Flashed', 'Flashé')}</option>
                        <option value="completed">{t('Completed', 'Terminé')}</option>
                      </select>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenProjectInStudio(o.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                          title={t('Open this project in Studio', 'Ouvrir ce projet dans le Studio')}
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> {t('Open', 'Ouvrir')}
                        </button>
                        <button
                          type="button"
                          onClick={() => buildOrderRom(o.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-700 hover:bg-zinc-600 text-zinc-100 cursor-pointer"
                          title={t(
                            'Generate or rebuild the .bin ROM file and U2PT patch',
                            'Générer ou reconstruire le fichier ROM .bin et le patch U2PT'
                          )}
                        >
                          {o.latest_build ? t('Rebuild .bin', 'Reconstruire .bin') : t('Generate .bin', 'Générer .bin')}
                        </button>
                        {o.latest_build && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setFlashTarget({ projectId: o.id, projectName: o.name, build: o.latest_build! })
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Usb className="w-3.5 h-3.5" /> Flipper
                            </button>
                            <a
                              href={`/api/projects/${o.id}/builds/${o.latest_build.id}/download/rom`}
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1"
                              title={t(
                                'Download full .bin image (SPI programmer)',
                                "Télécharger l'image complète .bin (programmateur SPI)"
                              )}
                            >
                              <Download className="w-3.5 h-3.5" /> .bin
                            </a>
                            <a
                              href={`/api/projects/${o.id}/builds/${o.latest_build.id}/download/nfc_zip`}
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1"
                              title={t('Download .nfc files for Flipper', 'Télécharger les fichiers .nfc pour Flipper')}
                            >
                              <Download className="w-3.5 h-3.5" /> .nfc
                            </a>
                          </>
                        )}
                        {o.total_prints > 0 && (
                          <>
                            <a
                              href={`/api/projects/${o.id}/printables/sleeves.pdf`}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1"
                            >
                              <Printer className="w-3.5 h-3.5" /> {t('Sleeves', 'Pochettes')}
                            </a>
                            <a
                              href={`/api/projects/${o.id}/printables/labels.pdf`}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1"
                            >
                              <Printer className="w-3.5 h-3.5" /> {t('Stickers', 'Collants')}
                            </a>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* USERS & PERMISSIONS */}
      {subTab === 'users' && (
        <div className="rounded-2xl bg-[#15171c] border border-zinc-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-800 bg-[#191c22] text-zinc-400">
                  <th className="py-3 px-4 font-medium">{t('User', 'Utilisateur')}</th>
                  <th className="py-3 px-3 font-medium">{t('Projects', 'Projets')}</th>
                  <th className="py-3 px-3 font-medium">{t('Role', 'Rôle')}</th>
                  <th className="py-3 px-3 font-medium">{t('Flipper Zero Flash Access', 'Accès Flash Flipper Zero')}</th>
                  <th className="py-3 px-4 font-medium text-right">{t('Actions', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-zinc-900/40">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-zinc-100">
                        {u.username}{' '}
                        {u.id === currentUser.id && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 ml-1">
                            {t('You', 'Vous')}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400">{u.email}</div>
                    </td>
                    <td className="py-3 px-3 text-zinc-300">{u.project_count ?? 0}</td>
                    <td className="py-3 px-3">
                      <select
                        aria-label={t(`Role of ${u.username}`, `Rôle de ${u.username}`)}
                        value={u.role}
                        onChange={(e) => updateUser(u.id, { role: e.target.value })}
                        className="px-2.5 py-1 rounded-lg bg-[#0e0f12] border border-zinc-700 text-zinc-100"
                      >
                        <option value="user">{t('Standard user', 'Utilisateur standard')}</option>
                        <option value="admin">{t('Administrator', 'Administrateur')}</option>
                      </select>
                    </td>
                    <td className="py-3 px-3">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={u.can_flash_flipper}
                          disabled={u.role === 'admin'}
                          onChange={(e) => updateUser(u.id, { can_flash_flipper: e.target.checked })}
                        />
                        <span className={u.can_flash_flipper ? 'text-emerald-400' : 'text-zinc-500'}>
                          {u.role === 'admin'
                            ? t('Always enabled (Admin)', 'Toujours actif (Admin)')
                            : u.can_flash_flipper
                              ? t('Allowed', 'Autorisé')
                              : t('Disabled', 'Désactivé')}
                        </span>
                      </label>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => deleteUser(u.id, u.username)}
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                          title={t('Delete this user', 'Supprimer cet utilisateur')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* FACTORY ALTERNATIVE VERSIONS & SYSTEM STATUS */}
      {subTab === 'system' && (
        <div className="space-y-6">
          <FactoryOverridesStudio
            overrides={sysStatus?.factory_overrides || []}
            onUpdated={() => {
              onUncensoredUpdated()
              loadAll()
            }}
          />

          <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-400" />
              {t('Server Status & Native Tools', 'État du serveur & outils natifs')}
            </h3>
            {sysStatus && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-zinc-400">{t('Factory SPI Dump (8 MB)', "Dump SPI d'origine (8 Mo)")}</div>
                    <div className={sysStatus.factory_rom.available ? 'text-emerald-400 font-medium mt-0.5' : 'text-red-400 mt-0.5'}>
                      {sysStatus.factory_rom.available ? t('✓ Detected', '✓ Détecté') : t('✗ Missing', '✗ Manquant')}
                    </div>
                  </div>
                  <label className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      {uploadingSystemFile === 'rom'
                        ? t('Uploading...', 'Envoi...')
                        : t('Upload .bin', 'Importer .bin')}
                    </span>
                    <input
                      type="file"
                      name="factory_rom"
                      accept=".bin,application/octet-stream"
                      className="sr-only"
                      disabled={uploadingSystemFile !== null}
                      onChange={(e) => {
                        handleSystemUpload('rom', e.target.files?.[0] || null)
                        e.target.value = ''
                      }}
                    />
                  </label>
                </div>
                <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-zinc-400">{t('Flipper App (.fap)', 'Application Flipper (.fap)')}</div>
                    <div className={sysStatus.flipper_fap.available ? 'text-emerald-400 font-medium mt-0.5' : 'text-amber-300 mt-0.5'}>
                      {sysStatus.flipper_fap.available ? t('✓ Detected', '✓ Détecté') : t('Not found', 'Non trouvé')}
                    </div>
                  </div>
                  <label className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      {uploadingSystemFile === 'fap'
                        ? t('Uploading...', 'Envoi...')
                        : t('Upload .fap', 'Importer .fap')}
                    </span>
                    <input
                      type="file"
                      name="flipper_fap"
                      accept=".fap,application/octet-stream"
                      className="sr-only"
                      disabled={uploadingSystemFile !== null}
                      onChange={(e) => {
                        handleSystemUpload('fap', e.target.files?.[0] || null)
                        e.target.value = ''
                      }}
                    />
                  </label>
                </div>
                <div className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800 flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{t('Audio tools', 'Outils audio')}</span>
                  <span className="font-mono text-zinc-200">
                    ffmpeg:{sysStatus.tools.ffmpeg ? '✓' : '✗'} • lame:{sysStatus.tools.lame ? '✓' : '✗'} • yt-dlp:
                    {sysStatus.tools.yt_dlp ? '✓' : '✗'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <FlipperFlashModal
        open={Boolean(flashTarget)}
        projectId={flashTarget?.projectId || 0}
        projectName={flashTarget?.projectName || ''}
        build={flashTarget?.build || null}
        onClose={() => setFlashTarget(null)}
        onMarkedFlashed={() => loadAll()}
      />
    </div>
  )
}
