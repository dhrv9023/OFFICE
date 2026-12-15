import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { EmployeeId } from '@/domain/ids';
import { useUiStore } from '@/stores/uiStore';
import { ROUTES } from './navigation';

const OFFICE_PATHS: readonly string[] = [ROUTES.home, ROUTES.office];

/**
 * Shows someone in the office: their card opens and the camera moves to them (R3,
 * R4), from any page; an open sheet gives way to the office. R7.4: taken out of the
 * People panel unchanged, so the off-screen attention buttons do exactly the same.
 */
export function useShowInOffice(): (employeeId: EmployeeId) => void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return useCallback(
    (employeeId) => {
      if (!OFFICE_PATHS.includes(pathname)) void navigate(ROUTES.office);
      useUiStore.getState().requestEmployeeFocus(employeeId);
    },
    [navigate, pathname],
  );
}
