import { FolderOpen, House, UserRound, type LucideIcon } from 'lucide-react'
import { useI18n } from '../app/i18n/I18nProvider'

export type CompanyTab = 'home' | 'projects' | 'account'

interface BottomTabBarProps {
  active?: CompanyTab
  onNavigate?: (tab: CompanyTab) => void
}

const TABS: { key: CompanyTab; icon: LucideIcon; label: 'nav.home' | 'nav.projects' | 'nav.account' }[] = [
  { key: 'home', icon: House, label: 'nav.home' },
  { key: 'projects', icon: FolderOpen, label: 'nav.projects' },
  { key: 'account', icon: UserRound, label: 'nav.account' },
]

/** Company-level mobile navigation. Desktop uses the sidebar instead. */
export function BottomTabBar({ active = 'projects', onNavigate }: BottomTabBarProps) {
  const { t } = useI18n()
  return (
    <nav
      aria-label={t('nav.primary')}
      className="fixed inset-x-0 bottom-0 z-30 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
    >
      <div className="mx-auto flex h-16 max-w-md items-center justify-between gap-1 rounded-full bg-dc-surface/90 p-1.5 shadow-dc-float backdrop-blur-xl">
        {TABS.map(({ key, icon: Icon, label }) =>
          key === active ? (
            <span
              key={key}
              aria-current="page"
              className="flex h-full flex-[1.4] items-center justify-center gap-2.5 rounded-full bg-dc-ink text-[15px] font-semibold text-dc-surface"
            >
              <Icon className="size-5 text-dc-bronze-light" strokeWidth={1.8} aria-hidden="true" />
              {t(label)}
            </span>
          ) : (
            <button
              key={key}
              type="button"
              onClick={() => onNavigate?.(key)}
              className="flex h-full flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-dc-muted transition-colors hover:text-dc-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze"
            >
              <Icon className="size-5" strokeWidth={1.8} aria-hidden="true" />
              <span className="text-[11px] font-medium">{t(label)}</span>
            </button>
          ),
        )}
      </div>
    </nav>
  )
}
