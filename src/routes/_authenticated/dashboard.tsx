import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { authUserQuery, membershipQuery, projectsQuery } from '@/lib/org';
import { screenHead } from '@/lib/screen-data';
import { Screen } from '@/components/Screen';
import { CreateOrg } from '@/components/ProjectList';
import { DcDarkCard, DcImg } from '@/components/dc/DcUi';
import { useLanguage } from '@/lib/language';
import { DC_IMAGES } from '@/lib/workspace-mock';

export const Route = createFileRoute('/_authenticated/dashboard')({
  head: () => screenHead('Dashboard', 'Your real construction projects and business workspace.'),
  component: Dashboard,
});

function Dashboard() {
  const { t } = useLanguage();
  const { data: membership, isPending, error } = useQuery(membershipQuery);
  const org = membership?.organizations;
  return (
    <Screen title="Dashboard" orgName={org?.name} hideTitle>
      {isPending ? (
        <p className="text-sm text-dc-muted">{t('Loading…')}</p>
      ) : error ? (
        <p role="alert" className="rounded-[18px] bg-dc-surface p-4 text-sm text-dc-danger shadow-dc-card">
          {error.message}
        </p>
      ) : org ? (
        <Overview orgId={org.id} orgName={org.name} />
      ) : (
        <CreateOrg />
      )}
    </Screen>
  );
}

function Overview({ orgId, orgName }: { orgId: string; orgName: string }) {
  const { t } = useLanguage();
  const { data: projects = [], error } = useQuery(projectsQuery(orgId));
  const { data: authUser } = useQuery(authUserQuery);
  const rawDisplayName = authUser?.user_metadata?.['display_name'];
  const contractorName =
    typeof rawDisplayName === 'string' && rawDisplayName.trim()
      ? rawDisplayName.trim()
      : orgName;

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-[18px] bg-dc-surface p-4 text-sm text-dc-danger shadow-dc-card">
          {error.message}
        </p>
      )}

      {/* Journey #1 — Dark obsidian Home / Clean Start architectural hero */}
      <DcDarkCard className="relative overflow-hidden p-0 sm:p-0">
        <div className="grid items-stretch lg:grid-cols-[1.15fr_0.85fr]">
          <div className="flex flex-col justify-between gap-6 p-6 sm:p-8">
            <div>
              <p className="text-sm font-medium text-dc-bronze-light">{t('Welcome back,')}</p>
              <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight text-dc-surface sm:text-[38px]">
                <bdi>{orgName}</bdi>
              </h1>
              <p className="mt-2.5 max-w-md text-sm leading-relaxed text-dc-surface/75">
                {projects.length === 0
                  ? t('Start your first project and manage it from A to Z.')
                  : t('Manage your projects, finances and site operations.')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="dc-bronze-gradient inline-flex h-12 max-w-full items-center gap-2 rounded-full px-6 text-sm font-bold text-dc-ink shadow-[0_10px_28px_-10px_rgb(232_193_148/0.6)]">
                <Building2 className="size-4 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                <span className="truncate"><bdi>{contractorName}</bdi></span>
              </div>
            </div>
          </div>

          <div className="relative min-h-48 overflow-hidden bg-dc-charcoal lg:min-h-64">
            <DcImg
              src={DC_IMAGES.heroBlueprint}
              alt={t('Illustrative construction image')}
              loading="eager"
              className="size-full object-cover"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-dc-charcoal/80 via-transparent to-transparent lg:bg-gradient-to-r lg:from-dc-charcoal/80 lg:via-transparent rtl:lg:bg-gradient-to-l" />
          </div>
        </div>
      </DcDarkCard>
    </div>
  );
}
