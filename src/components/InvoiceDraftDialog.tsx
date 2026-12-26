import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { toast } from 'sonner';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { listBoqs, loadBoq } from '@/lib/boq.functions';
import { BOQ_COSTS_UNAVAILABLE } from '@/lib/boq-schema';
import { BOQ_PENDING } from '@/lib/drawing-workflow';
import { createInvoiceDraft, loadInvoiceDraft, saveInvoiceDraft } from '@/lib/invoice.functions';
import { calculateLineCost, summarizeLineCosts } from '@/lib/invoice-draft';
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
import { Money } from '@/components/BusinessUi';
import { DcStatusChip, PreviewNotice } from '@/components/dc/DcUi';

type ProjectOption = { id: string; name: string; currency?: string };

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function CreateInvoiceDraftDialog({
  open,
  onOpenChange,
  boqId: fixedBoqId,
  boqTitle: fixedBoqTitle,
  projectId: fixedProjectId,
  projects = [],
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boqId?: string;
  boqTitle?: string;
  projectId?: string;
  projects?: ProjectOption[];
  onCreated: (invoiceId: string) => void;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const listBoqsFn = useServerFn(listBoqs);
  const loadBoqFn = useServerFn(loadBoq);
  const createDraftFn = useServerFn(createInvoiceDraft);

  const [selectedProjectId, setSelectedProjectId] = useState(fixedProjectId ?? projects[0]?.id ?? '');
  const [selectedBoqId, setSelectedBoqId] = useState(fixedBoqId ?? '');
  const [reference, setReference] = useState('');
  const [issueDate, setIssueDate] = useState(todayIso);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const submitGuard = useRef(false);

  const effectiveProjectId = fixedProjectId ?? selectedProjectId;
  const effectiveBoqId = fixedBoqId ?? selectedBoqId;

  const boqsQuery = useQuery({
    queryKey: ['boqs', effectiveProjectId],
    queryFn: () => listBoqsFn({ data: { projectId: effectiveProjectId } }),
    enabled: open && !fixedBoqId && Boolean(effectiveProjectId),
  });

  const issuedBoqs = useMemo(
    () => (boqsQuery.data?.boqs ?? []).filter(boq => boq.status === 'issued'),
    [boqsQuery.data?.boqs],
  );

  const boqDetailQuery = useQuery({
    queryKey: ['boq', effectiveBoqId],
    queryFn: () => loadBoqFn({ data: { boqId: effectiveBoqId } }),
    enabled: open && Boolean(effectiveBoqId),
  });

  const costSummary = useMemo(() => {
    if (!boqDetailQuery.data) return null;
    return summarizeLineCosts(boqDetailQuery.data.lines);
  }, [boqDetailQuery.data]);

  const projectCurrency = useMemo(() => {
    if (!effectiveProjectId) return 'USD';
    return projects.find(p => p.id === effectiveProjectId)?.currency ?? 'USD';
  }, [projects, effectiveProjectId]);

  const costingBlocked = Boolean(boqDetailQuery.data && !boqDetailQuery.data.costingAvailable);
  const linesIncomplete = Boolean(
    boqDetailQuery.data?.costingAvailable &&
      costSummary &&
      (!costSummary.complete || costSummary.totalCents === null || costSummary.totalCents <= 0n),
  );
  const canSubmit =
    Boolean(effectiveBoqId) &&
    !boqDetailQuery.isPending &&
    !boqDetailQuery.error &&
    !costingBlocked &&
    !linesIncomplete &&
    !working;

  async function submit() {
    if (submitGuard.current) return;
    setError(null);
    if (!effectiveBoqId) {
      setError(t('Select an issued BOQ first.'));
      return;
    }
    if (!reference.trim()) {
      setError(t('Enter an invoice reference.'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
      setError(t('Enter a valid issue date.'));
      return;
    }
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      setError(t('Enter a valid due date.'));
      return;
    }

    submitGuard.current = true;
    setWorking(true);
    try {
      const created = await createDraftFn({
        data: {
          boqId: effectiveBoqId,
          reference: reference.trim(),
          issueDate,
          dueDate: dueDate || null,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      });
      toast.success(t('Invoice draft created.'));
      await qc.invalidateQueries({ queryKey: ['business-records'] });
      if (effectiveProjectId) {
        await qc.invalidateQueries({ queryKey: ['project', effectiveProjectId] });
      }
      onOpenChange(false);
      onCreated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not create the invoice draft. Try again.'));
    } finally {
      submitGuard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('Create invoice draft')}</DialogTitle>
          <DialogDescription>
            {t('Creates a draft receivable from an issued BOQ with complete material and labour unit rates.')}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {!fixedBoqId && !fixedProjectId && (
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Project')}
              <select
                className="h-10 rounded-md border bg-background px-3 text-sm disabled:opacity-60"
                value={selectedProjectId}
                disabled={working || projects.length === 0}
                onChange={e => {
                  setSelectedProjectId(e.target.value);
                  setSelectedBoqId('');
                  setError(null);
                }}
              >
                {projects.length === 0 && <option value="">{t('No projects found')}</option>}
                {projects.map(project => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {fixedBoqId ? (
            <div className="rounded-[14px] bg-dc-ivory/80 px-3.5 py-2.5 text-sm">
              <p className="text-xs text-dc-muted">{t('Source BOQ')}</p>
              <p className="font-semibold text-dc-ink"><bdi>{fixedBoqTitle ?? fixedBoqId}</bdi></p>
            </div>
          ) : (
            <div className="grid gap-1 text-sm font-medium text-dc-ink">
              <label htmlFor="invoice-source-boq">{t('Issued BOQ')}</label>
              {boqsQuery.isPending && effectiveProjectId ? (
                <p className="text-xs font-normal text-dc-muted">{t('Loading BOQs…')}</p>
              ) : boqsQuery.error ? (
                <p role="alert" className="text-xs font-normal text-destructive">
                  {boqsQuery.error.message}
                </p>
              ) : boqsQuery.data && !boqsQuery.data.available ? (
                <p className="rounded-[12px] border border-dashed p-3 text-xs font-normal text-dc-muted">
                  {BOQ_PENDING}
                </p>
              ) : (
                <>
                  <select
                    id="invoice-source-boq"
                    className="h-10 rounded-md border bg-background px-3 text-sm disabled:opacity-60"
                    value={selectedBoqId}
                    disabled={working || issuedBoqs.length === 0}
                    onChange={e => {
                      setSelectedBoqId(e.target.value);
                      setError(null);
                    }}
                  >
                    <option value="">
                      {issuedBoqs.length === 0 ? t('No issued BOQs available') : t('Select an issued BOQ')}
                    </option>
                    {issuedBoqs.map(boq => (
                      <option key={boq.id} value={boq.id}>
                        {boq.title} · Rev {boq.revision}{boq.reference ? ` (${boq.reference})` : ''}
                      </option>
                    ))}
                  </select>
                  {issuedBoqs.length === 0 && boqsQuery.data?.available && (
                    <p className="text-xs font-normal text-dc-muted">
                      {t('Issue a BOQ in the project workspace before creating an invoice draft.')}
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {effectiveBoqId && boqDetailQuery.isPending && (
            <p className="text-xs text-dc-muted">{t('Checking BOQ lines and rates…')}</p>
          )}

          {effectiveBoqId && boqDetailQuery.error && (
            <div role="alert" className="flex items-start gap-2 rounded-[14px] border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{boqDetailQuery.error.message}</span>
            </div>
          )}

          {costingBlocked && (
            <PreviewNotice>{BOQ_COSTS_UNAVAILABLE}</PreviewNotice>
          )}

          {boqDetailQuery.data?.costingAvailable && costSummary && (
            <div className="rounded-[14px] bg-dc-ivory/80 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-dc-muted">
                  {t('BOQ lines')}: <strong className="text-dc-ink tabular-nums">{boqDetailQuery.data.lines.length}</strong>
                </span>
                {costSummary.complete && costSummary.total !== null ? (
                  <Money value={costSummary.total} currency={projectCurrency} className="text-base font-bold text-dc-ink" />
                ) : (
                  <span className="text-xs font-medium text-destructive">
                    {boqDetailQuery.data.lines.length === 0
                      ? t('This BOQ has no lines to invoice.')
                      : `${costSummary.missing} ${t('lines missing quantity or rates')}`}
                  </span>
                )}
              </div>
              {costSummary.complete && costSummary.totalCents !== null && costSummary.totalCents <= 0n && (
                <p className="mt-1 text-xs text-destructive">
                  {t('The invoice total must be greater than zero.')}
                </p>
              )}
            </div>
          )}

          <label className="grid gap-1 text-sm font-medium text-dc-ink">
            {t('Reference')}
            <Input
              value={reference}
              maxLength={80}
              disabled={working}
              onChange={e => setReference(e.target.value)}
              placeholder="e.g. INV-2026-001"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Issue date')}
              <Input
                type="date"
                value={issueDate}
                disabled={working}
                onChange={e => setIssueDate(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Due date')}
              <Input
                type="date"
                value={dueDate}
                disabled={working}
                onChange={e => setDueDate(e.target.value)}
              />
            </label>
          </div>

          <label className="grid gap-1 text-sm font-medium text-dc-ink">
            {t('Notes')}
            <Textarea
              value={notes}
              maxLength={2000}
              disabled={working}
              onChange={e => setNotes(e.target.value)}
              rows={2}
            />
          </label>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={working}>
            {t('Cancel')}
          </Button>
          <Button disabled={!canSubmit} onClick={() => void submit()}>
            {working ? t('Creating…') : t('Create draft')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type EditableInvoiceLine = {
  lineId: string;
  description: string;
  unit: string | null;
  quantity: number;
  materialUnitRate: string;
  laborUnitRate: string;
};

export function InvoiceDraftEditorDialog({
  invoiceId,
  canWrite,
  onClose,
}: {
  invoiceId: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const loadDraftFn = useServerFn(loadInvoiceDraft);
  const saveDraftFn = useServerFn(saveInvoiceDraft);

  const queryKey = ['invoice-draft', invoiceId];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => loadDraftFn({ data: { invoiceId } }),
  });

  if (isPending || error || !data) {
    return (
      <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Invoice draft')}</DialogTitle>
            <DialogDescription>
              {isPending ? t('Loading…') : t('Could not load the invoice draft.')}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <div role="alert" className="space-y-3 rounded-[14px] border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <p>{error.message}</p>
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                <RefreshCw className="me-2 size-3.5" aria-hidden="true" />
                {t('Retry')}
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{t('Close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <InvoiceDraftEditorForm
      key={`${data.invoice.id}-${data.invoice.total_amount}-${data.invoice.reference}`}
      invoiceId={invoiceId}
      initial={data}
      canWrite={canWrite}
      onClose={onClose}
      onSaved={async (projectId) => {
        await qc.invalidateQueries({ queryKey });
        await qc.invalidateQueries({ queryKey: ['business-records'] });
        if (projectId) await qc.invalidateQueries({ queryKey: ['project', projectId] });
      }}
      saveDraftFn={saveDraftFn}
    />
  );
}

function InvoiceDraftEditorForm({
  invoiceId,
  initial,
  canWrite,
  onClose,
  onSaved,
  saveDraftFn,
}: {
  invoiceId: string;
  initial: Awaited<ReturnType<typeof loadInvoiceDraft>>;
  canWrite: boolean;
  onClose: () => void;
  onSaved: (projectId: string | null) => Promise<void>;
  saveDraftFn: ReturnType<typeof useServerFn<typeof saveInvoiceDraft>>;
}) {
  const { t } = useLanguage();
  const [reference, setReference] = useState(initial.invoice.reference);
  const [issueDate, setIssueDate] = useState(initial.invoice.issue_date);
  const [dueDate, setDueDate] = useState(initial.invoice.due_date ?? '');
  const [notes, setNotes] = useState(initial.invoice.notes ?? '');
  const [lines, setLines] = useState<EditableInvoiceLine[]>(() =>
    initial.lines.map(line => ({
      lineId: line.id,
      description: line.description,
      unit: line.unit,
      quantity: Number(line.quantity),
      materialUnitRate: String(line.materialUnitRate),
      laborUnitRate: String(line.laborUnitRate),
    })),
  );
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitGuard = useRef(false);

  const parsedLines = useMemo(() => {
    return lines.map(line => {
      const mat = line.materialUnitRate.trim() === '' ? null : Number(line.materialUnitRate);
      const lab = line.laborUnitRate.trim() === '' ? null : Number(line.laborUnitRate);
      const validMat = mat !== null && Number.isFinite(mat) && mat >= 0 ? mat : null;
      const validLab = lab !== null && Number.isFinite(lab) && lab >= 0 ? lab : null;
      const cost = calculateLineCost({
        quantity: line.quantity,
        materialUnitRate: validMat,
        laborUnitRate: validLab,
      });
      return { line, validMat, validLab, cost };
    });
  }, [lines]);

  const summary = useMemo(
    () =>
      summarizeLineCosts(
        parsedLines.map(item => ({
          quantity: item.line.quantity,
          materialUnitRate: item.validMat,
          laborUnitRate: item.validLab,
        })),
      ),
    [parsedLines],
  );

  function updateLine(lineId: string, patch: Partial<Pick<EditableInvoiceLine, 'description' | 'materialUnitRate' | 'laborUnitRate'>>) {
    setLines(prev => prev.map(line => (line.lineId === lineId ? { ...line, ...patch } : line)));
  }

  async function save() {
    if (submitGuard.current) return;
    setError(null);
    if (!reference.trim()) {
      setError(t('Enter an invoice reference.'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
      setError(t('Enter a valid issue date.'));
      return;
    }
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      setError(t('Enter a valid due date.'));
      return;
    }
    const payloadLines: { lineId: string; description: string; materialUnitRate: number; laborUnitRate: number }[] = [];
    for (const item of parsedLines) {
      if (!item.line.description.trim()) {
        setError(t('Enter a description for every invoice line.'));
        return;
      }
      if (item.validMat === null || item.validLab === null) {
        setError(t('Enter valid non-negative material and labour rates for every line.'));
        return;
      }
      payloadLines.push({
        lineId: item.line.lineId,
        description: item.line.description.trim(),
        materialUnitRate: item.validMat,
        laborUnitRate: item.validLab,
      });
    }
    if (summary.totalCents === null || summary.totalCents <= 0n) {
      setError(t('The invoice total must be greater than zero.'));
      return;
    }

    submitGuard.current = true;
    setWorking(true);
    try {
      await saveDraftFn({
        data: {
          invoiceId,
          reference: reference.trim(),
          issueDate,
          dueDate: dueDate || null,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          lines: payloadLines,
        },
      });
      toast.success(t('Invoice draft saved.'));
      await onSaved(initial.invoice.project_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the invoice draft. Try again.'));
    } finally {
      submitGuard.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pe-6">
            <DialogTitle className="break-words"><bdi>{initial.invoice.reference}</bdi></DialogTitle>
            <DcStatusChip status="draft" />
          </div>
          <DialogDescription>
            {t('Edit draft invoice details and line rates. Totals are recalculated on save.')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Reference')}
              <Input
                value={reference}
                maxLength={80}
                disabled={!canWrite || working}
                onChange={e => setReference(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Issue date')}
              <Input
                type="date"
                value={issueDate}
                disabled={!canWrite || working}
                onChange={e => setIssueDate(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-dc-ink">
              {t('Due date')}
              <Input
                type="date"
                value={dueDate}
                disabled={!canWrite || working}
                onChange={e => setDueDate(e.target.value)}
              />
            </label>
          </div>

          <label className="grid gap-1 text-sm font-medium text-dc-ink">
            {t('Notes')}
            <Textarea
              value={notes}
              maxLength={2000}
              disabled={!canWrite || working}
              onChange={e => setNotes(e.target.value)}
              rows={2}
            />
          </label>

          <section aria-label={t('Invoice lines')} className="space-y-3">
            <h3 className="text-sm font-semibold text-dc-ink">{t('Invoice lines')} ({lines.length})</h3>
            <div className="space-y-3">
              {parsedLines.map(({ line, cost }) => (
                <div key={line.lineId} className="rounded-[16px] border border-dc-ink/10 bg-dc-ivory/50 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <label className="grid min-w-[200px] flex-1 gap-1 text-xs font-medium text-dc-muted">
                      {t('Description')}
                      <Input
                        value={line.description}
                        maxLength={500}
                        disabled={!canWrite || working}
                        onChange={e => updateLine(line.lineId, { description: e.target.value })}
                        className="bg-dc-surface"
                      />
                    </label>
                    <div className="text-end">
                      <p className="text-xs text-dc-muted">{t('Line total')}</p>
                      <Money
                        value={cost?.total ?? null}
                        currency={initial.invoice.currency}
                        className="text-base font-bold text-dc-ink"
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-md bg-dc-surface px-3 py-2 text-sm">
                      <p className="text-xs text-dc-muted">{t('Quantity')}</p>
                      <p className="font-semibold tabular-nums text-dc-ink">
                        {line.quantity} {line.unit ?? ''}
                      </p>
                    </div>
                    <label className="grid gap-1 text-xs font-medium text-dc-muted">
                      {t('Material unit rate')}
                      <Input
                        inputMode="decimal"
                        value={line.materialUnitRate}
                        disabled={!canWrite || working}
                        onChange={e => updateLine(line.lineId, { materialUnitRate: e.target.value })}
                        className="bg-dc-surface"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-dc-muted">
                      {t('Labour unit rate')}
                      <Input
                        inputMode="decimal"
                        value={line.laborUnitRate}
                        disabled={!canWrite || working}
                        onChange={e => updateLine(line.lineId, { laborUnitRate: e.target.value })}
                        className="bg-dc-surface"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-dc-ink p-4 text-dc-surface">
            <span className="text-sm font-medium text-dc-surface/80">{t('Draft total')}</span>
            <Money
              value={summary.total}
              currency={initial.invoice.currency}
              className="text-xl font-bold text-dc-bronze-light"
            />
          </div>

          <PreviewNotice>
            {t('Issuing/finalizing invoices and recording new payments are unavailable because no backend workflow exists for them yet.')}
          </PreviewNotice>

          {canWrite && (!summary.complete || (summary.totalCents ?? 0n) <= 0n) && (
            <p role="status" className="text-xs text-dc-muted">
              {!summary.complete
                ? t('Enter valid non-negative rates for every line to save.')
                : t('The invoice total must be greater than zero.')}
            </p>
          )}

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>
            {t('Close')}
          </Button>
          {canWrite && (
            <Button disabled={working || !summary.complete || (summary.totalCents ?? 0n) <= 0n} onClick={() => void save()}>
              {working ? t('Saving…') : t('Save draft')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
