# UI redesign roadmap

A proposed order. Each phase needs your approval before it starts, ships on its own, and leaves
the app usable. Size is relative: **S** a few focused changes, **M** a feature area, **L** a
structural change with wide test impact. These are not time estimates.

## 0. Rules for every phase

- Business changes go through existing commands. No schema or backend execution changes.
- Phaser learns nothing about stores or storage.
- Existing URLs and capabilities keep working.
- `npm run check` and the build pass; the performance probes show no regression.
- Keyboard, 390px and light and dark are checked.

## 1. Sequence

```
R0 decisions → R1 foundations → R2 persistent office → R3 camera and touch
                                        └→ R4 HUD and attention → R5 people
                                                                 → R6 delegation → R7 monitoring
                                        R3 + R4 → R8 onboarding → R9 quality and devices
```

## 2. Phases

### R0: Decisions (S)

Answer the five questions in [blueprint §11](UI_UX_BLUEPRINT.md#11-decisions-needed-from-you).
Agree the budgets in [performance §6](UI_PERFORMANCE_STRATEGY.md#6-proposed-budgets).

**Done when:** answers are written down.

### R1: Safety net and cheap fixes (S)

- Repair or retire the outdated browser scripts (open issue #10), so there is a regression baseline.
- Commit the performance probes.
- Disable unused FX pipelines and audio; add a frame cap; make selectors on the office narrower.

**Depends on:** R0. **Risks:** a 30fps cap may feel worse while walking; compare by eye.
**Done when:** live textures ≤ 40 MB desktop; idle busy within budget; audio listeners no longer
accumulate; office screenshots match.

### R2: Persistent office and sheet routing (L, highest risk)

- Mount `OfficeCanvas` once in the shell; routes render as sheets above it.
- Add SideSheet and FullSheet; add `setPaused` and a camera inset to `GameHandle`.
- Keep the sidebar temporarily, so only the structure changes.

**Depends on:** R1.
**Risks:** keyboard focus between office and sheets; body scroll lock; modal dialogs over sheets;
office failure must not take sheets down (separate error boundaries); tests that render the app or its routes, and the 606-line office page test, will need updating; Phaser now loads for deep
links to any page unless deferred.
**Done when:** every URL opens the right sheet on reload; founder position survives navigation;
30 open/close cycles create no new WebGL context or listener; the office is paused behind full
sheets; all capabilities reachable as before.

### R3: Camera and pointer input (M)

- Drag to pan, wheel and pinch zoom, move camera to a person, recentre.
- Walk pad optional. Tap-to-walk only if wanted: it needs pathfinding, so treat it separately.

**Depends on:** R2. **Risks:** drag versus tap thresholds; conflicts with page and sheet gestures.
**Done when:** any employee is reachable on a phone without walking; tapping never fires after a
drag; whole-step zoom stays crisp.

### R4: HUD, "Needs you", remove the sidebar (M)

- Four HUD controls, People list, attention tray, office as `/`.
- Retire sidebar, top bar and dashboard landing **only after the parity checklist passes**.

**Depends on:** R2; R3 for camera-to-person.
**Risks:** losing a path that only the sidebar or dashboard offered; hiding approvals.
**Done when:** a written route-by-route and action-by-action checklist passes; a pending approval is
visible from any state within one click; dashboard figures that drive action are available.

### R5: Employee card and profile (M)

- Card, four-tab profile, one readiness block, one header.

**Depends on:** R4. Reuses existing dialogs and panels.
**Done when:** every action in today's inspector exists; no double back bar; phone profile is usable
with one hand.

### R6: Delegation flow (M to L)

- Five-step "New work" over the existing plan commands.

**Depends on:** R4.
**Risks:** weakening review. Launch stays explicit and shows readiness, permissions and approvals.
The coordinator needs a configured employee, so the manual path must be first-class.
**Done when:** an objective can go from the office to launch without visiting another page; abandoning
creates no project; domain validation errors appear in place; existing coordination tests pass.

### R7: Monitoring and review (M)

- Status mapping, failed marker, edge indicators, deliverable reading view.

**Depends on:** R5, R6.
**Risks:** an indicator that implies work not happening. Every marker must trace to a record.
**Done when:** each state in [blueprint §7](UI_UX_BLUEPRINT.md#one-status-language-in-the-office-and-the-interface)
has a test from records to sprite; failed ad-hoc runs are visible; claim and evidence stay separate.

### R8: Entrance, onboarding, tutorial (M)

**Depends on:** R3, R4; approved legal text; company-name decision.
**Risks:** blocking existing users; implying capabilities that do not exist.
**Done when:** new workspaces see it once, existing ones never; it can be completed by keyboard;
skipping AI setup leaves a working office and says what is missing.

### R9: Adaptive quality, polish, real devices (M)

- Quality setting and detection, live reduced motion, code splitting, board performance.
- Test on the device list in [performance §7](UI_PERFORMANCE_STRATEGY.md#7-testing-method).

**Depends on:** R2 onwards.
**Done when:** budgets are met on named devices, with results recorded, including failures.

## 3. Top risks

| Risk                                                  | Impact         | Mitigation                                                                      |
| ----------------------------------------------------- | -------------- | ------------------------------------------------------------------------------- |
| Persistent canvas breaks focus, dialogs or tests      | High           | R2 changes structure only; sidebar stays until R4                               |
| Retention persists after R2 (cause only probable)     | Medium         | One game per session limits it; verify with heap snapshots                      |
| Features lost with the sidebar and dashboard          | High           | Parity checklist gates removal                                                  |
| Office as the only interface hurts accessibility      | High           | Lists and sheets cover every action; test without the canvas                    |
| Onboarding implies hosted accounts or background work | High (trust)   | State both limits plainly                                                       |
| Phone expectations without sync or AI                 | High (product) | Decide scope in R0; hosted backend is G4 and later                              |
| UI work overlaps cloud work                           | Medium         | The handoff puts UI before G4; keep UI changes out of `server/` and `supabase/` |

## 4. Suggested first step

Approve **R1** alone. It is small, reversible, measurable, and improves the current app even if the
redesign changes direction.
