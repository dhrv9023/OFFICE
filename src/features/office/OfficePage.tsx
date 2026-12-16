import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { targetKey, type InteractionTarget } from '@/bridge/gameEvents';
import { officeViewOf, sameOfficeViewModel, type OfficeViewModel } from '@/bridge/officeViewModel';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import type { EmployeeId, RoomId } from '@/domain/ids';
import { OFFICE_LAYOUT } from '@/domain/seed';
import { systemClock } from '@/services/clock';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { nextApprovalExpiry } from '@/features/common/workforceActivity';
import { useUiStore } from '@/stores/uiStore';
import { useWorkspace } from '@/stores/workspace';
import { prefersReducedMotion } from '@/services/preferences';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { EmployeeCardSheet } from './EmployeeCardSheet';
import { OfficeCanvas, type OfficeCamera } from './OfficeCanvas';
import { OfficeInspector } from './OfficeInspector';

/**
 * The virtual office: a full-bleed playable canvas beside a contextual
 * inspector. The scene only reports interactions; this page decides what they
 * mean (today: selection and the inspector).
 */
export function OfficePage({
  paused = false,
  coverLeft = null,
  current = true,
}: {
  /** R2: a full sheet covers the office: stop drawing (the game stays mounted). */
  paused?: boolean;
  /** R2: left edge of a side sheet covering the right of the office, or null. */
  coverLeft?: number | null;
  /** R2: the office is the current page (not just behind a sheet). */
  current?: boolean;
} = {}) {
  // R1: only the collections the office shows. Each selector returns a stored
  // reference, so an unrelated change (a message, a notification, an activity
  // entry) no longer re-renders the page or rebuilds the view model.
  const employees = useWorkspace((state) => state.employees);
  const departments = useWorkspace((state) => state.departments);
  const meetings = useWorkspace((state) => state.meetings);
  const approvals = useWorkspace((state) => state.approvals);
  // R7.4: the shared activity (R7.1 rule, R7.3 hook), so the office shows what every
  // list says: a new map when a record changes or a waiting request expires.
  const activity = useWorkforceActivity();
  const selectedEmployeeId = useUiStore((state) => state.selectedEmployeeId);
  const [roomId, setRoomId] = useState<RoomId | null>(null);
  const [nearby, setNearby] = useState<{ target: InteractionTarget; label: string } | null>(null);
  const [active, setActive] = useState<InteractionTarget | null>(null);

  // Keep the same view-model object while nothing the office shows has changed,
  // so unrelated workspace updates never reach the scene.
  const next = useMemo(
    () =>
      officeViewOf(
        { employees, departments, meetings },
        OFFICE_LAYOUT,
        selectedEmployeeId,
        activity,
        nextApprovalExpiry(approvals, systemClock.now()),
      ),
    [employees, departments, meetings, approvals, activity, selectedEmployeeId],
  );
  const [view, setView] = useState<OfficeViewModel>(next);
  if (view !== next && !sameOfficeViewModel(view, next)) setView(next);

  const room = OFFICE_LAYOUT.rooms.find((candidate) => candidate.id === roomId);
  const roomColor = room?.departmentId ? departments[room.departmentId]?.color : undefined;

  const open = useCallback((target: InteractionTarget) => {
    setActive(target);
    useUiStore.getState().selectEmployee(target.kind === 'employee' ? target.employeeId : null);
  }, []);

  const onFocusChange = useCallback((target: InteractionTarget | null, label: string | null) => {
    setNearby(target && label ? { target, label } : null);
  }, []);

  // R3: choosing someone in the team list also moves the camera to them.
  const cameraRef = useRef<OfficeCamera>(null);
  const floorRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      setNotice(null);
    }, 5000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice]);
  const findEmployee = (employeeId: EmployeeId) => {
    open({ kind: 'employee', employeeId });
    const found = cameraRef.current?.focusEmployee(employeeId) ?? false;
    const name = employees[employeeId]?.name ?? 'This person';
    setNotice(found ? null : `${name} can't be shown in the office right now.`);
    // Stacked layout (phones, tablets): bring the office back into view if the list
    // was scrolled past it, so the move can be seen.
    const floor = floorRef.current;
    if (found && floor) {
      const rect = floor.getBoundingClientRect();
      if (rect.top < 0 && rect.bottom < rect.height * 0.75) {
        floor.scrollIntoView({
          block: 'nearest',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        });
      }
    }
  };

  // R4: the People panel (outside the office) asks to show someone. Served here,
  // including a request made before the office was first mounted.
  const focusRequest = useUiStore((state) => state.focusRequest);
  const findRef = useRef(findEmployee);
  useEffect(() => {
    findRef.current = findEmployee;
  });
  useEffect(() => {
    if (!focusRequest) return;
    useUiStore.setState({ focusRequest: null });
    findRef.current(focusRequest.employeeId);
  }, [focusRequest]);

  // R5: in the stacked layout (below 1024 px) a selected employee's card is a bottom
  // sheet over the office; beside the office (desktop) it is docked in the inspector.
  const sideBySide = useMediaQuery('(min-width: 1024px)');
  const cardAsSheet = !sideBySide && active?.kind === 'employee' ? active : null;
  // R7.4: below 640 px that card is at the bottom, over the office (EmployeeCardSheet).
  const cardAtRight = useMediaQuery('(min-width: 640px)', false);
  // A card docked at the right of the office covers part of it, like a side sheet.
  const [cardLeft, setCardLeft] = useState<number | null>(null);
  const covered =
    coverLeft === null ? cardLeft : cardLeft === null ? coverLeft : Math.min(coverLeft, cardLeft);

  const back = () => {
    setActive(null);
    useUiStore.getState().selectEmployee(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      {current ? <h1 className="sr-only">Virtual Office</h1> : null}
      <section
        ref={floorRef}
        aria-label="Office floor"
        className="relative h-[62vh] min-h-[360px] shrink-0 lg:h-auto lg:min-h-0 lg:flex-1"
      >
        <ErrorBoundary title="The office view crashed">
          <OfficeCanvas
            view={view}
            selectedKey={active ? targetKey(active) : null}
            onRoomChange={setRoomId}
            onFocusChange={onFocusChange}
            onActivate={open}
            paused={paused}
            coverLeft={covered}
            cameraRef={cameraRef}
            attentionHidden={cardAsSheet !== null && !cardAtRight}
            hud={
              <>
                <p className="flex items-center gap-2 rounded-lg border border-line bg-surface/90 px-3 py-1.5 text-sm shadow-overlay backdrop-blur">
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: roomColor ?? 'var(--color-accent)' }}
                  />
                  <span className="truncate font-medium" aria-live="polite">
                    {room?.name ?? 'Main floor'}
                  </span>
                </p>
                <p
                  role="status"
                  className={
                    notice
                      ? 'mt-1.5 rounded-lg border border-line bg-surface/90 px-3 py-1.5 text-xs text-muted shadow-overlay backdrop-blur'
                      : 'sr-only'
                  }
                >
                  {notice}
                </p>
              </>
            }
          />
        </ErrorBoundary>
        {cardAsSheet && !paused ? (
          <EmployeeCardSheet
            employeeId={cardAsSheet.employeeId}
            onClose={back}
            onCoverLeft={setCardLeft}
          />
        ) : null}
      </section>

      {/* R3: stacked (below lg), the inspector keeps at least 16rem. On short screens
          (a phone held sideways) the office would otherwise leave the team list a
          sliver; now the page scrolls to it instead. */}
      <OfficeInspector
        active={cardAsSheet ? null : active}
        nearby={nearby}
        roomId={roomId}
        onSelectEmployee={findEmployee}
        onBack={back}
        className="min-h-64 border-t border-line lg:min-h-0 lg:w-[22rem] lg:shrink-0 lg:border-t-0 lg:border-l"
      />
    </div>
  );
}
