import { useI18n } from '../app/i18n/I18nProvider'
import { useProjectText } from '../app/shell/project-ui'
import { PROJECT_STATUSES, type Project } from './projects-data'

interface ProjectCardProps {
  project: Project
  onOpen: (project: Project) => void
  priority?: boolean
}

export function ProjectCard({ project, onOpen, priority = false }: ProjectCardProps) {
  const { t, num } = useI18n()
  const text = useProjectText()(project)
  const status = PROJECT_STATUSES[project.status]
  const statusLabel = t(`status.${project.status}`)
  const progress = Math.min(100, Math.max(0, Math.round(project.progress)))

  return (
    <article className="group">
      <button
        type="button"
        onClick={() => onOpen(project)}
        aria-label={t('projects.openLabel', { name: text.name, location: text.location, status: statusLabel, progress })}
        className="block w-full overflow-hidden rounded-[22px] bg-dc-surface text-start shadow-dc-card transition-transform duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze active:scale-[0.985]"
      >
        <div className="relative aspect-[2.6/1] overflow-hidden bg-dc-slate">
          <img
            src={project.imageUrl || '/placeholder.svg'}
            alt=""
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
          />
          <span className="absolute top-3 start-3 flex h-7 items-center gap-1.5 rounded-full bg-dc-slate/85 pe-3 ps-2.5 text-[13px] font-semibold text-dc-surface backdrop-blur-md">
            <span aria-hidden="true" className={`size-2.5 rounded-full ${status.dotClassName}`} />
            {statusLabel}
          </span>
        </div>

        <div className="flex flex-col gap-2.5 px-4 pt-3 pb-4">
          <div className="flex flex-col gap-0.5">
            <h2 className="truncate text-[17px] font-semibold leading-snug tracking-tight text-dc-ink">{text.name}</h2>
            <div className="flex items-baseline justify-between gap-3">
              <p className="truncate text-sm leading-relaxed text-dc-muted">{text.location}</p>
              <p className="shrink-0 text-sm font-medium tabular-nums text-dc-ink/80">{num(progress, 0)}%</p>
            </div>
          </div>

          <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-dc-track">
            <div
              className="h-full rounded-full bg-gradient-to-r from-dc-bronze to-dc-bronze-light transition-[width] duration-700 rtl:bg-gradient-to-l"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      </button>
    </article>
  )
}
