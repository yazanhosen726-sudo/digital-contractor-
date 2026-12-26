import { useDeferredValue, useMemo, useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Package } from 'lucide-react';
import { BusinessScreen } from '@/components/BusinessScreen';
import { DateValue, EmptyRecords, FilterBar, Money, PendingFeature, SearchRecords } from '@/components/BusinessUi';
import { DcCard, DcDarkCard, DcStatusChip } from '@/components/dc/DcUi';
import { PriceCatalogSection, ProjectProcurementPanel } from '@/components/ProjectProcurementPanel';
import { Totals } from '@/components/Screen';
import { useLanguage } from '@/lib/language';
import { membershipQuery, WRITE_ROLES } from '@/lib/org';
import { screenHead, sumCurrency, type BusinessRecords } from '@/lib/screen-data';

const STATUSES = ['draft', 'issued', 'partially_invoiced', 'closed', 'cancelled'] as const;
type ProcurementView = 'orders' | 'workflows' | 'catalog';

export const Route = createFileRoute('/_authenticated/procurement')({
  head: () => screenHead('Procurement', 'Review purchase orders, project procurement items, deliveries, price catalog and indicative estimates.'),
  component: ProcurementPage,
});

function ProcurementPage() {
  return <BusinessScreen title="Procurement">{data => <ProcurementContent data={data} />}</BusinessScreen>;
}

function ProcurementContent({ data }: { data: BusinessRecords }) {
  const { t } = useLanguage();
  const { data: membership } = useQuery(membershipQuery);
  const canWrite = membership ? WRITE_ROLES.includes(membership.role) : false;

  const [view, setView] = useState<ProcurementView>('orders');
  const [selectedProjectId, setSelectedProjectId] = useState<string>(data.projects[0]?.id ?? '');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState('all');

  const projects = useMemo(
    () => new Map(data.projects.map(project => [project.id, project.name])),
    [data.projects],
  );
  const suppliers = useMemo(
    () => new Map(data.suppliers.map(supplier => [supplier.id, supplier.name])),
    [data.suppliers],
  );
  const selectedProject = useMemo(
    () => data.projects.find(project => project.id === selectedProjectId) ?? data.projects[0] ?? null,
    [data.projects, selectedProjectId],
  );
  const defaultCurrency = membership?.organizations?.reporting_currency ?? selectedProject?.currency ?? 'USD';

  const { orderValues, active, counts } = useMemo(() => {
    const nonCancelled: BusinessRecords['purchase_orders'] = [];
    const nextCounts: Record<string, number> = {
      draft: 0,
      issued: 0,
      partially_invoiced: 0,
      closed: 0,
      cancelled: 0,
    };
    let activeCount = 0;
    for (const order of data.purchase_orders) {
      if (order.status !== 'cancelled') nonCancelled.push(order);
      if (order.status === 'issued' || order.status === 'partially_invoiced') activeCount += 1;
      if (order.status in nextCounts) {
        nextCounts[order.status] = (nextCounts[order.status] ?? 0) + 1;
      }
    }
    return {
      orderValues: sumCurrency(nonCancelled, order => order.total_amount),
      active: activeCount,
      counts: nextCounts,
    };
  }, [data.purchase_orders]);

  const rows = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return data.purchase_orders.filter(order => {
      if (filter !== 'all' && filter !== order.status) return false;
      if (!query) return true;
      const text = `${order.po_number} ${projects.get(order.project_id ?? '') ?? ''} ${suppliers.get(order.supplier_id) ?? ''} ${order.notes ?? ''}`.toLowerCase();
      return text.includes(query);
    });
  }, [data.purchase_orders, deferredSearch, filter, projects, suppliers]);

  return (
    <div className="space-y-5">
      <div className="dc-no-scrollbar flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={t('Procurement')}>
        {(
          [
            ['orders', 'Purchase orders'],
            ['workflows', 'Items, deliveries & estimates'],
            ['catalog', 'Price catalog'],
          ] as const
        ).map(([id, label]) => {
          const isActive = view === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setView(id)}
              className={`inline-flex h-10 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-xs font-semibold transition ${
                isActive
                  ? 'bg-dc-ink text-dc-surface shadow-dc-float'
                  : 'bg-dc-surface text-dc-muted shadow-[0_1px_2px_rgb(20_20_20/0.05)] hover:text-dc-ink'
              }`}
            >
              {t(label)}
            </button>
          );
        })}
      </div>

      {view === 'orders' && (
        <>
          <DcDarkCard>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-dc-surface/70">{t('Procurement overview')}</p>
                <div className="mt-2">
                  <Totals values={orderValues} dark />
                </div>
                <p className="mt-1 text-xs text-dc-surface/65">{t('Purchase order value, excluding cancelled orders')}</p>
              </div>
              <div className="rounded-[16px] bg-dc-graphite px-4 py-3 text-end shadow-[inset_0_0_0_1px_rgb(246_242_238/0.08)]">
                <p className="text-sm font-bold tabular-nums text-dc-bronze-light">
                  {active} {t('Active POs')}
                </p>
                <p className="mt-0.5 text-xs tabular-nums text-dc-surface/65">
                  {data.purchase_orders.length} {t('total orders')}
                </p>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2.5">
              {([
                ['draft', 'Draft', counts['draft'] ?? 0],
                ['issued', 'Issued', active],
                ['closed', 'Closed', counts['closed'] ?? 0],
              ] as const).map(([status, label, value]) => (
                <div key={status} className="rounded-[16px] bg-dc-surface/8 p-3 backdrop-blur-sm">
                  <p className="text-xs text-dc-surface/70">{t(label)}</p>
                  <p className="mt-1 text-xl font-bold tabular-nums text-dc-surface">{value}</p>
                </div>
              ))}
            </div>
          </DcDarkCard>

          <div className="space-y-3">
            <SearchRecords value={search} onChange={setSearch} placeholder={t('Search PO, supplier, or project…')} />
            <FilterBar
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: t('All'), count: data.purchase_orders.length },
                ...STATUSES.map(status => ({
                  value: status as string,
                  label: t(
                    status === 'draft'
                      ? 'Draft'
                      : status === 'issued'
                        ? 'Issued'
                        : status === 'partially_invoiced'
                          ? 'Partially invoiced'
                          : status === 'closed'
                            ? 'Closed'
                            : 'Cancelled',
                  ),
                  count: counts[status] ?? 0,
                })),
              ]}
            />
          </div>

          {rows.length === 0 ? (
            <EmptyRecords>{t('No purchase orders found')}</EmptyRecords>
          ) : (
            <div className="grid gap-3 xl:grid-cols-2">
              {rows.map(order => (
                <DcCard key={order.id} className="transition hover:-translate-y-0.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-dc-ivory text-dc-bronze">
                        <Package className="size-5" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-wide text-dc-muted">
                          <bdi>{order.po_number}</bdi>
                        </p>
                        <h2 className="mt-0.5 break-words text-[15px] font-semibold tracking-tight text-dc-ink">
                          <bdi>{suppliers.get(order.supplier_id) ?? t('Not available')}</bdi>
                        </h2>
                      </div>
                    </div>
                    <DcStatusChip status={order.status} />
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-[16px] bg-dc-ivory/80 p-3 text-sm">
                    <div className="min-w-0">
                      <p className="text-xs text-dc-muted">{t('Project')}</p>
                      <p className="mt-0.5 break-words font-medium text-dc-ink">
                        <bdi>{projects.get(order.project_id ?? '') ?? t('No linked project')}</bdi>
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs text-dc-muted">{t('Supplier')}</p>
                      <p className="mt-0.5 break-words font-medium text-dc-ink">
                        <bdi>{suppliers.get(order.supplier_id) ?? t('Not available')}</bdi>
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <p className="text-xs text-dc-muted">{t('Amount')}</p>
                      <Money value={order.total_amount} currency={order.currency} className="text-lg font-bold text-dc-ink" />
                    </div>
                    <div className="text-end text-xs text-dc-muted">
                      <p>
                        {t('Order date')}: <DateValue value={order.order_date} />
                      </p>
                      <p className="mt-1">
                        {t('Expected delivery')}: <DateValue value={order.expected_delivery_date} />
                      </p>
                    </div>
                  </div>

                  {order.project_id && projects.has(order.project_id) && (
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: order.project_id! }}
                      className="mt-4 inline-flex w-full items-center justify-between border-t border-dc-ink/8 pt-3 text-sm font-semibold text-dc-bronze transition hover:text-dc-ink"
                    >
                      <span>{t('View project')}</span>
                      <ArrowUpRight className="size-4 rtl:-scale-x-100" aria-hidden="true" />
                    </Link>
                  )}
                </DcCard>
              ))}
            </div>
          )}

          <PendingFeature
            title={t('RFQ & PO issuing unavailable')}
            description={t('Purchase orders above are read-only. RFQ preparation and issuing new purchase orders do not have backend functions yet; use the project workflows tab for procurement items, deliveries, price catalog and indicative estimates.')}
          />
        </>
      )}

      {view === 'workflows' && (
        <div className="space-y-4">
          {!selectedProject ? (
            <EmptyRecords>{t('No projects found')}</EmptyRecords>
          ) : (
            <>
              <DcCard className="flex flex-wrap items-center justify-between gap-3 p-4">
                <label className="flex min-w-0 flex-1 flex-wrap items-center gap-3 text-sm font-semibold text-dc-ink">
                  <span>{t('Project')}</span>
                  <select
                    className="h-10 min-w-[220px] flex-1 rounded-full bg-dc-ivory px-4 text-sm font-medium text-dc-ink focus:outline-none focus:ring-2 focus:ring-dc-bronze"
                    value={selectedProject.id}
                    onChange={e => setSelectedProjectId(e.target.value)}
                  >
                    {data.projects.map(project => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
              </DcCard>
              <ProjectProcurementPanel
                key={selectedProject.id}
                projectId={selectedProject.id}
                defaultCurrency={selectedProject.currency}
                canWrite={canWrite}
              />
            </>
          )}
        </div>
      )}

      {view === 'catalog' && (
        <div className="space-y-4">
          <DcCard className="p-5">
            <PriceCatalogSection defaultCurrency={defaultCurrency} canWrite={canWrite} />
          </DcCard>
        </div>
      )}
    </div>
  );
}

