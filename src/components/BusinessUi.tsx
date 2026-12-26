import { Clock3 } from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { DcFilterChips, DcSearchField } from '@/components/dc/DcUi';

export function Money({
  value,
  currency,
  className = 'text-lg font-bold',
}: {
  value: string | number | null | undefined;
  currency: string;
  className?: string;
}) {
  const { language, t } = useLanguage();
  if (value === null || value === undefined) {
    return <span className="text-sm text-dc-muted">{t('Not available')}</span>;
  }
  return (
    <bdi className={`break-words tabular-nums ${className}`}>
      {Number(value).toLocaleString(language === 'ar' ? 'ar' : 'en-US', {
        style: 'currency',
        currency,
      })}
    </bdi>
  );
}

export function DateValue({ value }: { value: string | null }) {
  const { language, t } = useLanguage();
  if (!value) return <span>{t('Not available')}</span>;
  return (
    <time dateTime={value} className="tabular-nums">
      {new Intl.DateTimeFormat(language === 'ar' ? 'ar' : 'en-US', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(new Date(`${value.slice(0, 10)}T00:00:00Z`))}
    </time>
  );
}

export function SearchRecords({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return <DcSearchField value={value} onChange={onChange} placeholder={placeholder} className="flex-1" />;
}

export function FilterBar({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; count?: number }[];
}) {
  return <DcFilterChips value={value} onChange={onChange} options={options} />;
}

export function PendingFeature({ title, description }: { title: string; description: string }) {
  return (
    <section
      className="flex items-start gap-3 rounded-[20px] border border-dashed border-dc-bronze/40 bg-dc-ivory/75 p-4"
      aria-label={title}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-[12px] bg-dc-surface text-dc-bronze shadow-xs">
        <Clock3 className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-dc-ink">{title}</h2>
        <p className="mt-0.5 text-sm leading-relaxed text-dc-muted">{description}</p>
      </div>
    </section>
  );
}

export function EmptyRecords({ children }: { children: string }) {
  return (
    <div className="rounded-[22px] bg-dc-surface px-6 py-12 text-center text-sm text-dc-muted shadow-dc-card">
      {children}
    </div>
  );
}
