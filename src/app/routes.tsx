import type { RouteObject } from 'react-router';
import { ActivityPage } from '@/features/activity/ActivityPage';
import { ApprovalsPage } from '@/features/approvals/ApprovalsPage';
import { MeetingsPage } from '@/features/meetings/MeetingsPage';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { EmployeeProfilePage } from '@/features/employees/EmployeeProfilePage';
import { EmployeesPage } from '@/features/employees/EmployeesPage';
import { ProjectDetailsPage } from '@/features/projects/ProjectDetailsPage';
import { ProjectsPage } from '@/features/projects/ProjectsPage';
import { RunDetailPage } from '@/features/runs/RunDetailPage';
import { RunsPage } from '@/features/runs/RunsPage';
import { DepartmentPage } from '@/features/workforce/DepartmentPage';
import { PlanPage } from '@/features/workforce/PlanPage';
import { WorkforcePage } from '@/features/workforce/WorkforcePage';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { TasksPage } from '@/features/tasks/TasksPage';
import { AppShell } from './AppShell';
import { ROUTES } from './navigation';
import { NewWorkPage } from '@/features/work/NewWorkPage';
import { NotFoundPage } from './NotFoundPage';
import { RouteErrorPage } from './RouteErrorPage';
import { OfficeRoute } from './shell/OfficeRoute';
import { sheet } from './sheets';

/**
 * R4: the list a detail page belongs to, linked from its sheet header (the retired
 * breadcrumb's job). Only pages without their own back link need it: Department,
 * Objective and Run pages already link back to their lists.
 */
const PARENTS = {
  projects: { path: ROUTES.projects, label: 'Projects' },
} as const;

export const appRoutes: RouteObject[] = [
  {
    path: '/',
    element: <AppShell />,
    errorElement: <RouteErrorPage />,
    children: [
      // R4: the office is the home screen; the dashboard is one sheet among others.
      { index: true, element: <OfficeRoute />, handle: sheet(null, 'Virtual Office') },
      { path: ROUTES.office, element: <OfficeRoute />, handle: sheet(null, 'Virtual Office') },
      { path: ROUTES.dashboard, element: <DashboardPage />, handle: sheet('full', 'Dashboard') },
      // R6: objective → assignments → launch, beside the office.
      { path: ROUTES.newWork, element: <NewWorkPage />, handle: sheet('side', 'New work') },
      { path: ROUTES.projects, element: <ProjectsPage />, handle: sheet('full', 'Projects') },
      {
        path: `${ROUTES.projects}/:projectId`,
        element: <ProjectDetailsPage />,
        handle: sheet('full', 'Project', PARENTS.projects),
      },
      { path: ROUTES.employees, element: <EmployeesPage />, handle: sheet('full', 'Employees') },
      {
        // R5: an employee's profile, beside the office.
        path: `${ROUTES.employees}/:employeeId`,
        element: <EmployeeProfilePage />,
        handle: sheet('side', 'Employee profile'),
      },
      { path: ROUTES.tasks, element: <TasksPage />, handle: sheet('full', 'Tasks') },
      { path: ROUTES.meetings, element: <MeetingsPage />, handle: sheet('full', 'Meetings') },
      { path: ROUTES.approvals, element: <ApprovalsPage />, handle: sheet('side', 'Approvals') },
      { path: ROUTES.workforce, element: <WorkforcePage />, handle: sheet('full', 'Workforce') },
      {
        path: `${ROUTES.workforce}/departments/:departmentId`,
        element: <DepartmentPage />,
        handle: sheet('side', 'Department'),
      },
      {
        path: `${ROUTES.workforce}/plans/:planId`,
        element: <PlanPage />,
        handle: sheet('full', 'Business objective'),
      },
      { path: ROUTES.runs, element: <RunsPage />, handle: sheet('full', 'Runs') },
      {
        path: `${ROUTES.runs}/:runId`,
        element: <RunDetailPage />,
        handle: sheet('full', 'Run'),
      },
      { path: ROUTES.activity, element: <ActivityPage />, handle: sheet('full', 'Activity') },
      { path: ROUTES.settings, element: <SettingsPage />, handle: sheet('full', 'Settings') },
      { path: '*', element: <NotFoundPage />, handle: sheet('full', 'Page not found') },
    ],
  },
];
