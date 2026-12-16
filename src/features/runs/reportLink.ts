import { ROUTES } from '@/app/navigation';
import type { RunId } from '@/domain/ids';
import { RUN_LIMITS } from '@/domain/types';

/** The report on a run's page: links land on it (R7.6). */
export const REPORT_ID = 'report';
export const reportPath = (runId: RunId) => `${ROUTES.runs}/${runId}#${REPORT_ID}`;

/** Where reports live, said wherever someone may look for an old one. */
export const REPORT_RETENTION = `Reports are kept with their run. Only the latest ${String(RUN_LIMITS.kept)} runs are kept; older ones are removed with their reports.`;
