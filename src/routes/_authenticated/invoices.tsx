import { useDeferredValue, useMemo, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, FileText, Pencil, Plus } from 'lucide-react';
import { BusinessScreen } from '@/components/BusinessScreen';
import { DateValue, EmptyRecords, FilterBar, Money, PendingFeature, SearchRecords } from '@/components/BusinessUi';
import { DcCard, DcDarkCard, DcStatusChip } from '@/components/dc/DcUi';
import { Totals } from '@/components/Screen';
import { CreateInvoiceDraftDialog, InvoiceDraftEditorDialog } from '@/components/InvoiceDraftDialog';
import { centsToString, toCents } from '@/lib/finance/money';
import { financialReport } from '@/lib/finance/report';
import { computeInvoiceBalanceStatus } from '@/lib/invoice-draft';
import { useLanguage } from '@/lib/language';
import { membershipQuery, WRITE_ROLES } from '@/lib/org';
import { screenHead, sumCurrency, type BusinessRecords } from '@/lib/screen-data';

export const Route = createFileRoute('/_authenticated/invoices')({
  head: () => screenHead('Invoices', 'Review client invoices, draft invoices from issued BOQs, collected payments and outstanding balances.'),
  component: InvoicesPage,
});

function InvoicesPage() {
  return <BusinessScreen title="Invoices">{data => <InvoicesContent data={data} />}</BusinessScreen>;
}

function InvoicesContent({ data }: { data: BusinessRecords }) {
  const { t } = useLanguage();
  const { data: membership } = useQuery(membershipQuery);
  const canWrite = membership ? WRITE_ROLES.includes(membership.role) : false;

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState('all');
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [openDraftId, setOpenDraftId] = useState<string | null>(null);

  const report = useMemo(() => financialReport(data), [data]);
  const projects = useMemo(
    () => new Map(data.projects.map(project => [project.id, project.name])),
    [data.projects],
  );
  const projectOptions = useMemo(
    () => data.projects.map(project => ({ id: project.id, name: project.name, currency: project.currency })),
    [data.projects],
  );

  const { paidByReceivable, collected } = useMemo(() => {
    const paidMap = new Map<string, bigint>();
    const incomingReceivablePayments: BusinessRecords['payments'] = [];
    for (const payment of data.payments) {
      if (payment.direction === 'incoming' && payment.receivable_id) {
        incomingReceivablePayments.push(payment);
        paidMap.set(
          payment.receivable_id,
          (paidMap.get(payment.receivable_id) ?? 0n) + toCents(payment.amount),
        );
      }
    }
    return {
      paidByReceivable: paidMap,
      collected: sumCurrency(incomingReceivablePayments, payment => payment.amount),
    };
  }, [data.payments]);

  const enrichedInvoices = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    let awaitingCount = 0;
    let draftCount = 0;
    const items = data.receivables.map(invoice => {
      const paid = paidByReceivable.get(invoice.id) ?? 0n;
      const balance = computeInvoiceBalanceStatus(invoice, paid, today);
      if (balance.status === 'pending' || balance.status === 'overdue') awaitingCount += 1;
      if (balance.status === 'draft') draftCount += 1;
      return { invoice, status: balance.status, paid: balance.paidCents, remaining: balance.remainingCents };
    });
    return { items, awaiting: awaitingCount, draftCount };
  }, [data.receivables, paidByReceivable]);

  const rows = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return enrichedInvoices.items.filter(({ invoice, status }) => {
      if (filter !== 'all' && filter !== status) {
        return false;
      }
      if (!query) return true;
      const text = `${invoice.reference} ${projects.get(invoice.project_id ?? '') ?? ''}`.toLowerCase();
      return text.includes(query);
    });
  }, [enrichedInvoices.items, deferredSearch, filter, projects]);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <DcDarkCard>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-surface/70">{t('Collected')}</p>
          <Totals values={collected} dark />
        </DcDarkCard>
        <DcCard className="flex flex-col justify-center">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-muted">{t('Outstanding')}</p>
          <Totals values={report.receivables} />
          <p className="mt-2 text-xs tabular-nums text-dc-muted">
            {enrichedInvoices.awaiting} {t('awaiting payment')}
          </p>
        </DcCard>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchRecords value={search} onChange={setSearch} placeholder={t('Search invoices…')} />
        {canWrite && (
          <button
            type="button"
            onClick={() => setCreatingDraft(true)}
            className="dc-bronze-gradient inline-flex h-11 shrink-0 items-center gap-2 rounded-full px-5 text-sm font-semibold text-dc-ink shadow-md transition hover:opacity-95 active:scale-[0.98]"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t('New invoice draft')}</span>
          </button>
        )}
      </div>

      <FilterBar
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: t('All'), count: data.receivables.length },
          { value: 'draft', label: t('Draft'), count: enrichedInvoices.draftCount },
          { value: 'paid', label: t('Paid') },
          { value: 'pending', label: t('Pending') },
          { value: 'overdue', label: t('Overdue') },
          { value: 'void', label: t('Void') },
        ]}
      />

      {rows.length === 0 ? (
        <EmptyRecords>{t('No invoices found')}</EmptyRecords>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {rows.map(({ invoice, status, paid, remaining }) => (
            <DcCard key={invoice.id} className="transition hover:-translate-y-0.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-dc-ivory text-dc-bronze">
                    <FileText className="size-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="break-words text-[15px] font-semibold tracking-tight text-dc-ink">
                      <bdi>{invoice.reference}</bdi>
                    </h2>
                    <p className="mt-1 text-sm text-dc-muted">
                      <bdi>{projects.get(invoice.project_id ?? '') ?? t('No linked project')}</bdi>
                    </p>
                  </div>
                </div>
                <div className="text-end">
                  <Money value={invoice.total_amount} currency={invoice.currency} className="text-base font-bold text-dc-ink" />
                  <div className="mt-1.5 flex justify-end">
                    <DcStatusChip status={status} />
                  </div>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-dc-ink/8 pt-3 text-xs text-dc-muted">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays className="size-3.5 text-dc-bronze" aria-hidden="true" />
                  <DateValue value={invoice.issue_date} />
                  {invoice.due_date ? (
                    <>
                      {' · '}
                      {t('Due date')}: <DateValue value={invoice.due_date} />
                    </>
                  ) : null}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  {status !== 'draft' && status !== 'void' && (paid > 0n || remaining > 0n) && (
                    <span>
                      {t('Collected')}:{' '}
                      <Money value={centsToString(paid)} currency={invoice.currency} className="font-semibold text-dc-ink" />
                      {' · '}
                      {t('Outstanding')}:{' '}
                      <Money value={centsToString(remaining)} currency={invoice.currency} className="font-semibold text-dc-ink" />
                    </span>
                  )}
                  {status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => setOpenDraftId(invoice.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-dc-ink px-3.5 text-xs font-semibold text-dc-surface transition hover:bg-dc-slate"
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                      <span>{canWrite ? t('Edit draft') : t('Open draft')}</span>
                    </button>
                  )}
                </div>
              </div>
            </DcCard>
          ))}
        </div>
      )}

      <PendingFeature
        title={t('Payments & issuing unavailable')}
        description={t('Creating, reopening and editing invoice drafts from issued BOQs uses the existing invoice workflow when database storage is ready. Issuing/finalizing invoices and recording new payments do not have backend functions yet; balances above reflect recorded payments.')}
      />

      {creatingDraft && (
        <CreateInvoiceDraftDialog
          open
          onOpenChange={open => { if (!open) setCreatingDraft(false); }}
          projects={projectOptions}
          onCreated={invoiceId => {
            setCreatingDraft(false);
            setOpenDraftId(invoiceId);
          }}
        />
      )}

      {openDraftId && (
        <InvoiceDraftEditorDialog
          key={openDraftId}
          invoiceId={openDraftId}
          canWrite={canWrite}
          onClose={() => setOpenDraftId(null)}
        />
      )}
    </div>
  );
}

