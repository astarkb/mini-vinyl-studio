import React, { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  HardDrive,
  Lock,
  Music,
  Printer,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  Usb,
  Users,
} from 'lucide-react'
import { apiFetch, formatBytes } from '../api'
import { useI18n } from '../i18n/I18nContext'
import type { AdminProjectItem, User } from '../types'
import { FactoryOverridesStudio } from './FactoryOverridesStudio'
import { FlipperBackupModal } from './FlipperBackupModal'
import { FlipperFlashModal } from './FlipperFlashModal'
import { FlipperNfcAppsCard } from './FlipperNfcAppsCard'

export type AdminSubTab = 'orders' | 'users' | 'backup' | 'overrides' | 'system'

interface AdminPanelProps {
  currentUser: User
  initialSubTab?: AdminSubTab
  onOpenProjectInStudio: (projectId: number) => void
  onUncensoredUpdated: () => void
  onSystemRomUpdated?: () => void
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  currentUser,
  initialSubTab = 'orders',
  onOpenProjectInStudio,
  onUncensoredUpdated,
  onSystemRomUpdated,
}) => {
  const { t } = useI18n()
  const [subTab, setSubTab] = useState<AdminSubTab>(initialSubTab)
  const [orders, setOrders] = useState<AdminProjectItem[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [sysStatus, setSysStatus] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [uploadingSystemFile, setUploadingSystemFile] = useState<'rom' | 'fap' | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  // Flipper modal state
  const [backupModalOpen, setBackupModalOpen] = useState(false)
  const [flashTarget, setFlashTarget] = useState<{
    projectId: number
    projectName: string
    build: NonNullable<AdminProjectItem['latest_build']>
  } | null>(null)

  useEffect(() => {
    setSubTab(initialSubTab)
  }, [initialSubTab])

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
        onSystemRomUpdated?.()
        setMsg(
          t(
            'Stock 8 MB memory chip backup (u2_dump_original.bin) uploaded and verified. Flipper Zero flashing is now unlocked.',
            "Sauvegarde 8 Mo de la puce mémoire (u2_dump_original.bin) téléversée et vérifiée. Le flash Flipper Zero est maintenant déverrouillé."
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

  const hasChipBackup = Boolean(sysStatus?.factory_rom?.available)
  const backupChecked = sysStatus !== null

  const tabs: Array<{ id: AdminSubTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: boolean }> = [
    { id: 'orders', label: `${t('Projects', 'Projets')} (${orders.length})`, icon: Usb },
    { id: 'users', label: `${t('Users', 'Utilisateurs')} (${users.length})`, icon: Users },
    {
      id: 'backup',
      label: t('Chip Backup', 'Sauvegarde puce'),
      icon: HardDrive,
      badge: backupChecked && !hasChipBackup,
    },
    { id: 'overrides', label: t('Uncensored Versions', 'Versions non censurées'), icon: Music },
    { id: 'system', label: t('System', 'Système'), icon: Shield },
  ]

  const selectTab = (id: AdminSubTab, focus = false) => {
    setSubTab(id)
    const btn = tabRefs.current[id]
    if (btn) {
      if (focus) btn.focus()
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((item) => item.id === subTab)
    if (idx < 0) return
    let nextIdx = -1
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = tabs.length - 1
    if (nextIdx >= 0) {
      e.preventDefault()
      selectTab(tabs[nextIdx].id, true)
    }
  }

  return (
    <div className="space-y-5">
      {/* Sub-navigation: single scrollable row tablist */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t('Admin sections', 'Sections administration')}
          onKeyDown={handleTabKeyDown}
          className="flex flex-nowrap overflow-x-auto max-w-full gap-1 bg-[#15171c] p-1 rounded-xl border border-zinc-800"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon
            const selected = subTab === tab.id
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el
                }}
                id={`admin-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(tab.id)}
                className={`relative shrink-0 px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
                  selected
                    ? 'bg-zinc-800 text-amber-300 border-amber-400'
                    : 'text-zinc-400 hover:text-zinc-100 border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {tab.badge && (
                  <span
                    className="w-2 h-2 rounded-full bg-red-400 shrink-0"
                    title={t('Chip backup missing', 'Sauvegarde puce manquante')}
                  />
                )}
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
        <div role="status" className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{msg}</span>
        </div>
      )}

      {/* PROJECTS */}
      {subTab === 'orders' && (
        <div role="tabpanel" aria-labelledby="admin-tab-orders" className="space-y-4">
          {backupChecked && !hasChipBackup && (
            <div
              role="alert"
              className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-start gap-2.5 text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  {t(
                    'No stock 8 MB memory chip backup uploaded yet. ROM building will fail and Flipper Zero flashing/erasing is disabled until a backup is uploaded.',
                    "Aucune sauvegarde 8 Mo de la puce mémoire n'est téléversée. La génération ROM échouera et le flash/effacement Flipper Zero est désactivé tant qu'une sauvegarde n'est pas enregistrée."
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setBackupModalOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Usb className="w-3.5 h-3.5" />
                  {t('Pull from Flipper', 'Récupérer du Flipper')}
                </button>
                <button
                  type="button"
                  onClick={() => selectTab('backup')}
                  className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5 text-amber-400" />
                  {t('Go to Chip Backup', 'Aller à Sauvegarde puce')}
                </button>
              </div>
            </div>
          )}

          <div className="rounded-2xl bg-[#15171c] border border-zinc-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 bg-[#191c22] text-zinc-400">
                    <th className="py-3 px-4 font-medium">{t('User / Project', 'Utilisateur / Projet')}</th>
                    <th className="py-3 px-3 font-medium">{t('Chip & Tracks', 'Puce & Pistes')}</th>
                    <th className="py-3 px-3 font-medium">{t('Prints', 'Impressions')}</th>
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
                              : t('Printables only', 'Imprimables seul.')}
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
                          {o.total_prints} {t('print(s)', 'impr.')}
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
                                disabled={!hasChipBackup}
                                onClick={() =>
                                  setFlashTarget({ projectId: o.id, projectName: o.name, build: o.latest_build! })
                                }
                                title={
                                  !hasChipBackup
                                    ? t(
                                        'Upload a stock 8 MB chip backup in Chip Backup tab first to unlock Flipper flashing',
                                        "Téléversez d'abord la sauvegarde 8 Mo dans l'onglet Sauvegarde puce pour déverrouiller Flipper"
                                      )
                                    : undefined
                                }
                                className={`px-2.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1 ${
                                  hasChipBackup
                                    ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950 cursor-pointer'
                                    : 'bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed'
                                }`}
                              >
                                {hasChipBackup ? <Usb className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />} Flipper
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
        </div>
      )}

      {/* USERS & PERMISSIONS */}
      {subTab === 'users' && (
        <div
          role="tabpanel"
          aria-labelledby="admin-tab-users"
          className="rounded-2xl bg-[#15171c] border border-zinc-800 overflow-hidden"
        >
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

      {/* DEDICATED MEMORY CHIP BACKUP TAB */}
      {subTab === 'backup' && (
        <div
          role="tabpanel"
          aria-labelledby="admin-tab-backup"
          className="rounded-2xl bg-[#15171c] border border-zinc-800 p-6 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-amber-400" />
                {t('Memory Chip Backup (Stock 8 MB SPI Dump)', 'Sauvegarde de la puce mémoire (Dump SPI 8 Mo d’origine)')}
              </h2>
              <p className="text-xs text-zinc-400 max-w-2xl">
                {t(
                  'Upload a verified backup of your stock 8 MB SPI flash memory chip (u2_dump_original.bin). Erasing or flashing the chip with Flipper Zero is locked until a valid backup is saved here so you can always restore your player.',
                  "Téléversez une sauvegarde vérifiée de votre puce mémoire flash SPI 8 Mo d'origine (u2_dump_original.bin). L'effacement et le flash de la puce via Flipper Zero restent verrouillés tant qu'une sauvegarde valide n'est pas enregistrée ici afin que vous puissiez toujours restaurer votre lecteur."
                )}
              </p>
            </div>

            {backupChecked && (
              <span
                className={`px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border ${
                  hasChipBackup
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-red-500/15 border-red-500/40 text-red-300'
                }`}
              >
                {hasChipBackup ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {t('Backup verified • Flipper unlocked', 'Sauvegarde vérifiée • Flipper déverrouillé')}
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    {t('Backup required • Flipper locked', 'Sauvegarde requise • Flipper verrouillé')}
                  </>
                )}
              </span>
            )}
          </div>

          <div className="rounded-xl bg-[#0e0f12] border border-zinc-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 text-xs">
              <div className="font-semibold text-zinc-100">
                {hasChipBackup
                  ? t('Stock 8 MB chip backup saved', 'Sauvegarde puce 8 Mo enregistrée')
                  : t('No stock chip backup uploaded yet', 'Aucune sauvegarde de puce téléversée')}
              </div>
              {hasChipBackup ? (
                <div className="text-zinc-400 space-y-0.5">
                  <div>
                    {t('File:', 'Fichier :')}{' '}
                    <code className="text-zinc-200">{sysStatus.factory_rom.filename || 'u2_dump_original.bin'}</code>
                    {sysStatus.factory_rom.size_bytes > 0 && (
                      <span className="ml-2 text-zinc-500">({formatBytes(sysStatus.factory_rom.size_bytes)})</span>
                    )}
                  </div>
                  <div className="text-emerald-400/90">
                    {t(
                      '47 stock tracks verified — factory audio previews, ROM building, and Flipper Zero flashing are ready.',
                      '47 pistes d’origine vérifiées — écoutes d’origine, génération ROM et flash Flipper Zero disponibles.'
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-zinc-400">
                  {t(
                    'Expected file: exact 8 MB (8,388,608 bytes) binary dump read from the player’s stock SPI memory chip.',
                    'Fichier attendu : dump binaire exact de 8 Mo (8 388 608 octets) lu depuis la puce mémoire SPI d’origine du lecteur.'
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {hasChipBackup && (
                <a
                  href="/api/admin/system/download-rom"
                  className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-2"
                >
                  <Download className="w-4 h-4 text-amber-400" />
                  {t('Download backup (.bin)', 'Télécharger la sauvegarde (.bin)')}
                </a>
              )}
              <button
                type="button"
                onClick={() => setBackupModalOpen(true)}
                disabled={uploadingSystemFile !== null}
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Usb className="w-4 h-4" />
                {hasChipBackup
                  ? t('Pull from Flipper (USB)', 'Récupérer du Flipper (USB)')
                  : t('Connect Flipper & Pull Backup', 'Connecter le Flipper & récupérer')}
              </button>
              <label className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-2 cursor-pointer">
                <Upload className="w-4 h-4 text-amber-400" />
                <span>
                  {uploadingSystemFile === 'rom'
                    ? t('Uploading & verifying...', 'Envoi & vérification...')
                    : hasChipBackup
                      ? t('Upload .bin manually', 'Importer .bin manuellement')
                      : t('Upload .bin file', 'Téléverser un fichier .bin')}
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
          </div>

          <div className="rounded-xl bg-[#191c22] border border-zinc-800/80 p-4 text-xs text-zinc-400 space-y-1.5">
            <div className="font-semibold text-zinc-200">
              {t('Safety guard before erasing or flashing the chip', 'Sécurité avant effacement ou flash de la puce')}
            </div>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                {t(
                  'Always read and back up the original 8 MB SPI memory chip first before erasing or writing custom audio.',
                  "Lisez et sauvegardez toujours la puce mémoire SPI 8 Mo d'origine avant d'effacer ou d'écrire de l'audio personnalisé."
                )}
              </li>
              <li>
                {t(
                  'Flipper Zero flashing remains disabled across the app until a valid 8 MB backup passes header verification here.',
                  "Le flash Flipper Zero reste désactivé partout dans l'application tant qu'une sauvegarde 8 Mo valide n'est pas vérifiée ici."
                )}
              </li>
            </ul>
          </div>
        </div>
      )}

      {/* UNCENSORED / ALTERNATIVE FACTORY VERSIONS */}
      {subTab === 'overrides' && (
        <div role="tabpanel" aria-labelledby="admin-tab-overrides">
          <FactoryOverridesStudio
            overrides={sysStatus?.factory_overrides || []}
            onUpdated={() => {
              onUncensoredUpdated()
              loadAll()
            }}
          />
        </div>
      )}

      {/* SYSTEM STATUS & TOOLS */}
      {subTab === 'system' && (
        <div
          role="tabpanel"
          aria-labelledby="admin-tab-system"
          className="space-y-4"
        >
          <div className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-400" />
              {t('Server Status & Native Tools', 'État du serveur & outils natifs')}
            </h2>
            {sysStatus && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-[#0e0f12] border border-zinc-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-zinc-400">{t('Flipper SPI App (.fap)', 'Application SPI Flipper (.fap)')}</div>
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
                <div className="p-3.5 rounded-xl bg-[#0e0f12] border border-zinc-800 flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{t('Audio tools', 'Outils audio')}</span>
                  <span className="font-mono text-zinc-200">
                    ffmpeg:{sysStatus.tools.ffmpeg ? '✓' : '✗'} • lame:{sysStatus.tools.lame ? '✓' : '✗'} • yt-dlp:
                    {sysStatus.tools.yt_dlp ? '✓' : '✗'}
                  </span>
                </div>
              </div>
            )}
          </div>

          <FlipperNfcAppsCard />
        </div>
      )}

      <FlipperBackupModal
        open={backupModalOpen}
        hasExistingBackup={hasChipBackup}
        onClose={() => setBackupModalOpen(false)}
        onBackupSaved={(system) => {
          if (system) setSysStatus(system)
          else loadAll()
          onUncensoredUpdated()
          onSystemRomUpdated?.()
          setMsg(
            t(
              'Stock 8 MB memory chip backup pulled from Flipper Zero and verified. Flipper Zero flashing is now unlocked.',
              'Sauvegarde 8 Mo récupérée depuis le Flipper Zero et vérifiée. Le flash Flipper Zero est maintenant déverrouillé.'
            )
          )
        }}
      />

      <FlipperFlashModal
        open={Boolean(flashTarget)}
        projectId={flashTarget?.projectId || 0}
        projectName={flashTarget?.projectName || ''}
        factoryRomAvailable={hasChipBackup}
        onOpenChipBackup={() => {
          setFlashTarget(null)
          selectTab('backup')
          setBackupModalOpen(true)
        }}
        build={flashTarget?.build || null}
        onClose={() => setFlashTarget(null)}
        onMarkedFlashed={() => loadAll()}
      />
    </div>
  )
}
