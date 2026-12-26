import { useMemo, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BusinessScreen } from '@/components/BusinessScreen';
import { EmptyRecords, Money } from '@/components/BusinessUi';
import { DcCard, DcDarkCard, DcProgressBar } from '@/components/dc/DcUi';
import { Totals } from '@/components/Screen';
import { centsToString, toCents } from '@/lib/finance/money';
import { financialReport } from '@/lib/finance/report';
import { useLanguage } from '@/lib/language';
import { screenHead, type BusinessRecords } from '@/lib/screen-data';

export const Route = createFileRoute('/_authenticated/analytics')({
  head: () => screenHead('Financial analytics', 'Deterministic cash flow, cost, invoice and project financial reporting.'),
  component: AnalyticsPage,
});

function AnalyticsPage() {
  return <BusinessScreen title="Financial analytics">{data => <AnalyticsContent data={data} />}</BusinessScreen>;
}

function AnalyticsContent({ data }: { data: BusinessRecords }) {
  const { t, language } = useLanguage();
  const [days, setDays] = useState(30);
  const [currency, setCurrency] = useState('');

  const fullReport = useMemo(() => financialReport(data), [data]);

  const paidInvoices = useMemo(() => {
    const paidByReceivable = new Map<string, bigint>();
    for (const payment of data.payments) {
      if (payment.receivable_id && payment.direction === 'incoming') {
        paidByReceivable.set(
          payment.receivable_id,
          (paidByReceivable.get(payment.receivable_id) ?? 0n) + toCents(payment.amount),
        );
      }
    }
    let count = 0;
    for (const invoice of data.receivables) {
      if (invoice.status !== 'issued') continue;
      const total = toCents(invoice.total_amount);
      if (total > 0n && (paidByReceivable.get(invoice.id) ?? 0n) >= total) count += 1;
    }
    return count;
  }, [data.payments, data.receivables]);

  const { periodPayments, periodReport, currencies } = useMemo(() => {
    const cutoff = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const filtered = data.payments.filter(payment => payment.payment_date >= cutoff);
    return {
      periodPayments: filtered,
      periodReport: financialReport({ ...data, payments: filtered }),
      currencies: [...new Set(filtered.map(payment => payment.currency))],
    };
  }, [data, days]);

  const chartCurrency = currencies.includes(currency) ? currency : currencies[0] ?? '';

  const chart = useMemo(() => {
    const daily = new Map<string, bigint>();
    for (const payment of periodPayments) {
      if (payment.currency !== chartCurrency) continue;
      const amount = payment.direction === 'incoming' ? toCents(payment.amount) : -toCents(payment.amount);
      daily.set(payment.payment_date, (daily.get(payment.payment_date) ?? 0n) + amount);
    }
    return [...daily.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, amount]) => ({ date, amount: Number(centsToString(amount)) }));
  }, [periodPayments, chartCurrency]);

  return (
    <div className="space-y-5">
      <div
        className="grid grid-cols-4 gap-1 rounded-full bg-dc-ivory p-1 shadow-[inset_0_0_0_1px_rgb(20_20_20/0.05)]"
        role="group"
        aria-label={t('Payment period')}
      >
        {[7, 30, 90, 365].map(value => (
          <button
            key={value}
            type="button"
            aria-pressed={days === value}
            onClick={() => setDays(value)}
            className={`h-9 rounded-full text-xs font-semibold tabular-nums transition ${
              days === value
                ? 'bg-dc-ink text-dc-surface shadow-sm'
                : 'text-dc-muted hover:text-dc-ink'
            }`}
          >
            {value === 365 ? '1Y' : `${value}D`}
          </button>
        ))}
      </div>

      <DcCard>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-dc-muted">{t('Cash flow')}</p>
            <h2 className="mt-1 text-base font-bold tracking-tight text-dc-ink">{t('Payment activity by date')}</h2>
          </div>
          {currencies.length > 0 && (
            <select
              aria-label={t('Currency')}
              className="h-9 rounded-full bg-dc-ivory px-3.5 text-xs font-semibold text-dc-ink shadow-[inset_0_0_0_1px_rgb(20_20_20/0.08)] focus:outline-none focus:ring-2 focus:ring-dc-bronze"
              value={chartCurrency}
              onChange={event => setCurrency(event.target.value)}
            >
              {currencies.map(code => (
                <option key={code}>{code}</option>
              ))}
            </select>
          )}
        </div>
        {chart.length === 0 ? (
          <div className="rounded-[16px] bg-dc-ivory/70 px-6 py-10 text-center text-sm text-dc-muted">
            {t('No payment activity in this period')}
          </div>
        ) : (
          <div className="h-60 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="dcCashFlowFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#a87645" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#e8c194" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgb(20 20 20 / 0.08)" strokeDasharray="3 3" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(date: string) =>
                    new Intl.DateTimeFormat(language === 'ar' ? 'ar' : 'en-US', {
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    }).format(new Date(`${date}T00:00:00Z`))
                  }
                  tick={{ fill: '#5f5953', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#5f5953', fontSize: 11 }}
                  width={56}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: '14px',
                    border: '1px solid rgb(20 20 20 / 0.08)',
                    backgroundColor: '#1c1b1a',
                    color: '#f6f2ee',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="amount"
                  name={chartCurrency}
                  stroke="#a87645"
                  strokeWidth={2.5}
                  fill="url(#dcCashFlowFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </DcCard>

      <div className="grid gap-3 sm:grid-cols-3">
        <DcCard>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-muted">{t('Cash in')}</p>
          <Totals values={periodReport.cashIn} />
        </DcCard>
        <DcCard>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-muted">{t('Cash out')}</p>
          <Totals values={periodReport.cashOut} />
        </DcCard>
        <DcDarkCard>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-surface/70">{t('Net cash')}</p>
          <Totals values={periodReport.netCash} dark />
        </DcDarkCard>
      </div>

      <section className="space-y-3">
        <h2 className="px-1 text-lg font-bold tracking-tight text-dc-ink">{t('Quick stats')}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <DcCard>
            <p className="text-xs font-medium text-dc-muted">{t('Total projects')}</p>
            <p className="mt-2 text-2xl font-extrabold tabular-nums text-dc-ink">{data.projects.length}</p>
          </DcCard>
          <DcCard>
            <p className="text-xs font-medium text-dc-muted">{t('Paid invoices')}</p>
            <p className="mt-2 text-2xl font-extrabold tabular-nums text-dc-ink">{paidInvoices}</p>
          </DcCard>
          <DcCard>
            <p className="mb-2 text-xs font-medium text-dc-muted">{t('Actual cost')}</p>
            <Totals values={fullReport.actualCosts} />
          </DcCard>
          <DcCard>
            <p className="mb-2 text-xs font-medium text-dc-muted">{t('Outstanding')}</p>
            <Totals values={fullReport.receivables} />
          </DcCard>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="px-1 text-lg font-bold tracking-tight text-dc-ink">{t('Project financial summary')}</h2>
        {fullReport.projects.length === 0 ? (
          <EmptyRecords>{t('No projects found')}</EmptyRecords>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {fullReport.projects.map(project => (
              <DcCard key={project.id}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 break-words text-[15px] font-semibold tracking-tight text-dc-ink">
                    <bdi>{project.name}</bdi>
                  </h3>
                  {project.budgetConsumption !== null && (
                    <span className="shrink-0 rounded-full bg-dc-ivory px-2.5 py-1 text-xs font-semibold tabular-nums text-dc-ink">
                      {project.budgetConsumption}% {t('budget used')}
                    </span>
                  )}
                </div>
                <div className="mt-3">
                  <p className="text-xs text-dc-muted">{t('Actual cost')}</p>
                  <Money value={project.actualCost} currency={project.currency} className="text-lg font-bold text-dc-ink" />
                </div>
                {project.budgetConsumption !== null && (
                  <DcProgressBar value={project.budgetConsumption} className="mt-3" />
                )}
                {project.issues.length > 0 && (
                  <p className="mt-2.5 text-xs font-medium text-dc-danger">{project.issues.join(' · ')}</p>
                )}
              </DcCard>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
