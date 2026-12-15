import { BriefcaseBusiness, ChevronDown, Download, Moon, Plus, Settings, Sun } from 'lucide-react';
import { useNavigate } from 'react-router';
import { cn } from '@/components/cn';
import { DropdownMenu } from '@/components/DropdownMenu';
import { useResolvedTheme } from '@/hooks/useTheme';
import { useAppStatus } from '@/stores/appStatus';
import { usePreferences } from '@/stores/preferencesStore';
import { useWorkspace } from '@/stores/workspace';
import { ROUTES } from '../navigation';
import { exportWorkspaceToFile } from '../workspaceFiles';
import { BrandMark } from './Brand';
import { HUD_TRIGGER } from './HudPanel';
import { WORK_LINKS } from './workLinks';
import { NeedsYouControl } from './NeedsYou';
import { PeopleControl } from './PeoplePanel';

/*
 * The HUD (R4): four quiet controls in one row above the office, replacing the
 * sidebar, the top bar and the dashboard landing page. The row sits outside the
 * area where sheets open, so every control is one click away from any state:
 * the office, a side sheet, a full sheet (office paused), a panel, another page.
 *
 *   [Company ▾]                         [People] [Work ▾] [Needs you •]
 *
 *  - Company: which workspace this is, where it is saved, Settings, Export, theme;
 *  - People: everyone, with status; choosing someone shows them in the office;
 *  - Work: the existing work pages (Dashboard, Projects, Tasks, Meetings, …);
 *  - Needs you: decisions and problems first, then updates (notifications).
 *
 * The labels show from 21rem of room: measured in text size, so a phone with large text
 * gets the icons (each button keeps its name) instead of a row wider than the screen.
 */

export type HudPanelId = 'people' | 'needs';

export function HudBar({
  open,
  onOpenChange,
}: {
  /** Which panel is open (one at a time). */
  open: HudPanelId | null;
  onOpenChange: (panel: HudPanelId | null) => void;
}) {
  return (
    <nav
      aria-label="Main"
      className="@container/hud relative z-30 flex shrink-0 items-center gap-1 bg-canvas pt-[env(safe-area-inset-top)] pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))]"
    >
      <div className="flex h-12 min-w-0 flex-1 items-center">
        <CompanyMenu />
      </div>
      <div className="flex h-12 items-center gap-0.5 sm:gap-1">
        <PeopleControl
          open={open === 'people'}
          onOpenChange={(next) => {
            onOpenChange(next ? 'people' : null);
          }}
        />
        <WorkMenu />
        <NeedsYouControl
          open={open === 'needs'}
          onOpenChange={(next) => {
            onOpenChange(next ? 'needs' : null);
          }}
        />
      </div>
    </nav>
  );
}

/** Which company this is and where it is saved; settings, export and theme. */
function CompanyMenu() {
  const navigate = useNavigate();
  const organizationName = useWorkspace((state) => state.organization.name);
  const storage = useAppStatus((state) =>
    state.phase.status === 'ready' ? state.phase.storage : null,
  );
  const theme = useResolvedTheme();
  const setTheme = usePreferences((state) => state.setTheme);
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const saved = storage === 'memory' ? 'Not saved' : 'Saved locally';

  return (
    <DropdownMenu
      label={`Company menu: ${organizationName}, ${saved.toLowerCase()}`}
      align="start"
      triggerClassName={cn(HUD_TRIGGER, 'max-w-full justify-start gap-2 pl-1 text-content')}
      trigger={
        <>
          <BrandMark className="size-7 shrink-0" />
          <span className="hidden min-w-0 text-left md:block">
            <span className="block truncate text-sm leading-4 font-semibold">
              {organizationName}
            </span>
            <span className="block truncate text-2xs leading-4 font-normal text-subtle">
              Project HQ · {saved}
            </span>
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />
        </>
      }
      header={
        <div>
          <p className="text-sm font-medium">{organizationName}</p>
          <p className="text-xs text-subtle">
            {storage === 'memory'
              ? 'Temporary workspace · not saved'
              : 'Local workspace · saved in this browser'}
          </p>
        </div>
      }
      items={[
        {
          label: 'Settings',
          icon: Settings,
          onSelect: () => {
            void navigate(ROUTES.settings);
          },
        },
        { label: 'Export workspace', icon: Download, onSelect: exportWorkspaceToFile },
        {
          label: `Switch to ${nextTheme} theme`,
          icon: nextTheme === 'light' ? Sun : Moon,
          onSelect: () => {
            setTheme(nextTheme);
          },
        },
      ]}
    />
  );
}

function WorkMenu() {
  const navigate = useNavigate();
  return (
    <DropdownMenu
      label="Work"
      align="end"
      menuClassName="w-[min(18rem,calc(100vw-1rem))]"
      triggerClassName={HUD_TRIGGER}
      trigger={
        <>
          <BriefcaseBusiness className="size-4 shrink-0" aria-hidden="true" />
          <span className="hidden @[21rem]/hud:inline">Work</span>
        </>
      }
      items={[
        // R6: start delegating from anywhere.
        {
          label: 'New work',
          icon: Plus,
          description: 'Turn an objective into assignments',
          onSelect: () => {
            void navigate(ROUTES.newWork);
          },
        },
        ...WORK_LINKS.map((link) => ({
          label: link.label,
          icon: link.icon,
          description: link.description,
          onSelect: () => {
            void navigate(link.path);
          },
        })),
      ]}
    />
  );
}
