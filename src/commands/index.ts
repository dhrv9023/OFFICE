import { createSeedWorkspace, OFFICE_LAYOUT } from '@/domain/seed';
import { systemClock } from '@/services/clock';
import { randomIdGenerator } from '@/services/ids';
import { tabChannel } from '@/services/tabChannel';
import { createIndexedDbStorage } from '@/services/storage/indexedDbStorage';
import { appStore } from '@/stores/internal/appStore';
import { runStore } from '@/stores/internal/runStore';
import { workspaceStore } from '@/stores/internal/workspaceStore';
import { useUiStore } from '@/stores/uiStore';
import {
  createCommands,
  type Commands,
  type RunCachePort,
  type WorkspaceStorePort,
} from './createCommands';
import { createWorkspaceLifecycle, type WorkspaceLifecycle } from './workspaceLifecycle';

export type { AgentGateway, Commands } from './createCommands';
export type { Reader } from './reads';
export type {
  ActionRequest,
  ApprovalPreview,
  DecisionInput,
  DecisionOutcome,
  ExecutionOutcome,
} from './execution';
export { previewApproval } from './execution';
export type { AssignTaskInput } from './handlers/assignTask';
export type {
  CancelPlanInput,
  NotifyInput,
  PlanAssignmentInput,
  PlanDraftInput,
  UpdateDepartmentInput,
  UpdatePlanInput,
} from './handlers/coordination';
export type { ChangeTaskStatusInput } from './handlers/changeTaskStatus';
export type { CreateProjectInput } from './handlers/createProject';
export type { CreateTaskInput } from './handlers/createTask';
export type { DeleteProjectInput, DeleteProjectOutput } from './handlers/deleteProject';
export type { DeleteTaskInput, DeleteTaskOutput } from './handlers/deleteTask';
export type {
  CancelMeetingInput,
  CompleteMeetingInput,
  ScheduleMeetingInput,
  StartMeetingInput,
  UpdateMeetingInput,
} from './handlers/meetings';
export type { UpdateAccessProfileInput } from './handlers/updateAccessProfile';
export type { SendMessageInput } from './handlers/messages';
export type { UpdateAgentConfigInput } from './handlers/updateAgentConfig';
export type { RenameEmployeeInput } from './handlers/renameEmployee';
export type {
  MarkAllNotificationsReadOutput,
  MarkNotificationReadInput,
} from './handlers/notifications';
export type { UpdateProjectInput } from './handlers/updateProject';
export type { UpdateTaskInput } from './handlers/updateTask';
export type {
  WorkspaceExportFile,
  FileDownload,
  ImportOutcome,
  ImportPreview,
  LifecycleError,
  WorkspaceLifecycle,
} from './workspaceLifecycle';

/*
 * Composition root for everything that writes application state: the real store,
 * clock, ID generator and browser storage are wired together here and nowhere else.
 */
const workspacePort: WorkspaceStorePort = {
  getState: () => workspaceStore.getState(),
  setState: (next) => {
    workspaceStore.setState(next, true);
  },
};

/** This tab's agent runs (Phase 2.3): a view of the IndexedDB run store. */
const runPort: RunCachePort = {
  getState: () => runStore.getState().runs,
  setState: (runs) => {
    runStore.setState({ runs }, true);
  },
};

/** Start-up, import, export, reset and recovery. Call `initialize()` once on boot. */
export const workspaceLifecycle: WorkspaceLifecycle = createWorkspaceLifecycle({
  workspace: workspacePort,
  app: {
    getState: () => appStore.getState(),
    update: (patch) => {
      appStore.setState(patch);
    },
  },
  storage: createIndexedDbStorage(),
  clock: systemClock,
  layout: OFFICE_LAYOUT,
  createSeed: createSeedWorkspace,
  subscribe: (listener) => workspaceStore.subscribe(listener),
  onWorkspaceReplaced: () => {
    useUiStore.getState().reset();
  },
  // Phase 2.2: other tabs of this workspace catch up from disk.
  onSaved: (revision) => {
    tabChannel.post({ type: 'saved', revision });
  },
  // Phase 2.3: runs have their own store and their own announcements.
  runs: runPort,
  subscribeRuns: (listener) => runStore.subscribe(listener),
  onRunsSaved: (ids) => {
    tabChannel.post({ type: 'runs', ids });
  },
  onReplaced: () => {
    tabChannel.post({ type: 'replaced' });
  },
});

/**
 * The business commands (authorized on every call), the AI execution pipeline and
 * identity-bound agent gateways. Refused until the workspace has been loaded.
 */
const bound = createCommands({
  store: workspacePort,
  runs: runPort,
  clock: systemClock,
  ids: randomIdGenerator,
  isAvailable: () => {
    const { phase, operation } = appStore.getState();
    return phase.status === 'ready' && operation === null;
  },
});

/** What the founder's UI calls. Every call is authorized as the given actor. */
export const commands: Commands = bound.commands;

/**
 * The AI execution pipeline (Phase 1.8). Nothing in the app calls it yet: no AI is
 * connected. Future agent runners receive `gatewayFor(employeeId)`, never this.
 */
export const executor = bound.executor;
export const gatewayFor = bound.gatewayFor;
/** Scoped reads for an AI employee's runner (Phase 2.0). */
export const readerFor = bound.readerFor;
/** Durable run records, for the agent runtime's composition root only (Phase 2.1). */
export const runRecorder = bound.runRecorder;
