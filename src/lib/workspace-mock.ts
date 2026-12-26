import heroBlueprint from '@/assets/images/dc_hero_blueprint_1797954348535.jpg';
import projectResidential from '@/assets/images/dc_project_residential_1797954350240.jpg';
import projectCommercial from '@/assets/images/dc_project_commercial_1797954349722.jpg';
import projectVilla from '@/assets/images/dc_project_villa_1797954352658.jpg';
import projectModel3d from '@/assets/images/dc_project_model_3d_1797954350989.jpg';

export const DC_IMAGES = {
  heroBlueprint,
  residential: projectResidential,
  commercial: projectCommercial,
  villa: projectVilla,
  model3d: projectModel3d,
} as const;

const COVER_POOL = [projectResidential, projectCommercial, projectVilla] as const;

/** Deterministically assigns a local architectural cover image to a project record. */
export function getProjectCoverImage(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return COVER_POOL[hash % COVER_POOL.length] ?? projectResidential;
}

export function computeStageProgress(stages: ProjectStage[]): number {
  if (!stages.length) return 0;
  const total = stages.reduce((sum, s) => sum + s.completion, 0);
  return Math.round(total / stages.length);
}

/** Single-source visual progress estimate derived from the same stages checklist used inside Project Workspace. */
export function estimateProgressFromStatus(status: string): number {
  return computeStageProgress(createInitialStages(status));
}

export type StageState = 'done' | 'active' | 'pending';

export interface ProjectStage {
  id: string;
  labelKey: string;
  labelAr: string;
  icon: 'shovel' | 'layers' | 'grid' | 'building' | 'zap' | 'paint' | 'brush' | 'check';
  state: StageState;
  completion: number;
  noteEn: string;
  noteAr: string;
}

export function createInitialStages(projectStatus: string): ProjectStage[] {
  const doneCount =
    projectStatus === 'completed'
      ? 8
      : projectStatus === 'active'
        ? 3
        : projectStatus === 'on_hold'
          ? 2
          : projectStatus === 'planning'
            ? 0
            : 0;

  const base: Omit<ProjectStage, 'state' | 'completion'>[] = [
    { id: 'excavation', labelKey: 'Excavation', labelAr: 'الحفر', icon: 'shovel', noteEn: 'Site clearing & earthworks', noteAr: 'تجهيز الموقع وأعمال الحفر' },
    { id: 'foundations', labelKey: 'Foundations', labelAr: 'الأساسات', icon: 'layers', noteEn: 'Footings, blinding & waterproofing', noteAr: 'القواعد والعزل المائي' },
    { id: 'concrete-pour', labelKey: 'Concrete Pour', labelAr: 'صب الخرسانة', icon: 'grid', noteEn: 'Ground slab & tie beams', noteAr: 'البلاطة الأرضية والميدات' },
    { id: 'structure', labelKey: 'Structure (Frame)', labelAr: 'الهيكل الإنشائي', icon: 'building', noteEn: 'Columns, slabs & stair core', noteAr: 'الأعمدة والأسقف والأدراج' },
    { id: 'mep', labelKey: 'MEP (Installations)', labelAr: 'التمديدات (MEP)', icon: 'zap', noteEn: 'Electrical, plumbing & HVAC rough-in', noteAr: 'الكهرباء والسباكة والتكييف' },
    { id: 'plastering', labelKey: 'Plastering', labelAr: 'اللياسة', icon: 'paint', noteEn: 'Interior & exterior render coats', noteAr: 'اللياسة الداخلية والخارجية' },
    { id: 'painting', labelKey: 'Painting', labelAr: 'الدهان', icon: 'brush', noteEn: 'Primer & architectural finishes', noteAr: 'الأساس والدهانات النهائية' },
    { id: 'finishing', labelKey: 'Finishing Works', labelAr: 'التشطيبات', icon: 'check', noteEn: 'Doors, glazing, fixtures & handover', noteAr: 'الأبواب والزجاج والتسليم' },
  ];

  return base.map((stage, index) => {
    if (index < doneCount) {
      return { ...stage, state: 'done', completion: 100 };
    }
    if (index === doneCount && projectStatus !== 'completed' && projectStatus !== 'cancelled') {
      return { ...stage, state: 'active', completion: projectStatus === 'active' ? 60 : 25 };
    }
    return { ...stage, state: 'pending', completion: 0 };
  });
}

const VALID_STAGE_STATES = new Set<StageState>(['done', 'active', 'pending']);
const VALID_TASK_STATUSES = new Set<TaskStatus>(['open', 'review', 'done']);
const VALID_TASK_PRIORITIES = new Set<TaskPriority>(['high', 'medium', 'low']);

function stageStorageKey(projectId: string) {
  return `dc-preview-stages:${projectId}`;
}

function taskStorageKey(projectId: string) {
  return `dc-preview-tasks:${projectId}`;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function isValidStageArray(value: unknown): value is ProjectStage[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as ProjectStage).id === 'string' &&
        typeof (item as ProjectStage).labelKey === 'string' &&
        typeof (item as ProjectStage).completion === 'number' &&
        VALID_STAGE_STATES.has((item as ProjectStage).state),
    )
  );
}

function isValidTaskArray(value: unknown): value is PreviewTask[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as PreviewTask).id === 'string' &&
        typeof (item as PreviewTask).titleEn === 'string' &&
        VALID_TASK_STATUSES.has((item as PreviewTask).status) &&
        VALID_TASK_PRIORITIES.has((item as PreviewTask).priority),
    )
  );
}

/** Loads locally persisted preview stages without resetting user edits when project status changes. */
export function loadProjectStages(projectId: string, projectStatus: string): ProjectStage[] {
  if (isBrowser()) {
    try {
      const raw = window.localStorage.getItem(stageStorageKey(projectId));
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isValidStageArray(parsed)) return parsed;
      }
    } catch {
      // Ignore malformed storage and fall back to status-based defaults.
    }
  }
  return createInitialStages(projectStatus);
}

export function saveProjectStages(projectId: string, stages: ProjectStage[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(stageStorageKey(projectId), JSON.stringify(stages));
  } catch {
    // Ignore storage quota errors in preview mode.
  }
}

/** Single source of truth for project progress shown on cards, Dashboard, Workspace, and Completion. */
export function getProjectProgress(projectId: string, projectStatus: string): number {
  return computeStageProgress(loadProjectStages(projectId, projectStatus));
}

export function loadProjectTasks(projectId: string): PreviewTask[] {
  if (isBrowser()) {
    try {
      const raw = window.localStorage.getItem(taskStorageKey(projectId));
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isValidTaskArray(parsed)) return parsed;
      }
    } catch {
      // Ignore malformed storage and fall back to default preview tasks.
    }
  }
  return INITIAL_PREVIEW_TASKS;
}

export function saveProjectTasks(projectId: string, tasks: PreviewTask[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(taskStorageKey(projectId), JSON.stringify(tasks));
  } catch {
    // Ignore storage quota errors in preview mode.
  }
}

export type TaskPriority = 'high' | 'medium' | 'low';
export type TaskStatus = 'open' | 'review' | 'done';

export interface PreviewTask {
  id: string;
  titleEn: string;
  titleAr: string;
  stageEn: string;
  stageAr: string;
  assignee: string;
  dueDate: string;
  priority: TaskPriority;
  status: TaskStatus;
}

export const INITIAL_PREVIEW_TASKS: PreviewTask[] = [
  {
    id: 'task-1',
    titleEn: 'Inspect rebar spacing on first-floor slab',
    titleAr: 'فحص تسليح بلاطة الطابق الأول',
    stageEn: 'Structure (Frame)',
    stageAr: 'الهيكل الإنشائي',
    assignee: 'Structural Engineer',
    dueDate: '2026-12-28',
    priority: 'high',
    status: 'open',
  },
  {
    id: 'task-2',
    titleEn: 'Confirm ready-mix concrete delivery window',
    titleAr: 'تأكيد موعد توريد الخرسانة الجاهزة',
    stageEn: 'Concrete Pour',
    stageAr: 'صب الخرسانة',
    assignee: 'Site Supervisor',
    dueDate: '2026-12-29',
    priority: 'high',
    status: 'review',
  },
  {
    id: 'task-3',
    titleEn: 'Verify MEP sleeve locations against drawings',
    titleAr: 'مطابقة فتحات التمديدات مع المخططات',
    stageEn: 'MEP (Installations)',
    stageAr: 'التمديدات (MEP)',
    assignee: 'MEP Coordinator',
    dueDate: '2027-01-03',
    priority: 'medium',
    status: 'open',
  },
  {
    id: 'task-4',
    titleEn: 'Sign off foundation waterproofing checklist',
    titleAr: 'اعتماد قائمة فحص عزل الأساسات',
    stageEn: 'Foundations',
    stageAr: 'الأساسات',
    assignee: 'Project Manager',
    dueDate: '2026-12-18',
    priority: 'medium',
    status: 'done',
  },
  {
    id: 'task-5',
    titleEn: 'Update facade lighting fixture schedule',
    titleAr: 'تحديث جدول وحدات إنارة الواجهة',
    stageEn: 'Finishing Works',
    stageAr: 'التشطيبات',
    assignee: 'Architect',
    dueDate: '2027-01-10',
    priority: 'low',
    status: 'open',
  },
];

export interface ModelLayer {
  id: string;
  labelEn: string;
  labelAr: string;
}

export const INITIAL_MODEL_LAYERS: ModelLayer[] = [
  { id: 'structure', labelEn: 'Concrete Frame', labelAr: 'الهيكل الخرساني' },
  { id: 'envelope', labelEn: 'Envelope', labelAr: 'الواجهة الخارجية' },
  { id: 'mep', labelEn: 'MEP Systems', labelAr: 'الأعمال الكهروميكانيكية' },
];
