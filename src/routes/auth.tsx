import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ArrowLeft } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { BrandMark, DcImg } from '@/components/dc/DcUi';
import { LanguageSwitch } from '@/components/AppHeader';
import { useLanguage } from '@/lib/language';
import { DC_IMAGES } from '@/lib/workspace-mock';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export const Route = createFileRoute('/auth')({
  head: () => ({
    meta: [
      { title: 'Sign in — Digital Contractor' },
      { name: 'description', content: 'Sign in to manage your construction business records.' },
      { property: 'og:title', content: 'Sign in — Digital Contractor' },
      { property: 'og:description', content: 'Secure access to your contractor projects and finances.' },
      { property: 'og:type', content: 'website' },
      { name: 'twitter:card', content: 'summary' },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get('email'));
    const password = String(f.get('password'));
    if (!import.meta.env['VITE_SUPABASE_URL'] || !import.meta.env['VITE_SUPABASE_PUBLISHABLE_KEY']) {
      toast.error('Authentication backend is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
      return;
    }
    setBusy(true);
    if (mode === 'in') {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      setBusy(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      navigate({ to: '/dashboard' });
    } else {
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: window.location.origin + '/dashboard',
          data: { display_name: String(f.get('name')) },
        },
      });
      setBusy(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      setSent(true);
    }
  }

  return (
    <div className="grid min-h-dvh bg-dc-canvas lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-dc-charcoal lg:flex lg:flex-col lg:justify-between lg:p-10">
        <DcImg
          src={DC_IMAGES.residential}
          alt={t('Illustrative construction image')}
          loading="eager"
          className="absolute inset-0 size-full object-cover opacity-55"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-dc-charcoal via-dc-charcoal/55 to-dc-charcoal/40" />
        <div className="relative z-10 flex items-center gap-3">
          <BrandMark />
          <span className="text-base font-bold text-dc-surface">{t('Digital Contractor')}</span>
        </div>
        <div className="relative z-10 max-w-md space-y-3">
          <p className="text-sm font-medium text-dc-bronze-light">{t('Build Smarter. Work Better.')}</p>
          <h2 className="text-3xl font-bold leading-tight text-dc-surface">
            {t('One platform. Full project control.')}
          </h2>
          <p className="text-sm leading-relaxed text-dc-surface/75">
            {t('Track projects, budgets, costs and payments with exact numbers your whole team can trust.')}
          </p>
        </div>
      </div>

      <main className="flex flex-col px-5 py-6 sm:px-8">
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-dc-surface px-3.5 text-xs font-semibold text-dc-ink shadow-xs transition hover:bg-dc-ivory"
          >
            <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
            {t('Back to home')}
          </Link>
          <LanguageSwitch />
        </div>

        <div className="flex flex-1 items-center justify-center py-8">
          <div className="w-full max-w-sm rounded-[24px] bg-dc-surface p-6 shadow-dc-card sm:p-7">
            <div className="mb-5 flex items-center gap-2.5 lg:hidden">
              <BrandMark size="sm" />
              <span className="text-sm font-bold text-dc-ink">{t('Digital Contractor')}</span>
            </div>

            <h1 className="text-2xl font-bold tracking-tight text-dc-ink">
              {t(mode === 'in' ? 'Sign in' : 'Create your account')}
            </h1>
            <p className="mt-1 text-sm text-dc-muted">{t('Digital Contractor')}</p>

            {sent ? (
              <p className="mt-6 rounded-[16px] bg-dc-ivory p-4 text-sm text-dc-ink">
                {t('Check your email and click the confirmation link, then sign in.')}
              </p>
            ) : (
              <form onSubmit={submit} className="mt-6 space-y-4">
                {mode === 'up' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="name" className="text-xs font-semibold text-dc-muted">
                      {t('Your name')}
                    </Label>
                    <Input id="name" name="name" required maxLength={100} className="h-11 rounded-[14px] bg-dc-ivory px-3.5" />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="email" className="text-xs font-semibold text-dc-muted">
                    {t('Email')}
                  </Label>
                  <Input id="email" name="email" type="email" required className="h-11 rounded-[14px] bg-dc-ivory px-3.5" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password" className="text-xs font-semibold text-dc-muted">
                    {t('Password')}
                  </Label>
                  <Input id="password" name="password" type="password" minLength={8} required className="h-11 rounded-[14px] bg-dc-ivory px-3.5" />
                </div>
                <Button
                  className="h-11 w-full rounded-full bg-dc-ink font-semibold text-dc-surface hover:bg-dc-ink/90"
                  disabled={busy}
                >
                  {t(busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account')}
                </Button>
              </form>
            )}

            <button
              type="button"
              className="mt-5 text-sm font-semibold text-dc-bronze hover:underline"
              onClick={() => {
                setMode(mode === 'in' ? 'up' : 'in');
                setSent(false);
              }}
            >
              {t(mode === 'in' ? 'New here? Create an account' : 'Already have an account? Sign in')}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
