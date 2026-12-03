import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  BookmarkCheck,
  Check,
  Cpu,
  Disc3,
  FolderPlus,
  Library,
  Lock,
  LogOut,
  Music,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  Radio,
  Scissors,
  Search,
  Shield,
  Trash2,
  Upload,
  Youtube,
} from 'lucide-react'
import { apiFetch, formatBytes, formatTime } from './api'
import { AdminPanel, type AdminSubTab } from './components/AdminPanel'
import {
  ArtworkLabelModal,
  customToArtworkTarget,
  factoryToArtworkTarget,
  libraryToArtworkTarget,
  type ArtworkTarget,
} from './components/ArtworkLabelModal'
import { AuthScreen } from './components/AuthScreen'
import { FlipperNfcAppsCard } from './components/FlipperNfcAppsCard'
import { MemoryBar } from './components/MemoryBar'
import { ModalDialog } from './components/ModalDialog'
import { PrintablesPanel } from './components/PrintablesPanel'
import { QuantityStepper } from './components/QuantityStepper'
import { RomExportPanel } from './components/RomExportPanel'
import { TrimmerModal } from './components/TrimmerModal'
import { UserLibraryPanel } from './components/UserLibraryPanel'
import { LanguageSwitcher, useI18n } from './i18n/I18nContext'
import type {
  CustomSong,
  FactorySong,
  FactoryVersionKey,
  LibrarySong,
  ProjectFull,
  ProjectListItem,
  User,
} from './types'

type NavTab = 'studio' | 'library' | 'printables' | 'rom' | 'admin'

export function App() {
  const { t } = useI18n()
  const [authLoading, setAuthLoading] = useState(true)
  const [needsSetup, setNeedsSetup] = useState(false)
  const [allowRegistration, setAllowRegistration] = useState(true)
  const [user, setUser] = useState<User | null>(null)

  const [tab, setTab] = useState<NavTab>('studio')
  const [adminSubTab, setAdminSubTab] = useState<AdminSubTab>('orders')
  const [factorySongs, setFactorySongs] = useState<FactorySong[]>([])
  const [labelPresets, setLabelPresets] = useState<Array<{ slug: string; name: string }>>([])
  const [labelStyles, setLabelStyles] = useState<Array<{ id: string; name: string }>>([])

  const [projectList, setProjectList] = useState<ProjectListItem[]>([])
  const [project, setProject] = useState<ProjectFull | null>(null)
  const projectRef = useRef<ProjectFull | null>(null)
  projectRef.current = project
  const printSaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const [librarySongs, setLibrarySongs] = useState<LibrarySong[]>([])

  // Search / filters
  const [factorySearch, setFactorySearch] = useState('')
  const [onlyCheckedFactory, setOnlyCheckedFactory] = useState(false)

  // Add custom song / library song state
  const [ytUrl, setYtUrl] = useState('')
  const [addingSong, setAddingSong] = useState(false)
  const [addError, setAddError] = useState('')
  const [addingFromLibId, setAddingFromLibId] = useState<number | null>(null)
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false)
  const [libraryPickerSearch, setLibraryPickerSearch] = useState('')
  const [justAddedLibIds, setJustAddedLibIds] = useState<Record<number, boolean>>({})
  const [playlistPicker, setPlaylistPicker] = useState<{
    target: 'project' | 'library'
    playlist_title: string
    entries: Array<{ index: number; id: string; url: string; title: string; artist: string; duration_s: number }>
  } | null>(null)

  // Inline audio player for 45 factory songs, library & custom previews
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playingKey, setPlayingKey] = useState<string | null>(null)
  const [playingUrl, setPlayingUrl] = useState<string>('')

  // Modals
  const [trimSong, setTrimSong] = useState<CustomSong | null>(null)
  const [trimLibSong, setTrimLibSong] = useState<LibrarySong | null>(null)
  const [liveDeltaBytes, setLiveDeltaBytes] = useState(0)
  const [artworkTarget, setArtworkTarget] = useState<ArtworkTarget | null>(null)
  const [nfcAppsModalOpen, setNfcAppsModalOpen] = useState(false)

  const checkAuth = async () => {
    setAuthLoading(true)
    try {
      const res = await apiFetch<{ needs_setup: boolean; allow_registration?: boolean; user: User | null }>(
        '/api/auth/status'
      )
      setNeedsSetup(res.needs_setup)
      setAllowRegistration(res.allow_registration !== false)
      setUser(res.user)
    } catch {
      setUser(null)
    } finally {
      setAuthLoading(false)
    }
  }

  useEffect(() => {
    checkAuth()
  }, [])

  const loadWorkspaceData = async (preferredProjectId?: number) => {
    const [fRes, presetsRes, listRes, libRes] = await Promise.all([
      apiFetch<{ songs: FactorySong[] }>('/api/factory/songs'),
      apiFetch<{ presets: Array<{ slug: string; name: string }>; styles: Array<{ id: string; name: string }> }>(
        '/api/factory/presets'
      ),
      apiFetch<{ projects: ProjectListItem[] }>('/api/projects'),
      apiFetch<{ songs: LibrarySong[] }>('/api/library/songs'),
    ])
    setFactorySongs(fRes.songs)
    setLabelPresets(presetsRes.presets)
    setLabelStyles(presetsRes.styles)
    setProjectList(listRes.projects)
    setLibrarySongs(libRes.songs)

    const currentInList = project && listRes.projects.some((p) => p.id === project.id) ? project.id : undefined
    const targetId = preferredProjectId || currentInList || listRes.projects[0]?.id
    if (targetId) {
      const pFull = await apiFetch<{ project: ProjectFull }>(`/api/projects/${targetId}`)
      setProject(pFull.project)
    } else {
      setProject(null)
    }
  }

  const reloadLibrarySongs = async () => {
    const libRes = await apiFetch<{ songs: LibrarySong[] }>('/api/library/songs')
    setLibrarySongs(libRes.songs)
  }

  useEffect(() => {
    if (user) {
      setTab('studio')
      setProject(null)
      setProjectList([])
      setLibrarySongs([])
      loadWorkspaceData().catch(() => {})
    } else {
      setTab('studio')
      setProject(null)
      setProjectList([])
      setLibrarySongs([])
    }
  }, [user?.id])

  const reloadFactorySongs = async () => {
    const fRes = await apiFetch<{ songs: FactorySong[] }>('/api/factory/songs')
    setFactorySongs(fRes.songs)
  }

  const selectProject = async (pid: number) => {
    const pFull = await apiFetch<{ project: ProjectFull }>(`/api/projects/${pid}`)
    setProject(pFull.project)
  }

  const createNewProject = async () => {
    const name = window.prompt(
      t('New vinyl project name:', 'Nom du nouveau projet vinyle :'),
      `${t('My Vinyl', 'Mon Vinyle')} #${projectList.length + 1}`
    )
    if (!name || !name.trim()) return
    const res = await apiFetch<{ project: ProjectFull }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim(), chip_size_mb: 8 }),
    })
    setProject(res.project)
    const listRes = await apiFetch<{ projects: ProjectListItem[] }>('/api/projects')
    setProjectList(listRes.projects)
  }

  const renameCurrentProject = async () => {
    if (!project) return
    const name = window.prompt(t('Rename this vinyl project:', 'Renommer ce projet vinyle :'), project.name)
    if (!name || !name.trim() || name.trim() === project.name) return
    await patchProject({ name: name.trim() })
    const listRes = await apiFetch<{ projects: ProjectListItem[] }>('/api/projects')
    setProjectList(listRes.projects)
  }

  const deleteCurrentProject = async () => {
    if (!project || projectList.length <= 1) return
    if (
      !window.confirm(
        t(`Permanently delete project "${project.name}"?`, `Supprimer définitivement le projet « ${project.name} » ?`)
      )
    )
      return
    await apiFetch(`/api/projects/${project.id}`, { method: 'DELETE' })
    const listRes = await apiFetch<{ projects: ProjectListItem[] }>('/api/projects')
    setProjectList(listRes.projects)
    if (listRes.projects[0]) {
      await selectProject(listRes.projects[0].id)
    }
  }

  const patchProject = async (patch: Record<string, any>) => {
    if (!project) return
    const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${project.id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
    setProject(res.project)
  }

  const handleUploadSong = async (file: File | null) => {
    if (!file || !project) return
    setAddingSong(true)
    setAddError('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await apiFetch<{ song: CustomSong; project: ProjectFull }>(
        `/api/projects/${project.id}/songs/upload`,
        { method: 'POST', body: fd }
      )
      setProject(res.project)
      setTrimLibSong(null)
      setTrimSong(res.song)
      reloadLibrarySongs().catch(() => {})
    } catch (e: any) {
      setAddError(e?.message || t('Error importing audio', "Erreur lors de l'import audio"))
    } finally {
      setAddingSong(false)
    }
  }

  const importYoutubeUrl = async (targetUrl: string) => {
    if (!targetUrl.trim() || !project) return
    setAddingSong(true)
    setAddError('')
    try {
      const res = await apiFetch<any>(`/api/projects/${project.id}/songs/youtube`, {
        method: 'POST',
        body: JSON.stringify({ url: targetUrl.trim() }),
      })
      if (res.needs_selection && Array.isArray(res.entries)) {
        setPlaylistPicker({ target: 'project', playlist_title: res.playlist_title, entries: res.entries })
        return
      }
      setPlaylistPicker(null)
      setYtUrl('')
      setProject(res.project)
      setTrimLibSong(null)
      setTrimSong(res.song)
      reloadLibrarySongs().catch(() => {})
    } catch (e: any) {
      setAddError(e?.message || t('Error downloading from YouTube', 'Erreur lors du téléchargement YouTube'))
    } finally {
      setAddingSong(false)
    }
  }

  const handleUploadToLibrary = async (file: File | null) => {
    if (!file) return
    setAddingSong(true)
    setAddError('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await apiFetch<{ song: LibrarySong }>('/api/library/songs/upload', {
        method: 'POST',
        body: fd,
      })
      await reloadLibrarySongs()
      setTrimSong(null)
      setTrimLibSong(res.song)
    } catch (e: any) {
      setAddError(e?.message || t('Error importing audio', "Erreur lors de l'import audio"))
    } finally {
      setAddingSong(false)
    }
  }

  const importYoutubeToLibrary = async (targetUrl: string) => {
    if (!targetUrl.trim()) return
    setAddingSong(true)
    setAddError('')
    try {
      const res = await apiFetch<any>('/api/library/songs/youtube', {
        method: 'POST',
        body: JSON.stringify({ url: targetUrl.trim() }),
      })
      if (res.needs_selection && Array.isArray(res.entries)) {
        setPlaylistPicker({ target: 'library', playlist_title: res.playlist_title, entries: res.entries })
        return
      }
      setPlaylistPicker(null)
      await reloadLibrarySongs()
      if (res.song && !res.already_in_library) {
        setTrimSong(null)
        setTrimLibSong(res.song)
      }
    } catch (e: any) {
      setAddError(e?.message || t('Error downloading from YouTube', 'Erreur lors du téléchargement YouTube'))
    } finally {
      setAddingSong(false)
    }
  }

  const addLibrarySongToActiveProject = async (ls: LibrarySong) => {
    if (!project) return
    setAddingFromLibId(ls.id)
    setAddError('')
    try {
      const res = await apiFetch<{ song: CustomSong; project: ProjectFull }>(
        `/api/projects/${project.id}/songs/from-library/${ls.id}`,
        { method: 'POST' }
      )
      setProject(res.project)
      setJustAddedLibIds((prev) => ({ ...prev, [ls.id]: true }))
      setTimeout(() => {
        setJustAddedLibIds((prev) => {
          const next = { ...prev }
          delete next[ls.id]
          return next
        })
      }, 2200)
    } catch (e: any) {
      setAddError(e?.message || t('Unable to add song from library', "Impossible d'ajouter la chanson depuis la bibliothèque"))
    } finally {
      setAddingFromLibId(null)
    }
  }

  const deleteLibrarySong = async (ls: LibrarySong) => {
    if (
      !window.confirm(
        t(
          `Remove "${ls.artist} – ${ls.title}" from your library? (Existing projects will keep it.)`,
          `Supprimer « ${ls.artist} – ${ls.title} » de votre bibliothèque ? (Les projets existants la conserveront.)`
        )
      )
    ) {
      return
    }
    await apiFetch(`/api/library/songs/${ls.id}`, { method: 'DELETE' })
    await reloadLibrarySongs()
    if (project) await selectProject(project.id)
  }

  const handleYoutubeAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    await importYoutubeUrl(ytUrl)
  }

  const updateCustomSongFlags = async (
    cs: CustomSong,
    patch: { print_checked?: boolean; print_copies?: number }
  ) => {
    const cur = projectRef.current
    if (!cur) return
    const nextChecked = patch.print_checked ?? cs.print_checked
    const nextCopies = Math.max(1, Math.min(20, patch.print_copies ?? cs.print_copies ?? 1))

    // Optimistic UI update so stepper clicks & typing respond immediately
    const optimisticCustom = cur.custom_songs.map((s) =>
      s.id === cs.id ? { ...s, print_checked: nextChecked, print_copies: nextCopies } : s
    )
    const customPrints = optimisticCustom.reduce(
      (acc, s) => acc + (s.print_checked ? Math.max(1, s.print_copies || 1) : 0),
      0
    )
    const optimisticProject: ProjectFull = {
      ...cur,
      custom_songs: optimisticCustom,
      counts: {
        ...cur.counts,
        custom_prints: customPrints,
        total_prints: cur.counts.factory_prints + customPrints,
      },
    }
    projectRef.current = optimisticProject
    setProject(optimisticProject)

    const projId = cur.id
    printSaveQueueRef.current = printSaveQueueRef.current.then(async () => {
      try {
        const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${projId}/songs/${cs.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ print_checked: nextChecked, print_copies: nextCopies }),
        })
        if (projectRef.current?.id === projId) {
          projectRef.current = res.project
          setProject(res.project)
        }
      } catch (e: any) {
        setAddError(e?.message || t('Unable to update print quantity', "Impossible de mettre à jour la quantité d'impression"))
        selectProject(projId).catch(() => {})
      }
    })
    await printSaveQueueRef.current
  }

  const toggleCustomPrint = async (cs: CustomSong, checked: boolean, copies: number) => {
    await updateCustomSongFlags(cs, { print_checked: checked, print_copies: Math.max(1, Math.min(20, copies)) })
  }

  const deleteCustomSong = async (cs: CustomSong) => {
    if (!project) return
    if (
      !window.confirm(
        t(`Remove "${cs.artist} – ${cs.title}" from the project?`, `Supprimer « ${cs.artist} – ${cs.title} » du projet ?`)
      )
    )
      return
    const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${project.id}/songs/${cs.id}`, {
      method: 'DELETE',
    })
    setProject(res.project)
  }

  const moveCustomSong = async (idx: number, dir: -1 | 1) => {
    if (!project) return
    const arr = [...project.custom_songs]
    const nextIdx = idx + dir
    if (nextIdx < 0 || nextIdx >= arr.length) return
    const [moved] = arr.splice(idx, 1)
    arr.splice(nextIdx, 0, moved)
    const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${project.id}/songs/reorder`, {
      method: 'POST',
      body: JSON.stringify({ song_ids: arr.map((s) => s.id) }),
    })
    setProject(res.project)
  }

  const updateFactorySelection = async (
    songNum: number,
    patch: Partial<{ print_checked: boolean; print_copies: number }>
  ) => {
    const cur = projectRef.current
    if (!cur) return
    const prevSel = cur.factory_prints[String(songNum)] || {
      print_checked: false,
      print_copies: 1,
    }
    const nextSel = {
      print_checked: patch.print_checked ?? prevSel.print_checked,
      print_copies: Math.max(1, Math.min(20, patch.print_copies ?? prevSel.print_copies ?? 1)),
    }
    const nextMap = {
      ...cur.factory_prints,
      [String(songNum)]: nextSel,
    }
    const factoryPrints = Object.values(nextMap).reduce(
      (acc, entry) => acc + (entry?.print_checked ? Math.max(1, entry.print_copies || 1) : 0),
      0
    )
    const optimisticProject: ProjectFull = {
      ...cur,
      factory_prints: nextMap,
      counts: {
        ...cur.counts,
        factory_prints: factoryPrints,
        total_prints: factoryPrints + cur.counts.custom_prints,
      },
    }
    projectRef.current = optimisticProject
    setProject(optimisticProject)

    const projId = cur.id
    printSaveQueueRef.current = printSaveQueueRef.current.then(async () => {
      try {
        const latestMap = projectRef.current?.id === projId ? projectRef.current.factory_prints : nextMap
        const res = await apiFetch<{ project: ProjectFull }>(`/api/projects/${projId}`, {
          method: 'PATCH',
          body: JSON.stringify({ factory_prints: latestMap }),
        })
        if (projectRef.current?.id === projId) {
          projectRef.current = res.project
          setProject(res.project)
        }
      } catch (e: any) {
        setAddError(e?.message || t('Unable to update print quantity', "Impossible de mettre à jour la quantité d'impression"))
        selectProject(projId).catch(() => {})
      }
    })
    await printSaveQueueRef.current
  }

  const toggleFactoryPrint = async (songNum: number, checked: boolean, copies: number) => {
    await updateFactorySelection(songNum, { print_checked: checked, print_copies: Math.max(1, Math.min(20, copies)) })
  }

  const togglePlay = (key: string, url: string) => {
    const el = audioRef.current
    if (!el) return
    if (playingKey === key && !el.paused) {
      el.pause()
      setPlayingKey(null)
      return
    }
    setPlayingKey(key)
    setPlayingUrl(url)
    setTimeout(() => {
      el.currentTime = 0
      el.play().catch(() => {})
    }, 30)
  }

  const handleLogout = async () => {
    audioRef.current?.pause()
    setPlayingKey(null)
    setLibraryPickerOpen(false)
    setTrimSong(null)
    setTrimLibSong(null)
    setArtworkTarget(null)
    await apiFetch('/api/auth/logout', { method: 'POST' })
    setTab('studio')
    setProject(null)
    setProjectList([])
    setLibrarySongs([])
    setUser(null)
  }

  const filteredPickerLibrary = useMemo(() => {
    const q = libraryPickerSearch.trim().toLowerCase()
    if (!q) return librarySongs
    return librarySongs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        (s.album || '').toLowerCase().includes(q)
    )
  }, [librarySongs, libraryPickerSearch])

  const filteredFactory = useMemo(() => {
    const q = factorySearch.trim().toLowerCase()
    return factorySongs.filter((s) => {
      const sel = project?.factory_prints[String(s.number)]
      if (onlyCheckedFactory && !sel?.print_checked) return false
      if (!q) return true
      return (
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        String(s.number).includes(q) ||
        s.rarity.toLowerCase().includes(q)
      )
    })
  }, [factorySongs, factorySearch, onlyCheckedFactory, project?.factory_prints])

  if (authLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0e0f12] text-zinc-400 text-sm">
        {t('Loading Mini Vinyl Studio...', 'Chargement de Mini Vinyl Studio...')}
      </div>
    )
  }

  if (!user) {
    return (
      <AuthScreen
        needsSetup={needsSetup}
        allowRegistration={allowRegistration}
        onAuthenticated={(u) => {
          setTab('studio')
          setProject(null)
          setUser(u)
        }}
      />
    )
  }

  const canSeeRom = user.role === 'admin' || user.can_flash_flipper
  const activeTab: NavTab =
    (tab === 'admin' && user.role !== 'admin') || (tab === 'rom' && !canSeeRom) ? 'studio' : tab

  const statusLabel = (s: string) => {
    if (s === 'draft') return t('Draft', 'En préparation')
    if (s === 'flashed') return t('Flashed', 'Programmé')
    if (s === 'completed') return t('Completed', 'Terminé')
    return s
  }

  return (
    <div className="min-h-dvh bg-[#0e0f12] text-zinc-100 flex flex-col">
      {/* Hidden shared HTML5 audio element for instant track previews */}
      <audio
        ref={audioRef}
        src={playingUrl}
        onEnded={() => setPlayingKey(null)}
        onPause={() => {
          if (audioRef.current?.paused) setPlayingKey(null)
        }}
      />

      {/* Top Navigation Header */}
      <header className="bg-[#15171c] border-b border-zinc-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Disc3 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-zinc-100 leading-tight">Mini Vinyl Studio</div>
              {project && (
                <div className="flex items-center gap-2 mt-0.5">
                  <select
                    aria-label={t('Active project', 'Projet actif')}
                    value={project.id}
                    onChange={(e) => selectProject(parseInt(e.target.value, 10))}
                    className="bg-transparent text-xs text-amber-300 font-medium focus:outline-none cursor-pointer"
                  >
                    {projectList.map((p) => (
                      <option key={p.id} value={p.id} className="bg-[#15171c] text-zinc-100">
                        {p.name} ({p.chip_size_mb} {t('MB', 'Mo')})
                      </option>
                    ))}
                    {!projectList.some((p) => p.id === project.id) && (
                      <option value={project.id} className="bg-[#15171c] text-zinc-100">
                        [{t('User', 'Utilisateur')}: {project.owner_username}] {project.name}
                      </option>
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={createNewProject}
                    title={t('Create a new vinyl project', 'Créer un nouveau projet vinyle')}
                    className="text-zinc-400 hover:text-amber-300 cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Main Tabs — ROM & Flipper tab ONLY for Admin / Flipper-authorized users! */}
          <nav aria-label={t('Main navigation', 'Navigation principale')} className="flex flex-wrap items-center gap-1 bg-[#0e0f12] p-1 rounded-xl border border-zinc-800">
            {(
              [
                { id: 'studio' as const, label: t('Vinyl Studio', 'Studio Vinyle'), icon: Music },
                { id: 'library' as const, label: `${t('My Library', 'Ma bibliothèque')} (${librarySongs.length})`, icon: Library },
                { id: 'printables' as const, label: `${t('Printables PDF', 'Imprimables PDF')} (${project?.counts.total_prints ?? 0})`, icon: Printer },
                ...(user.role === 'admin' || user.can_flash_flipper
                  ? [{ id: 'rom' as const, label: t('ROM & Export', 'ROM & Export'), icon: Cpu }]
                  : []),
                ...(user.role === 'admin' ? [{ id: 'admin' as const, label: t('Admin', 'Administration'), icon: Shield }] : []),
              ] as const
            ).map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    activeTab === item.id
                      ? 'bg-zinc-800 text-amber-300 border border-zinc-700'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              )
            })}
          </nav>

          {/* Language switcher + User info & logout */}
          <div className="flex items-center gap-2.5">
            <LanguageSwitcher />
            <div className="text-right hidden sm:block">
              <div className="text-xs font-medium text-zinc-200">{user.username}</div>
              <div className="text-[10px] text-zinc-400">
                {user.role === 'admin'
                  ? t('Administrator', 'Administrateur')
                  : user.can_flash_flipper
                  ? t('Standard + Flipper', 'Standard + Flipper')
                  : t('Standard account', 'Compte standard')}
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title={t('Sign out', 'Déconnexion')}
              className="p-2 rounded-xl bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Sticky real-time Memory Gauge */}
      {project && activeTab !== 'admin' && activeTab !== 'library' && (
        <MemoryBar
          project={project}
          liveExtraBytes={liveDeltaBytes}
          onChangeChip={(mb) => patchProject({ chip_size_mb: mb })}
        />
      )}

      {/* Main Content */}
      <main className="max-w-7xl w-full mx-auto px-4 py-6 flex-1">
        {!project && activeTab !== 'admin' && activeTab !== 'library' && (
          <div className="text-center text-zinc-400 py-16 text-sm">{t('Loading project...', 'Chargement du projet...')}</div>
        )}

        {/* STUDIO TAB */}
        {activeTab === 'studio' && project && (
          <div className="space-y-6">
            {/* Project (Vinyl) Switcher & Create/Save Bar */}
            <section className="rounded-2xl bg-[#15171c] border border-zinc-800 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs font-medium text-zinc-400">{t('Active vinyl project:', 'Projet vinyle actif :')}</span>
                <select
                  aria-label={t('Choose a vinyl project', 'Choisir un projet vinyle')}
                  value={project.id}
                  onChange={(e) => selectProject(parseInt(e.target.value, 10))}
                  className="px-3 py-1.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs font-semibold text-amber-300"
                >
                  {projectList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.chip_size_mb} {t('MB', 'Mo')} — {statusLabel(p.status)})
                    </option>
                  ))}
                  {!projectList.some((p) => p.id === project.id) && (
                    <option value={project.id}>
                      [{t('User', 'Utilisateur')} : {project.owner_username}] {project.name}
                    </option>
                  )}
                </select>
                <button
                  type="button"
                  onClick={renameCurrentProject}
                  className="px-2.5 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" /> {t('Rename', 'Renommer')}
                </button>
                {projectList.length > 1 && projectList.some((p) => p.id === project.id) && (
                  <button
                    type="button"
                    onClick={deleteCurrentProject}
                    className="px-2.5 py-1.5 rounded-xl bg-zinc-800 hover:bg-red-500/20 hover:text-red-300 text-zinc-400 text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {t('Delete', 'Supprimer')}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setNfcAppsModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Radio className="w-3.5 h-3.5 text-amber-400" />
                  {t('Flipper NFC Apps', 'Apps NFC Flipper')}
                </button>
                <button
                  type="button"
                  onClick={createNewProject}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> {t('New vinyl project', 'Nouveau projet vinyle')}
                </button>
              </div>
            </section>

            {/* Section 1: Add & Manage Custom Songs (#46+) */}
            <section className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                    <Music className="w-4 h-4 text-amber-400" />
                    {t('Custom songs (#46+)', 'Chansons personnalisées (#46+)')}
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {t(
                      'Import a local audio file or paste a YouTube / YouTube Music link. Default 20 s trim, adjustable based on available chip memory.',
                      'Importez un fichier local ou collez un lien YouTube / YouTube Music. Découpe par défaut à 20 s, curseur libre selon la mémoire disponible.'
                    )}
                  </p>
                </div>
              </div>

              {/* Add controls: YouTube + Upload + Pick from personal library */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                <form onSubmit={handleYoutubeAdd} className="lg:col-span-6 flex gap-2">
                  <div className="relative flex-1">
                    <Youtube className="w-4 h-4 text-red-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="url"
                      value={ytUrl}
                      onChange={(e) => setYtUrl(e.target.value)}
                      disabled={addingSong}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={t('Paste a YouTube or YouTube Music link...', 'Coller un lien YouTube ou YouTube Music...')}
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

                <label className="lg:col-span-3 py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center justify-center gap-2 cursor-pointer">
                  <Upload className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="truncate">{addingSong ? t('Importing...', 'Import en cours...') : t('Upload audio', 'Téléverser audio')}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="sr-only"
                    disabled={addingSong}
                    onChange={(e) => {
                      handleUploadSong(e.target.files?.[0] || null)
                      e.target.value = ''
                    }}
                  />
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setLibraryPickerSearch('')
                    setLibraryPickerOpen(true)
                  }}
                  className="lg:col-span-3 py-2.5 px-4 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Library className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="truncate">{t('My Library', 'Ma bibliothèque')} ({librarySongs.length})</span>
                </button>
              </div>

              {addError && (
                <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
                  {addError}
                </div>
              )}

              {/* Custom songs list */}
              {project.custom_songs.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
                  {t(
                    'No custom songs added yet. Start by pasting a YouTube link or uploading an audio file!',
                    'Aucune chanson personnalisée ajoutée pour le moment. Commencez en collant un lien YouTube ou en téléversant un fichier audio !'
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {project.custom_songs.map((cs, idx) => {
                    const clipDur = Math.max(0, cs.trim_end_s - cs.trim_start_s)
                    const pKey = `custom-${cs.id}`
                    const playSrc = cs.has_tritan_preview
                      ? `/api/projects/${project.id}/songs/${cs.id}/audio/tritan?v=${cs.updated_ts}`
                      : `/api/projects/${project.id}/songs/${cs.id}/audio/source`
                    return (
                      <div
                        key={cs.id}
                        className="p-3.5 rounded-xl bg-[#0e0f12] border border-zinc-800 hover:border-zinc-700 flex flex-col md:flex-row md:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex flex-col gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveCustomSong(idx, -1)}
                              aria-label={t('Move up', 'Monter')}
                              className="p-0.5 text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === project.custom_songs.length - 1}
                              onClick={() => moveCustomSong(idx, 1)}
                              aria-label={t('Move down', 'Descendre')}
                              className="p-0.5 text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => togglePlay(pKey, playSrc)}
                            aria-label={`${t('Play', 'Écouter')} ${cs.title}`}
                            className="w-9 h-9 rounded-full bg-zinc-800 hover:bg-amber-500 hover:text-zinc-950 text-zinc-200 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                          >
                            {playingKey === pKey ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                          </button>

                          <img
                            src={`/api/projects/${project.id}/songs/${cs.id}/cover/front?v=${cs.updated_ts}`}
                            alt=""
                            className="w-11 h-11 rounded-lg object-cover border border-zinc-700 shrink-0 cursor-pointer"
                            onClick={() => setArtworkTarget(customToArtworkTarget(project.id, cs))}
                          />

                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                #{cs.song_number} (0x{cs.hex})
                              </span>
                              <span className="text-sm font-semibold text-zinc-100 truncate">{cs.title}</span>
                            </div>
                            <div className="text-xs text-zinc-400 truncate mt-0.5">
                              {cs.artist} • {t('Clip', 'Extrait')} {clipDur.toFixed(1)} s ({cs.bitrate_kbps} kbps) •{' '}
                              <strong className="text-zinc-200">{formatBytes(cs.effective_bytes)}</strong>
                              {cs.encode_dirty ? (
                                <span className="ml-1.5 text-amber-400">{t('(needs encoding)', '(à encoder)')}</span>
                              ) : (
                                <span className="ml-1.5 text-emerald-400">{t('✓ Encoded', '✓ Encodé')}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setTrimSong(cs)}
                            className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Scissors className="w-3.5 h-3.5" /> {t('Trim & Encode', 'Découper & Encoder')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setArtworkTarget(customToArtworkTarget(project.id, cs))}
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Palette className="w-3.5 h-3.5" /> {t('Sleeve / Label', 'Pochette / Collant')}
                          </button>

                          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#15171c] border border-zinc-800 text-xs">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={cs.print_checked}
                                onChange={(e) => toggleCustomPrint(cs, e.target.checked, cs.print_copies || 1)}
                              />
                              <span className="text-zinc-300">{t('Print', 'Imprimer')}</span>
                            </label>
                            {cs.print_checked && (
                              <QuantityStepper
                                compact
                                value={cs.print_copies}
                                min={1}
                                max={20}
                                ariaLabel={t(`Copies to print for ${cs.title}`, `Copies à imprimer pour ${cs.title}`)}
                                onChange={(nextCopies) => toggleCustomPrint(cs, true, nextCopies)}
                              />
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => deleteCustomSong(cs)}
                            aria-label={t('Remove this song', 'Supprimer cette chanson')}
                            className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Section 2: 45 Built-in Factory Songs */}
            <section className="rounded-2xl bg-[#15171c] border border-zinc-800 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                    <Disc3 className="w-4 h-4 text-amber-400" />
                    {t('Factory songs (#1–#45)', "Chansons d'origine (#1–#45)")}
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {t('Enable', 'Activez')} <strong>{t('Print', 'Imprimer')}</strong>{' '}
                    {t(
                      'on the right of any song to include its sleeve and sticker in the printable PDFs.',
                      'à droite d’une chanson pour inclure sa pochette et son collant dans les PDF imprimables.'
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={factorySearch}
                      onChange={(e) => setFactorySearch(e.target.value)}
                      placeholder={t('Filter artist, title, #...', 'Filtrer artiste, titre, #...')}
                      className="pl-8 pr-3 py-1.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100 w-56"
                    />
                  </div>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0e0f12] border border-zinc-800 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyCheckedFactory}
                      onChange={(e) => setOnlyCheckedFactory(e.target.checked)}
                    />
                    {t('Printed only', 'À imprimer seulement')}
                  </label>
                </div>
              </div>

              {filteredFactory.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
                  {t('No matching factory songs.', "Aucune chanson d'origine correspondante.")}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredFactory.map((s) => {
                    const fp = project.factory_prints[String(s.number)]
                    const printChecked = Boolean(fp?.print_checked)
                    const printCopies = fp?.print_copies || 1
                    const vo = s.version_options
                    const selectedVariant: FactoryVersionKey | null = vo
                      ? ((project.factory_overrides?.[String(s.number)] as FactoryVersionKey | undefined) ||
                          vo.factory_version)
                      : null
                    const isOverridden = Boolean(vo && selectedVariant && selectedVariant !== vo.factory_version)
                    const pKey = `factory-${s.number}-${selectedVariant || 'orig'}`
                    const playSrc =
                      isOverridden && selectedVariant
                        ? `/api/factory/songs/${s.number}/audio?variant=${selectedVariant}`
                        : `/api/factory/songs/${s.number}/audio`

                    const handleSelectVariant = (variant: FactoryVersionKey) => {
                      if (!vo) return
                      const nextOverrides: Record<string, string> = { ...(project.factory_overrides || {}) }
                      if (variant === vo.factory_version) {
                        delete nextOverrides[String(s.number)]
                      } else {
                        nextOverrides[String(s.number)] = variant
                      }
                      patchProject({ factory_overrides: nextOverrides })
                    }

                    return (
                      <div
                        key={s.number}
                        className="p-3.5 rounded-xl bg-[#0e0f12] border border-zinc-800 hover:border-zinc-700 flex flex-col md:flex-row md:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => togglePlay(pKey, playSrc)}
                            aria-label={`${t('Play', 'Écouter')} ${s.title}`}
                            className="w-9 h-9 rounded-full bg-zinc-800 hover:bg-amber-500 hover:text-zinc-950 text-zinc-200 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                          >
                            {playingKey === pKey ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                          </button>

                          <img
                            src={`/api/factory/songs/${s.number}/cover/front?v=${s.cover_updated_ts}`}
                            alt=""
                            onClick={
                              user.role === 'admin'
                                ? () => setArtworkTarget(factoryToArtworkTarget(s))
                                : undefined
                            }
                            className={`w-11 h-11 rounded-lg object-cover border border-zinc-700 shrink-0 ${
                              user.role === 'admin' ? 'cursor-pointer' : ''
                            }`}
                          />

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700">
                                #{String(s.number).padStart(2, '0')} (0x{s.hex})
                              </span>
                              <span className="text-sm font-semibold text-zinc-100 truncate">{s.title}</span>
                            </div>
                            <div className="text-xs text-zinc-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                              <span className="truncate">{s.artist}</span>
                              <span>•</span>
                              <span>{formatBytes(s.size_bytes)}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                {s.rarity}
                              </span>
                              {s.vinyl_colour && s.vinyl_colour !== 'black' && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800/80 text-zinc-300">
                                  {t('Vinyl', 'Vinyle')} {s.vinyl_colour}
                                </span>
                              )}
                            </div>

                            {vo && selectedVariant && (
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
                                  {t('Version:', 'Version :')}
                                </span>
                                <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#15171c] border border-zinc-700/80 shadow-inner">
                                  {([vo.factory_version, 'uncensored'] as const).map((vk) => {
                                    const vInfo = vo.variants[vk]
                                    const active = selectedVariant === vk
                                    const isOrig = vo.factory_version === vk
                                    const ready = Boolean(vInfo?.available)
                                    const shortLabel =
                                      vk === 'censored'
                                        ? t('Censored', 'Censurée')
                                        : vk === 'clean_radio'
                                          ? t('Radio edit', 'Édition radio')
                                          : t('Uncensored', 'Non censurée')
                                    return (
                                      <button
                                        key={vk}
                                        type="button"
                                        disabled={!ready}
                                        onClick={() => handleSelectVariant(vk)}
                                        title={
                                          ready
                                            ? isOrig
                                              ? `${shortLabel} ${t('(factory version on chip)', "(version d'origine sur la puce)")}`
                                              : `${shortLabel} ${t('(replaces track on chip)', '(remplace la piste sur la puce)')}`
                                            : user.role === 'admin'
                                              ? t('Import in Admin → Uncensored versions', 'À importer dans Admin → Versions non censurées')
                                              : t('Coming soon', 'Bientôt disponible')
                                        }
                                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                                          active
                                            ? isOrig
                                              ? 'bg-sky-500/25 border border-sky-400/60 text-sky-200 font-semibold shadow-sm'
                                              : 'bg-amber-500 border border-amber-400 text-zinc-950 font-semibold shadow-sm'
                                            : ready
                                              ? isOrig
                                                ? 'border border-transparent text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer'
                                                : 'border border-amber-500/40 bg-amber-500/5 text-amber-300 hover:bg-amber-500/20 cursor-pointer'
                                              : 'border border-transparent text-zinc-600 cursor-not-allowed'
                                        }`}
                                      >
                                        {shortLabel}
                                        {isOrig ? ' (orig.)' : ''}
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {user.role === 'admin' && (
                            <button
                              type="button"
                              onClick={() => setArtworkTarget(factoryToArtworkTarget(s))}
                              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Palette className="w-3.5 h-3.5 text-amber-400" />
                              {t('Sleeve / Label', 'Pochette / Collant')}
                            </button>
                          )}

                          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#15171c] border border-zinc-800 text-xs">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={printChecked}
                                onChange={(e) => toggleFactoryPrint(s.number, e.target.checked, printCopies)}
                              />
                              <span className="text-zinc-300">{t('Print', 'Imprimer')}</span>
                            </label>
                            {printChecked && (
                              <QuantityStepper
                                compact
                                value={printCopies}
                                min={1}
                                max={20}
                                ariaLabel={t(`Copies to print for ${s.title}`, `Copies à imprimer pour ${s.title}`)}
                                onChange={(nextCopies) => toggleFactoryPrint(s.number, true, nextCopies)}
                              />
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* USER LIBRARY TAB */}
        {activeTab === 'library' && (
          <UserLibraryPanel
            songs={librarySongs}
            activeProject={project}
            playingKey={playingKey}
            addingSong={addingSong}
            addError={addError}
            addingFromLibId={addingFromLibId}
            onTogglePlay={togglePlay}
            onUploadToLibrary={handleUploadToLibrary}
            onImportYoutubeToLibrary={importYoutubeToLibrary}
            onAddToProject={addLibrarySongToActiveProject}
            onEditTrim={(ls) => {
              setTrimSong(null)
              setTrimLibSong(ls)
            }}
            onEditArtwork={(ls) => setArtworkTarget(libraryToArtworkTarget(ls))}
            onDeleteSong={deleteLibrarySong}
          />
        )}

        {/* PRINTABLES TAB */}
        {activeTab === 'printables' && project && (
          <PrintablesPanel
            project={project}
            factorySongs={factorySongs}
            canEditFactoryArt={user.role === 'admin'}
            onUpdateAvery={(startCell, spares) =>
              patchProject({ avery_start_cell: startCell, avery_spares: spares })
            }
            onUpdatePrintConfig={(nextConfig, nextStartCell) =>
              patchProject({
                print_config: nextConfig,
                ...(nextStartCell !== undefined ? { avery_start_cell: nextStartCell } : {}),
              })
            }
            onEditFactoryArt={(s) => setArtworkTarget(factoryToArtworkTarget(s))}
            onEditCustomArt={(cs) => setArtworkTarget(customToArtworkTarget(project.id, cs))}
            onToggleFactoryPrint={toggleFactoryPrint}
            onToggleCustomPrint={toggleCustomPrint}
          />
        )}

        {/* ROM & EXPORT TAB (Admin / Flipper-authorized users only) */}
        {activeTab === 'rom' && project && canSeeRom && (
          <RomExportPanel
            project={project}
            user={user}
            onProjectUpdated={(p) => setProject(p)}
            onOpenChipBackup={
              user.role === 'admin'
                ? () => {
                    setAdminSubTab('backup')
                    setTab('admin')
                  }
                : undefined
            }
            onSystemRomUpdated={() => {
              reloadFactorySongs().catch(() => {})
              if (projectRef.current) selectProject(projectRef.current.id).catch(() => {})
            }}
          />
        )}

        {/* ADMIN TAB */}
        {activeTab === 'admin' && user.role === 'admin' && (
          <AdminPanel
            currentUser={user}
            initialSubTab={adminSubTab}
            onOpenProjectInStudio={async (pid) => {
              await selectProject(pid)
              setTab('studio')
            }}
            onUncensoredUpdated={() => reloadFactorySongs()}
            onSystemRomUpdated={() => {
              if (projectRef.current) selectProject(projectRef.current.id).catch(() => {})
            }}
          />
        )}
      </main>

      {/* Modals */}
      <TrimmerModal
        open={Boolean(trimSong || trimLibSong)}
        project={project}
        song={trimSong}
        librarySong={trimLibSong}
        onClose={() => {
          setTrimSong(null)
          setTrimLibSong(null)
          setLiveDeltaBytes(0)
        }}
        onProjectUpdated={(p) => setProject(p)}
        onLibraryUpdated={() => {
          reloadLibrarySongs().catch(() => {})
        }}
        onLiveDeltaBytes={setLiveDeltaBytes}
      />

      <ArtworkLabelModal
        open={Boolean(artworkTarget)}
        target={artworkTarget}
        presets={labelPresets}
        styles={labelStyles}
        onClose={() => setArtworkTarget(null)}
        onSaved={() => {
          reloadFactorySongs()
          reloadLibrarySongs().catch(() => {})
          if (project) selectProject(project.id)
        }}
      />

      {/* Quick Library Picker Modal (from Studio tab) */}
      <ModalDialog
        open={libraryPickerOpen}
        title={`${t('Add from my library', 'Ajouter depuis ma bibliothèque')} (${librarySongs.length})`}
        subtitle={t(
          'Select a previously imported song: its artwork and saved start/end clip are restored automatically.',
          'Sélectionnez une chanson déjà importée : sa pochette et son extrait début/fin sauvegardé sont repris automatiquement.'
        )}
        onClose={() => setLibraryPickerOpen(false)}
        maxWidthClass="w-[min(94vw,720px)]"
      >
        <div className="space-y-4">
          <search className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label={t('Search my library', 'Rechercher dans ma bibliothèque')}
                value={libraryPickerSearch}
                onChange={(e) => setLibraryPickerSearch(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t('Filter by artist, title, or album...', 'Filtrer par artiste, titre ou album...')}
                className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#0e0f12] border border-zinc-700 text-xs text-zinc-100"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setLibraryPickerOpen(false)
                setTab('library')
              }}
              className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Library className="w-3.5 h-3.5 text-amber-400" /> {t('Manage my library', 'Gérer ma bibliothèque')}
            </button>
          </search>

          {librarySongs.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
              {t(
                'Your library is empty for now. Every song you upload or import from YouTube is saved here automatically.',
                'Votre bibliothèque est vide pour le moment. Chaque chanson téléversée ou importée depuis YouTube y est automatiquement enregistrée.'
              )}
            </div>
          ) : filteredPickerLibrary.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
              {t(`No results for "${libraryPickerSearch}".`, `Aucun résultat pour « ${libraryPickerSearch} ».`)}
            </div>
          ) : (
            <div className="space-y-2">
              {filteredPickerLibrary.map((ls) => {
                const pKey = `picker-lib-${ls.id}`
                const justAdded = Boolean(justAddedLibIds[ls.id])
                return (
                  <div
                    key={ls.id}
                    className="p-3 rounded-xl bg-[#0e0f12] border border-zinc-800 hover:border-zinc-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => togglePlay(pKey, `/api/library/songs/${ls.id}/audio`)}
                        aria-label={`${t('Play', 'Écouter')} ${ls.title}`}
                        className="w-8 h-8 rounded-full bg-zinc-800 hover:bg-amber-500 hover:text-zinc-950 text-zinc-200 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                      >
                        {playingKey === pKey ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
                      </button>
                      <img
                        src={`/api/library/songs/${ls.id}/cover/front?v=${ls.updated_ts}`}
                        alt=""
                        className="w-10 h-10 rounded-lg object-cover border border-zinc-700 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 truncate">{ls.title}</div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {ls.artist} • {formatTime(ls.source_duration_s)}
                        </div>
                        {ls.has_saved_trim && ls.saved_trim_start_s !== null && ls.saved_trim_end_s !== null ? (
                          <div className="text-[10px] text-emerald-400 inline-flex items-center gap-1 mt-0.5">
                            <BookmarkCheck className="w-3 h-3" />
                            {t('Saved clip:', 'Extrait sauvegardé :')} {formatTime(ls.saved_trim_start_s)} → {formatTime(ls.saved_trim_end_s)}
                          </div>
                        ) : (
                          <div className="text-[10px] text-zinc-500 mt-0.5">{t('Default clip (20 s)', 'Extrait par défaut (20 s)')}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={addingFromLibId === ls.id}
                        onClick={() => addLibrarySongToActiveProject(ls)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          justAdded
                            ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                            : 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                        }`}
                      >
                        {justAdded ? (
                          <>
                            <Check className="w-3.5 h-3.5" /> {t('Added', 'Ajoutée')}
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            {addingFromLibId === ls.id ? t('Adding...', 'Ajout...') : t('Add', 'Ajouter')}
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={() => setLibraryPickerOpen(false)}
              className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
            >
              {t('Close', 'Fermer')}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={nfcAppsModalOpen}
        title={t('Install Flipper Zero NFC Apps', 'Installer les applications NFC Flipper Zero')}
        subtitle={t(
          'Write and read Mini Brands Vinyl discs or magic NTAG213 tags right from your Flipper Zero',
          'Écrivez et lisez des disques Mini Brands Vinyl ou tags NTAG213 directement avec votre Flipper Zero'
        )}
        onClose={() => setNfcAppsModalOpen(false)}
        maxWidthClass="w-[min(94vw,760px)]"
      >
        <FlipperNfcAppsCard
          projectName={project?.name}
          customSongs={(project?.custom_songs || []).map((cs) => ({
            song_number: cs.song_number,
            artist: cs.artist,
            title: cs.title,
          }))}
        />
      </ModalDialog>

      <ModalDialog
        open={Boolean(playlistPicker)}
        title={`${t('Choose a song', 'Choisir une chanson')} — ${playlistPicker?.playlist_title || 'Album / Playlist'}`}
        subtitle={t(
          'This link points to a YouTube Music album or playlist. Select the exact track to import:',
          'Ce lien correspond à un album ou une playlist YouTube Music. Sélectionnez la piste exacte à importer :'
        )}
        onClose={() => setPlaylistPicker(null)}
        maxWidthClass="w-[min(94vw,640px)]"
      >
        <div className="space-y-2">
          {playlistPicker?.entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              disabled={addingSong}
              onClick={() =>
                playlistPicker.target === 'library'
                  ? importYoutubeToLibrary(entry.url)
                  : importYoutubeUrl(entry.url)
              }
              className="w-full p-3 rounded-xl bg-[#0e0f12] hover:bg-zinc-900 border border-zinc-800 hover:border-amber-500/50 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer disabled:opacity-50"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xs font-mono text-zinc-500 w-6 text-right shrink-0">{entry.index}.</span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-100 truncate">{entry.title}</div>
                  {entry.artist && <div className="text-[11px] text-zinc-400 truncate">{entry.artist}</div>}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {entry.duration_s > 0 && (
                  <span className="text-[11px] font-mono text-zinc-500">{formatTime(entry.duration_s)}</span>
                )}
                <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 text-[11px] font-medium">
                  {addingSong ? '...' : t('Import', 'Importer')}
                </span>
              </div>
            </button>
          ))}
        </div>
      </ModalDialog>
    </div>
  )
}

export default App
