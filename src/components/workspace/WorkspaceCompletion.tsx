import { Link } from '@tanstack/react-router';
import { CheckCircle2 } from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { getProjectCoverImage } from '@/lib/workspace-mock';
import { DcDarkCard, DcImg, DcProgressBar } from '@/components/dc/DcUi';

export function WorkspaceCompletion({
  projectId,
  projectName,
  projectStatus,
  stageProgress,
  expenseCount,
  poCount,
  invoiceCount,
  onViewReport,
}: {
  projectId: string;
  projectName: string;
  projectStatus: string;
  stageProgress: number;
  expenseCount: number;
  poCount: number;
  invoiceCount: number;
  onViewReport: () => void;
}) {
  const { t } = useLanguage();
  const cover = getProjectCoverImage(projectId);

  if (projectStatus !== 'completed') {
    return null;
  }

  return (
    <DcDarkCard className="overflow-hidden p-0 sm:p-0">
      <div className="relative flex flex-col items-center px-6 pt-10 pb-8 text-center sm:px-10">
        <span className="mb-5 grid size-18 place-items-center rounded-full border-2 border-dc-bronze-light/60 bg-dc-bronze/20 text-dc-bronze-light shadow-[0_0_40px_-8px_rgb(232_193_148/0.5)]">
          <CheckCircle2 className="size-9" strokeWidth={1.9} aria-hidden="true" />
        </span>

        <h2 className="text-2xl font-bold tracking-tight text-dc-surface sm:text-3xl">
          {t('Project Completed')}
        </h2>
        <p className="mt-2 max-w-md text-sm text-dc-surface/75">
          {t('Summary of recorded project costs, orders, and invoices.')}
        </p>
        <p className="mt-1 text-xs font-medium text-dc-bronze-light">
          <bdi>{projectName}</bdi> · {t('Completed')}
        </p>

        <div className="mt-6 grid w-full max-w-xl grid-cols-3 gap-3 text-center">
          <div className="rounded-[16px] bg-dc-graphite/90 px-3 py-3.5">
            <p className="text-xl font-bold tabular-nums text-dc-surface">{expenseCount}</p>
            <p className="mt-0.5 text-[11px] text-dc-surface/65">{t('Recorded costs')}</p>
          </div>
          <div className="rounded-[16px] bg-dc-graphite/90 px-3 py-3.5">
            <p className="text-xl font-bold tabular-nums text-dc-surface">{poCount}</p>
            <p className="mt-0.5 text-[11px] text-dc-surface/65">{t('Purchase orders')}</p>
          </div>
          <div className="rounded-[16px] bg-dc-graphite/90 px-3 py-3.5">
            <p className="text-xl font-bold tabular-nums text-dc-surface">{invoiceCount}</p>
            <p className="mt-0.5 text-[11px] text-dc-surface/65">{t('Client invoices')}</p>
          </div>
        </div>

        <div className="mt-5 w-full max-w-md">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="text-dc-surface/70">{t('Stage progress')}</span>
            <span className="font-semibold tabular-nums text-dc-bronze-light">{stageProgress}%</span>
          </div>
          <DcProgressBar value={stageProgress} dark />
        </div>

        <div className="mt-7 flex w-full max-w-md flex-col gap-2.5 sm:flex-row">
          <Link
            to="/projects"
            className="dc-bronze-gradient inline-flex h-12 flex-1 items-center justify-center rounded-full px-6 text-sm font-bold text-dc-ink shadow-[0_10px_28px_-10px_rgb(232_193_148/0.6)] transition hover:opacity-95"
          >
            {t('Back to projects')}
          </Link>
          <button
            type="button"
            onClick={onViewReport}
            className="inline-flex h-12 flex-1 items-center justify-center rounded-full bg-dc-surface/12 px-6 text-sm font-semibold text-dc-surface transition hover:bg-dc-surface/20"
          >
            {t('View Report')}
          </button>
        </div>
      </div>

      <div className="relative h-44 w-full overflow-hidden bg-dc-charcoal sm:h-56">
        <DcImg src={cover} alt={projectName} className="size-full object-cover opacity-80" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-transparent via-dc-charcoal/20 to-dc-charcoal" />
      </div>
    </DcDarkCard>
  );
}
