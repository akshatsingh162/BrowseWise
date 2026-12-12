# Hardening (Phase 12)

What was made safer or more robust, the guarantee each change gives, how each is tested, and what could not be verified here. Nothing in this phase adds a feature, a permission, or a network request.

## The guarantees

| Area                                                  | Guarantee                                                                                                                                                                                                                                                                                                                                                                            | Where                                                                      | Tested by                                                                                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A stuck task cannot freeze the worker                 | Every worker task runs in a queue with a 20 s limit. A task that never answers is given up on, the person gets "BrowseWise took too long to respond. Please try again.", and the next task runs. A task that fails after it was given up on never becomes an unhandled rejection. Expected errors (a focus command that is not allowed) are answered but are not reported as faults. | `src/background/task-queue.js`, used for everything in `service-worker.js` | `task-queue`, `service-worker-hung` (fake timers and a Chrome call that never answers)                                                                             |
| A given-up tracking call cannot corrupt data          | The tracking write checks `shouldWrite()` inside the storage lock before the read and again after it. A call the queue abandoned writes nothing, so it cannot move the checkpoint backwards or count time twice.                                                                                                                                                                     | `addUsage`, `syncTracking`, `trackAndCheckLimits`                          | `usage-repo` (atomic write cases), `sync-abandoned`, `sync-recovery`                                                                                               |
| Usage and checkpoint cannot disagree                  | Usage and the checkpoint (`tracker:state`) are written in one `chrome.storage.local.set`. A failed write loses nothing: the next sync credits the interval, within `MAX_CREDIT_MS`.                                                                                                                                                                                                  | `syncTracking`                                                             | `sync-recovery`, `sync-abandoned`                                                                                                                                  |
| A wrong clock cannot erase years of history           | An automatic prune deletes at most 14 days per run (usage and focus days counted separately), oldest first. Only a change to the retention setting itself lifts the cap; any other settings change does not force a prune.                                                                                                                                                           | `maintenance.js` (`MAX_AUTO_PRUNE_DAYS`), `service-worker.js`              | `maintenance` (cap), `service-worker-erase` (retention-only force)                                                                                                 |
| Daylight saving and time zones lose or double nothing | Across the 23-hour and 25-hour days, half-hour and 45-minute zones, and midnight, every interval is credited exactly once.                                                                                                                                                                                                                                                           | `tests/timezones.test.js`                                                  | 27 tests in real zones (America/New_York, Asia/Kolkata, Pacific/Chatham, Europe/London, UTC), 400-interval invariant sweeps, and end-to-end through `syncTracking` |
| Several windows are counted once                      | Only the active tab of the focused window is credited; a background window is ignored even when its tab is active; switching windows never counts a second twice; a focused private window is not tracked; Chrome losing focus to another program counts nothing.                                                                                                                    | `readBrowserState` in `sync.js`                                            | `multi-window` (8 tests, including a worker restart and a 200-step random focus sweep that checks credited time never exceeds elapsed time)                        |
| Keyboard focus is never lost or hidden                | See "Keyboard and focus" below.                                                                                                                                                                                                                                                                                                                                                      | `focus-keeper.js`, `goals.js`, `dashboard.css`                             | `focus-keeper`, `focus-page`, `focus-widget`, `goals-page`, `styles`                                                                                               |

## Findings that tests alone had missed

These were caught by running the real pages in headless Chromium, and each now has a guard.

1. **"An hour holds at most 60 minutes" was wrong.** On the day clocks go back, the repeated hour is merged into one bucket and can hold 120 minutes. The time logic was right; the UI text was not. `hourlyDescription(hourlyMs)` in `pages/analytics.js` now words the hourly chart's description from the data.
2. **Accessibility (axe-core).** The popup brand is now an `<h1>`; the popup body is a labelled `<main>` (with a busy state while loading); the scrollable popup list is focusable exactly when it scrolls; the dashboard's two corner buttons sit in their own labelled `<nav>`. The scroll fades now have an opacity floor of 0.72, because a header or card can rest mid-fade and its text must stay at least 4.5:1.
3. **The hidden dock looked like a skip link.** The first hidden state moved the dock fully off the window (`translateY(calc(100% + 40px))`), and axe then treated its links as broken skip links. The dock now fades and drops 28 px inside the window, with `pointer-events: none` on its buttons.
4. **The focused control could sit under the dock.** The keyboard sweep found a field scrolled to the bottom edge, directly under a dock button. `html` now has `scroll-padding-top: 88px` and `scroll-padding-bottom: 120px` (the dock is 46 px tall, 20 px from the bottom).
5. **Keyboard focus was lost after removing a goal or limit** and after every timer action (Start, Pause, Resume, Stop) on the Focus page and in the popup. The control that had focus was rebuilt, and focus fell back to the top of the page. Details below.
6. **The danger button was too faint on hover.** Measured on rendered pixels at 3.74:1 (needs 4.5:1). Its text now uses `--bw-danger-text` (`#fca5a5`); the measured worst case is 5.45:1.

## Keyboard and focus

- **Order.** The dock and corner buttons come first, then the page. Every focusable element on every page and in the popup (idle and running) was reached; nothing traps focus.
- **Indicator.** Every stop has a visible ring (a 2 px solid outline from the global `:focus-visible` rule). The ring was also confirmed by pixels: the focused frame differs from the blurred frame all around the control.
- **Dialogs** (Settings and Goals confirmations) open on Cancel, keep Tab and Shift+Tab inside, ignore the 1 to 7 page keys, close on Escape, and return focus to the button that opened them.
- **Not obscured.** Scroll padding keeps a focused control clear of the dock and the corner buttons (WCAG 2.2 "Focus Not Obscured").
- **After a removal (`goals.js`).** Focus moves to the Remove button now in the same place, else the last one, else the list's heading.
- **After a timer action (`src/ui/focus-keeper.js`).** The helper remembers the position of the focused button, waits through the disabled redraws that happen while a command is pending, and focuses the button now in that place as soon as it is enabled. It never takes focus the person has moved elsewhere. A disabled or detached element that an engine still reports as the active one counts as lost focus.
- Removing a single goal or limit has no confirmation dialog (it is one setting, it is announced, and history is untouched). Only "Remove all goals and limits" asks first.

## Contrast, measured on rendered pages

Method: render each page in headless Chromium, make all text transparent, sample the brightest and darkest background pixels under each text run (and under each dock icon), and compare against the worst of them. Thresholds: 4.5:1 for text, 3:1 for large text and icons. Gradient headings are measured at their darkest stop.

| Check                    | Scope                                                                                             | Result                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| axe-core                 | 37 targets: 11 pages and states, 24 scroll positions, popup idle and running                      | 0 violations                                                  |
| Page text and dock icons | 18 page states at several scroll positions, popup idle and running; 869 runs                      | 0 failing. Tightest page text 5.52:1; lowest dock icon 8.16:1 |
| Hover and focus states   | One element per unique interactive class on each of 10 pages and states, in both states; 164 runs | 0 failing after the danger-button fix. Tightest 5.45:1        |

A hidden (faded) dock is skipped in the icon check on purpose: it is not shown until the person scrolls up or presses Tab.

## What could not be verified here

- Real Chrome service-worker suspension and alarm timing. The tests simulate a stopped worker by discarding module state; they do not prove how real Chrome behaves.
- Frame rates on real hardware, and whether the blur ever stutters.
- Windows high contrast and forced colours.
- Screen-reader speech (the structure and names are tested, not what is spoken).
- Real operating-system notifications.
- A stuck worker cannot be reproduced by hand; it is covered only by the fake-timer test.
- Chrome's behaviour when the system clock is changed while the browser runs (the logic is tested; the manual steps are in `docs/manual-testing.md`).

## Known limitations

- Pruning trusts the system clock, now limited to 14 days per automatic run.
- The repeated hour on the day clocks go back is merged into one hourly bucket.
- The focus timer counts clock time; a changed system clock moves it.
- Hover and focus contrast was not measured for chart labels drawn on a canvas, or for system-drawn dropdown lists.
