# Test matrix (release checklist)

Unit and integration tests run on every change. This matrix is what to walk through before publishing a release, on a real machine. Each row says what to check and where the steps are. "Auto" means a test in `tests/` already covers the logic; the manual step confirms the real browser.

Mark each cell with the Chrome version and the date, or with a finding.

## Environments

| Environment                         | Why it matters                                | What to do                                                                        |
| ----------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------- |
| Current stable Chrome (Windows)     | The supported target                          | Run every area below once                                                         |
| An older Chrome, 115                | Oldest version with scroll-driven parallax    | Pages draw correctly; the background is still, not broken                         |
| 100% and 150% display scaling (DPI) | Layout and text clarity                       | Dashboard and popup: nothing clipped; the popup fits                              |
| 200% page zoom                      | Dock and layout reflow                        | Manual-testing N20                                                                |
| Reduced motion on                   | Motion is switched off                        | N17 and V-rows in Visual design                                                   |
| Windows high contrast               | Not verified in the sandbox                   | Open each page; every control stays visible and readable. Report what looks wrong |
| Screen reader (NVDA or Narrator)    | Names and landmarks are tested, speech is not | Hardening row H6                                                                  |

## Areas

| Area               | Scenario                                                                           | Auto                                                                | Manual steps                                                  |
| ------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| Tracking           | Switch tabs; minimise; alt-tab; lock the screen; go idle                           | `tracker`, `sync`                                                   | Tracking engine table                                         |
| Multiple windows   | Two windows, different sites; click between them; open a private window            | `multi-window`                                                      | H1                                                            |
| Restart            | Close Chrome with the dashboard open and reopen; leave the worker idle for minutes | `sync` ("browser startup", "very long gap"), `multi-window`         | Tracking engine table (suspension test); H7                   |
| Midnight           | Keep browsing across 00:00                                                         | `sync` ("splits usage across two days"), `timezones`                | H2                                                            |
| Daylight saving    | The day clocks go forward and back                                                 | `timezones` (27 tests)                                              | H3                                                            |
| Clock change       | Change the system date and time while Chrome runs                                  | `maintenance`, `sync`                                               | H4                                                            |
| Storage            | Large history; export; clear; delete everything                                    | `history-data`, `history-page`, `export`, `data-erase`, `retention` | History (Phase 8) tables                                      |
| Goals and limits   | Reach a limit; notifications; remove one                                           | `goals-data`, `goals-page`, `limits`, `notifications`               | Goals and limits tables                                       |
| Focus timer        | Start, pause, resume, stop; close the tab; finish a phase                          | `focus`, `focus-page`, `focus-widget`, `service-worker-focus`       | Focus timer tables                                            |
| Keyboard           | Tab through every page, the popup, and the dialogs                                 | `focus-keeper`, `goals-page`, `styles`                              | H5                                                            |
| Screen reader      | Landmarks, headings, button names, announcements                                   | `popup`, `dashboard`                                                | H6                                                            |
| Install and update | Load unpacked; update without losing data                                          | none (Chrome behaviour)                                             | Distribution tables and Phase 10 "Installing from a download" |

## Before every release

1. Run `npm run format:check`, `npm run lint`, `npm test` (three to five times), and `npm run build`.
2. Check the bundle: the service worker contains no UI code; there is no `fetch`, XHR, WebSocket or beacon except Vite's local preload helper; the permissions are unchanged.
3. Walk the rows above in the environments you can reach, and write down every finding, including the ones that look unimportant.
