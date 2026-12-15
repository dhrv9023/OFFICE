# R5 real-device checklist

**Status: NOT RUN. Pending founder validation.** Nothing in this document has been tested on a physical
phone. R5 was checked in desktop Chrome with emulated viewports and emulated touch only
(`scripts/browser/profile.mjs`, `hud.mjs`, `camera.mjs`), which does not prove real-device behaviour:
no real touch screen, no on-screen keyboard, no notch or home indicator, no Safari, no screen reader.

Fill in the device table, run each step, and mark Pass / Fail / Not tested with a note. An Android phone
is the minimum; add an iPhone if one is available.

## Before you start

1. On the computer: `npm run build`, then `npx vite preview --host` (from PowerShell on `E:\`). Note the
   "Network" address it prints, for example `http://192.168.1.20:4173`.
2. Phone and computer on the same Wi-Fi. Open that address in the phone's browser.
3. The workspace on the phone is its own (data is saved per browser; nothing syncs from the computer).
   AI runs need the provider service on the computer and will not work from the phone: that is expected,
   and the readiness block should say so plainly.
4. To have something to approve without AI: this cannot be created from the phone's UI. Steps 9 and 10
   can only be checked if the workspace has a pending request; otherwise mark them "Not tested (no
   request)" rather than Pass.

| Device | OS version | Browser and version | Screen (portrait) | Tester | Date |
| ------ | ---------- | ------------------- | ----------------- | ------ | ---- |
|        |            |                     |                   |        |      |
|        |            |                     |                   |        |      |

## Steps

| #   | Do this                                                                                                | Expect                                                                                                                                                                     | Android | iPhone | Notes |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------ | ----- |
| 1   | Open the app. Dismiss the welcome dialog                                                               | The office fills the screen under one row: logo, People, Work, Needs you. Nothing is cut off by the notch or the status bar                                                |         |        |       |
| 2   | Drag the office with one finger; pinch in and out                                                      | It pans and zooms in whole steps. The page does not scroll or zoom. No person gets selected by a drag or pinch                                                             |         |        |       |
| 3   | Tap a person in the office                                                                             | A card slides up over the lower part of the office: name, role and department, one status line, three buttons. The office above it is still visible and still drags        |         |        |       |
| 4   | Tap People, type part of a name, tap the person                                                        | The keyboard opens for the search; the list filters; choosing someone closes the list, moves the office to them and shows their card. The person is not hidden by the card |         |        |       |
| 5   | Close the card with its ✕. Open it again                                                               | The office does not jump or zoom when the card closes or opens                                                                                                             |         |        |       |
| 6   | On the card, tap Profile                                                                               | A full-screen profile: one name header, four tabs (Overview, Work, Talk, Settings) all visible without sideways scrolling                                                  |         |        |       |
| 7   | Tap each tab in turn, one-handed (thumb)                                                               | Each tab opens at once and is easy to hit. The address changes (`?tab=`). No tab shows a second name header or a "Back to…" bar                                            |         |        |       |
| 8   | On Work, scroll to the bottom and back. On Talk, scroll the conversation area                          | One smooth scroll per tab; you never get stuck in an inner scrolling box; no sideways scrolling                                                                            |         |        |       |
| 9   | Overview: read the readiness block. Tap one of its buttons (for example "Manage AI access")            | It says plainly whether they can receive AI work and why not. The button opens the matching dialog, which fits the screen and whose buttons are above the home indicator   |         |        |       |
| 10  | Settings → Rename. Change the name, save. Rename back                                                  | The keyboard does not cover the field or the Save button. The header shows the new name at once                                                                            |         |        |       |
| 11  | Close the profile (✕, or the browser's Back)                                                           | Back in the office at the same place and zoom, with the same person's card                                                                                                 |         |        |       |
| 12  | With a request pending: open a task (Work → an open task). Look at the top of the task panel           | A line says a request is waiting, with "Close and review". Tapping it closes the task and opens Approvals. Nothing was approved or rejected by doing so                    |         |        |       |
| 13  | With a request pending: start "Assign a new task" (a form) and look at its top; then cancel            | The same line appears inside the form. Cancel closes only the form                                                                                                         |         |        |       |
| 14  | With the card open, rotate to landscape; then with the profile open; rotate back each time             | Landscape: the card sits at the right of the office and the person stays in view. Nothing overflows; the profile keeps its tab. Rotating back restores the portrait layout |         |        |       |
| 15  | Needs you: open it; if there are updates, dismiss one                                                  | Decisions and problems first, updates below. Dismissing an update does not remove any request                                                                              |         |        |       |
| 16  | Walk with the on-screen pad (hold a direction)                                                         | The founder walks; the camera follows again. The pad does not trigger drags                                                                                                |         |        |       |
| 17  | Accessibility, if supported: turn on TalkBack / VoiceOver. Move through the HUD, the card and the tabs | Every control is announced with a meaningful name (People, Work, "Needs you: …", "Open …'s profile", tab names). The readiness block is announced as "Readiness"           |         |        |       |
| 18  | Accessibility: increase the system font size one or two steps; reload                                  | Text grows; the HUD row and the tabs still fit or wrap without overlapping                                                                                                 |         |        |       |
| 19  | External keyboard, if you have one: Tab through the HUD; open People; Escape                           | Focus is visible; Escape closes only the top layer; focus returns to the button that opened it                                                                             |         |        |       |
| 20  | Leave the tab for a minute (switch apps), come back                                                    | The office resumes; nothing is lost; no error screen                                                                                                                       |         |        |       |

## What to report back

- Any step that failed, with the device, a screenshot and what you did just before.
- Anything that felt cramped or hard to reach with one thumb (which control, which screen).
- Whether the bottom card covers too much of the office on your phone.
- Frame smoothness while walking and dragging (this also informs open issue #20).
