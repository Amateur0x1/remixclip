'use client';

/**
 * [INPUT]: Library list state, the companion download action, the agent-handoff callback, and
 *           main-area title bar state.
 * [OUTPUT]: Library workspace (platform filters, search, cover grid, empty states).
 * [POS]: Main view of the workspace "Library" tab; data comes from the social media extension.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LibraryItemSummary, SocialPlatform } from '@remixclip/contracts';
import {
  Download,
  Images,
  LoaderCircle,
  MoreHorizontal,
  PanelLeftOpen,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { DownloadsButton } from '@/components/library/DownloadsCenter';
import { useI18n, type DictKey } from '@/i18n';
import { PLATFORM_META } from '@/providers/library';
import { cn } from '@/lib/utils';
import { LibraryDetailDialog } from './LibraryDetailDialog';
import { LibraryExtensionMenu } from './LibraryExtensionMenu';
import { LibraryItemCard, estimateCoverAspect } from './LibraryItemCard';
import { useLibrary, type LibrarySort } from './useLibrary';

export interface LibraryPaneProps {
  sidebarCollapsed: boolean;
  sidebarCompact: boolean;
  sidebarDrawerOpen: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setSidebarDrawerOpen: (open: boolean) => void;
  sidebarToggleRef: React.RefObject<HTMLButtonElement>;
  sidebarSearchToggleRef: React.RefObject<HTMLButtonElement>;
  /** Opens a fresh chat and hands the item to the agent (the 「复刻」 button on a cover or in the detail). */
  onReplicate?: (item: LibraryItemSummary) => void;
}

const SORT_LABEL_KEY = {
  imported: 'library.sortImported',
  published: 'library.sortPublished',
  likes: 'library.sortLikes',
} as const satisfies Record<LibrarySort, DictKey>;

/** 240px keeps covers readable in the ~570px main pane (2 up) and still fits 3-4 up when the
 *  sidebar is collapsed or the window is wide. */
const MASONRY_GAP = 20;
const MASONRY_MIN_COLUMN = 240;
/** Title + meta row under a cover, as a fraction of the column width (keeps heights comparable). */
const MASONRY_FOOTER_RATIO = 0.36;
/** Skeleton covers, cycled so the loading state already reads as a masonry page. */
const SKELETON_ASPECTS = [3 / 4, 1, 3 / 4, 4 / 3];

/**
 * Shortest-column masonry (Pinterest-style): every item lands in the currently shortest column,
 * which keeps reading order roughly left-to-right and — because a placement only depends on the
 * items before it — lets a new page append without moving cards that are already on screen.
 * CSS `columns` is rejected on purpose: it re-balances every column on append, so the whole grid
 * jumps the moment 「加载更多」 is pressed.
 */
function useMasonry(items: LibraryItemSummary[]) {
  // A callback ref (not a ref object) so the observer re-attaches when the container appears:
  // the masonry container is missing in the onboarding / empty states and mounts later.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [columnCount, setColumnCount] = useState(3);
  // Aspect ratios are snapshotted per item id: later measurement improves the card itself but
  // must not re-shuffle the column a card already sits in.
  const aspects = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    if (!container) return;
    const measure = () => {
      const fit = Math.floor((container.clientWidth + MASONRY_GAP) / (MASONRY_MIN_COLUMN + MASONRY_GAP));
      const next = Math.max(1, fit);
      setColumnCount((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  const columns = useMemo(() => {
    const buckets: LibraryItemSummary[][] = Array.from({ length: columnCount }, () => []);
    const heights = new Array<number>(columnCount).fill(0);
    for (const item of items) {
      let target = 0;
      for (let index = 1; index < columnCount; index += 1) {
        if (heights[index] < heights[target]) target = index;
      }
      buckets[target].push(item);
      const known = aspects.current.get(item.id);
      const aspect = known ?? estimateCoverAspect(item);
      if (known == null) aspects.current.set(item.id, aspect);
      heights[target] += 1 / aspect + MASONRY_FOOTER_RATIO + MASONRY_GAP / MASONRY_MIN_COLUMN;
    }
    return buckets;
  }, [items, columnCount]);

  return { setContainer, columns };
}

export function LibraryPane({
  sidebarCollapsed,
  sidebarCompact,
  sidebarDrawerOpen,
  setSidebarCollapsed,
  setSidebarDrawerOpen,
  sidebarToggleRef,
  sidebarSearchToggleRef,
  onReplicate,
}: LibraryPaneProps) {
  const { t } = useI18n();
  const lib = useLibrary();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const selectedSummary = useMemo(
    () => lib.items.find((item) => item.id === selectedId) ?? null,
    [lib.items, selectedId],
  );
  // Empty while loading so the skeleton gets the same column geometry as the real grid.
  const masonry = useMasonry(lib.loading ? [] : lib.items);

  const platformOptions = useMemo(() => ([
    { key: 'all' as const, label: t('library.allPlatforms'), count: lib.counts.all },
    ...(Object.keys(PLATFORM_META) as SocialPlatform[]).map((key) => ({
      key,
      label: t(PLATFORM_META[key].labelKey),
      count: lib.counts[key],
    })),
  ]), [lib.counts, t]);

  const onboarding = lib.counts.all === 0 && !lib.query && lib.platform === 'all' && !lib.loading;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <header
        data-remixclip-titlebar
        data-remixclip-sidebar-chrome={sidebarCollapsed || sidebarCompact ? '' : undefined}
        className="@container/chat-header flex h-12 min-w-0 shrink-0 items-center gap-1.5 border-b border-border/60 px-3"
      >
        {(sidebarCollapsed || sidebarCompact) && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                ref={sidebarToggleRef}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('sidebar.open')}
                aria-controls="chat-sidebar"
                aria-expanded={sidebarCompact ? sidebarDrawerOpen : !sidebarCollapsed}
                className="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
                onClick={() => {
                  if (sidebarCompact) setSidebarDrawerOpen(true);
                  else {
                    setSidebarCollapsed(false);
                    requestAnimationFrame(() => sidebarSearchToggleRef.current?.focus());
                  }
                }}
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('sidebar.open')}</TooltipContent>
          </Tooltip>
        )}

        <h3 className="min-w-0 flex-1 truncate px-1 text-base font-semibold text-foreground">
          {t('tabs.library')}
          {lib.total > 0 && <span className="ml-1.5 text-[12px] font-normal text-muted-foreground">{lib.total}</span>}
        </h3>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <LibraryExtensionMenu>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('library.ext.aria')}
              title={t('library.ext.aria')}
              className="text-muted-foreground hover:text-foreground"
            >
              <Download className="size-4" aria-hidden="true" />
            </Button>
          </LibraryExtensionMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('library.moreAria')}
                title={t('library.moreAria')}
                className="text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem disabled={lib.counts.all === 0} onSelect={() => setConfirmClear(true)}>
                <Trash2 className="size-3.5" aria-hidden="true" />
                {t('library.clearAll')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DownloadsButton />
        </div>
      </header>

      {/* Filters and search */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {platformOptions.map((option) => {
            const active = lib.platform === option.key;
            return (
              <button
                key={option.key}
                type="button"
                onClick={() => lib.setPlatform(option.key)}
                className={cn(
                  'flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium outline-none transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'border border-border/60 bg-secondary/50 text-muted-foreground hover:border-border hover:bg-secondary hover:text-foreground',
                )}
              >
                {option.key !== 'all' && (
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: PLATFORM_META[option.key].color }}
                    aria-hidden="true"
                  />
                )}
                {option.label}
                <span className={cn('tabular-nums text-[11px]', active ? 'text-primary-foreground/70' : 'text-muted-foreground/70')}>{option.count}</span>
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <label className="flex h-8 w-44 items-center gap-1.5 rounded-lg border border-border/70 bg-secondary/40 px-2.5 transition-colors focus-within:border-ring/70 focus-within:bg-secondary/70 sm:w-56">
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              value={lib.query}
              onChange={(event) => lib.setQuery(event.target.value)}
              placeholder={t('library.searchPlaceholder')}
              aria-label={t('library.searchAria')}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {lib.query && (
              <button
                type="button"
                aria-label={t('common.clear')}
                onClick={() => lib.setQuery('')}
                className="shrink-0 rounded-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </label>
          <Select value={lib.sort} onValueChange={(value) => lib.setSort(value as LibrarySort)}>
            <SelectTrigger size="sm" className="h-8 w-[108px] gap-1 rounded-lg border-border/70 bg-secondary/40 px-2.5 text-[12px]" aria-label={t('library.sortAria')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {(Object.keys(SORT_LABEL_KEY) as LibrarySort[]).map((key) => (
                <SelectItem key={key} value={key} className="text-[12.5px]">{t(SORT_LABEL_KEY[key])}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Silent refresh bar: always holds a 2px slot; fades in only after 150ms, so
          an instant local round-trip shows nothing at all */}
      <div aria-hidden="true" className="h-0.5 shrink-0 overflow-hidden">
        <div
          className={cn(
            'h-full w-full bg-foreground/20 transition-opacity duration-200',
            lib.refreshing ? 'animate-pulse opacity-100 delay-150' : 'opacity-0 delay-0',
          )}
        />
      </div>

      {(lib.notice || lib.error || confirmClear) && (
        <div className="shrink-0 px-4 pb-2">
          {confirmClear ? (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-secondary/60 px-3 py-2 text-[12px]">
              <span>{t('library.confirmClear', { count: lib.counts.all })}</span>
              <div className="ml-auto flex items-center gap-1">
                <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmClear(false)}>{t('common.cancel')}</Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  onClick={() => { setConfirmClear(false); void lib.clearAll(); }}
                >
                  {t('common.clear')}
                </Button>
              </div>
            </div>
          ) : lib.error ? (
            <div role="alert" className="flex items-center gap-2 rounded-lg bg-secondary/60 px-3 py-2 text-[12px]">
              {lib.error}
              <Button type="button" variant="ghost" size="xs" className="ml-auto" onClick={() => void lib.refresh()}>{t('common.retry')}</Button>
            </div>
          ) : (
            <p role="status" className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <Sparkles className="size-3.5" aria-hidden="true" />
              {lib.notice}
            </p>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 scrollbar-thin">
        {lib.loading ? (
          <div ref={masonry.setContainer} className="flex items-start gap-5 pt-1">
            {masonry.columns.map((_, columnIndex) => (
              <div key={columnIndex} className="flex min-w-0 flex-1 flex-col gap-5">
                {SKELETON_ASPECTS.map((_, index) => (
                  <div key={index} className="animate-pulse">
                    <div
                      className="rounded-xl bg-secondary/70"
                      style={{ aspectRatio: SKELETON_ASPECTS[(columnIndex + index) % SKELETON_ASPECTS.length] }}
                    />
                    <div className="mt-2 h-3 w-5/6 rounded bg-secondary/70" />
                    <div className="mt-1.5 h-2.5 w-1/2 rounded bg-secondary/50" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : onboarding ? (
          <div className="mx-auto flex max-w-[520px] flex-col items-center px-4 py-14 text-center">
            <div className="mb-5 grid size-16 place-items-center rounded-2xl bg-secondary">
              <Images className="size-7 text-foreground/70" aria-hidden="true" />
            </div>
            <h2 className="text-[19px] font-semibold tracking-tight text-foreground">{t('library.onboardingTitle')}</h2>
            <p className="mt-2 max-w-[420px] text-[13px] leading-6 text-muted-foreground">
              {t('library.onboardingDesc')}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <LibraryExtensionMenu align="start">
                <Button type="button" size="sm" className="gap-1.5">
                  <Download className="size-3.5" aria-hidden="true" />
                  {t('library.ext.cta')}
                </Button>
              </LibraryExtensionMenu>
            </div>

            <div className="mt-9 grid w-full gap-2 text-left sm:grid-cols-3">
              {[
                { step: '01', title: t('library.step1Title'), desc: t('library.step1Desc') },
                { step: '02', title: t('library.step2Title'), desc: t('library.step2Desc') },
                { step: '03', title: t('library.step3Title'), desc: t('library.step3Desc') },
              ].map((item) => (
                <div key={item.step} className="rounded-xl border border-border/60 bg-background/40 px-3 py-3">
                  <span className="font-mono text-[10px] text-muted-foreground/60">{item.step}</span>
                  <p className="mt-1 text-[12.5px] font-medium text-foreground/85">{item.title}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        ) : lib.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-20 text-center text-muted-foreground">
            <Search className="mb-3 size-6 opacity-50" aria-hidden="true" />
            <p className="text-[13px]">{t('library.emptyTitle')}</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground/70">{t('library.emptyHint')}</p>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="mt-3"
              onClick={() => { lib.setQuery(''); lib.setPlatform('all'); }}
            >
              {t('library.clearFilters')}
            </Button>
          </div>
        ) : (
          <>
            <div ref={masonry.setContainer} className="flex items-start gap-5 pt-1">
              {masonry.columns.map((column, columnIndex) => (
                <div key={columnIndex} className="flex min-w-0 flex-1 flex-col gap-5">
                  {column.map((item) => (
                    <LibraryItemCard
                      key={item.id}
                      item={item}
                      onOpen={() => setSelectedId(item.id)}
                      onReplicate={onReplicate ? () => onReplicate(item) : undefined}
                    />
                  ))}
                </div>
              ))}
            </div>
            {lib.hasMore && (
              <div className="mt-6 flex justify-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={lib.loadingMore}
                  onClick={() => void lib.loadMore()}
                >
                  {lib.loadingMore && <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />}
                  {lib.loadingMore ? t('library.loadingMore') : t('library.loadMore', { count: lib.total - lib.items.length })}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <LibraryDetailDialog
        itemId={selectedId}
        summary={selectedSummary}
        onClose={() => setSelectedId(null)}
        onDeleted={(id) => {
          setSelectedId(null);
          void lib.removeItem(id);
        }}
        onReplicate={onReplicate
          // Close the detail first: the replicate dialog is modal too, and stacking two of them
          // leaves the user unsure which one the back button dismisses.
          ? (item) => { setSelectedId(null); onReplicate(item); }
          : undefined}
      />
    </div>
  );
}
