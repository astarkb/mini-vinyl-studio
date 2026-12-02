import React, { useEffect, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface QuantityStepperProps {
  value: number
  min?: number
  max?: number
  ariaLabel: string
  onChange: (nextValue: number) => void
  compact?: boolean
}

export const QuantityStepper: React.FC<QuantityStepperProps> = ({
  value,
  min = 1,
  max = 20,
  ariaLabel,
  onChange,
  compact = false,
}) => {
  const { t } = useI18n()
  const clamp = (n: number) => Math.max(min, Math.min(max, n))
  const safeValue = clamp(Number.isFinite(value) ? Math.round(value) : min)
  const [draft, setDraft] = useState(String(safeValue))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) {
      setDraft(String(safeValue))
    }
  }, [safeValue, focused])

  const commit = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      setDraft(String(safeValue))
      return
    }
    const parsed = parseInt(trimmed, 10)
    if (!Number.isFinite(parsed)) {
      setDraft(String(safeValue))
      return
    }
    const next = clamp(parsed)
    setDraft(String(next))
    if (next !== safeValue) {
      onChange(next)
    }
  }

  const step = (delta: number) => {
    const base = parseInt(draft, 10)
    const current = Number.isFinite(base) ? base : safeValue
    const next = clamp(current + delta)
    setDraft(String(next))
    if (next !== safeValue) {
      onChange(next)
    }
  }

  return (
    <div
      className="inline-flex items-center rounded-lg bg-[#0e0f12] border border-zinc-700 overflow-hidden"
      role="group"
      aria-label={ariaLabel}
    >
      <button
        type="button"
        disabled={safeValue <= min}
        onClick={() => step(-1)}
        aria-label={t('Decrease quantity', 'Diminuer la quantité')}
        className={`${
          compact ? 'px-1.5 py-1' : 'px-2 py-1.5'
        } text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer`}
      >
        <Minus className="w-3 h-3" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        aria-label={ariaLabel}
        value={draft}
        onFocus={(e) => {
          setFocused(true)
          e.currentTarget.select()
        }}
        onChange={(e) => {
          const digitsOnly = e.target.value.replace(/[^\d]/g, '')
          setDraft(digitsOnly)
          if (digitsOnly !== '') {
            const parsed = parseInt(digitsOnly, 10)
            if (Number.isFinite(parsed) && parsed >= min && parsed <= max && parsed !== safeValue) {
              onChange(parsed)
            }
          }
        }}
        onBlur={() => {
          setFocused(false)
          commit(draft)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            commit(draft)
            e.currentTarget.blur()
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            step(1)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            step(-1)
          }
        }}
        className={`${
          compact ? 'w-8 py-0.5 text-xs' : 'w-10 py-1 text-xs'
        } bg-transparent text-center font-mono text-zinc-100 focus:outline-none`}
      />
      <button
        type="button"
        disabled={safeValue >= max}
        onClick={() => step(1)}
        aria-label={t('Increase quantity', 'Augmenter la quantité')}
        className={`${
          compact ? 'px-1.5 py-1' : 'px-2 py-1.5'
        } text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer`}
      >
        <Plus className="w-3 h-3" />
      </button>
    </div>
  )
}
