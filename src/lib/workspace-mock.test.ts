import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeStageProgress,
  createInitialStages,
  estimateProgressFromStatus,
  getProjectProgress,
  loadProjectStages,
  loadProjectTasks,
  saveProjectStages,
  saveProjectTasks,
} from './workspace-mock';

describe('Batch 1 workspace progress & local persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('uses one consistent progress calculation across all statuses', () => {
    for (const status of ['planning', 'active', 'on_hold', 'completed', 'cancelled']) {
      const fromStages = computeStageProgress(createInitialStages(status));
      expect(estimateProgressFromStatus(status)).toBe(fromStages);
      expect(getProjectProgress(`proj-${status}`, status)).toBe(fromStages);
    }
    expect(estimateProgressFromStatus('active')).toBe(45);
    expect(estimateProgressFromStatus('completed')).toBe(100);
    expect(estimateProgressFromStatus('cancelled')).toBe(0);
  });

  it('persists edited stages locally and does not reset them when project status changes', () => {
    const projectId = 'proj-persist-1';
    const initial = loadProjectStages(projectId, 'planning');
    const updated = initial.map((stage, idx) =>
      idx === 0 || idx === 1 ? { ...stage, state: 'done' as const, completion: 100 } : stage,
    );
    saveProjectStages(projectId, updated);

    const reloadedAfterStatusChange = loadProjectStages(projectId, 'active');
    expect(reloadedAfterStatusChange[0]?.state).toBe('done');
    expect(reloadedAfterStatusChange[1]?.state).toBe('done');
    expect(getProjectProgress(projectId, 'active')).toBe(computeStageProgress(updated));
  });

  it('persists project tasks locally across reloads', () => {
    const projectId = 'proj-tasks-1';
    const initial = loadProjectTasks(projectId);
    const updated = [{ ...initial[0]!, status: 'done' as const }, ...initial.slice(1)];
    saveProjectTasks(projectId, updated);

    expect(loadProjectTasks(projectId)[0]?.status).toBe('done');
  });
});
