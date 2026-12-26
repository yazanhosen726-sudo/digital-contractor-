import { useState, type ReactNode } from 'react';
import { Building2, Info, Search, X, type LucideIcon } from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { cn } from '@/lib/utils';

/** Digital Contractor monogram mark matching the journey image bronze architectural emblem. */
export function BrandMark({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const dims = size === 'sm' ? 'size-8 text-xs rounded-[10px]' : size === 'lg' ? 'size-12 text-lg rounded-[14px]' : 'size-9 text-sm rounded-[11px]';
  return (
    <span
      aria-hidden="true"
      className={cn(
        'dc-bronze-gradient inline-grid shrink-0 place-items-center font-extrabold tracking-tight text-dc-ink shadow-[0_6px_18px_-6px_rgb(168_118_69/0.55)]',
        dims,
      )}
    >
      DC
    </span>
  );
}

const STATUS_DOTS: Record<string, string> = {
  active: 'bg-dc-success',
  'in-progress': 'bg-dc-success',
  completed: 'bg-dc-bronze-light',
  paid: 'bg-dc-success',
  planning: 'bg-dc-surface/75',
  on_hold: 'bg-dc-bronze',
  'on-hold': 'bg-dc-bronze',
  pending: 'bg-dc-bronze-light',
  draft: 'bg-dc-surface/70',
  issued: 'bg-dc-success',
  partially_invoiced: 'bg-dc-bronze-light',
  closed: 'bg-dc-surface/65',
  recorded: 'bg-dc-success',
  overdue: 'bg-[#f19b88]',
  cancelled: 'bg-[#f19b88]',
  void: 'bg-[#f19b88]',
};

const STATUS_LABELS: Record<string, string> = {
  active: 'In Progress',
  planning: 'Planning',
  on_hold: 'On Hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** Dark translucent status chip matching the approved v0 ProjectCard aesthetic. */
export function DcStatusChip({ status, overlay = false, className }: { status: string; overlay?: boolean; className?: string }) {
  const { t } = useLanguage();
  const label = STATUS_LABELS[status] ? t(STATUS_LABELS[status]) : t(status);
  const dot = STATUS_DOTS[status] ?? 'bg-dc-surface/75';
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full pe-3 ps-2.5 text-[12px] font-semibold leading-none',
        overlay ? 'bg-dc-slate/85 text-dc-surface backdrop-blur-md' : 'bg-dc-ink/90 text-dc-surface',
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-2 rounded-full', dot)} />
      {label}
    </span>
  );
}

/** Signature warm bronze gradient progress bar matching v0 ProjectCard and Journey screens. */
export function DcProgressBar({ value, dark = false, className }: { value: number; dark?: boolean; className?: string }) {
  const clamped = Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('h-2 overflow-hidden rounded-full', dark ? 'bg-dc-surface/15' : 'bg-dc-track', className)}
    >
      <div
        className="h-full rounded-full bg-gradient-to-r from-dc-bronze to-dc-bronze-light transition-[width] duration-500 rtl:bg-gradient-to-l"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

/** Rounded warm linen surface card matching v0 card elevation. */
export function DcCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('rounded-[22px] bg-dc-surface p-4 shadow-dc-card sm:p-5', className)}>
      {children}
    </div>
  );
}

/** Dark obsidian architectural showcase panel from Journey Screens 1, 3, and 9. */
export function DcDarkCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('dc-feature rounded-[24px] p-5 sm:p-6', className)}>
      {children}
    </div>
  );
}

/** Pill search field matching the approved v0 ProjectsPage reference. */
export function DcSearchField({
  id,
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label?: string;
  className?: string;
}) {
  const { t } = useLanguage();
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search className="pointer-events-none absolute start-4 top-1/2 size-4 -translate-y-1/2 text-dc-placeholder" aria-hidden="true" />
      <input
        id={id}
        type="search"
        value={value}
        aria-label={label ?? t('Search records')}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full rounded-full bg-dc-ivory ps-11 pe-10 text-sm text-dc-ink placeholder:text-dc-placeholder shadow-[inset_0_0_0_1px_rgb(20_20_20/0.06)] transition focus:bg-dc-surface focus:outline-none focus:ring-2 focus:ring-dc-bronze"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('Clear filters')}
          className="absolute end-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-dc-muted hover:bg-dc-track hover:text-dc-ink"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** Interactive segmented filter chips matching v0 StatusFilter. */
export function DcFilterChips<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; count?: number | undefined }[];
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="dc-no-scrollbar flex gap-2 overflow-x-auto pb-1"
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze',
              active
                ? 'bg-dc-ink text-dc-surface shadow-sm'
                : 'bg-dc-surface text-dc-muted shadow-[0_1px_2px_rgb(20_20_20/0.05)] hover:text-dc-ink',
            )}
          >
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span className={cn('text-xs tabular-nums', active ? 'text-dc-bronze-light' : 'text-dc-placeholder')}>
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Project Details Hub 2x3 module tile matching Journey Screen 7. */
export function DcModuleTile({
  icon: Icon,
  title,
  meta,
  onClick,
  active = false,
}: {
  icon: LucideIcon;
  title: string;
  meta: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex min-h-[108px] flex-col items-start justify-between rounded-[20px] p-4 text-start transition active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze',
        active
          ? 'bg-dc-ink text-dc-surface shadow-dc-float'
          : 'bg-dc-surface text-dc-ink shadow-dc-card hover:-translate-y-0.5',
      )}
    >
      <span
        className={cn(
          'grid size-10 place-items-center rounded-[13px] transition',
          active ? 'bg-dc-bronze/25 text-dc-bronze-light' : 'bg-dc-ivory text-dc-bronze',
        )}
      >
        <Icon className="size-5" strokeWidth={1.9} aria-hidden="true" />
      </span>
      <span className="mt-3 block w-full min-w-0">
        <span className="block truncate text-[15px] font-semibold tracking-tight">{title}</span>
        <span className={cn('mt-0.5 block truncate text-xs tabular-nums', active ? 'text-dc-surface/75' : 'text-dc-muted')}>
          {meta}
        </span>
      </span>
    </button>
  );
}

/** Subtle disclosure banner marking UI-only preview features not yet backed by database storage. */
export function PreviewNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-[16px] bg-dc-ivory/90 px-3.5 py-2.5 text-xs text-dc-muted shadow-[inset_0_0_0_1px_rgb(20_20_20/0.06)]">
      <Info className="mt-0.5 size-4 shrink-0 text-dc-bronze" aria-hidden="true" />
      <p className="leading-relaxed">{children}</p>
    </div>
  );
}

/** Resilient architectural image with styled CSS fallback so broken images never occur. */
export function DcImg({
  src,
  alt,
  className,
  loading = 'lazy',
}: {
  src: string;
  alt: string;
  className?: string;
  loading?: 'eager' | 'lazy';
}) {
  const [failed, setFailed] = useState(false);
  if (failed || !src) {
    return (
      <div
        aria-label={alt}
        className={cn(
          'flex items-center justify-center bg-gradient-to-br from-dc-charcoal via-dc-slate to-dc-bronze/40 text-dc-bronze-light/80',
          className,
        )}
      >
        <Building2 className="size-8" strokeWidth={1.5} aria-hidden="true" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
