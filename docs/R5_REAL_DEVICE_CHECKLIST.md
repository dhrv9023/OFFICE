# R5 real-device checklist

**Status: NOT RUN. Pending founder validation.** Nothing in this document has been tested on a physical
phone. R5 was checked in desktop Chrome with emulated viewports and emulated touch only
(`scripts/browser/profile.mjs`, `hud.mjs`, `camera.mjs`), which does not prove real-device behaviour:
no real touch screen, no on-screen keyboard, no notch or home indicator, no Safari, no screen reader.

Fill in the device table, run each step, and mark Pass / Fail / Not tested with a note. An Android phone
is the minimum; add an iPhone if one is available.

## Before you start

_Setup corrected on 2026-12-16. The earlier version opened the app over Wi-Fi at `http://192.168…`. That cannot work: the
app needs browser features that exist only on HTTPS or `localhost`, and it stops at "Your workspace couldn't be opened"
(`POST_R7_MERGE_READINESS.md`, warning 1). This USB setup has not been tried on a phone yet._

**Android phone or tablet, by USB**

1. On the computer: `npm run build`, then `npx vite preview --host 127.0.0.1` (from PowerShell on `E:\`). Leave it running. For steps
   with AI work, also run `npm run provider-service` in a second window.
2. On the device: turn on Developer options and USB debugging, connect the cable, and accept the question it shows.
3. In Chrome on the computer: open `chrome://inspect/#devices`, choose "Port forwarding", add port `4173` to
   `127.0.0.1:4173`, and tick "Enable port forwarding". Keep that page open.
4. In Chrome on the device: open `http://localhost:4173`. The office should appear.

**iPhone or iPad:** this setup does not work there. An HTTPS address is needed; mark it "Not tested" until there is one.

**Data.** The device has its own workspace; nothing syncs from the computer. To have something to review, prepare a workspace on the
computer with at least one pending request, one failed run, one plan and a person who needs you. Export it (Settings), copy the
file to the device and import it there (Settings). Importing **replaces** the workspace on the device. A request expires after 24 hours unless you
changed that, so export shortly before testing. If something could not be prepared, mark its steps "Not tested", not Pass.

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
| 21  | With people who need you outside the view: pan the office slowly, then quickly                         | A button for each of them sits at the edge and follows smoothly. It does not cover the top row or the camera controls                                                      |         |        |       |
| 22  | Tap one of those buttons                                                                               | The office moves to that person and shows their card. Their button disappears while they are in view                                                                       |         |        |       |
| 23  | Approvals: open a pending request, read it, approve it. Reject another if you have one                 | The buttons are easy to hit and above the home indicator. The request leaves the list, and the number on Needs you goes down                                               |         |        |       |
| 24  | Open the failed run (Needs you, or Work → Runs)                                                        | "Why it stopped" and "What you can do" are readable without sideways scrolling. The buttons match the situation                                                            |         |        |       |
| 25  | From that run, open its task, go back, then open its plan, and go back                                 | Each link opens the right page, and Back returns to the run                                                                                                                |         |        |       |
| 26  | Open a finished run with a report, if there is one                                                     | The report is readable; long lines wrap; nothing pushes the page sideways                                                                                                  |         |        |       |
| 27  | Work → New work: go through the steps, then close it without launching                                 | The keyboard does not cover the field you type in. Closing offers to keep a draft or discard it; after Discard, nothing was created                                        |         |        |       |
| 28  | Office → a profile → a run → a task, then press Back (button and swipe) until you are in the office    | Each Back goes one step. No blank page and no step that repeats                                                                                                            |         |        |       |
| 29  | Reload on a run page, on a profile tab, and in the office                                              | The same page or tab returns. Nothing saved is lost                                                                                                                        |         |        |       |
| 30  | Leave the app by opening another website in the same tab, then press Back                              | The app returns and works. It may reload once if AI work was running                                                                                                       |         |        |       |

Steps 21 to 30 were added on 2026-12-16 for R6 and R7.

## What to report back

- Any step that failed, with the device, a screenshot and what you did just before.
- Anything that felt cramped or hard to reach with one thumb (which control, which screen).
- Whether the bottom card covers too much of the office on your phone.
- Frame smoothness while walking and dragging (this also informs open issue #20).
