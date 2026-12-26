import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Truck,
} from 'lucide-react';
import {
  createEstimate,
  deleteDelivery,
  deleteEstimateLine,
  deletePriceEntry,
  deleteProcurementItem,
  duplicateEstimate,
  generateProcurementItems,
  issueEstimate,
  listEstimates,
  listPriceCatalog,
  loadEstimate,
  loadProcurement,
  reorderEstimateLines,
  saveDelivery,
  saveEstimateLine,
  savePriceEntry,
  saveProcurementItem,
  updateEstimate,
} from '@/lib/procurement.functions';
import {
  buildSchedule,
  computeEstimateTotals,
  DELIVERY_STATUSES,
  DELIVERY_STATUS_LABELS,
  INDICATIVE_LABEL,
  PRIORITY_LABELS,
  PROCUREMENT_PRIORITIES,
  PROCUREMENT_STATUS_LABELS,
  SUGGESTED_MATERIALS,
  upcomingDeliveries,
  validateDeliveryQuantity,
  type Delivery,
  type DeliveryStatus,
  type EstimateLine,
  type PriceCatalogEntry,
  type ProcurementItem,
  type ProcurementPriority,
} from '@/lib/procurement';
import { downloadExcel, generatePrintableHtml } from '@/lib/procurement-export';
import { useLanguage } from '@/lib/language';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DateValue, EmptyRecords, Money, PendingFeature } from '@/components/BusinessUi';
import { DcCard, DcProgressBar, DcStatusChip, PreviewNotice } from '@/components/dc/DcUi';

type PanelTab = 'items' | 'catalog' | 'estimates';

function downloadPrintableHtml(data: { estimate: Parameters<typeof generatePrintableHtml>[0]['estimate']; lines: EstimateLine[] }) {
  const html = generatePrintableHtml(data);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${data.estimate.documentNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function ErrorBox({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useLanguage();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      <span>{message}</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="me-1.5 size-3.5" aria-hidden="true" />
        {t('Retry')}
      </Button>
    </div>
  );
}

export function ProjectProcurementPanel({
  projectId,
  defaultCurrency = 'USD',
  canWrite,
}: {
  projectId: string;
  defaultCurrency?: string;
  canWrite: boolean;
}) {
  const { t } = useLanguage();
  const [subTab, setSubTab] = useState<PanelTab>('items');

  return (
    <div className="space-y-4">
      <div className="dc-no-scrollbar flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={t('Procurement workflows')}>
        {(
          [
            ['items', 'Items & deliveries'],
            ['catalog', 'Price catalog'],
            ['estimates', 'Purchase estimates'],
          ] as const
        ).map(([id, label]) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(id)}
              className={`inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-xs font-semibold transition ${
                active
                  ? 'bg-dc-ink text-dc-surface shadow-sm'
                  : 'bg-dc-surface text-dc-muted shadow-[0_1px_2px_rgb(20_20_20/0.05)] hover:text-dc-ink'
              }`}
            >
              {t(label)}
            </button>
          );
        })}
      </div>

      {subTab === 'items' && (
        <ItemsAndDeliveriesSection projectId={projectId} canWrite={canWrite} />
      )}
      {subTab === 'catalog' && (
        <PriceCatalogSection defaultCurrency={defaultCurrency} canWrite={canWrite} />
      )}
      {subTab === 'estimates' && (
        <EstimatesSection projectId={projectId} defaultCurrency={defaultCurrency} canWrite={canWrite} />
      )}

      <PendingFeature
        title={t('RFQ & PO issuing unavailable')}
        description={t('Purchase estimates are indicative only — not supplier quotations or purchase orders. RFQ preparation and creating or issuing purchase orders do not have backend functions yet.')}
      />
    </div>
  );
}

function ItemsAndDeliveriesSection({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const loadFn = useServerFn(loadProcurement);
  const generateFn = useServerFn(generateProcurementItems);
  const deleteItemFn = useServerFn(deleteProcurementItem);
  const deleteDeliveryFn = useServerFn(deleteDelivery);

  const queryKey = ['procurement', projectId];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => loadFn({ data: { projectId } }),
  });

  const [generating, setGenerating] = useState(false);
  const [editingItem, setEditingItem] = useState<{ item: ProcurementItem | null } | null>(null);
  const [editingDelivery, setEditingDelivery] = useState<{
    item: ProcurementItem;
    existingDeliveries: Delivery[];
    delivery: Delivery | null;
  } | null>(null);

  const schedule = useMemo(() => {
    if (!data) return [];
    return buildSchedule(data.items, data.deliveries, data.prices);
  }, [data]);

  const upcoming = useMemo(() => {
    if (!data) return [];
    return upcomingDeliveries(data.items, data.deliveries, 14);
  }, [data]);

  async function invalidate() {
    await qc.invalidateQueries({ queryKey });
  }

  async function handleGenerate() {
    setGenerating(true);
    try {
      const result = await generateFn({ data: { projectId } });
      toast.success(`${result.count} ${t('procurement items generated from issued BOQ.')}`);
      await invalidate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not generate procurement items.'));
    } finally {
      setGenerating(false);
    }
  }

  async function handleDeleteItem(itemId: string) {
    if (!window.confirm(t('Delete this procurement item and its deliveries?'))) return;
    try {
      await deleteItemFn({ data: { projectId, itemId } });
      toast.success(t('Procurement item deleted.'));
      await invalidate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not delete the procurement item.'));
    }
  }

  async function handleDeleteDelivery(itemId: string, deliveryId: string) {
    if (!window.confirm(t('Delete this delivery entry?'))) return;
    try {
      await deleteDeliveryFn({ data: { itemId, deliveryId } });
      toast.success(t('Delivery deleted.'));
      await invalidate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not delete the delivery.'));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-dc-ink">{t('Procurement items & deliveries')}</h3>
          <p className="text-xs text-dc-muted">{t('Track material requirements from an issued BOQ and schedule deliveries.')}</p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={generating || isPending || Boolean(error)} onClick={() => void handleGenerate()}>
              {generating ? t('Generating…') : t('Generate from issued BOQ')}
            </Button>
            <Button size="sm" disabled={isPending || Boolean(error)} onClick={() => setEditingItem({ item: null })}>
              <Plus className="me-1.5 size-4" aria-hidden="true" />
              {t('Add item')}
            </Button>
          </div>
        )}
      </div>

      {isPending && <p className="text-sm text-dc-muted">{t('Loading…')}</p>}
      {error && <ErrorBox message={error.message} onRetry={() => void refetch()} />}

      {data && upcoming.length > 0 && (
        <DcCard className="bg-dc-ivory/80 p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dc-bronze">{t('Upcoming deliveries (14 days)')}</p>
          <ul className="space-y-1.5 text-sm">
            {upcoming.map(({ date, item, delivery }) => (
              <li key={delivery.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-dc-ink"><bdi>{item.materialName}</bdi></span>
                <span className="text-xs tabular-nums text-dc-muted">
                  {delivery.deliveryQuantity} {item.unit} · <DateValue value={date} />
                </span>
              </li>
            ))}
          </ul>
        </DcCard>
      )}

      {data && schedule.length === 0 && (
        <EmptyRecords>{t('No procurement items yet')}</EmptyRecords>
      )}

      {data && schedule.length > 0 && (
        <div className="space-y-3">
          {schedule.map(({ item, deliveries, summary, hasPrice, estimatedTotal, currency }) => (
            <DcCard key={item.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="break-words text-[15px] font-semibold text-dc-ink">
                      <bdi>{item.materialName}</bdi>
                    </h4>
                    <span className="rounded-full bg-dc-ivory px-2.5 py-0.5 text-[11px] font-semibold text-dc-muted">
                      {t(PRIORITY_LABELS[item.priority])}
                    </span>
                    <span className="rounded-full bg-dc-ink/90 px-2.5 py-0.5 text-[11px] font-semibold text-dc-surface">
                      {t(PROCUREMENT_STATUS_LABELS[item.status])}
                    </span>
                  </div>
                  <p className="text-xs text-dc-muted">
                    {item.boqReference ? `${t('BOQ ref')} ${item.boqReference} · ` : ''}
                    {item.phase ? `${item.phase} · ` : ''}
                    {item.requiredDate ? <DateValue value={item.requiredDate} /> : null}
                  </p>
                  {item.description && <p className="text-xs text-dc-muted">{item.description}</p>}
                </div>
                <div className="text-end">
                  <p className="text-base font-bold tabular-nums text-dc-ink">
                    {item.requiredQuantity} <span className="text-xs font-normal text-dc-muted">{item.unit}</span>
                  </p>
                  {hasPrice && estimatedTotal !== null && currency ? (
                    <p className="text-xs text-dc-muted">
                      {t('Est.')}{' '}
                      <Money value={estimatedTotal} currency={currency} className="text-xs font-semibold text-dc-ink" />
                    </p>
                  ) : (
                    <p className="text-xs text-dc-muted">{t('No catalog price')}</p>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dc-muted">
                  <span className="tabular-nums">
                    {t('Delivered')}: <strong className="text-dc-ink">{summary.totalDelivered}</strong>
                    {' · '}
                    {t('Scheduled')}: <strong className="text-dc-ink">{summary.totalScheduled}</strong>
                    {' · '}
                    {t('Remaining')}: <strong className="text-dc-ink">{summary.remaining}</strong> {item.unit}
                  </span>
                  <span className="tabular-nums font-semibold text-dc-ink">{summary.percentScheduled}%</span>
                </div>
                <DcProgressBar value={summary.percentScheduled} />
              </div>

              {deliveries.length > 0 && (
                <div className="space-y-2 rounded-[14px] bg-dc-ivory/60 p-3">
                  <p className="text-xs font-semibold text-dc-muted">{t('Deliveries')} ({deliveries.length})</p>
                  <ul className="space-y-2">
                    {deliveries.map(del => (
                      <li key={del.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Truck className="size-3.5 text-dc-bronze" aria-hidden="true" />
                          <span className="font-semibold tabular-nums text-dc-ink">
                            {del.deliveryQuantity} {item.unit}
                          </span>
                          <span className="text-dc-muted">
                            {t(DELIVERY_STATUS_LABELS[del.status])}
                          </span>
                          {del.plannedDate && <DateValue value={del.plannedDate} />}
                          {del.notes && <span className="text-dc-muted">· {del.notes}</span>}
                        </div>
                        {canWrite && (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              aria-label={t('Edit delivery')}
                              onClick={() => setEditingDelivery({ item, existingDeliveries: deliveries, delivery: del })}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7 text-destructive"
                              aria-label={t('Delete delivery')}
                              onClick={() => void handleDeleteDelivery(item.id, del.id)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {canWrite && (
                <div className="flex flex-wrap items-center gap-2 border-t border-dc-ink/8 pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditingDelivery({ item, existingDeliveries: deliveries, delivery: null })}
                  >
                    <Truck className="me-1.5 size-3.5" aria-hidden="true" />
                    {t('Add delivery')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setEditingItem({ item })}>
                    <Pencil className="me-1.5 size-3.5" aria-hidden="true" />
                    {t('Edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    onClick={() => void handleDeleteItem(item.id)}
                  >
                    <Trash2 className="me-1.5 size-3.5" aria-hidden="true" />
                    {t('Delete')}
                  </Button>
                </div>
              )}
            </DcCard>
          ))}
        </div>
      )}

      {editingItem && (
        <ProcurementItemDialog
          projectId={projectId}
          item={editingItem.item}
          onClose={() => setEditingItem(null)}
          onSaved={() => {
            setEditingItem(null);
            void invalidate();
          }}
        />
      )}

      {editingDelivery && (
        <DeliveryDialog
          item={editingDelivery.item}
          existingDeliveries={editingDelivery.existingDeliveries}
          delivery={editingDelivery.delivery}
          onClose={() => setEditingDelivery(null)}
          onSaved={() => {
            setEditingDelivery(null);
            void invalidate();
          }}
        />
      )}
    </div>
  );
}

function ProcurementItemDialog({
  projectId,
  item,
  onClose,
  onSaved,
}: {
  projectId: string;
  item: ProcurementItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLanguage();
  const saveFn = useServerFn(saveProcurementItem);
  const [materialName, setMaterialName] = useState(item?.materialName ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [requiredQuantity, setRequiredQuantity] = useState(item ? String(item.requiredQuantity) : '');
  const [unit, setUnit] = useState(item?.unit ?? 'bag');
  const [boqReference, setBoqReference] = useState(item?.boqReference ?? '');
  const [phase, setPhase] = useState(item?.phase ?? '');
  const [requiredDate, setRequiredDate] = useState(item?.requiredDate ?? '');
  const [priority, setPriority] = useState<ProcurementPriority>(item?.priority ?? 'medium');
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(false);

  async function submit() {
    if (guard.current) return;
    setError(null);
    const qty = Number(requiredQuantity);
    if (!materialName.trim()) { setError(t('Enter a material name.')); return; }
    if (!unit.trim()) { setError(t('Enter a unit.')); return; }
    if (!Number.isFinite(qty) || qty < 0) { setError(t('Enter a valid non-negative quantity.')); return; }
    guard.current = true;
    setWorking(true);
    try {
      await saveFn({
        data: {
          projectId,
          ...(item ? { itemId: item.id } : {}),
          materialName: materialName.trim(),
          description: description.trim(),
          requiredQuantity: qty,
          unit: unit.trim(),
          boqReference: boqReference.trim(),
          phase: phase.trim(),
          requiredDate: requiredDate || undefined,
          priority,
          notes: notes.trim(),
        },
      });
      toast.success(item ? t('Procurement item updated.') : t('Procurement item added.'));
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the procurement item.'));
    } finally {
      guard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{item ? t('Edit procurement item') : t('Add procurement item')}</DialogTitle>
          <DialogDescription>{t('Define material requirement details and target delivery date.')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">
            {t('Material')}
            <Input list="dc-suggested-materials" value={materialName} maxLength={200} disabled={working} onChange={e => setMaterialName(e.target.value)} />
            <datalist id="dc-suggested-materials">
              {SUGGESTED_MATERIALS.map(name => <option key={name} value={name} />)}
            </datalist>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">
              {t('Quantity')}
              <Input inputMode="decimal" value={requiredQuantity} disabled={working} onChange={e => setRequiredQuantity(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Unit')}
              <Input value={unit} maxLength={20} disabled={working} onChange={e => setUnit(e.target.value)} placeholder="m3, bag, ea" />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">
              {t('Priority')}
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={priority} disabled={working} onChange={e => setPriority(e.target.value as ProcurementPriority)}>
                {PROCUREMENT_PRIORITIES.map(p => <option key={p} value={p}>{t(PRIORITY_LABELS[p])}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Required date')}
              <Input type="date" value={requiredDate} disabled={working} onChange={e => setRequiredDate(e.target.value)} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">
              {t('BOQ ref')}
              <Input value={boqReference} maxLength={120} disabled={working} onChange={e => setBoqReference(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Stage')}
              <Input value={phase} maxLength={80} disabled={working} onChange={e => setPhase(e.target.value)} />
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium">
            {t('Description')}
            <Input value={description} maxLength={1000} disabled={working} onChange={e => setDescription(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Notes')}
            <Textarea value={notes} maxLength={1000} disabled={working} onChange={e => setNotes(e.target.value)} rows={2} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>{t('Cancel')}</Button>
          <Button disabled={working} onClick={() => void submit()}>{working ? t('Saving…') : t('Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeliveryDialog({
  item,
  existingDeliveries,
  delivery,
  onClose,
  onSaved,
}: {
  item: ProcurementItem;
  existingDeliveries: Delivery[];
  delivery: Delivery | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLanguage();
  const saveFn = useServerFn(saveDelivery);
  const [plannedDate, setPlannedDate] = useState(delivery?.plannedDate ?? '');
  const [quantity, setQuantity] = useState(delivery ? String(delivery.deliveryQuantity) : '');
  const [status, setStatus] = useState<DeliveryStatus>(delivery?.status ?? 'planned');
  const [notes, setNotes] = useState(delivery?.notes ?? '');
  const [overrideWarning, setOverrideWarning] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(false);

  const warning = useMemo(() => {
    const qty = Number(quantity);
    if (quantity.trim() === '' || !Number.isFinite(qty)) return null;
    if (status === 'cancelled') return null;
    return validateDeliveryQuantity(item, existingDeliveries, qty, delivery?.id);
  }, [item, existingDeliveries, quantity, status, delivery?.id]);

  async function submit() {
    if (guard.current) return;
    setError(null);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty < 0) { setError(t('Enter a valid non-negative quantity.')); return; }
    if (warning?.severity === 'warning' && !overrideWarning) {
      setError(t('Confirm the excess quantity warning before saving.'));
      return;
    }
    guard.current = true;
    setWorking(true);
    try {
      await saveFn({
        data: {
          itemId: item.id,
          ...(delivery ? { deliveryId: delivery.id } : {}),
          plannedDate: plannedDate || undefined,
          deliveryQuantity: qty,
          status,
          notes: notes.trim(),
          overrideWarning,
        },
      });
      toast.success(delivery ? t('Delivery updated.') : t('Delivery added.'));
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the delivery.'));
    } finally {
      guard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{delivery ? t('Edit delivery') : t('Add delivery')}</DialogTitle>
          <DialogDescription>
            <bdi>{item.materialName}</bdi> · {item.requiredQuantity} {item.unit}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">
              {t('Quantity')}
              <Input inputMode="decimal" value={quantity} disabled={working} onChange={e => setQuantity(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Status')}
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={status} disabled={working} onChange={e => setStatus(e.target.value as DeliveryStatus)}>
                {DELIVERY_STATUSES.map(s => <option key={s} value={s}>{t(DELIVERY_STATUS_LABELS[s])}</option>)}
              </select>
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium">
            {t('Planned date')}
            <Input type="date" value={plannedDate} disabled={working} onChange={e => setPlannedDate(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Notes')}
            <Textarea value={notes} maxLength={500} disabled={working} onChange={e => setNotes(e.target.value)} rows={2} />
          </label>
          {warning && (
            <div className="rounded-[12px] border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-dc-ink space-y-2">
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                <span>{warning.message}</span>
              </p>
              {warning.severity === 'warning' && (
                <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" checked={overrideWarning} onChange={e => setOverrideWarning(e.target.checked)} />
                  {t('Proceed with excess quantity')}
                </label>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>{t('Cancel')}</Button>
          <Button disabled={working || warning?.severity === 'error'} onClick={() => void submit()}>
            {working ? t('Saving…') : t('Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PriceCatalogSection({
  defaultCurrency = 'USD',
  canWrite,
}: {
  defaultCurrency?: string;
  canWrite: boolean;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const listFn = useServerFn(listPriceCatalog);
  const deleteFn = useServerFn(deletePriceEntry);
  const queryKey = ['price-catalog'];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => listFn({ data: {} }),
  });
  const [editing, setEditing] = useState<{ entry: PriceCatalogEntry | null } | null>(null);

  async function remove(entryId: string) {
    if (!window.confirm(t('Delete this price catalog entry?'))) return;
    try {
      await deleteFn({ data: { entryId } });
      toast.success(t('Price entry deleted.'));
      await qc.invalidateQueries({ queryKey });
      await qc.invalidateQueries({ queryKey: ['procurement'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not delete the price entry.'));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-dc-ink">{t('Price catalog')}</h3>
          <p className="text-xs text-dc-muted">{t('Indicative reference prices used when generating purchase estimates.')}</p>
        </div>
        {canWrite && (
          <Button size="sm" disabled={isPending || Boolean(error)} onClick={() => setEditing({ entry: null })}>
            <Plus className="me-1.5 size-4" aria-hidden="true" />
            {t('Add price')}
          </Button>
        )}
      </div>

      {isPending && <p className="text-sm text-dc-muted">{t('Loading…')}</p>}
      {error && <ErrorBox message={error.message} onRetry={() => void refetch()} />}

      {data && data.entries.length === 0 && <EmptyRecords>{t('No price catalog entries yet')}</EmptyRecords>}

      {data && data.entries.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.entries.map(entry => (
            <DcCard key={entry.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-dc-ink"><bdi>{entry.material}</bdi></p>
                <p className="text-xs text-dc-muted">
                  {t('Unit')}: {entry.unit} · <DateValue value={entry.priceDate} />
                </p>
                {entry.sourceRef && <p className="text-xs text-dc-muted">{entry.sourceRef}</p>}
              </div>
              <div className="text-end space-y-2">
                <Money value={entry.estimatedPrice} currency={entry.currency} className="text-base font-bold text-dc-ink" />
                {canWrite && (
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="icon" className="size-7" aria-label={t('Edit')} onClick={() => setEditing({ entry })}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="size-7 text-destructive" aria-label={t('Delete')} onClick={() => void remove(entry.id)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            </DcCard>
          ))}
        </div>
      )}

      {editing && (
        <PriceEntryDialog
          entry={editing.entry}
          defaultCurrency={defaultCurrency}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void qc.invalidateQueries({ queryKey });
            void qc.invalidateQueries({ queryKey: ['procurement'] });
          }}
        />
      )}
    </div>
  );
}

function PriceEntryDialog({
  entry,
  defaultCurrency,
  onClose,
  onSaved,
}: {
  entry: PriceCatalogEntry | null;
  defaultCurrency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLanguage();
  const saveFn = useServerFn(savePriceEntry);
  const [material, setMaterial] = useState(entry?.material ?? '');
  const [unit, setUnit] = useState(entry?.unit ?? 'bag');
  const [estimatedPrice, setEstimatedPrice] = useState(entry ? String(entry.estimatedPrice) : '');
  const [currency, setCurrency] = useState(entry?.currency ?? defaultCurrency);
  const [priceDate, setPriceDate] = useState(entry?.priceDate ?? new Date().toISOString().slice(0, 10));
  const [sourceRef, setSourceRef] = useState(entry?.sourceRef ?? '');
  const [notes, setNotes] = useState(entry?.notes ?? '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(false);

  async function submit() {
    if (guard.current) return;
    setError(null);
    const price = Number(estimatedPrice);
    if (!material.trim()) { setError(t('Enter a material name.')); return; }
    if (!unit.trim()) { setError(t('Enter a unit.')); return; }
    if (!Number.isFinite(price) || price < 0) { setError(t('Enter a valid non-negative price.')); return; }
    if (currency.trim().length !== 3) { setError(t('Enter a 3-letter currency code.')); return; }
    guard.current = true;
    setWorking(true);
    try {
      await saveFn({
        data: {
          ...(entry ? { entryId: entry.id } : {}),
          material: material.trim(),
          unit: unit.trim(),
          estimatedPrice: price,
          currency: currency.trim().toUpperCase(),
          priceDate: priceDate || undefined,
          sourceRef: sourceRef.trim(),
          notes: notes.trim(),
        },
      });
      toast.success(entry ? t('Price entry updated.') : t('Price entry added.'));
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the price entry.'));
    } finally {
      guard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{entry ? t('Edit price entry') : t('Add price entry')}</DialogTitle>
          <DialogDescription>{t('Indicative unit price stored for your organization.')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">
            {t('Material')}
            <Input list="dc-catalog-materials" value={material} maxLength={200} disabled={working} onChange={e => setMaterial(e.target.value)} />
            <datalist id="dc-catalog-materials">
              {SUGGESTED_MATERIALS.map(name => <option key={name} value={name} />)}
            </datalist>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              {t('Unit')}
              <Input value={unit} maxLength={20} disabled={working} onChange={e => setUnit(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Price')}
              <Input inputMode="decimal" value={estimatedPrice} disabled={working} onChange={e => setEstimatedPrice(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Currency')}
              <Input value={currency} maxLength={3} disabled={working} onChange={e => setCurrency(e.target.value.toUpperCase())} />
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium">
            {t('Date')}
            <Input type="date" value={priceDate} disabled={working} onChange={e => setPriceDate(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Source reference')}
            <Input value={sourceRef} maxLength={200} disabled={working} onChange={e => setSourceRef(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Notes')}
            <Textarea value={notes} maxLength={500} disabled={working} onChange={e => setNotes(e.target.value)} rows={2} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>{t('Cancel')}</Button>
          <Button disabled={working} onClick={() => void submit()}>{working ? t('Saving…') : t('Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EstimatesSection({
  projectId,
  defaultCurrency,
  canWrite,
}: {
  projectId: string;
  defaultCurrency: string;
  canWrite: boolean;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const listFn = useServerFn(listEstimates);
  const queryKey = ['purchase-estimates', projectId];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => listFn({ data: { projectId } }),
  });

  const [creating, setCreating] = useState(false);
  const [openEstimateId, setOpenEstimateId] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-dc-ink">{t('Purchase estimates')}</h3>
          <p className="text-xs text-dc-muted">{t(INDICATIVE_LABEL)}</p>
        </div>
        {canWrite && (
          <Button size="sm" disabled={isPending || Boolean(error)} onClick={() => setCreating(true)}>
            <Plus className="me-1.5 size-4" aria-hidden="true" />
            {t('Create purchase estimate')}
          </Button>
        )}
      </div>

      {isPending && <p className="text-sm text-dc-muted">{t('Loading…')}</p>}
      {error && <ErrorBox message={error.message} onRetry={() => void refetch()} />}

      {data && data.length === 0 && <EmptyRecords>{t('No purchase estimates yet')}</EmptyRecords>}

      {data && data.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.map(est => (
            <button
              key={est.id}
              type="button"
              onClick={() => setOpenEstimateId(est.id)}
              className="rounded-[22px] bg-dc-surface p-4 text-start shadow-dc-card transition hover:-translate-y-0.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-dc-ink"><bdi>{est.document_number}</bdi></p>
                  <p className="mt-0.5 text-xs text-dc-muted">
                    Rev {est.revision} · <DateValue value={est.created_at} />
                  </p>
                </div>
                <div className="text-end">
                  <Money value={est.grand_total} currency={est.currency} className="text-base font-bold text-dc-ink" />
                  <div className="mt-1"><DcStatusChip status={est.status} /></div>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {creating && (
        <CreateEstimateDialog
          projectId={projectId}
          defaultCurrency={defaultCurrency}
          onClose={() => setCreating(false)}
          onCreated={id => {
            setCreating(false);
            setOpenEstimateId(id);
            void qc.invalidateQueries({ queryKey });
          }}
        />
      )}

      {openEstimateId && (
        <EstimateEditorDialog
          key={openEstimateId}
          estimateId={openEstimateId}
          projectId={projectId}
          canWrite={canWrite}
          onClose={() => {
            setOpenEstimateId(null);
            void qc.invalidateQueries({ queryKey });
          }}
          onOpenEstimate={id => {
            setOpenEstimateId(id);
            void qc.invalidateQueries({ queryKey });
          }}
        />
      )}
    </div>
  );
}

function CreateEstimateDialog({
  projectId,
  defaultCurrency,
  onClose,
  onCreated,
}: {
  projectId: string;
  defaultCurrency: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useLanguage();
  const createFn = useServerFn(createEstimate);
  const [documentNumber, setDocumentNumber] = useState(`EST-${new Date().getFullYear()}-001`);
  const [currency, setCurrency] = useState(defaultCurrency);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(false);

  async function submit() {
    if (guard.current) return;
    setError(null);
    if (!documentNumber.trim()) { setError(t('Enter a document number.')); return; }
    if (currency.trim().length !== 3) { setError(t('Enter a 3-letter currency code.')); return; }
    guard.current = true;
    setWorking(true);
    try {
      const created = await createFn({
        data: {
          projectId,
          documentNumber: documentNumber.trim(),
          currency: currency.trim().toUpperCase(),
        },
      });
      toast.success(t('Purchase estimate created.'));
      onCreated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not create the purchase estimate.'));
    } finally {
      guard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Create purchase estimate')}</DialogTitle>
          <DialogDescription>
            {t('Generates an indicative draft from this project’s procurement items and price catalog.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">
            {t('Document number')}
            <Input value={documentNumber} maxLength={60} disabled={working} onChange={e => setDocumentNumber(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Currency')}
            <Input value={currency} maxLength={3} disabled={working} onChange={e => setCurrency(e.target.value.toUpperCase())} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>{t('Cancel')}</Button>
          <Button disabled={working} onClick={() => void submit()}>{working ? t('Creating…') : t('Create')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EstimateEditorDialog({
  estimateId,
  projectId,
  canWrite,
  onClose,
  onOpenEstimate,
}: {
  estimateId: string;
  projectId: string;
  canWrite: boolean;
  onClose: () => void;
  onOpenEstimate: (id: string) => void;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const loadFn = useServerFn(loadEstimate);
  const queryKey = ['purchase-estimate', estimateId];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => loadFn({ data: { estimateId } }),
  });

  if (isPending || error || !data) {
    return (
      <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Purchase estimate')}</DialogTitle>
            <DialogDescription>{isPending ? t('Loading…') : t('Could not load this estimate.')}</DialogDescription>
          </DialogHeader>
          {error && <ErrorBox message={error.message} onRetry={() => void refetch()} />}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{t('Close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <EstimateEditorBody
      key={`${data.estimate.id}-${data.estimate.status}-${data.estimate.grandTotal}`}
      estimateId={estimateId}
      projectId={projectId}
      data={data}
      canWrite={canWrite}
      onClose={onClose}
      onOpenEstimate={onOpenEstimate}
      onReload={async () => {
        await qc.invalidateQueries({ queryKey });
        await qc.invalidateQueries({ queryKey: ['purchase-estimates', projectId] });
      }}
    />
  );
}

function EstimateEditorBody({
  estimateId,
  data,
  canWrite,
  onClose,
  onOpenEstimate,
  onReload,
}: {
  estimateId: string;
  projectId: string;
  data: Awaited<ReturnType<typeof loadEstimate>>;
  canWrite: boolean;
  onClose: () => void;
  onOpenEstimate: (id: string) => void;
  onReload: () => Promise<void>;
}) {
  const { t } = useLanguage();
  const updateFn = useServerFn(updateEstimate);
  const saveLineFn = useServerFn(saveEstimateLine);
  const deleteLineFn = useServerFn(deleteEstimateLine);
  const reorderFn = useServerFn(reorderEstimateLines);
  const issueFn = useServerFn(issueEstimate);
  const duplicateFn = useServerFn(duplicateEstimate);

  const est = data.estimate;
  const editable = canWrite && est.status === 'draft';

  const [supplierName, setSupplierName] = useState(est.supplierName ?? '');
  const [plannedDeliveryDate, setPlannedDeliveryDate] = useState(est.plannedDeliveryDate ?? '');
  const [transportCost, setTransportCost] = useState(String(est.transportCost));
  const [taxAmount, setTaxAmount] = useState(String(est.taxAmount));
  const [discountAmount, setDiscountAmount] = useState(String(est.discountAmount));
  const [notesTerms, setNotesTerms] = useState(est.notesTerms ?? '');
  const [working, setWorking] = useState(false);
  const [editingLine, setEditingLine] = useState<{ line: EstimateLine | null } | null>(null);

  const totals = useMemo(() => {
    const parse = (v: string) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    return computeEstimateTotals(data.lines, {
      transportCost: parse(transportCost),
      taxAmount: parse(taxAmount),
      discountAmount: parse(discountAmount),
    });
  }, [data.lines, transportCost, taxAmount, discountAmount]);

  async function saveHeader() {
    const parseNonNegative = (raw: string) => {
      const value = Number(raw);
      return raw.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null;
    };
    const transport = parseNonNegative(transportCost);
    const tax = parseNonNegative(taxAmount);
    const discount = parseNonNegative(discountAmount);
    if (transport === null || tax === null || discount === null) {
      toast.error(t('Enter valid non-negative transport, tax and discount values.'));
      return;
    }
    setWorking(true);
    try {
      await updateFn({
        data: {
          estimateId,
          supplierName: supplierName.trim() || null,
          plannedDeliveryDate: plannedDeliveryDate || null,
          transportCost: transport,
          taxAmount: tax,
          discountAmount: discount,
          notesTerms: notesTerms.trim() || null,
        },
      });
      toast.success(t('Estimate saved.'));
      await onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not save the estimate.'));
    } finally {
      setWorking(false);
    }
  }

  async function handleIssue() {
    if (!window.confirm(t('Issue this indicative estimate? It will become read-only.'))) return;
    setWorking(true);
    try {
      await issueFn({ data: { estimateId } });
      toast.success(t('Estimate issued.'));
      await onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not issue this estimate.'));
    } finally {
      setWorking(false);
    }
  }

  async function handleDuplicate() {
    setWorking(true);
    try {
      const dup = await duplicateFn({ data: { estimateId } });
      toast.success(t('New estimate revision created.'));
      onOpenEstimate(dup.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not duplicate this estimate.'));
    } finally {
      setWorking(false);
    }
  }

  async function moveLine(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= data.lines.length) return;
    const ids = data.lines.map(l => l.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved!);
    setWorking(true);
    try {
      await reorderFn({ data: { estimateId, orderedIds: ids } });
      await onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not reorder lines.'));
    } finally {
      setWorking(false);
    }
  }

  async function removeLine(lineId: string) {
    if (!window.confirm(t('Delete this estimate line?'))) return;
    setWorking(true);
    try {
      await deleteLineFn({ data: { estimateId, lineId } });
      toast.success(t('Line deleted.'));
      await onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not delete the line.'));
    } finally {
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pe-6">
            <DialogTitle><bdi>{est.documentNumber}</bdi> · Rev {est.revision}</DialogTitle>
            <DcStatusChip status={est.status} />
          </div>
          <DialogDescription>{data.indicativeLabel}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <PreviewNotice>
            {t('Indicative Estimate — Not a Supplier Quotation')}. {t('This is not a purchase order or RFQ.')}
          </PreviewNotice>

          <div className="flex flex-wrap gap-2">
            {editable && (
              <Button variant="outline" size="sm" disabled={working} onClick={() => setEditingLine({ line: null })}>
                <Plus className="me-1.5 size-3.5" />{t('Add line')}
              </Button>
            )}
            {editable && (
              <Button size="sm" disabled={working || data.lines.length === 0} onClick={() => void handleIssue()}>
                {t('Issue estimate')}
              </Button>
            )}
            {canWrite && (
              <Button variant="outline" size="sm" disabled={working} onClick={() => void handleDuplicate()}>
                <Copy className="me-1.5 size-3.5" />{t('New revision')}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => downloadExcel({ estimate: est, lines: data.lines })}>
              <FileSpreadsheet className="me-1.5 size-3.5" />{t('Download Excel')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => downloadPrintableHtml({ estimate: est, lines: data.lines })}>
              <Download className="me-1.5 size-3.5" />{t('Download printable HTML')}
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium text-dc-muted">
              {t('Supplier (reference only)')}
              <Input value={supplierName} disabled={!editable || working} onChange={e => setSupplierName(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs font-medium text-dc-muted">
              {t('Planned delivery')}
              <Input type="date" value={plannedDeliveryDate} disabled={!editable || working} onChange={e => setPlannedDeliveryDate(e.target.value)} />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-xs font-medium text-dc-muted">
              {t('Transport')}
              <Input inputMode="decimal" value={transportCost} disabled={!editable || working} onChange={e => setTransportCost(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs font-medium text-dc-muted">
              {t('Tax')}
              <Input inputMode="decimal" value={taxAmount} disabled={!editable || working} onChange={e => setTaxAmount(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs font-medium text-dc-muted">
              {t('Discount')}
              <Input inputMode="decimal" value={discountAmount} disabled={!editable || working} onChange={e => setDiscountAmount(e.target.value)} />
            </label>
          </div>

          <label className="grid gap-1 text-xs font-medium text-dc-muted">
            {t('Notes')}
            <Textarea value={notesTerms} disabled={!editable || working} onChange={e => setNotesTerms(e.target.value)} rows={2} />
          </label>

          {editable && (
            <Button variant="outline" size="sm" disabled={working} onClick={() => void saveHeader()}>
              {working ? t('Saving…') : t('Save estimate details')}
            </Button>
          )}

          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-dc-ink">{t('Lines')} ({data.lines.length})</h4>
            {data.lines.length === 0 ? (
              <p className="rounded-[12px] border border-dashed p-3 text-xs text-dc-muted">{t('No lines yet.')}</p>
            ) : (
              <div className="space-y-2">
                {data.lines.map((line, index) => (
                  <div key={line.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-dc-ivory/60 p-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-dc-ink">
                        <span className="me-1.5 text-xs tabular-nums text-dc-muted">{line.lineNumber}.</span>
                        <bdi>{line.materialName}</bdi>
                      </p>
                      <p className="text-xs tabular-nums text-dc-muted">
                        {line.quantity} {line.unit} × {line.estimatedUnitPrice} {est.currency}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Money value={line.lineTotal} currency={est.currency} className="text-sm font-bold text-dc-ink" />
                      {editable && (
                        <div className="flex items-center gap-0.5">
                          <Button variant="ghost" size="icon" className="size-7" aria-label={t('Move line up')} disabled={index === 0 || working} onClick={() => void moveLine(index, -1)}><ArrowUp className="size-3.5" /></Button>
                          <Button variant="ghost" size="icon" className="size-7" aria-label={t('Move line down')} disabled={index === data.lines.length - 1 || working} onClick={() => void moveLine(index, 1)}><ArrowDown className="size-3.5" /></Button>
                          <Button variant="ghost" size="icon" className="size-7" aria-label={t('Edit')} disabled={working} onClick={() => setEditingLine({ line })}><Pencil className="size-3.5" /></Button>
                          <Button variant="ghost" size="icon" className="size-7 text-destructive" aria-label={t('Delete')} disabled={working} onClick={() => void removeLine(line.id)}><Trash2 className="size-3.5" /></Button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-dc-ink p-4 text-dc-surface">
            <span className="text-sm text-dc-surface/75">
              {t('Subtotal')}: <Money value={totals.subtotal} currency={est.currency} className="text-sm font-semibold text-dc-surface" />
            </span>
            <span className="text-sm font-semibold">
              {t('Grand total')}:{' '}
              <Money value={totals.grandTotal} currency={est.currency} className="text-lg font-bold text-dc-bronze-light" />
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t('Close')}</Button>
        </DialogFooter>

        {editingLine && (
          <EstimateLineDialog
            estimateId={estimateId}
            line={editingLine.line}
            saveLineFn={saveLineFn}
            onClose={() => setEditingLine(null)}
            onSaved={async () => {
              setEditingLine(null);
              await onReload();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EstimateLineDialog({
  estimateId,
  line,
  saveLineFn,
  onClose,
  onSaved,
}: {
  estimateId: string;
  line: EstimateLine | null;
  saveLineFn: ReturnType<typeof useServerFn<typeof saveEstimateLine>>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useLanguage();
  const [materialName, setMaterialName] = useState(line?.materialName ?? '');
  const [description, setDescription] = useState(line?.description ?? '');
  const [specifications, setSpecifications] = useState(line?.specifications ?? '');
  const [quantity, setQuantity] = useState(line ? String(line.quantity) : '');
  const [unit, setUnit] = useState(line?.unit ?? 'bag');
  const [price, setPrice] = useState(line ? String(line.estimatedUnitPrice) : '0');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const q = Number(quantity);
    const p = Number(price);
    if (!materialName.trim()) { setError(t('Enter a material name.')); return; }
    if (!unit.trim()) { setError(t('Enter a unit.')); return; }
    if (!Number.isFinite(q) || q < 0 || !Number.isFinite(p) || p < 0) {
      setError(t('Enter valid non-negative numbers.'));
      return;
    }
    setWorking(true);
    try {
      await saveLineFn({
        data: {
          estimateId,
          ...(line ? { lineId: line.id } : {}),
          materialName: materialName.trim(),
          description: description.trim(),
          specifications: specifications.trim(),
          quantity: q,
          unit: unit.trim(),
          estimatedUnitPrice: p,
        },
      });
      toast.success(line ? t('Line saved.') : t('Line added.'));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the line.'));
    } finally {
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{line ? t('Edit estimate line') : t('Add estimate line')}</DialogTitle>
          <DialogDescription>{t('Indicative unit pricing only.')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">
            {t('Material')}
            <Input value={materialName} disabled={working} onChange={e => setMaterialName(e.target.value)} />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              {t('Quantity')}
              <Input inputMode="decimal" value={quantity} disabled={working} onChange={e => setQuantity(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Unit')}
              <Input value={unit} disabled={working} onChange={e => setUnit(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              {t('Unit price')}
              <Input inputMode="decimal" value={price} disabled={working} onChange={e => setPrice(e.target.value)} />
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium">
            {t('Description')}
            <Input value={description} disabled={working} onChange={e => setDescription(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t('Specifications')}
            <Input value={specifications} disabled={working} onChange={e => setSpecifications(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>{t('Cancel')}</Button>
          <Button disabled={working} onClick={() => void submit()}>{working ? t('Saving…') : t('Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
