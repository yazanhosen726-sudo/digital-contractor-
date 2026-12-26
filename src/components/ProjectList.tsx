import { memo, useDeferredValue, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { projectsQuery } from '@/lib/org';
import { projectInsertInput } from '@/lib/contractor.schemas';
import { useLanguage } from '@/lib/language';
import { getProjectCoverImage, getProjectProgress } from '@/lib/workspace-mock';
import { DcCard, DcImg, DcProgressBar, DcSearchField, DcStatusChip } from '@/components/dc/DcUi';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';

type ProjectListItem = {
  id: string;
  code: string;
  name: string;
  location: string | null;
  status: string;
  currency: string;
  original_budget: number | string | null;
  contract_value: number | string | null;
};

const ProjectCard = memo(function ProjectCard({
  project,
  eager,
  language,
  notAvailableLabel,
}: {
  project: ProjectListItem;
  eager: boolean;
  language: string;
  notAvailableLabel: string;
}) {
  const progress = getProjectProgress(project.id, project.status);
  const cover = getProjectCoverImage(project.id);
  const locale = language === 'ar' ? 'ar' : 'en-US';
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: project.id }}
      className="group block overflow-hidden rounded-[22px] bg-dc-surface text-start shadow-dc-card transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze active:scale-[0.985]"
    >
      <div className="relative aspect-[2.35/1] overflow-hidden bg-dc-slate">
        <DcImg
          src={cover}
          alt={project.name}
          loading={eager ? 'eager' : 'lazy'}
          className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-transparent" />
        <DcStatusChip status={project.status} overlay className="absolute start-3 top-3" />
      </div>

      <div className="flex flex-col gap-2.5 px-4 pt-3 pb-4">
        <div className="flex flex-col gap-0.5">
          <h3 className="truncate text-[17px] font-semibold leading-snug tracking-tight text-dc-ink">
            <bdi>{project.name}</bdi>
          </h3>
          <div className="flex items-baseline justify-between gap-3">
            <p className="truncate text-sm text-dc-muted">
              <bdi>{project.location ?? project.code}</bdi>
            </p>
            <p className="shrink-0 text-sm font-semibold tabular-nums text-dc-ink/80">
              {progress.toLocaleString(locale)}%
            </p>
          </div>
        </div>

        <DcProgressBar value={progress} />

        <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-dc-muted">
          <span className="truncate font-medium tabular-nums">
            <bdi>{project.code}</bdi>
          </span>
          <bdi className="shrink-0 font-semibold tabular-nums text-dc-ink">
            {project.contract_value === null
              ? notAvailableLabel
              : Number(project.contract_value).toLocaleString(locale, {
                  style: 'currency',
                  currency: project.currency,
                })}
          </bdi>
        </div>
      </div>
    </Link>
  );
});

export function ProjectList({
  orgId,
  canWrite,
  compact = false,
  hideCreate = false,
  showCreateInitially = false,
}: {
  orgId: string;
  canWrite: boolean;
  compact?: boolean;
  hideCreate?: boolean;
  showCreateInitially?: boolean;
}) {
  const { t, language } = useLanguage();
  const { data = [], isPending, error } = useQuery(projectsQuery(orgId));
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [create, setCreate] = useState(showCreateInitially);

  const visible = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const matches = q
      ? data.filter((p) =>
          `${p.name} ${p.code} ${p.location ?? ''} ${t(p.status)}`.toLowerCase().includes(q),
        )
      : data;

    return compact ? matches.slice(0, 3) : matches;
  }, [data, deferredSearch, compact, t]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className={compact ? 'text-xl font-bold tracking-tight text-dc-ink' : 'text-[30px] font-bold leading-none tracking-tight text-dc-ink sm:text-[34px]'}>
          {t(compact ? 'Recent projects' : 'Projects')}
        </h2>
        <div className="flex items-center gap-2">
          {compact && data.length > 0 && (
            <Link to="/projects" className="text-sm font-semibold text-dc-bronze hover:underline">
              {t('View all')}
            </Link>
          )}
          {canWrite && !hideCreate && (
            <button
              type="button"
              onClick={() => setCreate((current) => !current)}
              aria-expanded={create}
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-dc-ink px-5 text-sm font-semibold text-dc-surface shadow-dc-float transition hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze active:scale-[0.98]"
            >
              {create ? (
                <>
                  <X className="size-4" aria-hidden="true" />
                  {t('Close')}
                </>
              ) : (
                <>
                  <Plus className="size-4" strokeWidth={2.3} aria-hidden="true" />
                  {t('Add Project')}
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {create && !hideCreate && (
        <DcCard className="p-5 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h3 className="text-lg font-bold tracking-tight text-dc-ink">{t('Add Project')}</h3>
            <button
              type="button"
              onClick={() => setCreate(false)}
              aria-label={t('Close')}
              className="grid size-8 place-items-center rounded-full bg-dc-ivory text-dc-muted hover:text-dc-ink"
            >
              <X className="size-4" />
            </button>
          </div>
          <NewProject orgId={orgId} onDone={() => setCreate(false)} />
        </DcCard>
      )}

      {!compact && (
        <DcSearchField
          id="project-search"
          value={search}
          onChange={setSearch}
          label={t('Search projects')}
          placeholder={t('Search projects…')}
          className="md:max-w-sm"
        />
      )}

      {isPending && (
        <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
          {[1, 2, 3].map((slot) => (
            <div key={slot} className="overflow-hidden rounded-[22px] bg-dc-surface shadow-dc-card">
              <div className="aspect-[2.3/1] animate-pulse bg-dc-track" />
              <div className="space-y-2.5 p-4">
                <div className="h-5 w-2/3 animate-pulse rounded-full bg-dc-track" />
                <div className="h-3.5 w-1/2 animate-pulse rounded-full bg-dc-ivory" />
                <div className="h-2 w-full animate-pulse rounded-full bg-dc-track" />
              </div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-[18px] bg-dc-surface p-4 text-sm text-dc-danger shadow-dc-card">
          {error.message}
        </p>
      )}

      {!isPending && !error && visible.length === 0 && (
        <DcCard className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <p className="text-[17px] font-semibold text-dc-ink">{t('No matching projects')}</p>
          <p className="max-w-xs text-sm leading-relaxed text-dc-muted">
            {search
              ? t('Try clearing your search.')
              : t('Start your first project and manage it from A to Z.')}
          </p>
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="mt-1 h-10 rounded-full bg-dc-ink px-5 text-[13px] font-semibold text-dc-surface transition hover:opacity-90"
            >
              {t('Clear search')}
            </button>
          )}
        </DcCard>
      )}

      {visible.length > 0 && (
        <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-2 md:gap-5 lg:grid-cols-3">
          {visible.map((p, index) => (
            <ProjectCard
              key={p.id}
              project={p}
              eager={index < 2}
              language={language}
              notAvailableLabel={t('Not available')}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function NewProject({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlight.current) return;
    const form = new FormData(e.currentTarget);
    const result = projectInsertInput.safeParse({ ...Object.fromEntries(form), orgId, status: 'planning' });
    if (!result.success) {
      const fields: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        fields[field === 'orgId' ? 'form' : field] ??=
          field === 'orgId'
            ? 'Your business could not be identified. Refresh the page and try again.'
            : issue.message;
      }
      setErrors(fields);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setErrors({});
    try {
      const { data, error } = await supabase
        .from('projects')
        .insert(result.data)
        .select('id, org_id, code')
        .single();
      if (error) {
        setErrors(
          error.code === '23505'
            ? { code: 'This project code already exists in your business. Enter a different code.' }
            : {
                form:
                  error.code === '42501'
                    ? 'Your account does not have permission to create projects in this business.'
                    : error.message || 'Could not save project. Please check your connection.',
              },
        );
        return;
      }
      if (!data || data.org_id !== orgId || data.code !== result.data.code) {
        setErrors({
          form: 'The saved project could not be confirmed. Refresh the Projects list before submitting again.',
        });
        return;
      }
      await qc.invalidateQueries({ queryKey: ['projects', orgId] });
      await qc.invalidateQueries({ queryKey: ['business-records'] });
      onDone();
    } catch (error) {
      setErrors({
        form:
          error instanceof Error
            ? error.message
            : 'Could not confirm the save. Refresh the Projects list before submitting again.',
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ['name', 'Project name'],
            ['code', 'Project code'],
            ['location', 'Location'],
            ['currency', 'Currency'],
            ['original_budget', 'Original budget'],
            ['contract_value', 'Contract value'],
          ] as const
        ).map(([name, label]) => (
          <div key={name} className="space-y-1.5">
            <Label htmlFor={`new-${name}`} className="text-xs font-semibold text-dc-muted">
              {t(label)}
            </Label>
            <Input
              id={`new-${name}`}
              name={name}
              disabled={busy}
              required={name === 'name' || name === 'code' || name === 'currency'}
              aria-invalid={Boolean(errors[name])}
              aria-describedby={errors[name] ? `new-${name}-error` : undefined}
              defaultValue={name === 'currency' ? 'USD' : undefined}
              type={name.includes('budget') || name.includes('value') ? 'number' : 'text'}
              step="0.01"
              min="0"
              className="h-11 rounded-[14px] bg-dc-ivory px-3.5 text-dc-ink shadow-none focus-visible:bg-dc-surface"
            />
            {errors[name] && (
              <p id={`new-${name}-error`} role="alert" className="text-xs text-dc-danger">
                {t(errors[name])}
              </p>
            )}
          </div>
        ))}
      </div>
      {errors['form'] && (
        <p role="alert" className="text-sm text-dc-danger">
          {t(errors['form'])}
        </p>
      )}
      <div className="flex flex-wrap gap-2.5 pt-1">
        <Button
          disabled={busy}
          className="h-11 rounded-full bg-dc-ink px-6 font-semibold text-dc-surface hover:bg-dc-ink/90"
        >
          {t(busy ? 'Please wait…' : 'Create project')}
        </Button>
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          onClick={onDone}
          className="h-11 rounded-full border-dc-ink/15 bg-transparent px-5 font-semibold text-dc-ink hover:bg-dc-ivory"
        >
          {t('Cancel')}
        </Button>
      </div>
    </form>
  );
}

export function CreateOrg() {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const name = String(new FormData(e.currentTarget).get('name')).trim();
    const { error } = await supabase.rpc('create_organization', { _name: name, _currency: 'USD' });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    await qc.invalidateQueries({ queryKey: ['membership'] });
  }

  return (
    <DcCard className="mx-auto max-w-md space-y-4 p-6">
      <h2 className="text-xl font-bold tracking-tight text-dc-ink">{t('Set up your business')}</h2>
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-1.5">
          <Label htmlFor="business-name" className="text-xs font-semibold text-dc-muted">
            {t('Business name')}
          </Label>
          <Input
            id="business-name"
            name="name"
            required
            maxLength={200}
            className="h-11 rounded-[14px] bg-dc-ivory px-3.5"
          />
        </div>
        <Button
          disabled={busy}
          className="h-11 w-full rounded-full bg-dc-ink font-semibold text-dc-surface hover:bg-dc-ink/90"
        >
          {t('Create workspace')}
        </Button>
      </form>
    </DcCard>
  );
}
