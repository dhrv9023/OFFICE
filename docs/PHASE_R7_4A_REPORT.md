# R7.4A report: off-screen attention indicators, architecture and design gate

Date 2026-12-13. Investigation and proposal only: no product source, test, configuration or dependency
was changed, and no test or browser suite was run. Findings marked **verified** were read in source;
**computed** means a scratch script ran the real layout and camera functions; **proposal** is not built.

## Summary

- **Recommended:** option B, a small set of real buttons over the canvas, positioned from a typed
  snapshot the scene emits only when something moved. Positions are written straight to the elements, so
  a moving camera causes no React renders.
- **Why not draw them in Phaser:** the canvas is hidden from assistive technology, is not rendered at
  device resolution (small names would be blurry on phones), and does not know where the buttons already
  lying over it are.
- **States that qualify:** Run failed, Needs your approval, Blocked. Nothing else.
- **The need is real (computed):** at the default camera, 3 of the 5 employees are out of view at 1440
  and at 390, and all 5 on a phone held sideways.
- **Found on the way:** the office marker for an expired request can lag the React lists by up to about
  60 s, so R7.3's "all surfaces agree" had an exception I did not report (§9.1). It needs your decision.

## 1. Current architecture (verified)

| Concern                     | Where                                                                                        | What it does                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Activity rule (R7.1)        | `domain/rules/employeeActivity.ts`, `deriveWorkforceActivity`                                | The only status authority. One pass over the records for everyone                                                  |
| Office payload (R7.2)       | `bridge/officeViewModel.ts`, `officeActivity`, `buildOfficeViewModel`, `sameOfficeViewModel` | `OfficeEmployee.activity = { indicator, executing }`. An employee without a desk is skipped and has no sprite      |
| Built by                    | `features/office/OfficePage.tsx`, `useMemo` + `setView`                                      | Rebuilt on record changes; pushed only when the diff differs                                                       |
| React lists (R7.3)          | `features/common/workforceActivity.ts`, `useWorkforceActivity.ts`                            | Shared memo; also re-derives at a request's expiry                                                                 |
| Sprites                     | `game/scenes/OfficeScene.ts`, `applyViewModel`; `game/entities/EmployeeSprite.ts`            | `Map<EmployeeId, EmployeeSprite>`; re-created when the seat changes (a meeting), destroyed when the person is gone |
| Bridge, app → game          | `GameHandle` in `game/createGame.ts`                                                         | `setViewModel`, `focusEmployee`, `setViewportInset`, `setPaused`, …                                                |
| Bridge, game → app          | `GameEvents` in `bridge/gameEvents.ts`, `createEventBus`                                     | Typed events; one bus per game, cleared on teardown                                                                |
| DOM already over the canvas | `features/office/OfficeCanvas.tsx`                                                           | Room chip, camera buttons, New work, hint, touch pad, first-visit dialog                                           |

Layer rules that hold today: the game imports no stores, commands or services; it receives the view model
and emits events. Employees cannot be hired or removed by any command; the roster changes only when a
workspace is imported or reset. The layout has **5 desks**.

## 2. Camera and bridge lifecycle (verified)

- **Final position.** One camera, integer zoom 1–3. Phaser applies follow and pan in the camera's
  `preRender`, which runs _after_ the scene's `update`. Code in `update` therefore sees the previous
  frame's position; the scene's `RENDER` event is the first point where it is final.
- **What moves it.** Following the founder (eased), drag (`panBy`), wheel, pinch and buttons (`zoomAt`,
  `zoomBy`), `focusEmployee` (420 ms glide, instant with reduced motion), `recenter`, resize (`onResize`)
  and side-sheet cover (`setViewportInset`). There is no single "camera moved" event. Phaser's
  `FOLLOW_UPDATE` fires every frame while following, even when still.
- **Visible area.** Canvas width minus `insetRight`. The bottom card on phones is **not** reported to the
  camera.
- **Focus path.** People and the launch notice call `uiStore.requestEmployeeFocus`; `OfficePage`'s
  `findEmployee` then selects the person, opens their card and calls `focusEmployee`.
- **Pause.** Under a full sheet the loop sleeps and the office is `inert`. Beside a side sheet it runs.
- **Teardown.** `OfficeCanvas` clears the bus and destroys the game; `cleanUp` removes the scene's
  listeners. "Try again" creates a new game and bus.
- **Resolution.** `Scale.RESIZE` sizes the canvas in CSS pixels; nothing in the project, or in Phaser
  3.90's scale manager or config, applies the device pixel ratio.
- **Reduced motion** is read when the game is created.

### Who is out of view (computed)

The real desks, `cameraBounds` and clamping, with the founder at the start position. "Out of view" uses the
rule proposed in §5.2. `*` is the default zoom. Frame sizes are derived from the CSS and earlier screenshots.

| Viewport (office frame, covered) | Zoom 1  | Zoom 2       | Zoom 3 |
| -------------------------------- | ------- | ------------ | ------ |
| 1440 (1071 × 843)                | 1 of 5  | **3 of 5\*** | 4 of 5 |
| 1440 + side sheet (289 covered)  | 2       | **3\***      | 5      |
| 1024 (656 × 660)                 | **3\*** | 4            | 5      |
| 768 (768 × 634)                  | 3       | **4\***      | 5      |
| 430 and 390 portrait             | **3\*** | 5            | 5      |
| 844 × 390 landscape (844 × 360)  | 2       | **5\***      | 5      |

The existing `focusEmployee` was also checked for every desk and meeting chair at zoom 2 and 3: the person
and their marker end up in view in every configuration above, including beside sheets. No camera change
is needed.

## 3. Options compared

|                         | A. Phaser overlay scene                                                | B. DOM buttons from a snapshot                         | C. Existing Phaser layer                                           |
| ----------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| World position          | `EmployeeSprite.sprite` x, y                                           | same, read in the scene                                | same                                                               |
| World → viewport        | scene converts with the camera                                         | scene converts; the event carries canvas pixels        | scene converts, then must undo zoom                                |
| Edge placement          | pure function; DOM overlay rectangles must be sent _into_ Phaser       | pure function beside those overlays, measured in place | as A                                                               |
| Overlap                 | pure function                                                          | same function                                          | same function                                                      |
| Click                   | new interactive objects; must not start a drag or reach people beneath | native button → `findEmployee`                         | competes with sprites and gestures in one scene                    |
| Updates                 | `RENDER` with a change check                                           | same check, then one event                             | same check                                                         |
| Zoom, resize            | second scene keeps its own zoom of 1                                   | unaffected by zoom                                     | scroll factor 0 still zooms, so every object needs counter-scaling |
| Teardown                | second scene to launch, order and destroy                              | React unmount plus the existing `bus.clear()`          | part of the scene                                                  |
| Names                   | about 11 px text on a CSS-pixel canvas, enlarged 3× on many phones     | crisp                                                  | blurry and zoomed                                                  |
| Keyboard, screen reader | none: the canvas host is `aria-hidden`; needs a parallel DOM           | native                                                 | none                                                               |
| Moving cost             | texture and quad updates                                               | up to 6 transforms per drawn frame                     | as A                                                               |
| Larger workforce        | fine                                                                   | fine (capped)                                          | fine                                                               |
| Tests                   | debug handle and synthetic canvas clicks                               | ordinary DOM queries plus the debug handle             | as A                                                               |

Variant considered for B: snapping positions to steps and re-rendering through React state. Simpler, but
the buttons jump visibly and renders grow with speed. Not recommended.

## 4. Recommendation: option B

```
R7.1 rule → office view model (+ trackOffscreen) → OfficeScene
   RENDER: did the camera, size, cover or view model change?  no → stop
   yes → who is tracked and out of view, in canvas pixels
   → bus 'attention.offscreen' → placeIndicators (pure) → buttons over the canvas
   → findEmployee → focusEmployee (existing)
```

**Justification for DOM over the canvas**, which the brief asks for explicitly:

1. It does not duplicate employee rendering: a button exists only while a person who needs you is _not_
   drawn on screen.
2. It is the pattern `OfficeCanvas` already uses for its controls.
3. The obstacles to avoid are DOM elements. Phaser would need their rectangles fed to it.
4. Names, 44 px targets, focus and labels come free and would need a second, hidden DOM in A or C.

**Two earlier statements this changes.** The R7.0 audit suggested Phaser markers; the resolution and overlay
findings above are why I no longer do. The blueprint (§1) says Phaser need not stream positions to React.
This adds a narrow exception: only tracked people, only while out of view, only when something moved.

**Boundaries kept.** Status is decided once, by R7.1. The bridge turns the indicator into `trackOffscreen`.
Phaser receives that flag and reports geometry. React takes the name and state from the view model it
already holds, and calculates no status.

**On "no polling".** The scene adds one listener to Phaser's existing `RENDER` event. It returns at once when
nobody is tracked; otherwise it compares scroll, zoom, size and cover with the last values and stops if they
are equal. That is a per-frame comparison, not per-frame work, and it adds no timer. Hooking each place that
moves the camera instead would still miss the eased follow, whose own event fires every frame.

## 5. Visual and interaction specification (proposal)

### 5.1 Which states

| State                                                 | Indicator | Reason                                     |
| ----------------------------------------------------- | --------- | ------------------------------------------ |
| Run failed, Needs your approval, Blocked              | yes       | the founder has something to decide or fix |
| Working, Suspended, In a meeting, Assigned, Available | no        | nothing is being asked; People shows them  |

These are the top three of the approved order, so someone who qualifies always has one of them as primary.
One person, one indicator, showing that primary state. Seen or resolved failures do not qualify (R7.1).

### 5.2 In view or not

A person is **in view** when both their body (the point the camera centres on) and their marker are inside the
uncovered part of the canvas. If the marker is cut off, their state cannot be read, so the indicator stays.
When both are inside, it goes. There is no timer and no fade.

### 5.3 Appearance

- A pill: **state icon, first name, arrow**. 32 px high with a mouse, 44 px on touch, about 112 px wide at most;
  long names are truncated.
- The first name is always visible, so you know who you will jump to before choosing, including on touch.
- Icons match the office marker: red cross, amber hourglass, orange exclamation. Colour never stands alone.
- Hover and keyboard focus show the full name and the R7.3 words ("Sarah Chen · Run failed").
- The arrow points at the person's true direction, even when the pill had to shift along the edge.
- Size does not change with office zoom.

### 5.4 Placement, overlap and overflow

1. Start where the line from the middle of the visible area to the person meets the edge (8 px margin).
2. Place in priority order, then by name. If the spot is taken by another pill or a control, take the nearest
   free spot **along the perimeter**, continuing round the corner.
3. Reserved: room chip, camera buttons, New work, hint and touch pad, measured when they change size, not per
   frame.
4. At most 6. Beyond that, or with no free spot, the rest become one text chip, "+2 more".

Room available, from a scratch prototype of these rules (computed, with approximate control sizes; pills that
fit if everyone were on that one side):

| Viewport                  | Left | Right | Top | Bottom |
| ------------------------- | ---- | ----- | --- | ------ |
| 1440                      | 18   | 17    | 5   | 4      |
| 1024                      | 13   | 11    | 2   | 2      |
| 768                       | 6    | 9     | 3   | 1      |
| 390 portrait              | 4    | 6     | 0   | 0      |
| 844 × 390 landscape       | 2    | 3     | 3   | 2      |
| Landscape + employee card | 2    | 2     | 1   | 0      |

On a phone the top and bottom are full of controls, which is why pills must be able to go round the corner.
All five employees fit in every row. "+N more" cannot occur with today's five desks, so it is plain text;
Needs you and People already list everyone.

### 5.5 Interaction

| Case                                                                     | Behaviour                                                                           |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Click, tap, Enter, Space                                                 | Exactly what choosing them in People does: select, open the card, move the camera   |
| Keyboard order                                                           | After the camera buttons, in priority order; never takes focus by itself            |
| The focused pill disappears (you chose it, or it resolved)               | Focus moves to the office area, never lost to the page                              |
| State changes while off screen                                           | Icon, name order and label update; the pill goes when the state no longer qualifies |
| Side sheet beside the office                                             | Placed in the uncovered part                                                        |
| Less than 192 px uncovered, first-visit dialog, office loading or failed | Hidden (the limit the camera buttons already use)                                   |
| Bottom employee card on a phone                                          | Hidden while it is open; they return when it closes                                 |
| Full sheet                                                               | Office is covered and `inert`, as today                                             |
| Dragging from the canvas across a pill                                   | Same as across New work today; releasing there does not press it                    |

### 5.6 Motion

Pills track the camera and otherwise do not move: no pulse, bounce or fade. With reduced motion the camera jump
is already instant, so pills simply appear or go.

## 6. Performance and accessibility

**Performance.**

- Nobody tracked (the usual case): one empty check per drawn frame, no events, no DOM.
- Tracked, camera still: one comparison per frame, no events.
- Camera moving: at most one event per drawn frame and up to 6 `transform` writes. React renders only when the
  set of people, their state or "+N" changes.
- Runs are not read again: the flag comes from the view model that already exists.
- The placement prototype took 1.4 µs for 5 people, 1.5 for 24, 1.7 for 100 and 2.7 for 300 (synthetic, this
  machine, Node; the cap keeps it flat).

**Test scale: 5, 24 and 100.** Five is what the product can show now. 24 is about five per department. 100 is a
stress case for the pure functions only, as the layout has no desks for it and the office art would have to change
first.

**Accessibility.** Buttons sit in a group named "People off screen who need you". Each is named like a People row:
"Sarah Chen, UI/UX Designer. Run failed. Show in the office". Moving the camera is not announced, since a live
region would speak while walking. Needs you and People remain the complete equivalent without the canvas.

## 7. Implementation breakdown for R7.4 (after approval)

| Step | File                                                 | Change                                                                                                             |
| ---- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | `bridge/officeViewModel.ts`                          | `trackOffscreen` on `OfficeEmployee`, derived from `indicator` (so the existing diff covers it). Sprites ignore it |
| 2    | `bridge/gameEvents.ts`                               | `'attention.offscreen': { width, height, people: { employeeId, x, y }[] }`                                         |
| 3    | `game/world/offscreen.ts` (new)                      | pure: world → canvas point, and the in-view rule                                                                   |
| 4    | `game/scenes/OfficeScene.ts`                         | one `RENDER` listener with the change check; removed in `cleanUp`; off-screen ids in the dev-only debug state      |
| 5    | `features/office/offscreenLayout.ts` (new)           | pure: edge, perimeter search, reserved areas, cap, arrow angle                                                     |
| 6    | `features/office/OffscreenIndicators.tsx` (new)      | the buttons; positions written through refs; focus hand-back                                                       |
| 7    | `features/office/OfficeCanvas.tsx`, `OfficePage.tsx` | mount it, mark the reserved overlays, pass `findEmployee`                                                          |
| 8    | `scripts/browser/offscreen.mjs` (new), `run.mjs`     | browser test                                                                                                       |
| 9    | only if you approve §9.1                             | office view model reads the shared R7.3 activity                                                                   |

No dependency, store, schema, runtime or domain change. Steps 1–3 and 5 come first with their unit tests. Rollback
is removing step 7's mount.

## 8. Test plan and acceptance criteria

**Unit and React (Vitest)**

| Area         | Cases                                                                                             | Accept                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| In-view rule | body and marker 1 px inside and outside each of the four edges; with side cover; zoom 1, 2, 3     | exact at each boundary                                                    |
| Projection   | agrees with `scrollForZoomAt` and the camera's own formula                                        | within 1 px                                                               |
| Placement    | all directions, corners, same edge, reserved areas, too little room, cap, 5 / 24 / 100 people     | no overlap, all inside the frame, deterministic, each person at most once |
| Eligibility  | all 8 states; seen and resolved failures; request before, at and after expiry                     | only the three states                                                     |
| Component    | icon, name and label per state; choose → that person's id; removal; focus hand-back; hidden cases | right employee every time                                                 |
| Renders      | 100 position-only events                                                                          | 0 React commits                                                           |

**Browser (`offscreen.mjs`, existing conventions, dev state handle)**

| Scenario                                                               | Accept                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| For every employee: buttons equal tracked people out of view, at rest  | sets identical                                                           |
| Drag, wheel, buttons, walking, recenter, window resize, phone rotation | sets identical and each arrow within 5° of the true direction once still |
| Several on one edge; controls present                                  | no pill overlaps another or a control                                    |
| Failed, approval, blocked set and cleared while off screen             | updates on the next drawn frame after the view model changes             |
| Failure resolved; request expired; workspace reset                     | indicator gone                                                           |
| Click, tap and Enter on each                                           | camera ends with that person in view, their card open, their pill gone   |
| Camera still for 5 s with pills shown                                  | 0 events                                                                 |
| 3 s drag                                                               | 0 added or removed elements while the set is unchanged                   |
| Reduced motion                                                         | jump instant; no CSS animation on pills                                  |
| 10 teardown and re-creation cycles                                     | no growth in listeners, nodes or WebGL contexts                          |
| 1440, 1024, 768, 430, 390 and landscape                                | no overflow; 44 px touch targets                                         |

**Regression:** `camera`, `hud`, `profile`, `sheets`, `office-lifecycle` and `office-activity` unchanged, then the full
suite once for sign-off. **Performance:** `perf.mjs`, same session, alternating with an R7.3 build kept beforehand, four
pairs: median idle and walking busy within 1.5 points on desktop and 3 on the 4× phone profile, with no listener or node
growth. Plus one same-session measurement with three pills showing, still and while walking.

## 9. Risks, questions and decisions

### 9.1 Correction to R7.3: the office marker can lag on expiry

The lists re-derive when a request reaches `expiresAt` (at the next render). `OfficePage` derives its own copy inside a
`useMemo` that changes only with the records, so the hourglass can stay until the runtime's 60 s sweep while People already
says "Available". I found this by reading the code; I have not reproduced it. R7.3 reported that all surfaces agree; that is
true except in this window, and I should have listed it. Off-screen indicators would inherit the same lag.

**Proposed fix:** build the office view model from the shared activity. It also removes a duplicate derivation. It touches the
R7.2 bridge, not sprite meaning or the R7.1 rule, so it needs your approval. With no render at all, the sweep is still the
backstop.

### 9.2 Decisions needed

| #   | Decision                        | Recommendation                                   |
| --- | ------------------------------- | ------------------------------------------------ |
| 1   | Rendering approach              | Option B                                         |
| 2   | States                          | Run failed, Needs your approval, Blocked         |
| 3   | What choosing one does          | Same as People: card and camera, not camera only |
| 4   | Marker cut off at the edge      | Counts as out of view                            |
| 5   | Phone with the bottom card open | Hide pills until it closes                       |
| 6   | Fix §9.1 within R7.4            | Yes, as its own first step with its own test     |

### 9.3 Risks

| Risk                                                                         | Mitigation                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A pill flickers when someone sits exactly on the edge while the camera eases | Measure first; add a small dead band only if seen                                                                                                                               |
| A pill hops to another side when its spot is taken while moving              | Placement is deterministic; the arrow stays true. Judge on the first build                                                                                                      |
| Pills cover people at the edge on phones                                     | At most 6, only for people who need you; check at 390 with three shown                                                                                                          |
| "Blocked" here can have no match in Needs you                                | Existing difference: Needs you lists blocked _tasks_, while R7.1 also counts an assignment blocked by failed earlier work. The pill will make it more visible. Not changed here |
| Someone without a desk                                                       | Never had a sprite, so no pill; Needs you still lists their items                                                                                                               |
| Emulation is not a device                                                    | Add pills to the pending real-device session                                                                                                                                    |

## 10. Git state

|                 | Before                                      | After                                 |
| --------------- | ------------------------------------------- | ------------------------------------- |
| Branch, HEAD    | `master`, `0a8daed`                         | same                                  |
| Staged, stashes | 0, 0                                        | same                                  |
| Changed paths   | 162 (63 modified, 11 deleted, 88 untracked) | 163: this report is the only addition |

The scratch scripts (`sim.mjs`, `place.mjs`) are outside the repository and imported its source read-only.

**Stopped here.** R7.4 has not been started; it waits for the decisions in §9.2.
