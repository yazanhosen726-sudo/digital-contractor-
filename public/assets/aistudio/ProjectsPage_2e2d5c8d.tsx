'use client'

import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useI18n } from '../app/i18n/I18nProvider'
import { PROJECT_TRANSLATIONS } from '../app/data/workspace-data'
import { SearchField } from '../app/ui/Controls'
import { BottomTabBar, type CompanyTab } from './BottomTabBar'
import { NewProjectSheet, type NewProjectInput } from './NewProjectSheet'
import { ProjectCard } from './ProjectCard'
import { StatusFilter, type StatusFilterValue } from './StatusFilter'
import { MOCK_PROJECTS, PLACEHOLDER_PROJECT_IMAGE, type Project } from './projects-data'

interface ProjectsPageProps {
  initialProjects?: Project[]
  onOpenProject?: (project: Project) => void
  /** Return the created project (e.g. from a shared store); defaults to a local mock. */
  onCreateProject?: (input: NewProjectInput) => Project
  onNavigate?: (tab: CompanyTab) => void
  /** Set false when an app shell already renders navigation. */
  showTabBar?: boolean
}

export function ProjectsPage({
  initialProjects = MOCK_PROJECTS,
  onOpenProject,
  onCreateProject,
  onNavigate,
  showTabBar = true,
}: ProjectsPageProps) {
  const { t } = useI18n()
  const [localProjects, setLocalProjects] = useState(initialProjects)
  const projects = onCreateProject ? initialProjects : localProjects
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<StatusFilterValue>('all')
  const [isCreating, setIsCreating] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const deferredQuery = useDeferredValue(query)

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(null), 2400)
    return () => window.clearTimeout(timeout)
  }, [notice])

  const searchMatches = useMemo(() => {
    const term = deferredQuery.trim().toLowerCase()
    if (!term) return projects
    return projects.filter((project) => {
      const arabic = PROJECT_TRANSLATIONS[project.id]
      return [project.name, project.location, arabic?.name, arabic?.location, t(`status.${project.status}`)]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(term))
    })
  }, [projects, deferredQuery, t])

  const counts = useMemo(() => {
    const result: Record<StatusFilterValue, number> = {
      all: searchMatches.length,
      'in-progress': 0,
      planning: 0,
      'on-hold': 0,
      completed: 0,
    }
    for (const project of searchMatches) result[project.status] += 1
    return result
  }, [searchMatches])

  const visibleProjects = status === 'all' ? searchMatches : searchMatches.filter((project) => project.status === status)

  function handleOpen(project: Project) {
    if (onOpenProject) onOpenProject(project)
    else setNotice(t('projects.opening', { name: project.name }))
  }

  function handleCreate(input: NewProjectInput) {
    const project: Project = onCreateProject
      ? onCreateProject(input)
      : {
          id: `project-${Date.now()}`,
          ...input,
          progress: input.status === 'completed' ? 100 : 0,
          imageUrl: PLACEHOLDER_PROJECT_IMAGE,
        }
    if (!onCreateProject) setLocalProjects((current) => [project, ...current])
    setQuery('')
    setStatus('all')
    setIsCreating(false)
    setNotice(t('projects.created', { name: project.name }))
  }

  return (
    <div className="min-h-dvh bg-dc-canvas font-sans text-dc-ink antialiased">
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pt-5 pb-28 md:px-8 md:pt-10">
        <header className="flex items-center justify-between gap-4">
          <h1 className="text-[32px] font-bold leading-none tracking-tight md:text-4xl">{t('projects.title')}</h1>
          <button
            type="button"
            onClick={() => setIsCreating(true)}
            aria-label={t('projects.create')}
            className="flex size-11 shrink-0 items-center justify-center rounded-full bg-dc-ink text-dc-surface shadow-dc-float transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze active:scale-95"
          >
            <Plus className="size-6" strokeWidth={2.4} aria-hidden="true" />
          </button>
        </header>

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <SearchField
            id="project-search"
            value={query}
            onChange={setQuery}
            label={t('projects.searchLabel')}
            placeholder={t('projects.search')}
            className="md:w-96"
          />
          <StatusFilter value={status} counts={counts} onChange={setStatus} />
        </div>

        <p aria-live="polite" className="sr-only">
          {t('projects.shown', { count: visibleProjects.length })}
        </p>

        {visibleProjects.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
            {visibleProjects.map((project, index) => (
              <ProjectCard key={project.id} project={project} onOpen={handleOpen} priority={index < 2} />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-[22px] bg-dc-surface px-6 py-12 text-center shadow-dc-card">
            <p className="text-[17px] font-semibold">{t('projects.emptyTitle')}</p>
            <p className="max-w-xs text-sm leading-relaxed text-dc-muted text-pretty">{t('projects.emptyBody')}</p>
            <button
              type="button"
              onClick={() => {
                setQuery('')
                setStatus('all')
              }}
              className="mt-1 h-9 rounded-full bg-dc-ink px-4 text-[13px] font-semibold text-dc-surface"
            >
              {t('projects.clearFilters')}
            </button>
          </div>
        )}
      </main>

      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 bottom-24 z-40 flex justify-center px-4 transition-all duration-300 md:bottom-8 ${
          notice ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
        }`}
      >
        {notice && (
          <span className="rounded-full bg-dc-ink px-4 py-2 text-[13px] font-medium text-dc-surface shadow-dc-float">{notice}</span>
        )}
      </div>

      {showTabBar && <BottomTabBar active="projects" onNavigate={onNavigate} />}
      <NewProjectSheet open={isCreating} onClose={() => setIsCreating(false)} onCreate={handleCreate} />
    </div>
  )
}

export default ProjectsPage
