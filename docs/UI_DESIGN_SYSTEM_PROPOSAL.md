# UI design system proposal

For review. It **extends the current tokens** in [styles/index.css](../src/styles/index.css) and the
primitives in `src/components/`; it does not replace them.

## 1. Direction

**A warm studio, not a control room.** The office supplies colour and character; the interface
stays quiet: flat surfaces, generous space, one accent. Avoid gradients, glows, glass effects,
card grids and decorative motion.

## 2. Colour

Keep the graphite neutrals and the amber taken from the office walls. Contrast ratios were
computed from the current values.

| Pair                          | Ratio       | Use                                                 |
| ----------------------------- | ----------- | --------------------------------------------------- |
| Text on surface, dark / light | 15.7 / 17.5 | Body                                                |
| Muted text, dark / light      | 7.0 / 7.4   | Secondary                                           |
| Subtle text, dark / light     | 4.7 / 5.2   | Metadata only, never smaller than 12px              |
| Ink on amber button           | 9.0         | Primary action                                      |
| `accent-strong` on white      | 5.2         | Amber-coloured text in light theme                  |
| **`accent` on white**         | **2.0**     | Fill only. Never text or a lone icon in light theme |
| `line-strong` on its surface  | 1.4–1.5     | Decorative dividers only                            |

Changes proposed:

- Add `line-control` at 3:1 or better for any control whose border is its only boundary.
- Default theme follows the system, with the current manual choice kept. (Today: dark.)
- One primary (amber) action per surface.
- Meaning colours are reserved: amber _needs you_, green _done_, orange _blocked_, red _failed_,
  blue _information_, grey _unavailable_. Each is paired with an icon or shape and a word.
- Department colours identify people and rooms only, never status. Management's colour equals the
  accent and the QA colour is near the danger red, so never rely on either alone.

The office art keeps its own palette in both themes.

## 3. Typography

Keep self-hosted **Inter Variable** and the existing scale.

| Role                 | Size / line     |
| -------------------- | --------------- |
| Sheet title          | 20/28, semibold |
| Section title, names | 15/24, semibold |
| Body and controls    | 14/22           |
| Metadata             | 13/20           |
| Badges, keys         | 12/16 (minimum) |

- On touch devices inputs use 16px so iOS does not zoom on focus.
- No display face and no pixel font for interface text; the pixel identity lives in the art and
  portraits.
- Sentence case everywhere. Numbers use tabular figures.
- In-canvas labels: raise name tags and room labels for legibility (room names are currently dark
  text at 42% opacity, 9px before zoom).

Plain words in the interface:

| Now              | Proposed             |
| ---------------- | -------------------- |
| Run              | Work session         |
| Execution log    | What they did        |
| Workforce        | People               |
| Grants           | Permissions          |
| Objective / plan | Goal and assignments |

Code, domain types and URLs keep their names.

## 4. Space, shape, depth

- 4px grid: 4, 8, 12, 16, 24, 32, 48.
- Sheet padding 20px desktop, 16px phone.
- Radius as today: 4 badges, 6 controls, 8 rows, 12 cards, 16 sheets and dialogs.
- Depth: one shadow for anything floating over the office, plus a solid border. No backdrop blur
  over the canvas (it costs compositing on every animated frame).
- Separate with space and hairlines; avoid boxes inside boxes.

Layer order: office → edge markers → HUD → card or side sheet → full sheet → dialog → toast →
blocking overlay. Define these as named tokens instead of the current mix of `z-30` to `z-[70]`.

## 5. Iconography

Keep **Lucide**, 16px in controls and 20px in the HUD, 1.9 stroke. In-world markers stay
hand-drawn pixel icons, with the same shapes mirrored in the interface so one meaning has one
silhouette. No emoji. Icon-only controls always have a name; HUD controls also show a text label
at widths that allow it.

## 6. Components

| Component                                                   | State                    | Standard                                                                                                             |
| ----------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Button, IconButton                                          | Exists                   | Add a touch size: 44×44 minimum on coarse pointers. Zoom buttons are 28px today                                      |
| Dialog                                                      | Exists                   | Confirmations and short forms only                                                                                   |
| SideSheet / BottomSheet                                     | **New**                  | One component, two presentations. Escape closes; non-modal beside the office on desktop; focus returns to the opener |
| FullSheet                                                   | **New**                  | Modal; uses `useModalFocus`; pauses the office                                                                       |
| HudButton                                                   | **New**                  | Solid surface, label plus icon, optional count                                                                       |
| EmployeeCard                                                | **New**                  | Portrait, status line, three actions maximum                                                                         |
| StatusMark                                                  | Extend `StatusIndicator` | One mapping shared by roster, card, profile and sprites                                                              |
| AttentionItem                                               | **New**                  | Who, what, since when, one action to open                                                                            |
| Tabs, Field, Badge, Avatar, EmptyState, Toast, DropdownMenu | Exists                   | Reuse unchanged                                                                                                      |

Rules:

- One header per sheet: title, optional back, close. Never two stacked back bars.
- Disabled actions say why in visible text.
- Empty states offer the next action.
- Lists over cards; numbers only where they lead to an action.

## 7. Motion

| Case             | Duration            | Curve                                     |
| ---------------- | ------------------- | ----------------------------------------- |
| Hover, press     | 120–150ms           | ease-out                                  |
| Card in          | 160–180ms           | ease-out, small rise                      |
| Sheet in / out   | 220ms / 160ms       | `cubic-bezier(0.2, 0.8, 0.2, 1)`          |
| Camera to person | 300–450ms           | ease-in-out; instant under reduced motion |
| Entrance         | Under 2s, skippable |                                           |

- Motion explains a change or marks real activity. Nothing loops to look busy.
- At most one attention animation on screen at a time.
- Animate only transform and opacity in the interface.
- Reduced motion removes movement in both the interface and the office, applied live.

## 8. Office presentation

- Keep the procedural isometric art, tile size, characters and portraits.
- Improve legibility before adding decoration: name tags for people on screen at zoom 2 and above,
  a stronger selection ring, clearer status markers sized for zoom 1 on phones.
- A reception guide character built with the existing character system, visibly distinct from
  employees and never given a work status.
- Possible later: walking to meetings. It needs pathfinding and must only show real state changes.
- No wandering that could be mistaken for work.

## 9. Responsive behaviour

| Width                          | Office      | Panels                                        | HUD                                 |
| ------------------------------ | ----------- | --------------------------------------------- | ----------------------------------- |
| ≥ 1280                         | Full window | Side sheet 420px                              | Labels shown                        |
| 768–1279                       | Full window | Side sheet 360px, or bottom sheet in portrait | Labels shown                        |
| < 768 portrait                 | Full window | Bottom sheet with peek, half and full heights | Icons with short labels; bottom bar |
| Short landscape (< 500px tall) | Full window | Narrow side sheet                             | Icons only                          |

Use `100dvh` and safe-area insets. Choose touch behaviour by pointer type, not width. Default zoom
stays width-based.

## 10. Accessibility floor

- Every office action is available from a list or sheet; the canvas is never the only way.
- Visible focus, keyboard order following the visual order, Escape closes the top layer.
- Status changes that need action are announced politely.
- WCAG AA contrast for text; 3:1 for control boundaries and meaningful icons.
- 200% zoom and large text without loss.
