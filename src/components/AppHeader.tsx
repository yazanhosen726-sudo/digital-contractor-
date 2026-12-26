import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Building2,
  ChevronDown,
  CreditCard,
  LayoutDashboard,
  Receipt,
  FileText,
  ChartNoAxesCombined,
  Package,
  Menu,
  Settings,
  User,
  Users,
  X,
  LogOut,
  Languages,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { authUserQuery, membershipQuery, profileQuery } from '@/lib/org';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLanguage } from '@/lib/language';
import { BrandMark } from '@/components/dc/DcUi';

const navigation = [
  { label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard, to: '/dashboard' },
  { label: 'Projects', shortLabel: 'Projects', icon: Building2, to: '/projects' },
  { label: 'Expenses', shortLabel: 'Expenses', icon: Receipt, to: '/expenses' },
  { label: 'Invoices', shortLabel: 'Invoices', icon: FileText, to: '/invoices' },
  { label: 'Procurement', shortLabel: 'Procurement', icon: Package, to: '/procurement' },
  { label: 'Financial analytics', shortLabel: 'Analytics', icon: ChartNoAxesCombined, to: '/analytics' },
] as const;

const mobilePrimary = [
  { label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard, to: '/dashboard' },
  { label: 'Projects', shortLabel: 'Projects', icon: Building2, to: '/projects' },
] as const;

export function LanguageSwitch({ dark = false }: { dark?: boolean }) {
  const { language, setLanguage, t } = useLanguage();
  return (
    <button
      type="button"
      aria-label={t('Switch language')}
      onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}
      className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze ${
        dark
          ? 'bg-dc-graphite text-dc-surface hover:bg-dc-surface/15'
          : 'bg-dc-surface text-dc-ink shadow-[0_1px_2px_rgb(20_20_20/0.06)] hover:bg-dc-ivory'
      }`}
    >
      <Languages className="size-3.5 text-dc-bronze" aria-hidden="true" />
      <span lang={language === 'en' ? 'ar' : 'en'}>{language === 'en' ? 'العربية' : 'English'}</span>
    </button>
  );
}

function EditProfileForm({
  savedDisplayName,
  savedCompanyName,
  email,
  userId,
  orgId,
  orgCurrency,
  canEditCompany,
  loading,
  loadError,
  onRetryLoad,
}: {
  savedDisplayName: string;
  savedCompanyName: string;
  email: string | null;
  userId: string | null;
  orgId: string | null;
  orgCurrency: string | null;
  canEditCompany: boolean;
  loading: boolean;
  loadError: Error | null;
  onRetryLoad: () => void;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const savingRef = useRef(false);
  const [personalName, setPersonalName] = useState(savedDisplayName);
  const [companyName, setCompanyName] = useState(savedCompanyName);
  const [personalDirty, setPersonalDirty] = useState(false);
  const [companyDirty, setCompanyDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!personalDirty) {
      setPersonalName(savedDisplayName);
    }
  }, [savedDisplayName, personalDirty]);

  useEffect(() => {
    if (!companyDirty) {
      setCompanyName(savedCompanyName);
    }
  }, [savedCompanyName, companyDirty]);

  const trimmedPersonal = personalName.trim();
  const trimmedCompany = companyName.trim();
  const personalChanged = trimmedPersonal !== savedDisplayName.trim();
  const companyChanged = Boolean(orgId) && canEditCompany && trimmedCompany !== savedCompanyName.trim();
  const hasChanges = personalChanged || companyChanged;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;

    setErrorMessage(null);
    setSuccessMessage(null);

    if (!userId) {
      const msg = t('Please sign in again to save changes.');
      setErrorMessage(msg);
      toast.error(msg);
      return;
    }

    if (personalChanged && !trimmedPersonal) {
      const msg = t('Personal name is required.');
      setErrorMessage(msg);
      return;
    }

    if (companyChanged && !trimmedCompany) {
      const msg = t('Company name is required.');
      setErrorMessage(msg);
      return;
    }

    if (!hasChanges) return;

    savingRef.current = true;
    setSaving(true);
    let savedPersonal = false;
    let savedCompany = false;

    try {
      if (personalChanged) {
        const { data: updatedProfile, error: profileErr } = await supabase
          .from('profiles')
          .update({ display_name: trimmedPersonal })
          .eq('id', userId)
          .select('id, display_name, locale')
          .maybeSingle();

        if (profileErr) {
          throw profileErr;
        }

        let confirmedProfile = updatedProfile;
        if (!confirmedProfile) {
          const { data: upsertedProfile, error: upsertErr } = await supabase
            .from('profiles')
            .upsert({ id: userId, display_name: trimmedPersonal }, { onConflict: 'id' })
            .select('id, display_name, locale')
            .maybeSingle();
          if (upsertErr) {
            throw upsertErr;
          }
          confirmedProfile = upsertedProfile;
        }

        if (!confirmedProfile) {
          throw new Error(t('Could not save your profile name. Please try again.'));
        }

        const confirmedName = confirmedProfile.display_name ?? trimmedPersonal;
        qc.setQueryData(profileQuery.queryKey, confirmedProfile);
        setPersonalName(confirmedName);
        setPersonalDirty(false);
        savedPersonal = true;

        const { data: authData, error: authErr } = await supabase.auth.updateUser({
          data: { display_name: confirmedName },
        });
        if (authErr) {
          const msg = `${t('Personal name saved, but account metadata could not be updated.')} ${authErr.message}`;
          setErrorMessage(msg);
          toast.error(msg);
          void qc.invalidateQueries({ queryKey: profileQuery.queryKey });
          return;
        }
        if (authData.user) {
          qc.setQueryData(authUserQuery.queryKey, authData.user);
        }
        void qc.invalidateQueries({ queryKey: profileQuery.queryKey });
        void qc.invalidateQueries({ queryKey: authUserQuery.queryKey });
      }

      if (companyChanged && orgId) {
        const { data: updatedOrg, error: orgErr } = await supabase
          .from('organizations')
          .update({ name: trimmedCompany })
          .eq('id', orgId)
          .select('id, name, reporting_currency')
          .maybeSingle();

        if (orgErr) {
          throw orgErr;
        }
        if (!updatedOrg) {
          throw new Error(t('Could not update the company name. Make sure you have admin access.'));
        }

        qc.setQueryData(membershipQuery.queryKey, (old) =>
          old ? { ...old, organizations: updatedOrg } : old,
        );
        void qc.invalidateQueries({ queryKey: membershipQuery.queryKey });
        setCompanyName(updatedOrg.name);
        setCompanyDirty(false);
        savedCompany = true;
      }

      const msg =
        savedPersonal && savedCompany
          ? t('Profile updated.')
          : savedPersonal
            ? t('Personal name updated.')
            : t('Company name updated.');
      setSuccessMessage(msg);
      toast.success(msg);
    } catch (err) {
      const detail = err instanceof Error ? err.message : t('Could not save your profile name. Please try again.');
      const msg =
        savedPersonal && companyChanged
          ? `${t('Personal name saved, but company name could not be updated.')} ${detail}`
          : detail;
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3" noValidate>
      <div className="flex items-start justify-between gap-3">
        <span className="shrink-0 text-dc-surface/55">{t('Email')}</span>
        <span className="min-w-0 break-all text-end font-medium text-dc-surface">
          <bdi>{email ?? t('Not available')}</bdi>
        </span>
      </div>

      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-[10px] border border-dc-danger/40 bg-dc-danger/10 px-2.5 py-2 text-[11px] text-dc-surface"
        >
          <span>{t('Could not load your profile.')}</span>
          <button
            type="button"
            onClick={onRetryLoad}
            className="shrink-0 font-semibold text-dc-bronze-light underline underline-offset-2"
          >
            {t('Retry')}
          </button>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="profile-personal-name" className="text-[11px] font-medium text-dc-surface/70">
          {t('Personal name')}
        </Label>
        <Input
          id="profile-personal-name"
          name="personalName"
          type="text"
          value={personalName}
          disabled={saving || loading}
          autoComplete="name"
          placeholder={t('Not set')}
          onChange={(event) => {
            setPersonalName(event.target.value);
            setPersonalDirty(true);
            setErrorMessage(null);
            setSuccessMessage(null);
          }}
          className="h-9 rounded-[10px] border-dc-surface/15 bg-dc-ink/60 text-xs text-dc-surface placeholder:text-dc-surface/35 focus-visible:border-dc-bronze focus-visible:ring-dc-bronze/30 disabled:opacity-60"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="profile-company-name" className="text-[11px] font-medium text-dc-surface/70">
          {t('Company name')}
        </Label>
        <Input
          id="profile-company-name"
          name="companyName"
          type="text"
          value={companyName}
          disabled={saving || loading || !orgId || !canEditCompany}
          autoComplete="organization"
          placeholder={t('Not available')}
          onChange={(event) => {
            setCompanyName(event.target.value);
            setCompanyDirty(true);
            setErrorMessage(null);
            setSuccessMessage(null);
          }}
          className="h-9 rounded-[10px] border-dc-surface/15 bg-dc-ink/60 text-xs text-dc-surface placeholder:text-dc-surface/35 focus-visible:border-dc-bronze focus-visible:ring-dc-bronze/30 disabled:opacity-60"
        />
        {!orgId ? (
          <p className="text-[11px] leading-relaxed text-dc-surface/50">
            {t('No organization linked to this account.')}
          </p>
        ) : !canEditCompany ? (
          <p className="text-[11px] leading-relaxed text-dc-surface/50">
            {t('Only owners and admins can update the company name.')}
          </p>
        ) : orgCurrency ? (
          <p className="text-[11px] text-dc-surface/45">
            {t('Reporting currency')}: <bdi className="font-medium text-dc-surface/65">{orgCurrency}</bdi>
          </p>
        ) : null}
      </div>

      {errorMessage && (
        <p
          role="alert"
          className="rounded-[10px] border border-dc-danger/40 bg-dc-danger/10 px-2.5 py-2 text-[11px] leading-relaxed text-dc-surface"
        >
          {errorMessage}
        </p>
      )}

      {successMessage && (
        <p
          role="status"
          className="rounded-[10px] border border-dc-bronze/40 bg-dc-bronze/15 px-2.5 py-2 text-[11px] leading-relaxed text-dc-bronze-light"
        >
          {successMessage}
        </p>
      )}

      <Button
        type="submit"
        disabled={saving || loading || !hasChanges}
        className="dc-bronze-gradient h-9 w-full rounded-[10px] text-xs font-semibold text-dc-ink hover:opacity-95 disabled:opacity-50"
      >
        {saving ? t('Saving…') : t('Save Changes')}
      </Button>
    </form>
  );
}

export function AppHeader({ orgName }: { orgName?: string | undefined }) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [activeSetting, setActiveSetting] = useState<string | null>(null);
  const { data: membership } = useQuery(membershipQuery);
  const { data: authUser } = useQuery(authUserQuery);
  const {
    data: profile,
    isPending: profilePending,
    error: profileError,
    refetch: refetchProfile,
  } = useQuery({
    ...profileQuery,
    enabled: Boolean(authUser),
  });
  const org = membership?.organizations;
  const displayOrgName = org?.name ?? orgName;
  const rawProfileName = profile?.display_name;
  const rawMetaName = authUser?.user_metadata?.['display_name'];
  const displayName =
    (typeof rawProfileName === 'string' && rawProfileName.trim()) ||
    (typeof rawMetaName === 'string' && rawMetaName.trim()) ||
    null;
  const email = authUser?.email ?? null;
  const role = membership?.role ?? null;
  const canEditCompany = role === 'owner' || role === 'admin';

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function openSettings(section?: string) {
    if (section) {
      setActiveSetting(section);
    }
    setOpen(true);
    if (authUser) {
      void refetchProfile();
    }
  }

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: '/auth', replace: true });
  }

  const selected =
    navigation.find((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)) ??
    navigation[0];

  const renderLinks = (onClick?: () => void) =>
    navigation.map(({ label, icon: Icon, to }) => {
      const active = selected.to === to;
      return (
        <Link
          key={to}
          to={to}
          onClick={onClick}
          aria-current={active ? 'page' : undefined}
          className={`flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-sm font-medium transition ${
            active
              ? 'dc-bronze-gradient font-semibold text-dc-ink shadow-[0_6px_18px_-8px_rgb(232_193_148/0.55)]'
              : 'text-dc-surface/75 hover:bg-dc-graphite hover:text-dc-surface'
          }`}
        >
          <Icon className="size-[18px] shrink-0" strokeWidth={1.9} aria-hidden="true" />
          <span className="truncate">{t(label)}</span>
        </Link>
      );
    });

  return (
    <>
      {/* Desktop warm obsidian sidebar */}
      <aside className="shell-sidebar dc-sidebar fixed inset-y-0 z-40 hidden w-[15.5rem] flex-col border-e border-sidebar-border lg:flex">
        <div className="flex items-center gap-3 px-5 pt-7 pb-5">
          <BrandMark />
          <span className="truncate text-[15px] font-bold tracking-tight text-dc-surface">
            {t('Digital Contractor')}
          </span>
        </div>

        <div className="mx-4 mb-5 rounded-[14px] bg-dc-graphite/80 px-3.5 py-2.5">
          <p className="text-[11px] font-medium text-dc-surface/55">{t('Your business')}</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-dc-surface">
            <bdi>{displayOrgName ?? t('Your business')}</bdi>
          </p>
        </div>

        <nav aria-label={t('Navigation')} className="space-y-1 px-3">
          {renderLinks()}
        </nav>

        <div className="mt-auto space-y-1 p-4">
          <Button
            variant="ghost"
            className="w-full justify-start rounded-[14px] text-dc-surface/75 hover:bg-dc-graphite hover:text-dc-surface"
            onClick={() => openSettings('profile')}
          >
            <Settings className="me-2 size-4" aria-hidden="true" />
            {t('Edit profile')}
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start rounded-[14px] text-dc-surface/75 hover:bg-dc-graphite hover:text-dc-surface"
            onClick={() => void signOut()}
          >
            <LogOut className="me-2 size-4" aria-hidden="true" />
            {t('Sign out')}
          </Button>
        </div>
      </aside>

      {/* Compact single-row top bar */}
      <header className="dc-header sticky top-0 z-30 border-b border-dc-ink/8 bg-dc-canvas/90 backdrop-blur-md">
        <div className="flex h-15 items-center justify-between gap-3 px-4 sm:px-6 lg:px-9">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="grid size-10 shrink-0 place-items-center rounded-full bg-dc-surface text-dc-ink shadow-[0_1px_2px_rgb(20_20_20/0.06)] lg:hidden"
              aria-label={t('Menu')}
              onClick={() => openSettings()}
            >
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <div className="flex min-w-0 items-center gap-2.5 lg:hidden">
              <BrandMark size="sm" />
              <span className="truncate text-sm font-bold tracking-tight text-dc-ink">
                {t(selected.label)}
              </span>
            </div>
            <div className="hidden min-w-0 items-center gap-2 lg:flex">
              <span className="truncate text-sm font-semibold text-dc-muted">
                <bdi>{displayOrgName ?? t('Digital Contractor')}</bdi>
              </span>
              <span className="text-dc-placeholder" aria-hidden="true">/</span>
              <span className="truncate text-sm font-semibold text-dc-ink">
                {t(selected.label)}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <LanguageSwitch />
          </div>
        </div>
      </header>

      {/* Floating pill bottom navigation matching approved v0 BottomTabBar */}
      <nav
        aria-label={t('Navigation')}
        className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-30 px-4 pt-2 lg:hidden"
      >
        <div className="mx-auto flex h-16 max-w-md items-center justify-between gap-1 rounded-full bg-dc-surface/92 p-1.5 shadow-dc-float backdrop-blur-xl">
          {mobilePrimary.map(({ shortLabel, icon: Icon, to }) => {
            const active = selected.to === to;
            return (
              <Link
                key={to}
                to={to}
                aria-current={active ? 'page' : undefined}
                className={`flex h-full items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze ${
                  active
                    ? 'flex-[1.35] gap-2 bg-dc-ink px-3 text-[13px] font-semibold text-dc-surface'
                    : 'flex-1 flex-col gap-0.5 text-dc-muted hover:text-dc-ink'
                }`}
              >
                <Icon
                  className={`size-[19px] shrink-0 ${active ? 'text-dc-bronze-light' : ''}`}
                  strokeWidth={1.9}
                  aria-hidden="true"
                />
                <span className={active ? 'truncate' : 'text-[10px] font-medium leading-none'}>
                  {t(shortLabel)}
                </span>
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Slide-over drawer — personal & company settings */}
      {open && (
        <div
          className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs"
          onClick={() => setOpen(false)}
        >
          <div
            className="shell-sidebar flex h-full w-80 max-w-[88vw] flex-col overflow-y-auto p-4 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-5 flex items-center justify-between gap-2 px-1 pt-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <BrandMark size="sm" />
                <b className="truncate text-sm text-dc-surface">{t('Settings')}</b>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('Close')}
                className="rounded-full text-dc-surface hover:bg-dc-graphite"
                onClick={() => setOpen(false)}
              >
                <X className="size-5" />
              </Button>
            </div>
            <div className="mb-4 rounded-[14px] bg-dc-graphite/80 px-3.5 py-2.5">
              <p className="text-[11px] text-dc-surface/55">{t('Your business')}</p>
              <p className="mt-0.5 truncate text-sm font-semibold text-dc-surface">
                <bdi>{displayOrgName ?? t('Your business')}</bdi>
              </p>
              {(displayName || email) && (
                <p className="mt-0.5 truncate text-xs text-dc-surface/65">
                  <bdi>{displayName ?? email}</bdi>
                </p>
              )}
            </div>

            <nav aria-label={t('Settings')} className="space-y-1.5">
              {(
                [
                  {
                    id: 'profile',
                    label: 'Contractor profile',
                    Icon: User,
                    rows: [],
                    note: '',
                  },
                  {
                    id: 'company',
                    label: 'Company information',
                    Icon: Building2,
                    rows: [
                      { k: 'Company name', v: displayOrgName ?? t('Not available') },
                      { k: 'Reporting currency', v: org?.reporting_currency ?? t('Not available') },
                    ],
                    note: 'Edit the company name under Contractor profile.',
                  },
                  {
                    id: 'subscription',
                    label: 'Subscription',
                    Icon: CreditCard,
                    rows: [{ k: 'Status', v: t('Unavailable') }],
                    note: 'Subscription and billing are not connected yet.',
                  },
                  {
                    id: 'account',
                    label: 'Account settings',
                    Icon: Settings,
                    rows: [{ k: 'Email', v: email ?? t('Not available') }],
                    note: 'Password and account updates are not connected yet.',
                  },
                  {
                    id: 'team',
                    label: 'Team settings',
                    Icon: Users,
                    rows: [{ k: 'Your role', v: role ? t(role) : t('Not available') }],
                    note: 'Team management is not connected yet.',
                  },
                ] as const
              ).map(({ id, label, Icon, rows, note }) => {
                const expanded = activeSetting === id;
                return (
                  <div key={id} className="rounded-[14px] bg-dc-graphite/40">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => {
                        const next = activeSetting === id ? null : id;
                        setActiveSetting(next);
                        if (next === 'profile' && authUser) {
                          void refetchProfile();
                        }
                      }}
                      className="flex w-full items-center justify-between gap-2.5 rounded-[14px] px-3.5 py-2.5 text-start text-sm font-medium text-dc-surface/85 transition hover:bg-dc-graphite hover:text-dc-surface"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <Icon className="size-[18px] shrink-0 text-dc-bronze-light" strokeWidth={1.9} aria-hidden="true" />
                        <span className="truncate">{t(label)}</span>
                      </span>
                      <ChevronDown
                        className={`size-4 shrink-0 text-dc-surface/55 transition-transform ${expanded ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                    {expanded && (
                      <div className="space-y-2 border-t border-dc-surface/8 px-3.5 py-3 text-xs">
                        {id === 'profile' ? (
                          <EditProfileForm
                            savedDisplayName={displayName ?? ''}
                            savedCompanyName={org?.name ?? ''}
                            email={email}
                            userId={authUser?.id ?? null}
                            orgId={org?.id ?? null}
                            orgCurrency={org?.reporting_currency ?? null}
                            canEditCompany={canEditCompany}
                            loading={Boolean(authUser) && profilePending}
                            loadError={profileError instanceof Error ? profileError : null}
                            onRetryLoad={() => void refetchProfile()}
                          />
                        ) : (
                          <>
                            {rows.map(({ k, v }) => (
                              <div key={k} className="flex items-start justify-between gap-3">
                                <span className="shrink-0 text-dc-surface/55">{t(k)}</span>
                                <span className="min-w-0 break-all text-end font-medium text-dc-surface">
                                  <bdi>{v}</bdi>
                                </span>
                              </div>
                            ))}
                            {note && (
                              <p className="pt-1 text-[11px] leading-relaxed text-dc-surface/50">
                                {t(note)}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="flex items-center justify-between gap-2 rounded-[14px] bg-dc-graphite/40 px-3.5 py-2">
                <span className="flex min-w-0 items-center gap-3 text-sm font-medium text-dc-surface/85">
                  <Languages className="size-[18px] shrink-0 text-dc-bronze-light" strokeWidth={1.9} aria-hidden="true" />
                  <span className="truncate">{t('Language')}</span>
                </span>
                <LanguageSwitch dark />
              </div>
            </nav>

            <Button
              variant="ghost"
              className="mt-auto justify-start rounded-[14px] text-dc-surface/75 hover:bg-dc-graphite hover:text-dc-surface"
              onClick={() => void signOut()}
            >
              <LogOut className="me-2 size-4" aria-hidden="true" />
              {t('Sign out')}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

