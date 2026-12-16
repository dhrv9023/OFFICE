// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePreferences } from '@/stores/preferencesStore';
import { freshWorkspace, renderApp } from '@/test/render';
import { NAV_ITEMS, ROUTES } from './navigation';
import { WORK_LINKS } from './shell/workLinks';

function hud(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Main' });
}

const nextFrame = () => act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

beforeEach(async () => {
  localStorage.clear();
  usePreferences.setState({ theme: 'dark', sidebarCollapsed: false });
  await freshWorkspace();
});

describe('application shell (R4: HUD)', () => {
  it('opens on the office; the dashboard has its own address', () => {
    renderApp(ROUTES.home);
    expect(screen.getByRole('heading', { level: 1, name: 'Virtual Office' })).toBeInTheDocument();
    expect(document.querySelector('[data-sheet]')).toBeNull();
  });

  it('reaches every page the sidebar listed, through the HUD', async () => {
    const { router } = renderApp(ROUTES.home);
    const reached = new Set<string>([ROUTES.home]);
    const visit = (path: string) => {
      reached.add(path);
      expect(router.state.location.pathname).toBe(path);
    };

    // Work: the work pages.
    for (const link of WORK_LINKS) {
      fireEvent.keyDown(within(hud()).getByRole('button', { name: 'Work' }), { key: 'ArrowDown' });
      await nextFrame();
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${link.label}`) }));
      expect(screen.getByRole('heading', { level: 1, name: link.label })).toBeInTheDocument();
      visit(link.path);
    }
    // People: every employee and department.
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    fireEvent.click(screen.getByRole('link', { name: 'All employees and departments' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Employees' })).toBeInTheDocument();
    visit(ROUTES.employees);
    // Needs you: approvals.
    fireEvent.click(within(hud()).getByRole('button', { name: /^Needs you/ }));
    fireEvent.click(screen.getByRole('link', { name: 'All approvals' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Approvals' })).toBeInTheDocument();
    visit(ROUTES.approvals);
    // Company: settings.
    fireEvent.keyDown(within(hud()).getByRole('button', { name: /^Company menu/ }), {
      key: 'ArrowDown',
    });
    await nextFrame();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    visit(ROUTES.settings);
    // Closing any page returns to the office.
    fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
    visit(ROUTES.office);

    expect([...reached].sort()).toEqual(
      [...new Set([ROUTES.home, ...NAV_ITEMS.map((item) => item.path)])].sort(),
    );
    // Eleven pages rendered in a row: slower than one page.
  }, 30_000);

  it.each(NAV_ITEMS.map((item) => [item.path, item.label]))(
    'renders %s with its title as the page heading',
    (path, label) => {
      renderApp(path);
      expect(screen.getByRole('heading', { level: 1, name: label })).toBeInTheDocument();
    },
  );

  it('names the open page, and links a detail page back to its list (the old breadcrumb)', () => {
    const { router } = renderApp(`${ROUTES.projects}/prj_missing`);
    const sheet = screen.getByRole('region', { name: 'Project' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    fireEvent.click(within(sheet).getByRole('link', { name: 'Projects' }));
    expect(router.state.location.pathname).toBe(ROUTES.projects);
    expect(screen.getByRole('region', { name: 'Projects' })).toBeInTheDocument();
  });

  it('opens a HUD panel, closes it with Escape and returns focus to its button', () => {
    renderApp(ROUTES.tasks);
    const people = within(hud()).getByRole('button', { name: 'People' });
    people.focus();
    fireEvent.click(people);
    const panel = screen.getByRole('dialog', { name: 'People' });
    expect(people).toHaveAttribute('aria-expanded', 'true');
    // Focus moves into the panel (its search field).
    expect(within(panel).getByRole('searchbox', { name: 'Find a person' })).toHaveFocus();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'People' })).not.toBeInTheDocument();
    expect(people).toHaveFocus();
    // Escape closed only the panel: the page under it is still open.
    expect(screen.getByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument();
  });

  it('keeps one HUD panel open at a time', () => {
    renderApp(ROUTES.home);
    fireEvent.click(within(hud()).getByRole('button', { name: 'People' }));
    fireEvent.click(within(hud()).getByRole('button', { name: /^Needs you/ }));
    expect(screen.queryByRole('dialog', { name: 'People' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Needs you' })).toBeInTheDocument();
  });

  it('switches theme from the company menu and remembers it', async () => {
    renderApp(ROUTES.home);
    const open = async () => {
      fireEvent.keyDown(within(hud()).getByRole('button', { name: /^Company menu/ }), {
        key: 'ArrowDown',
      });
      await nextFrame();
    };
    await open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to light theme' }));
    expect(usePreferences.getState().theme).toBe('light');
    expect(localStorage.getItem('project-hq:theme')).toBe('light');
    await open();
    expect(screen.getByRole('menuitem', { name: 'Switch to dark theme' })).toBeInTheDocument();
  });

  it('opens the company menu with keyboard support, showing the company and where it is saved', async () => {
    renderApp(ROUTES.home);
    const trigger = within(hud()).getByRole('button', {
      name: /^Company menu: .+, saved locally$/,
    });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: /^Company menu/ });
    await nextFrame();
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toHaveFocus();
    expect(screen.getByText('Local workspace · saved in this browser')).toBeInTheDocument();

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(within(menu).getByRole('menuitem', { name: 'Export workspace' })).toHaveFocus();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Settings' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('shows a not-found page for unknown paths, with a way back to the office', () => {
    renderApp('/does-not-exist');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the office' })).toHaveAttribute(
      'href',
      ROUTES.office,
    );
  });
});
