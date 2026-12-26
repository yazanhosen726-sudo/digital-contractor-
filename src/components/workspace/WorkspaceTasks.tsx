import { useState, type FormEvent } from 'react';
import { CalendarDays, Check, Plus, Trash2 } from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { type PreviewTask, type TaskPriority, type TaskStatus } from '@/lib/workspace-mock';
import { DcCard, DcFilterChips, PreviewNotice } from '@/components/dc/DcUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function WorkspaceTasks({
  tasks,
  onChange,
}: {
  tasks: PreviewTask[];
  onChange: (next: PreviewTask[]) => void;
}) {
  const { language, t } = useLanguage();
  const [filter, setFilter] = useState<'all' | TaskStatus>('all');
  const [adding, setAdding] = useState(false);

  const visible = filter === 'all' ? tasks : tasks.filter((task) => task.status === filter);
  const openCount = tasks.filter((task) => task.status === 'open').length;
  const reviewCount = tasks.filter((task) => task.status === 'review').length;
  const doneCount = tasks.filter((task) => task.status === 'done').length;

  function toggleTask(id: string) {
    onChange(
      tasks.map((task) =>
        task.id === id ? { ...task, status: task.status === 'done' ? 'open' : 'done' } : task,
      ),
    );
  }

  function removeTask(id: string) {
    onChange(tasks.filter((task) => task.id !== id));
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title') ?? '').trim();
    if (!title) return;
    const priority = (String(form.get('priority') ?? 'medium') as TaskPriority) || 'medium';
    const assignee = String(form.get('assignee') ?? '').trim() || 'Project Manager';
    const dueDate = String(form.get('dueDate') ?? '').trim() || new Date().toISOString().slice(0, 10);
    onChange([
      {
        id: `task-${Date.now()}`,
        titleEn: title,
        titleAr: title,
        stageEn: 'General',
        stageAr: 'عام',
        assignee,
        dueDate,
        priority,
        status: 'open',
      },
      ...tasks,
    ]);
    event.currentTarget.reset();
    setAdding(false);
  }

  return (
    <div className="space-y-4">
      <PreviewNotice>{t('Preview progress is saved locally in this browser.')}</PreviewNotice>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <DcFilterChips
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('All tasks'), count: tasks.length },
            { value: 'open', label: t('Open'), count: openCount },
            { value: 'review', label: t('In review'), count: reviewCount },
            { value: 'done', label: t('Done'), count: doneCount },
          ]}
        />
        <Button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="h-10 rounded-full bg-dc-ink px-5 text-xs font-semibold text-dc-surface hover:bg-dc-ink/90"
        >
          <Plus className="me-1.5 size-4" aria-hidden="true" />
          {t('Add task')}
        </Button>
      </div>

      {adding && (
        <DcCard className="p-4 sm:p-5">
          <form onSubmit={handleAdd} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Input
              name="title"
              required
              maxLength={120}
              placeholder={t('Task title')}
              className="h-10 rounded-[12px] bg-dc-ivory px-3 sm:col-span-2 lg:col-span-2"
            />
            <Input
              name="assignee"
              maxLength={60}
              placeholder={t('Assignee')}
              className="h-10 rounded-[12px] bg-dc-ivory px-3"
            />
            <select
              name="priority"
              defaultValue="medium"
              aria-label={t('Priority')}
              className="h-10 rounded-[12px] border border-dc-ink/10 bg-dc-ivory px-3 text-sm text-dc-ink"
            >
              <option value="high">{t('High')}</option>
              <option value="medium">{t('Medium')}</option>
              <option value="low">{t('Low')}</option>
            </select>
            <Input
              name="dueDate"
              type="date"
              defaultValue={new Date().toISOString().slice(0, 10)}
              className="h-10 rounded-[12px] bg-dc-ivory px-3"
            />
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
              <Button type="submit" className="h-10 rounded-full bg-dc-ink px-5 text-xs font-semibold text-dc-surface">
                {t('Save')}
              </Button>
              <Button type="button" variant="outline" onClick={() => setAdding(false)} className="h-10 rounded-full px-4 text-xs">
                {t('Cancel')}
              </Button>
            </div>
          </form>
        </DcCard>
      )}

      {visible.length === 0 ? (
        <DcCard className="py-10 text-center text-sm text-dc-muted">{t('No matching tasks')}</DcCard>
      ) : (
        <div className="space-y-2.5">
          {visible.map((task) => {
            const done = task.status === 'done';
            return (
              <DcCard key={task.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <button
                    type="button"
                    aria-label={done ? t('Reopen') : t('Mark done')}
                    onClick={() => toggleTask(task.id)}
                    className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border-2 transition ${
                      done
                        ? 'border-dc-ink bg-dc-ink text-dc-bronze-light'
                        : 'border-dc-bronze/60 hover:bg-dc-bronze/15'
                    }`}
                  >
                    {done && <Check className="size-3.5" strokeWidth={2.6} />}
                  </button>
                  <div className="min-w-0">
                    <p className={`text-[15px] font-semibold ${done ? 'text-dc-muted line-through' : 'text-dc-ink'}`}>
                      {language === 'ar' ? task.titleAr : task.titleEn}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-dc-muted">
                      <span>{language === 'ar' ? task.stageAr : task.stageEn}</span>
                      <span aria-hidden="true">·</span>
                      <span>{task.assignee}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <CalendarDays className="size-3" aria-hidden="true" />
                        {task.dueDate}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={`text-xs font-semibold ${
                      task.priority === 'high'
                        ? 'text-dc-danger'
                        : task.priority === 'medium'
                          ? 'text-dc-bronze'
                          : 'text-dc-muted'
                    }`}
                  >
                    {t(task.priority === 'high' ? 'High' : task.priority === 'medium' ? 'Medium' : 'Low')}
                  </span>
                  <button
                    type="button"
                    aria-label={t('Delete')}
                    onClick={() => removeTask(task.id)}
                    className="grid size-8 place-items-center rounded-full text-dc-muted transition hover:bg-dc-ivory hover:text-dc-danger"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>
              </DcCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
