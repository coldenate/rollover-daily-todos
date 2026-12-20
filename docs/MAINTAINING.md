# Maintaining Rollover Daily Todos

The index widget owns writes and scheduling. The review widget renders a proposed change. Both use the same typed task, destination and result shapes. Keep the plugin ID `rollover-daily-todos` and existing settings, command and powerup IDs stable across releases.

## Develop

Use Node 24. Run `npm ci`, then `npm run dev`. In RemNote’s **Plugins → Build** area, add a local plugin with the URL printed by the server. The default is `http://localhost:4317/`. The server binds to the loopback interface and exposes only the plugin files. Set `PORT` to use another port. Reload the local plugin after changes. Test with disposable content.

For the release build, stop the dev server first. Both commands write to `dist/`.

| Command | Purpose |
| --- | --- |
| `npm run format` | Format code, test files and build scripts. |
| `npm run check-types` | Type-check the host calls, popup and test doubles. |
| `npm test` | Run calendar, scheduler, command, discovery, scale, write, Labs and integration tests. |
| `npm run build` | Run the RemNote SDK validator, compare package and manifest versions, bundle the widgets and verify each file in the ZIP. |
| `npm run test:browser` | Exercise the built widgets across sandboxed iframes with a simulated RemNote parent. Build first. |
| `npm run verify` | Run formatting checks, types, tests, production build and browser checks in order. |

Use `npx playwright install chromium` for Playwright’s Chromium. The test config also supports a system Chromium at `/usr/bin/chromium` or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Set `ROLLOVER_BROWSER_SCREENSHOTS_DIR` to save sample screenshots. The GitHub verification workflow retains the package after a successful run and saves available browser evidence. It has read-only repository permissions and no publication step.

## Where to make changes

| Concern | Entry points |
| --- | --- |
| Activation, settings and commands | [index](../src/index.ts), [settings](../src/remnote/settings.ts), [commands](../src/remnote/commands.ts) |
| Local dates, migration and wake events | [calendar](../src/core/calendar.ts), [schedule](../src/core/schedule.ts), [scheduler](../src/remnote/scheduler.ts) |
| Scan and plan | [domain types](../src/domain.ts), [Daily Doc dates](../src/remnote/daily.ts), [discovery](../src/remnote/discover.ts) |
| Serial execution and revalidation | [engine](../src/engine.ts), [write claim](../src/remnote/writer.ts) |
| Placement and recovery | [ownership markers](../src/remnote/ownership.ts), [writes](../src/remnote/writes.ts) |
| Experiments | [state](../src/labs/state.ts), [Upcoming](../src/labs/upcoming.ts) |
| Popup and accessible interaction | [messages](../src/messages.ts), [widget](../src/review.tsx), [review panel](../src/ui/ReviewPanel.tsx), [theme and layout](../src/ui/review.css) |
| Packaging | [build](../scripts/build.mjs), [manifest](../public/manifest.json), [sandbox loader](../public/index.html) |

### Add a source or a Lab

1. Add a typed preference. Give a new experiment a distinct `labs-` setting, an explicit off default and a plain-language description. Add its setting ID to the change listeners. Check its enabled state in the action as well as at registration. An already-registered command can remain visible until reload.
2. Build a read-only candidate list in discovery. Deduplicate by original Rem ID. Establish precedence with Omni and Daily Docs and preserve source order. Reuse the completed, excluded, future, deferred and destination checks. Keep a reason for each skipped candidate.
3. Add intent and response types if the popup needs a new action. Resolve the focused target at command invocation, re-fetch it after sync and revalidate at write time. Never trust a task list sent by a widget without comparing it to the current plan.
4. Keep side effects behind the engine’s queue and write guard. Prefer a portal for non-daily sources. Only the apply step may use `getTodaysDoc`. Date getters that create a note are unsafe for Preview. Check the persistent graph after a write in case a response was interrupted.
5. Add one test with only that switch enabled, one combined case, an interrupted-write retry and a disable/re-enable case. Exercise permission denial, overlapping sources and an edited or moved task. Update the user guide and the settings description.

### Persistence and ownership

The SDK’s synced plugin storage can span knowledge bases. Version 2 suffixes each storage key with the existing Omni powerup’s Rem ID. This avoids a new knowledge-base metadata permission.

| Data | Storage and lifecycle |
| --- | --- |
| Destination, automatic day, writer claim | Synced `rollover.destination.v2`, `rollover.last-day.v2`, `rollover.writer.v2`. A claim expires after 60 seconds and renews for longer writes. |
| Reminders and Keep | Synced `rollover.v2.labs` stores Rem IDs and local dates. Read with bounds, prune observed completions and preserve temporarily unavailable tasks. |
| Last result and cleanup evidence | Local `rollover.result.v2` and `emptyMoveWrapperRevisions`. A local status failure must never replay a successful placement. |
| Rollover structure | `rolled` with hidden `rolloverContainerV2`. Check the exact ID, role, parent, destination and source when applicable. A copied tag is insufficient proof. |
| Upcoming structure | `rolloverUpcomingV2` with hidden `upcomingNode`. An existing date and source group can receive missing links. Earlier groups remain. |

The plugin uses the published SDK in a sandbox. Its all-Rem permission is read, create and modify. Deletion remains scoped to `rolled`. It has no external task service or telemetry. The diagnostic report deliberately excludes identifiers and content. Do not add raw SDK errors or serialized tasks to it.

## Release checklist

- [ ] From a clean checkout run `npm ci` and `npm run verify`. Check the production ZIP has root-level manifest, index HTML, both JS widgets, App.css, logos, README and license. Confirm the README’s GitHub links will resolve when the source is on the default branch.
- [ ] Install the candidate locally in a new disposable knowledge base. With no Daily Docs, tag a list containing two open tasks and one completed task. Preview must leave no Daily Doc. Run twice and verify one section and one link per task. Check one task in Today. Confirm completion and unchanged original order in the project. Advance a day, reopen and check prior portals remain.
- [ ] Test an upgrade from 1.10.4 in the same disposable account with a custom local time, Manual only, Move and a legacy RO item. Confirm the tags and choices survive and historical items remain. Test the old 23:00 default with a run record and the empty first-use case.
- [ ] Check a nested Daily Doc task in Move, an Omni checkbox, a completed branch and an excluded subtree. Delete a test destination, verify a blocked preview, then reset. Interrupt a run and repeat it. Test each Lab alone and all three together.
- [ ] Inspect light and dark themes, a long list, keyboard focus, Escape, touch targets, date selection and the report fallback when clipboard access is unavailable. Verify the native desktop and phone clients on the release versions you support.
- [ ] Test two independently syncing clients with disposable content. The claim and graph checks reduce collisions. Synced storage has no atomic compare-and-set and the SDK has no transaction spanning an emptiness check and removal. Record what you actually tested.
- [ ] Record versions, checksum, evidence and any unverified platforms. Update [release notes](../CHANGELOG.md) and [recovery instructions](UPGRADING.md). Upload a reviewed artifact only when publication is authorized.

## Reference states

The production popup bundles rendered against the sandbox test host with sample notes.

![Upcoming with editable source links and two dated tasks](images/upcoming.png)

![A missing destination pauses the run and offers Reset to Today in dark mode](images/destination-repair.png)
