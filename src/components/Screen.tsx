import type { ReactNode } from 'react';
import { AppHeader } from './AppHeader';
import { useLanguage } from '@/lib/language';

export function Screen({
  title,
  subtitle,
  orgName,
  children,
  action,
  hideTitle = false,
}: {
  title: string;
  subtitle?: string | undefined;
  orgName?: string | undefined;
  children: ReactNode;
  action?: ReactNode;
  hideTitle?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <>
      <AppHeader orgName={orgName} />
      <main className="dc-main min-h-[calc(100dvh-3.75rem)] bg-dc-canvas">
        <div className="dc-content">
          {!hideTitle && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 sm:mb-6">
              <div className="min-w-0">
                <h1 className="text-[28px] font-bold leading-tight tracking-tight text-dc-ink sm:text-[32px]">
                  {t(title)}
                </h1>
                {subtitle && <p className="mt-1 text-sm text-dc-muted">{subtitle}</p>}
              </div>
              {action}
            </div>
          )}
          {children}
        </div>
      </main>
    </>
  );
}

export function Totals({ values, dark = false }: { values: Record<string, string>; dark?: boolean }) {
  const { language, t } = useLanguage();
  const entries = Object.entries(values);
  return (
    <div className="space-y-1">
      {entries.length ? (
        entries.map(([currency, value]) => (
          <bdi
            key={currency}
            className={`block break-words text-2xl font-bold tabular-nums tracking-tight ${
              dark ? 'text-dc-surface' : 'text-dc-ink'
            }`}
          >
            {Number(value).toLocaleString(language === 'ar' ? 'ar' : 'en-US', {
              style: 'currency',
              currency,
            })}
          </bdi>
        ))
      ) : (
        <span className={`text-sm ${dark ? 'text-dc-surface/65' : 'text-dc-muted'}`}>
          {t('No currency totals')}
        </span>
      )}
    </div>
  );
}