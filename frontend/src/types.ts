export interface User {
  id: number
  username: string
  email: string
  role: 'user' | 'admin'
  can_flash_flipper: boolean
  project_count?: number
  created_at?: string | null
}

export interface ProjectCounts {
  touches_memory_chip: boolean
  custom_songs: number
  factory_overrides: number
  factory_prints: number
  custom_prints: number
  total_prints: number
}

export interface MemorySummary {
  chip_size_mb: number
  chip_bytes: number
  factory_bytes: number
  custom_bytes: number
  used_bytes: number
  free_bytes: number
  percent_used: number
  raw_percent_used: number
  over_capacity: boolean
  has_estimates: boolean
  total_songs: number
  custom_song_count: number
  est_remaining_seconds_36k: number
  factory_rom_available: boolean
}

export interface LabelConfig {
  style?: 'classic' | 'retro_stripe' | 'modern_dark' | 'split_color'
  bg_color?: string
  accent_color?: string
  text_color?: string
  side?: string
  rpm?: string
  subtitle?: string
  rim_text?: string
}

export type FactoryVersionKey = 'censored' | 'clean_radio' | 'uncensored'

export interface FactoryOverrideVariantInfo {
  song_number: number
  variant: FactoryVersionKey
  label: string
  is_factory: boolean
  available: boolean
  size_bytes: number
  stock_slot_bytes: number
  in_place_fit: boolean
  duration_s: number
  source_available: boolean
  source_filename?: string | null
  source_duration_s: number
  trim_start_s: number
  trim_end_s: number
  source_label: string
  stats?: { min_G?: number; max_G?: number; avg_kbps?: number }
}

export interface FactorySongVersionOptions {
  song_number: number
  artist: string
  title: string
  factory_version: FactoryVersionKey
  factory_version_label: string
  factory_duration_s: number
  stock_slot_bytes: number
  variants: Record<FactoryVersionKey, FactoryOverrideVariantInfo>
}

export interface FactorySong {
  number: number
  hex: string
  artist: string
  title: string
  rarity: string
  vinyl_colour: string
  size_bytes: number
  est_duration_s: number
  has_front_cover: boolean
  has_back_cover: boolean
  auto_back: boolean
  label_mode: 'preset' | 'parametric' | 'cover_art'
  label_preset_slug: string | null
  label_config: LabelConfig
  cover_updated_ts: number
  version_options?: FactorySongVersionOptions | null
  uncensored_available?: boolean
  uncensored_size_bytes?: number
  uncensored_duration_s?: number
}

export interface LibrarySong {
  id: number
  user_id: number
  artist: string
  title: string
  album: string
  source_type: 'upload' | 'youtube'
  source_url: string | null
  source_duration_s: number
  has_saved_trim: boolean
  saved_trim_start_s: number | null
  saved_trim_end_s: number | null
  has_front_cover: boolean
  has_back_cover: boolean
  auto_back: boolean
  label_mode: 'preset' | 'parametric' | 'cover_art'
  label_preset_slug: string | null
  label_config: LabelConfig
  created_at: string | null
  updated_at: string | null
  updated_ts: number
}

export interface CustomSong {
  id: number
  project_id: number
  library_song_id: number | null
  library_has_saved_trim: boolean
  library_saved_trim_start_s: number | null
  library_saved_trim_end_s: number | null
  position: number
  song_number: number
  hex: string
  artist: string
  title: string
  album: string
  source_type: 'upload' | 'youtube'
  source_url: string | null
  source_duration_s: number
  trim_start_s: number
  trim_end_s: number
  bitrate_kbps: 24 | 36 | 48
  mode_byte: number
  auto_normalize: boolean
  gain_db: number
  trd_size_bytes: number
  effective_bytes: number
  encoded_duration_s: number
  encode_dirty: boolean
  has_tritan_preview: boolean
  encode_stats: {
    frames?: number
    duration_s?: number
    min_G?: number
    max_G?: number
    avg_kbps?: number
    eof_clean?: boolean
  } | null
  has_front_cover: boolean
  has_back_cover: boolean
  auto_back: boolean
  label_mode: 'preset' | 'parametric' | 'cover_art'
  label_preset_slug: string | null
  label_config: LabelConfig
  print_checked: boolean
  print_copies: number
  updated_ts: number
}

export interface BuildInfo {
  id: number
  project_id: number
  chip_size_mb: number
  baseline_type: string
  baseline_build_id: number | null
  rom_size_bytes: number
  used_bytes: number
  patch_sectors: number
  patch_size_bytes: number
  track_count: number
  rom_md5: string
  patch_md5: string
  is_flashed: boolean
  layout_mode?: string
  not_like_us_uncensored?: boolean
  tracks_custom: Array<{
    song_number: number
    hex: string
    artist: string
    title: string
    duration_s?: number
    size_bytes: number
  }>
  created_at: string | null
}

export interface FactoryPrintSelection {
  print_checked: boolean
  print_copies: number
}

export type PaperSize = 'letter' | 'a4'
export type LabelTemplateId = 'full_sheet' | 'avery_5160' | 'avery_l7160' | 'custom'

export interface CustomSheetConfig {
  cols: number
  rows: number
  label_w_mm: number
  label_h_mm: number
  margin_left_mm: number
  margin_top_mm: number
  gap_h_mm: number
  gap_v_mm: number
}

export interface PrintConfig {
  paper_size: PaperSize
  label_template: LabelTemplateId
  offset_x_mm: number
  offset_y_mm: number
  show_cut_guides: boolean
  custom: CustomSheetConfig
}

export interface ProjectFull {
  id: number
  user_id: number
  owner_username: string
  owner_email: string
  name: string
  chip_size_mb: 8 | 16
  use_uncensored_not_like_us: boolean
  factory_overrides: Record<string, FactoryVersionKey>
  status: 'draft' | 'flashed' | 'completed'
  notes: string
  factory_prints: Record<string, FactoryPrintSelection>
  avery_start_cell: number
  avery_spares: number
  print_config: PrintConfig
  last_flashed_build_id: number | null
  memory: MemorySummary
  counts: ProjectCounts
  custom_songs: CustomSong[]
  builds: BuildInfo[]
  created_at: string | null
  updated_at: string | null
}

export interface ProjectListItem {
  id: number
  name: string
  chip_size_mb: number
  status: string
  custom_song_count: number
  updated_at: string | null
}

export interface AdminProjectItem {
  id: number
  name: string
  owner_id: number
  owner_username: string
  owner_email: string
  chip_size_mb: number
  use_uncensored_not_like_us: boolean
  factory_overrides?: Record<string, FactoryVersionKey>
  status: string
  notes: string
  custom_song_count: number
  touches_memory_chip: boolean
  total_prints: number
  memory_percent: number
  latest_build: {
    id: number
    chip_size_mb: number
    patch_size_bytes: number
    patch_sectors: number
    patch_md5: string
    rom_md5: string
    is_flashed: boolean
    created_at: string | null
  } | null
  updated_at: string | null
}

export interface CoverSearchResult {
  url: string
  preview_url: string
  artist: string
  title: string
  album: string
  source: string
}
