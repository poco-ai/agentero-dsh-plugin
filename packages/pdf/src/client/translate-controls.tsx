import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Check, ChevronDown, Languages, Loader2, Pause, Play, RotateCw } from 'lucide-react'
import { memo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from './button'
import { cn } from './cn'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { TARGET_LANGS, targetLangLabel, type PdfVariant, type TranslateConfig } from './translate-config'
import type { TranslationSnapshot } from './translation/use-page-translation'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'
import { PDF_VIEW_MODES, type CompareSource, type PdfViewMode } from './view-mode'

type PdfT = PropsLocale<'agentero.pdf'>['t']

const MODE_LABEL = { original: 'viewOriginal', translated: 'viewTranslated', compare: 'viewCompare' } as const
const MODE_HINT = { original: 'viewOriginalHint', translated: 'viewTranslatedHint', compare: 'viewCompareHint' } as const

/**
 * 原文 / 译文 / 对照 as one segmented group, so the current view is always
 * visible (motif `pdf-view-mode-switch.tsx`). Arrow keys move between modes.
 */
export const PdfViewModeSwitch = memo(function PdfViewModeSwitch({ mode, onSelect, disabled = false, t }: {
  mode: PdfViewMode
  onSelect: (mode: PdfViewMode) => void
  disabled?: boolean
  t: PdfT
}): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>): void => {
    if (disabled) return
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const next = PDF_VIEW_MODES[(PDF_VIEW_MODES.indexOf(mode) + step + PDF_VIEW_MODES.length) % PDF_VIEW_MODES.length]!
    onSelect(next)
    const group = event.currentTarget
    queueMicrotask(() => { group.querySelector<HTMLButtonElement>(`[data-view-mode="${next}"]`)?.focus() })
  }
  return (
    <fieldset
      onKeyDown={onKeyDown}
      className={cn('m-0 flex h-6 min-w-0 items-center rounded-md border-0 bg-muted p-0.5', disabled && 'opacity-50')}
    >
      <legend className="sr-only">{t('viewMode')}</legend>
      {PDF_VIEW_MODES.map((value) => {
        const selected = value === mode
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            title={t(MODE_HINT[value])}
            data-view-mode={value}
            disabled={disabled}
            onClick={() => { onSelect(value) }}
            className={cn(
              'h-5 rounded-[5px] px-1.5 text-xs leading-none font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring',
              selected ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t(MODE_LABEL[value])}
          </button>
        )
      })}
    </fieldset>
  )
})

/** Page count, stop / resume and retry for the running full-text translation. */
export function TranslateProgress({ snapshot, onPause, onRetry, t }: {
  snapshot: TranslationSnapshot
  onPause: () => void
  onRetry: () => void
  t: PdfT
}): ReactNode {
  const { running, preparing, paused, done, total, failed, error } = snapshot
  const complete = !running && total > 0 && done >= total
  if (!running && !paused && failed === 0 && error === '' && !complete) return null
  const label = preparing
    ? t('translatePreparing')
    : t('translatePages').replace('{done}', String(done)).replace('{total}', String(total))
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
  const retryable = paused || failed > 0 || error !== ''
  return (
    <div className="flex items-center gap-0.5" role="status" aria-live="polite">
      <span
        className="relative flex h-5 items-center gap-1 overflow-hidden rounded-md px-1.5 text-xs tabular-nums text-muted-foreground"
        title={error !== '' ? error : failed > 0 ? t('translatePartial').replace('{count}', String(failed)) : label}
      >
        {running ? (
          <span className="absolute inset-y-0 left-0 bg-primary/10 transition-[width] duration-300" style={{ width: `${percent}%` }} aria-hidden />
        ) : null}
        {running ? <Loader2 className="relative size-3 animate-spin" aria-hidden /> : complete && failed === 0 ? <Check className="relative size-3 text-emerald-600" aria-hidden /> : null}
        <span className="relative">
          {error !== '' && !running ? t('translationFailed') : failed > 0 && !running ? t('translatePartial').replace('{count}', String(failed)) : label}
        </span>
      </span>
      {running ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={t('translateStop')} onClick={onPause}>
              <Pause className="size-3.5" aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('translateStop')}</TooltipContent>
        </Tooltip>
      ) : retryable ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={paused && failed === 0 && error === '' ? t('translateResume') : t('translationRetry')} onClick={onRetry}>
              {paused && failed === 0 && error === '' ? <Play className="size-3.5" aria-hidden /> : <RotateCw className="size-3.5" aria-hidden />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{paused && failed === 0 && error === '' ? t('translateResume') : t('translationRetry')}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}

function MenuItem({ selected, disabled, onSelect, children, hint }: {
  selected: boolean
  disabled?: boolean
  onSelect: () => void
  children: ReactNode
  hint?: string
}): ReactNode {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50',
        selected && 'font-medium text-foreground',
      )}
    >
      <Check className={cn('size-3 shrink-0', selected ? 'opacity-100' : 'opacity-0')} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint === undefined ? null : <span className="shrink-0 text-[10px] text-muted-foreground">{hint}</span>}
    </button>
  )
}

function Section({ title, children }: { title: string, children: ReactNode }): ReactNode {
  return (
    <div className="flex flex-col gap-0.5" role="group" aria-label={title}>
      <span className="px-2 pb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{title}</span>
      {children}
    </div>
  )
}

/**
 * Translation settings that matter while reading: target language, the engine
 * the host translates with, and what 对照 shows on its translated side.
 * Full engine setup (API keys, presets) stays in Settings → Agentero.
 */
export function TranslateMenu({ config, configError, onPatch, variants, compareSource, onCompareSource, t }: {
  config: TranslateConfig
  configError: string
  onPatch: (patch: { targetLang?: string, provider?: string, presetId?: string }) => Promise<void>
  variants: readonly PdfVariant[]
  compareSource: CompareSource
  onCompareSource: (source: CompareSource) => void
  t: PdfT
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const patch = (body: { targetLang?: string, provider?: string, presetId?: string }): void => {
    setSaving(true)
    setError('')
    void onPatch(body).catch((cause: unknown) => {
      setError(cause instanceof Error && cause.message !== '' ? cause.message : t('translateConfigFailed'))
    }).finally(() => { setSaving(false) })
  }
  const engines = config.engines.length > 0
    ? config.engines
    : [{ id: config.provider, kind: 'active', label: config.label, configured: true }]
  const engineLabel = config.presetId !== null
    ? engines.find(engine => engine.id === config.presetId)?.label ?? config.label
    : config.label
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant={open ? 'secondary' : 'ghost'}
              className="gap-0.5 px-1"
              aria-label={t('translateSettings')}
            >
              <Languages className="size-3.5" aria-hidden />
              <span className="max-w-16 truncate text-[11px] text-muted-foreground">{targetLangLabel(config.targetLang)}</span>
              <ChevronDown className="size-3 text-muted-foreground" aria-hidden />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{`${t('translateSettings')} · ${engineLabel}`}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-64 gap-2 p-1.5" data-pdf-chrome onOpenAutoFocus={(event) => { event.preventDefault() }}>
        <Section title={t('translateTarget')}>
          <div className="grid grid-cols-2 gap-x-0.5">
            {TARGET_LANGS.map(lang => (
              <MenuItem key={lang.code} selected={config.targetLang === lang.code} disabled={saving} onSelect={() => { patch({ targetLang: lang.code }) }}>
                {lang.label}
              </MenuItem>
            ))}
          </div>
        </Section>
        <Section title={t('translateEngine')}>
          <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
            {engines.map((engine) => {
              const preset = engine.kind === 'preset'
              const selected = preset
                ? config.presetId === engine.id
                : config.provider === engine.id && (config.presetId === null || engine.id !== 'openaiCompatible')
              return (
                <MenuItem
                  key={`${engine.kind}:${engine.id}`}
                  selected={selected}
                  disabled={saving || !engine.configured}
                  hint={engine.configured ? engine.model : t('translateEngineSetup')}
                  onSelect={() => { patch(preset ? { provider: 'openaiCompatible', presetId: engine.id } : { provider: engine.id }) }}
                >
                  {engine.label}
                </MenuItem>
              )
            })}
          </div>
        </Section>
        {variants.length === 0 ? null : (
          <Section title={t('compareSource')}>
            <MenuItem selected={compareSource.kind === 'live'} onSelect={() => { onCompareSource({ kind: 'live' }) }}>
              {t('compareLive')}
            </MenuItem>
            {variants.map(variant => (
              <MenuItem
                key={variant.id}
                selected={compareSource.kind === 'variant' && compareSource.id === variant.id}
                hint={variant.kind === 'bilingual' ? t('compareBilingual') : variant.lang}
                onSelect={() => { onCompareSource({ kind: 'variant', id: variant.id }) }}
              >
                {variant.filename}
              </MenuItem>
            ))}
          </Section>
        )}
        {error !== '' || configError !== '' ? (
          <p className="m-0 px-2 pb-1 text-xs text-destructive">{error !== '' ? error : configError}</p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
