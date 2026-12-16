import { useState } from 'react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OfficePage } from '@/features/office/OfficePage';
import type { OfficeMode } from '../sheets';

/**
 * The persistent office (R2): mounted once in the application shell and kept
 * mounted across navigation, so the Phaser game, the founder's position and the
 * office's own state survive while pages open and close above it as sheets.
 *
 * Loading: the office (and with it Phaser) is first mounted the first time it is
 * visible, i.e. on /office or beside a side sheet. A deep link to a page that
 * covers it (a full sheet) renders that page without loading or starting the
 * game; the office starts the first time it is needed and then stays.
 *
 * While covered the office is paused (no drawing) and `inert` (no focus, no
 * keyboard, hidden from assistive technology). Agent runs and the workforce
 * services do not live here and are never paused by this.
 *
 * It has its own error boundary: if the office fails, every page still works,
 * and a failing page never reaches the office.
 */
export function OfficeHost({ mode, coverLeft }: { mode: OfficeMode; coverLeft: number | null }) {
  const [needed, setNeeded] = useState(mode !== 'covered');
  if (!needed && mode !== 'covered') setNeeded(true);
  const covered = mode === 'covered';

  return (
    <div
      className="absolute inset-0 overflow-y-auto lg:overflow-hidden"
      inert={covered}
      data-office-host={mode}
    >
      {needed ? (
        <ErrorBoundary title="The office view crashed">
          <OfficePage
            paused={covered}
            coverLeft={mode === 'beside' ? coverLeft : null}
            current={mode === 'shown'}
          />
        </ErrorBoundary>
      ) : (
        <div className="h-full bg-office-backdrop" />
      )}
    </div>
  );
}
