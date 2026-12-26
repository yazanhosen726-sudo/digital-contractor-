import { useDeferredValue, useMemo, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { CalendarDays, FileCheck2, Receipt } from 'lucide-react';
import { BusinessScreen } from '@/components/BusinessScreen';
import { DateValue, EmptyRecords, FilterBar, Money, PendingFeature, SearchRecords } from '@/components/BusinessUi';
import { DcCard, DcDarkCard, DcStatusChip } from '@/components/dc/DcUi';
import { Totals } from '@/components/Screen';
import { financialReport } from '@/lib/finance/report';
import { useLanguage } from '@/lib/language';
import { screenHead, type BusinessRecords } from '@/lib/screen-data';

export const Route = createFileRoute('/_authenticated/expenses')({
  head: () => screenHead('Expenses', 'Review your organization’s recorded construction expenses and payment obligations.'),
  component: ExpensesPage,
});

function ExpensesPage() {
  return <BusinessScreen title="Expenses">{data => <ExpensesContent data={data} />}</BusinessScreen>;
}

function ExpensesContent({ data }: { data: BusinessRecords }) {
  const { t } = useLanguage();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState('all');

  const report = useMemo(() => financialReport(data), [data]);
  const projects = useMemo(
    () => new Map(data.projects.map(project => [project.id, project.name])),
    [data.projects],
  );
  const suppliers = useMemo(
    () => new Map(data.suppliers.map(supplier => [supplier.id, supplier.name])),
    [data.suppliers],
  );
  const statusCounts = useMemo(() => {
    let recorded = 0;
    let draft = 0;
    for (const row of data.expenses) {
      if (row.status === 'recorded') recorded += 1;
      else if (row.status === 'draft') draft += 1;
    }
    return { recorded, draft };
  }, [data.expenses]);
  const rows = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return data.expenses.filter(expense => {
      if (filter !== 'all' && filter !== expense.status && !(filter === 'review' && expense.needs_review)) {
        return false;
      }
      if (!query) return true;
      const text = `${expense.description} ${expense.invoice_number ?? ''} ${projects.get(expense.project_id ?? '') ?? ''} ${suppliers.get(expense.supplier_id ?? '') ?? ''}`.toLowerCase();
      return text.includes(query);
    });
  }, [data.expenses, deferredSearch, filter, projects, suppliers]);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <DcDarkCard>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-surface/70">{t('Actual cost')}</p>
          <Totals values={report.actualCosts} dark />
        </DcDarkCard>
        <DcCard className="flex flex-col justify-center">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-muted">{t('Payables')}</p>
          <Totals values={report.payables} />
        </DcCard>
      </div>

      <PendingFeature
        title={t('Add expense / Scan receipt')}
        description={t('Expense entry and receipt scanning are not connected yet. Existing records remain available below.')}
      />

      <div className="space-y-3">
        <SearchRecords value={search} onChange={setSearch} placeholder={t('Search vendor, project, or invoice…')} />
        <FilterBar
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('All'), count: data.expenses.length },
            { value: 'recorded', label: t('Recorded'), count: statusCounts.recorded },
            { value: 'draft', label: t('Draft'), count: statusCounts.draft },
            { value: 'review', label: t('Review required'), count: report.reviewCount },
          ]}
        />
      </div>

      <div className="flex items-center justify-between px-1 text-xs font-medium text-dc-muted">
        <span>{t('Recent transactions')}</span>
        <span>{t('Sorted by date')}</span>
      </div>

      {rows.length === 0 ? (
        <EmptyRecords>{t('No expenses found')}</EmptyRecords>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {rows.map(expense => (
            <DcCard key={expense.id} className="transition hover:-translate-y-0.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-dc-ivory text-dc-bronze">
                    <Receipt className="size-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="break-words text-[15px] font-semibold tracking-tight text-dc-ink">
                      <bdi>{expense.description}</bdi>
                    </h2>
                    <p className="mt-1 text-xs text-dc-muted">
                      <bdi>{projects.get(expense.project_id ?? '') ?? t('General business expense')}</bdi>
                      {expense.supplier_id ? (
                        <>
                          {' · '}
                          <bdi>{suppliers.get(expense.supplier_id) ?? t('Not available')}</bdi>
                        </>
                      ) : null}
                    </p>
                  </div>
                </div>
                <div className="text-end">
                  <Money value={expense.total_amount} currency={expense.currency} className="text-base font-bold text-dc-ink" />
                  <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
                    <DcStatusChip status={expense.status} />
                    {expense.needs_review && (
                      <span className="inline-flex h-7 items-center whitespace-nowrap rounded-full bg-dc-ivory px-3 text-[11px] font-semibold text-dc-danger shadow-[inset_0_0_0_1px_rgb(181_82_59/0.35)]">
                        {t('Review required')}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-dc-ink/8 pt-3 text-xs text-dc-muted">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays className="size-3.5 text-dc-bronze" aria-hidden="true" />
                  <DateValue value={expense.transaction_date} />
                </span>
                <span className="inline-flex items-center gap-1.5">
                  {expense.document_id && <FileCheck2 className="size-3.5 text-dc-bronze" aria-hidden="true" />}
                  <span>
                    {expense.document_id ? t('Document attached') : t('No attachment')}
                    {expense.invoice_number ? ` · ${expense.invoice_number}` : ''}
                  </span>
                </span>
              </div>
            </DcCard>
          ))}
        </div>
      )}
    </div>
  );
}
