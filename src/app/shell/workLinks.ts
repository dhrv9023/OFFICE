import {
  Activity,
  Bot,
  CalendarDays,
  FolderKanban,
  LayoutDashboard,
  ListChecks,
  Network,
  type LucideIcon,
} from 'lucide-react';
import { ROUTES } from '../navigation';

interface WorkLink {
  readonly path: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly description: string;
}

/** The existing work pages, in the order the founder reaches for them. */
export const WORK_LINKS: readonly WorkLink[] = [
  {
    path: ROUTES.dashboard,
    label: 'Dashboard',
    icon: LayoutDashboard,
    description: 'Figures, current projects, recent activity',
  },
  {
    path: ROUTES.projects,
    label: 'Projects',
    icon: FolderKanban,
    description: 'Everything your company is building',
  },
  {
    path: ROUTES.tasks,
    label: 'Tasks',
    icon: ListChecks,
    description: 'Every piece of work, with filters',
  },
  {
    path: ROUTES.meetings,
    label: 'Meetings',
    icon: CalendarDays,
    description: 'Upcoming and past meetings',
  },
  {
    path: ROUTES.workforce,
    label: 'Workforce',
    icon: Network,
    description: 'Objectives, assignments, departments',
  },
  {
    path: ROUTES.runs,
    label: 'Runs',
    icon: Bot,
    description: 'What AI employees did and are doing',
  },
  {
    path: ROUTES.activity,
    label: 'Activity',
    icon: Activity,
    description: 'A full history of what happened',
  },
];
