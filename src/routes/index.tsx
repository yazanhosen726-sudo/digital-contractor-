import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowRight, Box, Building2, CheckCircle2, Layers } from 'lucide-react';
import { BrandMark, DcImg } from '@/components/dc/DcUi';
import { LanguageSwitch } from '@/components/AppHeader';
import { useLanguage } from '@/lib/language';
import { DC_IMAGES } from '@/lib/workspace-mock';

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title: 'Digital Contractor — Run your construction business' },
      { name: 'description', content: 'Projects, budgets, suppliers, costs and payments for contractors in one secure place.' },
      { property: 'og:title', content: 'Digital Contractor' },
      { property: 'og:description', content: 'Projects, budgets, suppliers, costs and payments for contractors in one secure place.' },
      { property: 'og:type', content: 'website' },
      { name: 'twitter:card', content: 'summary_large_image' },
    ],
  }),
  component: Index,
});

function Index() {
  const { t } = useLanguage();
  return (
    <div className="min-h-dvh bg-dc-canvas text-dc-ink">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <div className="flex items-center gap-2.5">
          <BrandMark size="sm" />
          <span className="text-[15px] font-bold tracking-tight whitespace-nowrap">
            {t('Digital Contractor')}
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <LanguageSwitch />
          <Link
            to="/auth"
            className="inline-flex h-9 items-center rounded-full bg-dc-ink px-4 text-xs font-semibold text-dc-surface whitespace-nowrap transition hover:opacity-90"
          >
            {t('Sign in')}
          </Link>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-6 px-5 pt-4 pb-16 sm:px-8 lg:pt-8">
        <section className="dc-feature overflow-hidden rounded-[28px]">
          <div className="grid items-stretch lg:grid-cols-[1.1fr_0.9fr]">
            <div className="flex flex-col justify-between gap-8 p-7 sm:p-10 lg:p-12">
              <div className="space-y-4">
                <p className="text-sm font-medium text-dc-bronze-light">
                  {t('One platform. Full project control.')}
                </p>
                <h1 className="max-w-xl text-balance text-3xl font-bold leading-[1.12] tracking-tight text-dc-surface sm:text-5xl">
                  {t('Your construction business, in one place.')}
                </h1>
                <p className="max-w-lg text-sm leading-relaxed text-dc-surface/75 sm:text-base">
                  {t('Track projects, budgets, costs and payments with exact numbers your whole team can trust.')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  to="/auth"
                  className="dc-bronze-gradient inline-flex h-12 items-center gap-2 rounded-full px-6 text-sm font-bold text-dc-ink shadow-[0_12px_28px_-10px_rgb(232_193_148/0.6)] transition hover:opacity-95"
                >
                  {t('Sign in or create account')}
                  <ArrowRight className="size-4 rtl:rotate-180" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="relative min-h-60 overflow-hidden bg-dc-charcoal lg:min-h-96">
              <DcImg
                src={DC_IMAGES.heroBlueprint}
                alt={t('Illustrative construction image')}
                loading="eager"
                className="size-full object-cover"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-dc-charcoal/70 via-transparent to-transparent lg:bg-gradient-to-r lg:from-dc-charcoal/75 lg:via-transparent rtl:lg:bg-gradient-to-l" />
            </div>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {[
            { Icon: Layers, title: 'All Projects in One Place', desc: 'Drawings, takeoff, BOQ and stages connected in a single workspace.' },
            { Icon: CheckCircle2, title: 'Exact Financial Control', desc: 'Budgets, expenses, invoices and procurement tracked with exact decimals.' },
            { Icon: Box, title: '3D Project Visibility', desc: 'Review project progress, documents and site status on mobile or desktop.' },
          ].map(({ Icon, title, desc }) => (
            <div key={title} className="rounded-[22px] bg-dc-surface p-5 shadow-dc-card">
              <span className="mb-3 grid size-10 place-items-center rounded-[13px] bg-dc-ivory text-dc-bronze">
                <Icon className="size-5" strokeWidth={1.9} aria-hidden="true" />
              </span>
              <h2 className="text-[16px] font-semibold tracking-tight text-dc-ink">{t(title)}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-dc-muted">{desc}</p>
            </div>
          ))}
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {[DC_IMAGES.residential, DC_IMAGES.commercial, DC_IMAGES.villa].map((src, idx) => (
            <div key={src} className="relative aspect-[16/10] overflow-hidden rounded-[22px] bg-dc-slate shadow-dc-card">
              <DcImg src={src} alt={t('Illustrative construction image')} className="size-full object-cover" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />
              <span className="absolute start-3.5 bottom-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-dc-surface">
                <Building2 className="size-3.5 text-dc-bronze-light" aria-hidden="true" />
                {idx === 0 ? 'Residential' : idx === 1 ? 'Commercial' : 'Private Villa'}
              </span>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
