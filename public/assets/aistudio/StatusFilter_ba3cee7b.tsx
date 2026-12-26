import { useI18n } from '../app/i18n/I18nProvider'
import { FilterChips } from '../app/ui/Controls'
import { PROJECT_STATUSES, type ProjectStatus } from './projects-data'

export type StatusFilterValue = ProjectStatus | 'all'

interface StatusFilterProps {
  value: StatusFilterValue
  counts: Record<StatusFilterValue, number>
  onChange: (value: StatusFilterValue) => void
}

const VALUES: StatusFilterValue[] = ['all', ...(Object.keys(PROJECT_STATUSES) as ProjectStatus[])]

export function StatusFilter({ value, counts, onChange }: StatusFilterProps) {
  const { t } = useI18n()
  return (
    <FilterChips
      label={t('projects.filterLabel')}
      value={value}
      onChange={onChange}
      options={VALUES.map((option) => ({
        value: option,
        label: option === 'all' ? t('projects.all') : t(`status.${option}`),
        count: counts[option],
      }))}
    />
  )
}
