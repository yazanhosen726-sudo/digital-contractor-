import {
  Building2,
  Check,
  Grid3X3,
  Layers,
  PaintBucket,
  PaintRoller,
  Pickaxe,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { computeStageProgress, type ProjectStage, type StageState } from '@/lib/workspace-mock';
export { computeStageProgress };
import { DcCard, DcProgressBar, PreviewNotice } from '@/components/dc/DcUi';

const STAGE_ICONS: Record<ProjectStage['icon'], LucideIcon> = {
  shovel: Pickaxe,
  layers: Layers,
  grid: Grid3X3,
  building: Building2,
  zap: Zap,
  paint: PaintRoller,
  brush: PaintBucket,
  check: Check,
};

function nextStageState(state: StageState): StageState {
  if (state === 'pending') return 'active';
  if (state === 'active') return 'done';
  return 'pending';
}

export function WorkspaceStages({
  stages,
  onChange,
}: {
  stages: ProjectStage[];
  onChange: (next: ProjectStage[]) => void;
}) {
  const { language, t } = useLanguage();
  const overall = computeStageProgress(stages);
  const doneCount = stages.filter((s) => s.state === 'done').length;

  function cycleStage(id: string) {
    onChange(
      stages.map((stage) => {
        if (stage.id !== id) return stage;
        const next = nextStageState(stage.state);
        return {
          ...stage,
          state: next,
          completion: next === 'done' ? 100 : next === 'active' ? 50 : 0,
        };
      }),
    );
  }

  return (
    <div className="space-y-4">
      <PreviewNotice>{t('Preview progress is saved locally in this browser.')}</PreviewNotice>

      <DcCard className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dc-ink/8 px-5 py-4">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-dc-ink">{t('Project Stages')}</h2>
            <p className="text-xs text-dc-muted tabular-nums">
              {doneCount} / {stages.length} {t('Completed stages')}
            </p>
          </div>
          <span className="text-xl font-bold tabular-nums text-dc-ink">{overall}%</span>
        </div>

        <ul className="divide-y divide-dc-ink/8">
          {stages.map((stage) => {
            const Icon = STAGE_ICONS[stage.icon];
            const isActive = stage.state === 'active';
            const isDone = stage.state === 'done';
            return (
              <li key={stage.id}>
                <button
                  type="button"
                  onClick={() => cycleStage(stage.id)}
                  className={`flex min-h-[64px] w-full items-center justify-between gap-3 px-5 py-3 text-start transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-dc-bronze ${
                    isActive
                      ? 'bg-dc-ivory'
                      : 'hover:bg-dc-ivory/60'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span
                      className={`grid size-10 shrink-0 place-items-center rounded-[12px] transition ${
                        isActive
                          ? 'dc-bronze-gradient text-dc-ink shadow-xs'
                          : isDone
                            ? 'bg-dc-ink text-dc-bronze-light'
                            : 'bg-dc-ivory text-dc-muted'
                      }`}
                    >
                      <Icon className="size-[18px]" strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className={`truncate text-[15px] ${isActive ? 'font-bold text-dc-ink' : 'font-semibold text-dc-ink'}`}>
                        {language === 'ar' ? stage.labelAr : stage.labelKey}
                      </p>
                      <p className="truncate text-xs text-dc-muted">
                        {language === 'ar' ? stage.noteAr : stage.noteEn}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {isActive && (
                      <span className="hidden text-xs font-semibold tabular-nums text-dc-bronze sm:inline">
                        {stage.completion}%
                      </span>
                    )}
                    <span
                      className={`grid size-7 place-items-center rounded-full border-2 transition ${
                        isDone
                          ? 'border-dc-ink bg-dc-ink text-dc-bronze-light'
                          : isActive
                            ? 'border-dc-bronze bg-dc-bronze/15 text-dc-bronze'
                            : 'border-dc-track bg-transparent'
                      }`}
                      aria-hidden="true"
                    >
                      {isDone && <Check className="size-4" strokeWidth={2.6} />}
                      {isActive && <span className="size-2.5 rounded-full bg-dc-bronze" />}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="border-t border-dc-ink/8 bg-dc-ivory/50 px-5 py-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="font-semibold text-dc-ink">{t('Overall Progress')}</span>
            <span className="font-bold tabular-nums text-dc-ink">{overall}%</span>
          </div>
          <DcProgressBar value={overall} />
        </div>
      </DcCard>
    </div>
  );
}
