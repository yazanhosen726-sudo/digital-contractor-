import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Crosshair,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { useLanguage } from '@/lib/language';
import {
  convertQuantityUnit,
  effectiveCandidateUnit,
  effectiveCandidateValue,
  reviewQuantityTotals,
  unitsForKind,
  type IfcExtractionMethod,
  type IfcQuantityCandidate,
  type IfcQuantityExtractionResult,
  type IfcQuantityStatus,
} from '@/lib/ifc-quantities';
import { TAKEOFF_UNIT_LABELS, type TakeoffUnit } from '@/lib/takeoff';

type StatusFilter = 'all' | IfcQuantityStatus;

const METHOD_LABELS: Record<IfcExtractionMethod, string> = {
  element_count: 'Element count',
  ifc_quantity_set: 'IfcElementQuantity',
  ifc_property_set: 'IfcPropertySet',
  geometry_bounds: 'Geometry bounds',
};

export interface IfcQuantityReviewPanelProps {
  extraction: IfcQuantityExtractionResult | null;
  candidates: IfcQuantityCandidate[];
  extracting: boolean;
  sending: boolean;
  canWrite: boolean;
  hasProjectContext: boolean;
  selectedLocalId: number | null;
  feedback: { kind: 'success' | 'warning' | 'error'; message: string } | null;
  onExtract: () => void;
  onUpdateCandidate: (id: string, patch: Partial<IfcQuantityCandidate>) => void;
  onLocateElement: (localId: number) => void;
  onSendApproved: () => void;
}

export function IfcQuantityReviewPanel({
  extraction,
  candidates,
  extracting,
  sending,
  canWrite,
  hasProjectContext,
  selectedLocalId,
  feedback,
  onExtract,
  onUpdateCandidate,
  onLocateElement,
  onSendApproved,
}: IfcQuantityReviewPanelProps) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [draftUnit, setDraftUnit] = useState<TakeoffUnit>('m');
  const [editError, setEditError] = useState<string | null>(null);

  const totals = useMemo(() => reviewQuantityTotals(candidates), [candidates]);

  const visibleCandidates = useMemo(() => {
    const filtered =
      filter === 'all' ? candidates : candidates.filter((candidate) => candidate.status === filter);
    // Keep selected element's quantities easy to spot without breaking order
    return filtered;
  }, [candidates, filter]);

  const startEdit = (candidate: IfcQuantityCandidate) => {
    setEditingId(candidate.id);
    setDraftValue(String(effectiveCandidateValue(candidate)));
    setDraftUnit(effectiveCandidateUnit(candidate));
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const changeDraftUnit = (candidate: IfcQuantityCandidate, nextUnit: TakeoffUnit) => {
    const parsed = Number(draftValue);
    if (Number.isFinite(parsed) && parsed > 0) {
      try {
        const converted = convertQuantityUnit(parsed, draftUnit, nextUnit);
        setDraftValue(String(converted));
      } catch {
        // Keep current text if conversion is invalid
      }
    }
    setDraftUnit(nextUnit);
  };

  const saveEdit = (candidate: IfcQuantityCandidate) => {
    const parsed = Number(draftValue);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 1_000_000_000) {
      setEditError(t('Quantity must be greater than zero.'));
      return;
    }
    onUpdateCandidate(candidate.id, {
      editedValue: parsed,
      editedUnit: draftUnit,
      // Editing returns an approved/rejected item back to pending for explicit re-approval
      status: 'pending',
    });
    setEditingId(null);
    setEditError(null);
  };

  const canSend =
    hasProjectContext && canWrite && totals.approved > 0 && !sending && !extracting;

  return (
    <section className="space-y-3" aria-label={t('Quantity review')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-dc-surface">{t('Quantity review')}</h3>
        <button
          type="button"
          onClick={onExtract}
          disabled={extracting}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-dc-surface/15 bg-dc-graphite px-3 text-[11px] font-semibold text-dc-surface/90 transition hover:border-dc-bronze/50 hover:text-dc-bronze-light disabled:opacity-50"
        >
          {extracting ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
          <span>{extraction ? t('Refresh') : t('Extract quantities')}</span>
        </button>
      </div>

      {extracting ? (
        <div className="flex items-center gap-2 rounded-[12px] bg-dc-graphite/50 p-4 text-xs text-dc-surface/75">
          <Loader2 className="size-4 shrink-0 animate-spin text-dc-bronze-light" aria-hidden="true" />
          <span>{t('Extracting quantities…')}</span>
        </div>
      ) : !extraction ? (
        <div className="space-y-3 rounded-[14px] bg-dc-graphite/45 p-4 text-center text-xs text-dc-surface/65">
          <p className="leading-relaxed">
            {t(
              'No quantities extracted yet. Click Extract quantities to inspect supported IFC elements.',
            )}
          </p>
          <button
            type="button"
            onClick={onExtract}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-dc-bronze px-4 text-xs font-semibold text-dc-surface transition hover:bg-dc-bronze-light hover:text-dc-obsidian"
          >
            <span>{t('Extract quantities')}</span>
          </button>
        </div>
      ) : (
        <>
          {/* Summary counts */}
          <div className="grid grid-cols-4 gap-1.5 text-center text-[10px]">
            {(
              [
                { id: 'all', label: t('All'), value: totals.total },
                { id: 'pending', label: t('Pending'), value: totals.pending },
                { id: 'approved', label: t('Approved'), value: totals.approved },
                { id: 'rejected', label: t('Rejected'), value: totals.rejected },
              ] as const
            ).map((pill) => {
              const active = filter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(pill.id)}
                  className={`rounded-[10px] border px-1.5 py-1.5 transition ${
                    active
                      ? 'border-dc-bronze bg-dc-bronze/25 text-dc-bronze-light'
                      : 'border-dc-surface/10 bg-dc-graphite/50 text-dc-surface/65 hover:text-dc-surface'
                  }`}
                >
                  <span className="block text-xs font-bold tabular-nums leading-tight">
                    {pill.value}
                  </span>
                  <span className="block truncate leading-tight">{pill.label}</span>
                </button>
              );
            })}
          </div>

          {/* Extraction warnings */}
          {extraction.warnings.length > 0 ? (
            <ul className="space-y-1 rounded-[12px] border border-dc-bronze/25 bg-[#262119] px-3 py-2 text-[11px] leading-relaxed text-dc-bronze-light">
              {extraction.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          ) : null}

          {/* Feedback banner after Takeoff integration attempt */}
          {feedback ? (
            <div
              role="alert"
              className={`flex items-start gap-2 rounded-[12px] border px-3 py-2.5 text-[11px] leading-relaxed ${
                feedback.kind === 'success'
                  ? 'border-emerald-400/35 bg-[#192820] text-emerald-100'
                  : feedback.kind === 'warning'
                    ? 'border-dc-bronze/40 bg-[#2a2319] text-dc-bronze-light'
                    : 'border-red-400/35 bg-[#2a1a1a] text-red-100'
              }`}
            >
              {feedback.kind === 'success' ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{feedback.message}</span>
            </div>
          ) : null}

          {/* Send approved to existing Takeoff workflow */}
          <div className="space-y-1.5 rounded-[12px] border border-dc-surface/10 bg-dc-graphite/55 p-3">
            <button
              type="button"
              onClick={onSendApproved}
              disabled={!canSend}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-dc-bronze px-3 text-xs font-semibold text-dc-surface transition hover:bg-dc-bronze-light hover:text-dc-obsidian disabled:cursor-not-allowed disabled:opacity-45"
            >
              {sending ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {sending
                  ? t('Sending…')
                  : `${t('Send approved to Takeoff')} (${totals.approved})`}
              </span>
            </button>
            <p className="text-[10px] leading-relaxed text-dc-surface/55">
              {!hasProjectContext
                ? t('Project context is required to send quantities to Takeoff.')
                : !canWrite
                  ? t('Read-only access: you cannot send quantities to Takeoff.')
                  : t(
                      'Only approved quantities are sent to Takeoff and BOQ. Pending and rejected items are excluded.',
                    )}
            </p>
          </div>

          {/* Candidate review cards */}
          {visibleCandidates.length === 0 ? (
            <p className="rounded-[12px] bg-dc-graphite/45 p-3 text-xs text-dc-surface/55">
              {t('No matching quantities for this filter.')}
            </p>
          ) : (
            <ul className="space-y-2">
              {visibleCandidates.slice(0, 150).map((candidate) => {
                const isSelected = selectedLocalId === candidate.localId;
                const isEditing = editingId === candidate.id;
                const val = effectiveCandidateValue(candidate);
                const unit = effectiveCandidateUnit(candidate);
                const compatibleUnits = unitsForKind(candidate.kind);

                const statusBadge =
                  candidate.status === 'approved'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                    : candidate.status === 'rejected'
                      ? 'bg-red-500/15 text-red-300 border-red-400/30'
                      : 'bg-dc-surface/10 text-dc-surface/75 border-dc-surface/15';

                return (
                  <li
                    key={candidate.id}
                    className={`rounded-[12px] border p-3 text-xs transition ${
                      isSelected
                        ? 'border-dc-bronze-light bg-dc-graphite/90'
                        : 'border-dc-surface/10 bg-dc-graphite/55'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onLocateElement(candidate.localId)}
                        title={t('Locate in 3D')}
                        className="min-w-0 flex-1 text-start"
                      >
                        <span className="flex items-center gap-1.5 font-semibold text-dc-surface hover:text-dc-bronze-light">
                          <Crosshair className="size-3 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                          <span className="truncate">
                            <bdi>{candidate.elementName ?? t(candidate.categoryLabel)}</bdi>
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-[10px] text-dc-surface/55">
                          <bdi>
                            {t(candidate.categoryLabel)}
                            {candidate.storeyName ? ` · ${candidate.storeyName}` : ''}
                          </bdi>
                        </span>
                      </button>

                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge}`}
                      >
                        {candidate.status === 'approved'
                          ? t('Approved')
                          : candidate.status === 'rejected'
                            ? t('Rejected')
                            : t('Pending')}
                      </span>
                    </div>

                    {isEditing ? (
                      <div className="mt-2.5 space-y-2 rounded-[10px] bg-dc-charcoal/80 p-2.5">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={draftValue}
                            onChange={(e) => setDraftValue(e.target.value)}
                            aria-label={candidate.metricLabel}
                            className="h-8 w-full min-w-0 rounded-[8px] border border-dc-surface/20 bg-dc-graphite px-2 text-xs tabular-nums text-dc-surface focus:border-dc-bronze-light focus:outline-none"
                          />
                          <select
                            value={draftUnit}
                            onChange={(e) =>
                              changeDraftUnit(candidate, e.target.value as TakeoffUnit)
                            }
                            aria-label={t('Unit')}
                            className="h-8 rounded-[8px] border border-dc-surface/20 bg-dc-graphite px-2 text-xs text-dc-surface focus:border-dc-bronze-light focus:outline-none"
                          >
                            {compatibleUnits.map((u) => (
                              <option key={u} value={u}>
                                {TAKEOFF_UNIT_LABELS[u]}
                              </option>
                            ))}
                          </select>
                        </div>
                        {editError ? (
                          <p className="text-[10px] text-red-300">{editError}</p>
                        ) : null}
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => saveEdit(candidate)}
                            className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full bg-dc-bronze text-[11px] font-semibold text-dc-surface hover:bg-dc-bronze-light hover:text-dc-obsidian"
                          >
                            <Check className="size-3" aria-hidden="true" />
                            <span>{t('Save edit')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="inline-flex h-7 items-center justify-center rounded-full border border-dc-surface/15 px-2.5 text-[11px] font-semibold text-dc-surface/75 hover:text-dc-surface"
                          >
                            {t('Cancel')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="text-[11px] text-dc-surface/65">
                          {t(candidate.metricLabel)}
                        </span>
                        <span className="text-sm font-bold tabular-nums text-dc-bronze-light">
                          {val} {TAKEOFF_UNIT_LABELS[unit]}
                        </span>
                      </div>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-dc-surface/50">
                      <span>{t(METHOD_LABELS[candidate.extractionMethod])}</span>
                      <span className="truncate">
                        <bdi>{candidate.sourceName}</bdi>
                      </span>
                    </div>

                    {candidate.globalId ? (
                      <p className="mt-1 truncate font-mono text-[9px] text-dc-surface/40" title={candidate.globalId}>
                        <bdi>{candidate.globalId}</bdi>
                      </p>
                    ) : null}

                    {candidate.verificationNote ? (
                      <p className="mt-1 text-[10px] leading-snug text-dc-bronze-light/85">
                        {candidate.verificationNote}
                      </p>
                    ) : null}

                    {!isEditing ? (
                      <div className="mt-2.5 flex items-center gap-1.5">
                        {candidate.status === 'pending' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => onUpdateCandidate(candidate.id, { status: 'approved' })}
                              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full bg-emerald-600/25 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-600/40"
                            >
                              <Check className="size-3" aria-hidden="true" />
                              <span>{t('Approve')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateCandidate(candidate.id, { status: 'rejected' })}
                              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full bg-red-600/20 text-[11px] font-semibold text-red-200 transition hover:bg-red-600/35"
                            >
                              <X className="size-3" aria-hidden="true" />
                              <span>{t('Reject')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(candidate)}
                              aria-label={t('Edit')}
                              title={t('Edit')}
                              className="grid size-7 shrink-0 place-items-center rounded-full border border-dc-surface/15 text-dc-surface/75 transition hover:border-dc-bronze/50 hover:text-dc-bronze-light"
                            >
                              <Pencil className="size-3" aria-hidden="true" />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onUpdateCandidate(candidate.id, { status: 'pending' })}
                              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full border border-dc-surface/15 text-[11px] font-semibold text-dc-surface/80 transition hover:border-dc-bronze/50 hover:text-dc-bronze-light"
                            >
                              <RotateCcw className="size-3" aria-hidden="true" />
                              <span>{t('Reopen')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(candidate)}
                              aria-label={t('Edit')}
                              title={t('Edit')}
                              className="grid size-7 shrink-0 place-items-center rounded-full border border-dc-surface/15 text-dc-surface/75 transition hover:border-dc-bronze/50 hover:text-dc-bronze-light"
                            >
                              <Pencil className="size-3" aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Explicitly surface elements with unavailable dimensional quantities */}
          {extraction.unavailable.length > 0 ? (
            <div className="space-y-1.5 rounded-[12px] border border-dc-surface/10 bg-dc-graphite/40 p-3">
              <h4 className="text-[11px] font-semibold text-dc-surface/70">
                {t('Unavailable dimensions')} ({extraction.unavailable.length})
              </h4>
              <ul className="space-y-1 text-[10px] text-dc-surface/55">
                {extraction.unavailable.slice(0, 20).map((item) => (
                  <li key={item.localId} className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onLocateElement(item.localId)}
                      className="truncate text-start hover:text-dc-bronze-light"
                    >
                      <bdi>
                        {item.elementName ?? t(item.categoryLabel)}
                        {item.storeyName ? ` · ${item.storeyName}` : ''}
                      </bdi>
                    </button>
                    <span className="shrink-0 text-dc-surface/40">{t('Not available')}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
