import { useCallback, useMemo, useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Box,
  Calculator,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  MessageSquareText,
  Package,
  Pencil,
  Plus,
  Receipt,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { membershipQuery, WRITE_ROLES } from '@/lib/org';
import { centsToString, toCents } from '@/lib/finance/money';
import { financialReport } from '@/lib/finance/report';
import { computeInvoiceBalanceStatus } from '@/lib/invoice-draft';
import { AppHeader } from '@/components/AppHeader';
import { Screen } from '@/components/Screen';
import { DateValue, EmptyRecords, Money, PendingFeature } from '@/components/BusinessUi';
import { ProjectDrawings } from '@/components/ProjectDrawings';
import { ProjectTakeoff } from '@/components/ProjectTakeoff';
import { ProjectBoq } from '@/components/ProjectBoq';
import { CreateInvoiceDraftDialog, InvoiceDraftEditorDialog } from '@/components/InvoiceDraftDialog';
import { ProjectProcurementPanel } from '@/components/ProjectProcurementPanel';
import { ProjectAssistantDrawer } from '@/components/ProjectAssistantDrawer';
import {
  DcCard,
  DcDarkCard,
  DcImg,
  DcModuleTile,
  DcProgressBar,
  DcStatusChip,
} from '@/components/dc/DcUi';
import { Workspace3DView } from '@/components/workspace/Workspace3DView';
import { WorkspaceStages } from '@/components/workspace/WorkspaceStages';
import { WorkspaceTasks } from '@/components/workspace/WorkspaceTasks';
import { WorkspaceCompletion } from '@/components/workspace/WorkspaceCompletion';
import { useLanguage } from '@/lib/language';
import {
  computeStageProgress,
  DC_IMAGES,
  getProjectCoverImage,
  loadProjectStages,
  loadProjectTasks,
  saveProjectStages,
  saveProjectTasks,
  type PreviewTask,
  type ProjectStage,
} from '@/lib/workspace-mock';

const WORKSPACE_TAB_IDS: WorkspaceTab[] = [
  'overview',
  'hub',
  'stages',
  'drawings',
  'takeoff',
  'boq',
  'finance',
  'procurement',
  'tasks',
  'model3d',
  'completion',
];

function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return typeof value === 'string' && WORKSPACE_TAB_IDS.includes(value as WorkspaceTab);
}

const DOCUMENT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute('/_authenticated/projects_/$projectId')({
  validateSearch: (search: Record<string, unknown>): { tab?: WorkspaceTab; doc?: string } => ({
    ...(isWorkspaceTab(search['tab']) ? { tab: search['tab'] } : {}),
    ...(typeof search['doc'] === 'string' && DOCUMENT_UUID_RE.test(search['doc'])
      ? { doc: search['doc'] }
      : {}),
  }),
  head: () => ({
    meta: [
      { title: 'Project Workspace — Digital Contractor' },
      { name: 'description', content: 'Project workspace, drawings, takeoff, BOQ, budget, costs and commitments.' },
      { property: 'og:title', content: 'Project Workspace — Digital Contractor' },
      { property: 'og:description', content: 'Project workspace, drawings, takeoff, BOQ, budget, costs and commitments.' },
      { property: 'og:type', content: 'website' },
      { name: 'twitter:card', content: 'summary' },
    ],
  }),
  component: ProjectPage,
});

type WorkspaceTab =
  | 'overview'
  | 'hub'
  | 'model3d'
  | 'stages'
  | 'drawings'
  | 'takeoff'
  | 'boq'
  | 'finance'
  | 'procurement'
  | 'tasks'
  | 'completion';

const PROJECT_NAV_TABS: { id: 'overview' | 'hub'; label: string; icon: typeof Layers }[] = [
  { id: 'overview', label: 'Workspace', icon: LayoutDashboard },
  { id: 'hub', label: 'Project Hub', icon: LayoutGrid },
];

function ProjectPage() {
  const { projectId } = Route.useParams();
  return <ProjectWorkspace key={projectId} projectId={projectId} />;
}

function ProjectWorkspace({ projectId }: { projectId: string }) {
  const { t, language } = useLanguage();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const { data: membership } = useQuery(membershipQuery);
  const tab: WorkspaceTab = search.tab ?? 'overview';
  const setTab = useCallback(
    (next: WorkspaceTab) => {
      void navigate({
        search: next === 'overview' ? {} : { tab: next },
        replace: true,
      });
    },
    [navigate],
  );
  const openModel3dDocument = useCallback(
    (docId: string | null) => {
      void navigate({
        search: docId ? { tab: 'model3d', doc: docId } : { tab: 'model3d' },
        replace: true,
      });
    },
    [navigate],
  );
  const handleModelDocumentSelected = useCallback(
    (docId: string | null) => {
      if (tab !== 'model3d') return;
      if ((search.doc ?? null) === docId) return;
      void navigate({
        search: docId ? { tab: 'model3d', doc: docId } : { tab: 'model3d' },
        replace: true,
      });
    },
    [navigate, search.doc, tab],
  );
  const [creatingInvoiceDraft, setCreatingInvoiceDraft] = useState(false);
  const [openInvoiceDraftId, setOpenInvoiceDraftId] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [stageState, setStageState] = useState<ProjectStage[] | null>(null);
  const [tasks, setTasks] = useState<PreviewTask[]>(() => loadProjectTasks(projectId));

  const { data, isLoading, error } = useQuery({
    queryKey: ['project', projectId],
    queryFn: async () => {
      const [p, e, po, br, r, pay] = await Promise.all([
        supabase.from('projects').select('*').eq('id', projectId).maybeSingle(),
        supabase.from('expenses').select('*').eq('project_id', projectId),
        supabase.from('purchase_orders').select('*').eq('project_id', projectId),
        supabase.from('budget_revisions').select('*').eq('project_id', projectId),
        supabase.from('receivables').select('*').eq('project_id', projectId),
        supabase.from('payments').select('*').eq('project_id', projectId),
      ]);
      const err = [p, e, po, br, r, pay].find((x) => x.error)?.error;
      if (err) throw err;
      const fx = p.data
        ? await supabase.from('exchange_rates').select('*').eq('org_id', p.data.org_id)
        : { data: [], error: null };
      if (fx.error) throw fx.error;
      return {
        project: p.data,
        expenses: e.data ?? [],
        purchase_orders: po.data ?? [],
        budget_revisions: br.data ?? [],
        receivables: r.data ?? [],
        payments: pay.data ?? [],
        exchange_rates: fx.data ?? [],
      };
    },
  });

  const projectStatus = data?.project?.status ?? 'planning';
  const stages = useMemo(
    () => stageState ?? loadProjectStages(projectId, projectStatus),
    [stageState, projectId, projectStatus],
  );

  const handleStagesChange = useCallback(
    (next: ProjectStage[]) => {
      saveProjectStages(projectId, next);
      setStageState(next);
    },
    [projectId],
  );

  const handleTasksChange = useCallback(
    (next: PreviewTask[]) => {
      saveProjectTasks(projectId, next);
      setTasks(next);
    },
    [projectId],
  );

  const handleViewReport = useCallback(() => setTab('overview'), [setTab]);

  const report = useMemo(() => {
    if (!data?.project) return undefined;
    return financialReport({ ...data, projects: [data.project] }).projects[0];
  }, [data]);

  const stageProgress = useMemo(() => computeStageProgress(stages), [stages]);
  const openTasksCount = useMemo(
    () => tasks.filter((task) => task.status !== 'done').length,
    [tasks],
  );
  const paidByReceivable = useMemo(() => {
    const map = new Map<string, bigint>();
    for (const payment of data?.payments ?? []) {
      if (payment.direction === 'incoming' && payment.receivable_id) {
        map.set(payment.receivable_id, (map.get(payment.receivable_id) ?? 0n) + toCents(payment.amount));
      }
    }
    return map;
  }, [data?.payments]);

  if (isLoading) {
    return (
      <Screen title="Projects" orgName={membership?.organizations?.name} hideTitle>
        <p className="text-sm text-dc-muted">{t('Loading…')}</p>
      </Screen>
    );
  }
  if (error) {
    return (
      <Screen title="Projects" orgName={membership?.organizations?.name} hideTitle>
        <p role="alert" className="rounded-[18px] bg-dc-surface p-4 text-sm text-dc-danger shadow-dc-card">
          {error.message}
        </p>
      </Screen>
    );
  }
  if (!data?.project) {
    return (
      <>
        <AppHeader />
        <main className="dc-main min-h-[calc(100dvh-3.75rem)] bg-dc-canvas">
          <div className="dc-content">
            <DcCard className="mx-auto max-w-md space-y-3 p-6 text-center">
              <p className="text-base font-semibold text-dc-ink">{t('Project not found.')}</p>
              <Link to="/projects" className="inline-flex h-10 items-center rounded-full bg-dc-ink px-5 text-xs font-semibold text-dc-surface">
                {t('Back to projects')}
              </Link>
            </DcCard>
          </div>
        </main>
      </>
    );
  }

  const project = data.project;
  const isCompleted = project.status === 'completed';
  const activeTab: WorkspaceTab = tab === 'completion' && !isCompleted ? 'overview' : tab;
  const canWrite = membership ? WRITE_ROLES.includes(membership.role) : false;
  const cover = getProjectCoverImage(project.id);

  const fmt = (v: string | null | undefined) =>
    v == null
      ? t('Not available')
      : Number(v).toLocaleString(language === 'ar' ? 'ar' : 'en-US', {
          style: 'currency',
          currency: project.currency || 'USD',
        });

  const stats: [string, string | null | undefined][] = [
    ['Original budget', report?.originalBudget],
    ['Approved budget', report?.approvedBudget],
    ['Actual cost', report?.actualCost],
    ['Open purchase commitments', report?.commitments],
    ['Remaining budget', report?.remainingBudget],
    ['Available after commitments', report?.availableAfterCommitments],
    ['Contract value', project.contract_value === null ? null : String(project.contract_value)],
    ['Projected margin', report?.projectedMargin],
  ];

  return (
    <Screen title="Projects" orgName={membership?.organizations?.name} hideTitle>
      <div className="space-y-5">
        {/* Top breadcrumb & project identification */}
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/projects"
            aria-label={t('Back to projects')}
            className="grid size-10 shrink-0 place-items-center rounded-full bg-dc-surface text-dc-ink shadow-dc-card transition hover:bg-dc-ivory"
          >
            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-bold tracking-tight text-dc-ink sm:text-2xl">
              <bdi>{project.name}</bdi>
            </h1>
            <p className="truncate text-xs text-dc-muted">
              <bdi>{project.code}</bdi>
              {project.location ? (
                <>
                  {' · '}
                  <bdi>{project.location}</bdi>
                </>
              ) : null}
            </p>
          </div>
        </div>

        {/* Simplified two-item project navigation */}
        <div className="grid grid-cols-2 gap-2 sm:inline-flex" role="tablist" aria-label={t('Workspace')}>
          {PROJECT_NAV_TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={`inline-flex h-11 min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full px-5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze sm:h-10 ${
                  active
                    ? 'bg-dc-ink text-dc-surface shadow-dc-float'
                    : 'bg-dc-surface text-dc-muted shadow-[0_1px_2px_rgb(20_20_20/0.05)] hover:text-dc-ink'
                }`}
              >
                <Icon className={`size-3.5 shrink-0 ${active ? 'text-dc-bronze-light' : ''}`} aria-hidden="true" />
                <span className="truncate">{t(label)}</span>
              </button>
            );
          })}
        </div>

        {/* Original Dark Obsidian Workspace Overview with 3D View & AI Assistant tiles */}
        {activeTab === 'overview' && (
          <DcDarkCard className="overflow-hidden p-0 sm:p-0">
            <div className="grid items-stretch lg:grid-cols-[1.05fr_0.95fr]">
              <div className="flex flex-col justify-between gap-6 p-5 sm:p-7">
                <div className="space-y-3">
                  <DcStatusChip status={project.status} overlay />
                  <h2 className="text-2xl font-bold tracking-tight text-dc-surface sm:text-3xl">
                    <bdi>{project.name}</bdi>
                  </h2>
                  <p className="text-sm text-dc-surface/70">
                    <bdi>{project.code}</bdi>
                    {project.location ? ` · ${project.location}` : ''}
                  </p>
                </div>

                {/* Two side-by-side featured action tiles: 3D View & AI Assistant */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setTab('model3d')}
                    className="dc-bronze-gradient flex flex-col items-start justify-between gap-4 rounded-[18px] p-4 text-start text-dc-ink shadow-md transition hover:opacity-95 active:scale-[0.98]"
                  >
                    <Box className="size-6" strokeWidth={2} aria-hidden="true" />
                    <div>
                      <p className="text-sm font-bold leading-tight">{t('3D View')}</p>
                      <p className="mt-0.5 text-[11px] font-medium opacity-80">{t('Model & Drawings')}</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssistantOpen(true)}
                    className="flex flex-col items-start justify-between gap-4 rounded-[18px] bg-dc-graphite p-4 text-start text-dc-surface transition hover:bg-dc-surface/15 active:scale-[0.98]"
                  >
                    <MessageSquareText className="size-6 text-dc-bronze-light" strokeWidth={2} aria-hidden="true" />
                    <div>
                      <p className="text-sm font-bold leading-tight">{t('AI Assistant')}</p>
                      <p className="mt-0.5 text-[11px] text-dc-surface/70">{t('Ask about this project')}</p>
                    </div>
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-dc-surface/70">{t('Stage progress')}</span>
                    <span className="font-semibold tabular-nums text-dc-bronze-light">{stageProgress}%</span>
                  </div>
                  <DcProgressBar value={stageProgress} dark />
                </div>
              </div>

              <div className="relative min-h-56 overflow-hidden bg-[#191816] lg:min-h-80">
                <DcImg
                  src={DC_IMAGES.model3d}
                  alt={project.name}
                  loading="eager"
                  className="size-full object-contain p-4"
                />
              </div>
            </div>
          </DcDarkCard>
        )}

        {/* JOURNEY #7 — Project Details Hub 2x3 Module Grid */}
        {activeTab === 'hub' && (
          <div className="space-y-5">
            <DcCard className="flex flex-wrap items-center gap-4 p-4">
              <div className="size-20 shrink-0 overflow-hidden rounded-[16px] bg-dc-slate sm:size-24">
                <DcImg src={cover} alt={project.name} className="size-full object-cover" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h2 className="truncate text-lg font-bold text-dc-ink"><bdi>{project.name}</bdi></h2>
                <div className="flex flex-wrap items-center gap-2">
                  <DcStatusChip status={project.status} />
                  {project.location && <span className="text-xs text-dc-muted"><bdi>{project.location}</bdi></span>}
                </div>
              </div>
            </DcCard>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
              <DcModuleTile
                icon={FolderOpen}
                title={t('Drawings')}
                meta={t('Documents & Files')}
                onClick={() => setTab('drawings')}
              />
              <DcModuleTile
                icon={Calculator}
                title={t('Quantities')}
                meta={t('Measurements & Takeoff')}
                onClick={() => setTab('takeoff')}
              />
              <DcModuleTile
                icon={FileSpreadsheet}
                title={t('BOQ')}
                meta={t('Bill of quantities')}
                onClick={() => setTab('boq')}
              />
              <DcModuleTile
                icon={Receipt}
                title={t('Invoices & Expenses')}
                meta={`${data.expenses.length} ${t('Expenses')} · ${data.receivables.length} ${t('Invoices')}`}
                onClick={() => setTab('finance')}
              />
              <DcModuleTile
                icon={Package}
                title={t('Procurement')}
                meta={`${data.purchase_orders.length} ${t('Purchase orders')}`}
                onClick={() => setTab('procurement')}
              />
              <DcModuleTile
                icon={ClipboardList}
                title={t('Tasks')}
                meta={`${openTasksCount} ${t('Open')}`}
                onClick={() => setTab('tasks')}
              />
            </div>

            <div className={`grid gap-3 ${isCompleted ? 'sm:grid-cols-2' : 'sm:grid-cols-1'}`}>
              <DcModuleTile
                icon={Layers}
                title={t('Project Stages')}
                meta={`${stageProgress}% ${t('Overall Progress')}`}
                onClick={() => setTab('stages')}
              />
              {isCompleted && (
                <DcModuleTile
                  icon={CheckCircle2}
                  title={t('Completion')}
                  meta={t('Project Completed')}
                  onClick={() => setTab('completion')}
                />
              )}
            </div>

            {/* Project Details — moved from main Workspace overview */}
            <section className="space-y-3" aria-labelledby="project-hub-details-heading">
              <h2 id="project-hub-details-heading" className="text-lg font-bold text-dc-ink">
                {t('Details')}
              </h2>
              <dl className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
                {stats.map(([label, v]) => (
                  <DcCard key={label} className="p-4">
                    <dt className="text-xs font-medium text-dc-muted">{t(label)}</dt>
                    <dd className="mt-1.5 text-lg font-bold tabular-nums tracking-tight text-dc-ink">
                      <bdi>{fmt(v)}</bdi>
                    </dd>
                  </DcCard>
                ))}
              </dl>

              {report?.budgetConsumption != null && (
                <DcCard className="p-4">
                  <div className="mb-2 flex items-center justify-between text-sm">
                    <span className="font-semibold text-dc-ink">{t('Budget used')}</span>
                    <span className="font-bold tabular-nums text-dc-ink">{report.budgetConsumption}%</span>
                  </div>
                  <DcProgressBar value={Number(report.budgetConsumption)} />
                </DcCard>
              )}

              {report && report.issues.length > 0 && (
                <DcCard className="border border-dc-danger/30 bg-dc-danger/5 p-4">
                  <ul className="list-disc space-y-1 ps-5 text-sm text-dc-danger">
                    {report.issues.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </DcCard>
              )}
            </section>
          </div>
        )}

        {/* JOURNEY #5 — 3D Model View */}
        {activeTab === 'model3d' && (
          <Workspace3DView
            projectId={project.id}
            orgId={project.org_id}
            projectName={project.name}
            canWrite={canWrite}
            initialDocumentId={search.doc ?? null}
            onDocumentSelected={handleModelDocumentSelected}
          />
        )}

        {/* JOURNEY #6 — Construction Stages */}
        {activeTab === 'stages' && <WorkspaceStages stages={stages} onChange={handleStagesChange} />}

        {/* JOURNEY #8 — Drawings & Documents (real backend component) */}
        {activeTab === 'drawings' && (
          <DcCard className="p-5 sm:p-6">
            <ProjectDrawings
              projectId={project.id}
              orgId={project.org_id}
              canWrite={canWrite}
              onOpenIn3D={openModel3dDocument}
            />
          </DcCard>
        )}

        {/* Real Measurements & Takeoff component */}
        {activeTab === 'takeoff' && (
          <DcCard className="p-5 sm:p-6">
            <ProjectTakeoff projectId={project.id} orgId={project.org_id} canWrite={canWrite} />
          </DcCard>
        )}

        {/* Real BOQ component */}
        {activeTab === 'boq' && (
          <DcCard className="p-5 sm:p-6">
            <ProjectBoq projectId={project.id} canWrite={canWrite} />
          </DcCard>
        )}

        {/* Real project-scoped Invoices & Expenses */}
        {activeTab === 'finance' && (
          <div className="space-y-5">
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-dc-ink">{t('Expenses')} ({data.expenses.length})</h2>
                <Link to="/expenses" className="text-xs font-semibold text-dc-bronze hover:underline">
                  {t('View all')}
                </Link>
              </div>
              {data.expenses.length === 0 ? (
                <EmptyRecords>{t('No expenses found')}</EmptyRecords>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {data.expenses.map((expense) => (
                    <DcCard key={expense.id} className="flex items-start justify-between gap-3 p-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-dc-ivory text-dc-bronze">
                          <Receipt className="size-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-dc-ink"><bdi>{expense.description}</bdi></p>
                          <p className="mt-0.5 text-xs text-dc-muted"><DateValue value={expense.transaction_date} /></p>
                        </div>
                      </div>
                      <div className="text-end">
                        <Money value={expense.total_amount} currency={expense.currency} className="text-base font-bold text-dc-ink" />
                        <div className="mt-1"><DcStatusChip status={expense.status} /></div>
                      </div>
                    </DcCard>
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-dc-ink">{t('Invoices')} ({data.receivables.length})</h2>
                <div className="flex items-center gap-3">
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setCreatingInvoiceDraft(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-dc-ink px-3.5 text-xs font-semibold text-dc-surface transition hover:bg-dc-slate"
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>{t('New invoice draft')}</span>
                    </button>
                  )}
                  <Link to="/invoices" className="text-xs font-semibold text-dc-bronze hover:underline">
                    {t('View all')}
                  </Link>
                </div>
              </div>
              {data.receivables.length === 0 ? (
                <EmptyRecords>{t('No invoices found')}</EmptyRecords>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {data.receivables.map((invoice) => {
                    const balance = computeInvoiceBalanceStatus(invoice, paidByReceivable.get(invoice.id) ?? 0n);
                    return (
                      <DcCard key={invoice.id} className="space-y-3 p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-start gap-3">
                            <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-dc-ivory text-dc-bronze">
                              <FileText className="size-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-dc-ink"><bdi>{invoice.reference}</bdi></p>
                              <p className="mt-0.5 text-xs text-dc-muted">
                                <DateValue value={invoice.issue_date} />
                                {invoice.due_date ? <> · {t('Due date')}: <DateValue value={invoice.due_date} /></> : null}
                              </p>
                            </div>
                          </div>
                          <div className="text-end">
                            <Money value={invoice.total_amount} currency={invoice.currency} className="text-base font-bold text-dc-ink" />
                            <div className="mt-1"><DcStatusChip status={balance.status} /></div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dc-ink/8 pt-2.5 text-xs text-dc-muted">
                          {balance.status !== 'draft' && balance.status !== 'void' ? (
                            <span>
                              {t('Collected')}:{' '}
                              <Money value={centsToString(balance.paidCents)} currency={invoice.currency} className="font-semibold text-dc-ink" />
                              {' · '}
                              {t('Outstanding')}:{' '}
                              <Money value={centsToString(balance.remainingCents)} currency={invoice.currency} className="font-semibold text-dc-ink" />
                            </span>
                          ) : (
                            <span>{t(balance.status)}</span>
                          )}
                          {balance.status === 'draft' && (
                            <button
                              type="button"
                              onClick={() => setOpenInvoiceDraftId(invoice.id)}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-dc-ink px-3 text-xs font-semibold text-dc-surface"
                            >
                              <Pencil className="size-3" aria-hidden="true" />
                              <span>{canWrite ? t('Edit draft') : t('Open draft')}</span>
                            </button>
                          )}
                        </div>
                      </DcCard>
                    );
                  })}
                </div>
              )}
              <PendingFeature
                title={t('Payments & issuing unavailable')}
                description={t('Creating, reopening and editing invoice drafts from issued BOQs uses the existing invoice workflow when database storage is ready. Issuing/finalizing invoices and recording new payments do not have backend functions yet; balances above reflect recorded payments.')}
              />
            </section>
          </div>
        )}

        {/* Real project-scoped Procurement */}
        {activeTab === 'procurement' && (
          <div className="space-y-6">
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-dc-ink">{t('Purchase orders')} ({data.purchase_orders.length})</h2>
                <Link to="/procurement" className="text-xs font-semibold text-dc-bronze hover:underline">
                  {t('View all')}
                </Link>
              </div>
              {data.purchase_orders.length === 0 ? (
                <EmptyRecords>{t('No purchase orders found')}</EmptyRecords>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {data.purchase_orders.map((order) => (
                    <DcCard key={order.id} className="flex items-start justify-between gap-3 p-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-dc-ivory text-dc-bronze">
                          <Package className="size-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-dc-ink"><bdi>{order.po_number}</bdi></p>
                          <p className="mt-0.5 text-xs text-dc-muted">
                            <DateValue value={order.order_date} />
                            {order.expected_delivery_date ? <> · {t('Expected delivery')}: <DateValue value={order.expected_delivery_date} /></> : null}
                          </p>
                        </div>
                      </div>
                      <div className="text-end">
                        <Money value={order.total_amount} currency={order.currency} className="text-base font-bold text-dc-ink" />
                        <div className="mt-1"><DcStatusChip status={order.status} /></div>
                      </div>
                    </DcCard>
                  ))}
                </div>
              )}
            </section>

            <ProjectProcurementPanel
              projectId={project.id}
              defaultCurrency={project.currency}
              canWrite={canWrite}
            />
          </div>
        )}

        {/* Tasks preview */}
        {activeTab === 'tasks' && <WorkspaceTasks tasks={tasks} onChange={handleTasksChange} />}

        {/* JOURNEY #9 — Completion summary (only when project is genuinely completed) */}
        {activeTab === 'completion' && isCompleted && (
          <WorkspaceCompletion
            projectId={project.id}
            projectName={project.name}
            projectStatus={project.status}
            stageProgress={stageProgress}
            expenseCount={data.expenses.length}
            poCount={data.purchase_orders.length}
            invoiceCount={data.receivables.length}
            onViewReport={handleViewReport}
          />
        )}

        {creatingInvoiceDraft && (
          <CreateInvoiceDraftDialog
            open
            onOpenChange={(open) => {
              if (!open) setCreatingInvoiceDraft(false);
            }}
            projectId={project.id}
            projects={[{ id: project.id, name: project.name, currency: project.currency }]}
            onCreated={(invoiceId) => {
              setCreatingInvoiceDraft(false);
              setOpenInvoiceDraftId(invoiceId);
            }}
          />
        )}

        {openInvoiceDraftId && (
          <InvoiceDraftEditorDialog
            key={openInvoiceDraftId}
            invoiceId={openInvoiceDraftId}
            canWrite={canWrite}
            onClose={() => setOpenInvoiceDraftId(null)}
          />
        )}

        <ProjectAssistantDrawer
          projectId={project.id}
          projectName={project.name}
          open={assistantOpen}
          onOpenChange={setAssistantOpen}
          hideTrigger
        />
      </div>
    </Screen>
  );
}
