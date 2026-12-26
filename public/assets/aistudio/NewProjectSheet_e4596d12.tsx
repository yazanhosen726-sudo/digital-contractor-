import { useState, type FormEvent } from 'react'
import { useI18n } from '../app/i18n/I18nProvider'
import { Button } from '../app/ui/Button'
import { FormError, SelectField, TextField } from '../app/ui/Field'
import { Sheet } from '../app/ui/Sheet'
import { PROJECT_STATUSES, type ProjectStatus } from './projects-data'

export interface NewProjectInput {
  name: string
  location: string
  status: ProjectStatus
}

interface NewProjectSheetProps {
  open: boolean
  onClose: () => void
  onCreate: (input: NewProjectInput) => void
}

export function NewProjectSheet({ open, onClose, onCreate }: NewProjectSheetProps) {
  const { t } = useI18n()
  const [error, setError] = useState<string | null>(null)

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const name = String(data.get('name') ?? '').trim()
    const location = String(data.get('location') ?? '').trim()
    const status = String(data.get('status')) as ProjectStatus

    if (!name || !location || !(status in PROJECT_STATUSES)) {
      setError(t('newProject.error'))
      return
    }
    setError(null)
    onCreate({ name: name.slice(0, 60), location: location.slice(0, 60), status })
    form.reset()
  }

  return (
    <Sheet
      open={open}
      onClose={() => {
        setError(null)
        onClose()
      }}
      title={t('newProject.title')}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <TextField label={t('newProject.name')} name="name" required maxLength={60} placeholder={t('newProject.namePh')} />
        <TextField label={t('newProject.location')} name="location" required maxLength={60} placeholder={t('newProject.locationPh')} />
        <SelectField label={t('newProject.status')} name="status" defaultValue="planning">
          {(Object.keys(PROJECT_STATUSES) as ProjectStatus[]).map((status) => (
            <option key={status} value={status}>
              {t(`status.${status}`)}
            </option>
          ))}
        </SelectField>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" block className="mt-1 h-12">
          {t('newProject.submit')}
        </Button>
      </form>
    </Sheet>
  )
}
