# Rollover Daily Todos

Open **Today’s Note** in RemNote and find your unfinished tasks under **Rolled over**. Check off a task there and it’s checked off in the original project too.

[![The daily routine in RemNote. Two unfinished Field research tasks appear in Today’s Note. Download the 53-second overview.](docs/images/overview.png)](https://github.com/coldenate/rollover-daily-todos/releases/download/v2.0.0/The-daily-routine.mp4)

[**Download the 53-second overview**](https://github.com/coldenate/rollover-daily-todos/releases/download/v2.0.0/The-daily-routine.mp4) · [Install in RemNote](https://remnote.com/plugins/rollover-daily-todos) · [Upgrading from 1.x](#upgrading-from-1x) · [Full walkthrough](#full-walkthrough)

## Get started

**Using Daily Docs?** Install the plugin and keep the defaults. On a new installation, the first time RemNote finishes syncing each day, Rollover looks through the previous seven calendar days. Open tasks appear in Today as live portals, grouped by source. **It runs automatically. You can skip Preview entirely.**

**Keeping a project list elsewhere?** Click a project title, heading or individual task and type `/or` to choose **Omni Rollover**. That adds the project to future runs, even if you have no Daily Docs. Use `/dnr` on a heading to keep that whole branch out.

**Want to try it right now?** Type `/rollover` to run immediately. To see what will happen first, type `/preview rollover` instead. Expand skipped items, check the destination, then choose **Roll over**. Opening Preview alone creates no notes or portals.

For example, tag a project with three tasks, one already finished. The two open tasks appear in Today. Check one off in Today and tomorrow only the remaining task comes back. Yesterday’s portal stays in place. Running again in the same destination adds only missing tasks.

![Preview showing one task marked Move and two linked project tasks, with their sources and the next scheduled run](docs/images/preview.png)

## Choose your routine

Open **Settings → Plugin Settings → Rollover Daily Todos**.

| What you want | What to change |
| --- | --- |
| A list when you start the day | Leave **Automatic rollover schedule** on **Default** for a fresh install, or select **First synced use**. |
| A particular time | Select **At a local time** and enter a 24-hour time such as `08:30`. A blank time means `23:00`. |
| Full control | Turn on **Manual only**. Run Preview or the immediate command whenever you like. |
| Projects only | Switch off **Include Daily Docs** or set **Daily Doc lookback** to 0. Omni still works. |
| A weekly agenda | Open the agenda document and run **Use this document as rollover destination**. Switch off **Use saved destination** to use Today temporarily. **Reset rollover destination to Today** clears the saved choice. |
| A compact list | Switch off **Group tasks by source**. This affects new placements. Existing groups and previous days are left intact. |
| Move the originals | Switch off **Use live portals for Daily Docs**. Preview labels affected tasks **Move**. Omni always uses live portals. |

Automatic rollover needs a running RemNote client that has finished initial sync. It checks again on resume. If a timed run was missed after an earlier successful day, it can catch up on reopening. It fills Today and skips the intervening dates. A first timed run with no history waits until the chosen time. **Manual runs leave the automatic schedule alone.**

**Before using Move**, back up your notes and preview the list. Move changes the parent of each selected Daily Doc task. Its children, including completed subtasks and notes, stay with it. Daily Doc titles stay in place even if they have checkboxes. Original parent headings are represented by links in the new outline. Switching back to portals affects future runs. It cannot restore an earlier move.

## Commands

Open RemNote’s command menu with Ctrl+K or ⌘K and search by name. You can also use these slash commands in the editor.

| Command | Shortcut | Purpose |
| --- | --- | --- |
| Preview rollover | `/preview rollover` | Review tasks, skipped branches, the last outcome and next check. |
| Rollover Unfinished Todos | `/rollover` or Ctrl+Shift+Alt+O | Apply the current settings immediately. |
| Omni Rollover | `/or` | Include the focused task, outline or document as a project source. |
| Remove Omni Rollover | `/ror` | Remove the tag on the focused Rem. An ancestor can still include it. |
| Do Not Rollover Rem | `/dnr` | Exclude the focused Rem and its entire branch. |
| Remove rollover exclusion | `/allow rollover` | Remove the exclusion on the focused Rem. |
| Use this document as rollover destination | `/rollover here` | Save the open document for this knowledge base. |
| Reset rollover destination to Today | Command menu | Clear the saved document and use Today again. |
| Cleanup Rolled Over Rems | `/cleanup` | Remove only verified empty, unedited Move wrappers recorded on this device. |

## Labs

Open **Settings → Plugin Settings → Rollover Daily Todos** and enable the Labs you want. All three start off. Switching one off stops its behavior and leaves inserted notes and saved choices in place.

**Remind me on…** Focus an unfinished todo anywhere and run `/remind me`. Choose a date, change it, or clear the reminder. The task can return on a rollover from that date onward. A later Daily Doc date still applies. A reminder is consumed when the task is placed or already present. There are no push notifications. Up to 250 reminders can be stored per knowledge base.

**Upcoming** Open **Upcoming** in Preview or run `/upcoming` to see the next seven days of dated tasks and enabled reminders. In a document, choose **Insert upcoming view**. The dates capture the plan at insertion and the checkboxes stay live. Reinserting adds missing entries by date and source. Rescheduling can leave a historical entry under the earlier date. An Upcoming link never substitutes for the task in the action list when it is due.

**Keep until done** Continue bringing back open tasks that were rolled over with this option enabled, even after their Daily Doc leaves the lookback. Dismiss a kept-only task in Preview or run **Stop keeping this task after the lookback** on the original. Ordinary source and exclusion rules still apply. Kept and dismissed IDs share a 500-entry limit. Rollover frees space when it sees a completed task.

## Why didn’t a task roll over?

- **Check Preview first.** Expand the counts. A completed task closes its branch. An exclusion on any ancestor also applies to Omni, reminders and kept tasks. An open parent with an excluded or deferred child stays in place so the protected child cannot come along. Eligible siblings can still roll over.
- **Check the date and source.** The lookback covers past calendar days. A future note waits for its date. An ordinary note needs an Omni tag or an enabled Lab. A portal showing someone else’s outline is a view, so tag the original.
- **Check the destination.** A task already there, including through a live portal to its parent, is skipped. If the saved document is missing or excluded, use **Reset to Today** in Preview or select another document. The plugin pauses instead of silently redirecting those tasks.
- **Check sync.** Allow initial sync to finish. Refresh Preview after edits or an interrupted run. Retry once the remaining items look right. On multiple devices, let one client finish and sync before running on another. Simultaneous offline edits can still conflict.

For help, open **Preview rollover → Diagnostics → Copy support report** and [report a problem](https://github.com/coldenate/rollover-daily-todos/issues/new/choose). The report contains the plugin version, counts and outcomes. It omits titles, note text and IDs. GitHub issues are public. Use sample tasks for reproduction.

## Permissions and privacy

A portal shows the original task. Editing or deleting a task in that view can change the original. To hide an old list, remove the portal itself. The plugin can read, create and edit Rems throughout your knowledge base. Delete permission is limited to Rems tagged with the plugin’s `rolled` powerup. The plugin uses RemNote storage and has no separate task service or analytics.

## Upgrading from 1.x

The plugin keeps its ID, existing tags, shortcuts and saved settings. **Default** keeps a valid saved time, or uses the old 23:00 schedule if a previous run is recorded. An installation with neither a saved time nor a readable run date uses first synced use. Select **At a local time** explicitly to keep 23:00 in that case. Check **Use live portals for Daily Docs** before enabling an automatic run if you previously used Move.

See the [upgrade and recovery guide](docs/UPGRADING.md) and [release notes](CHANGELOG.md).

## Local setup

Use Node 24 and the committed lockfile.

```sh
npm ci
npm run dev
```

In RemNote, open **Plugins → Build**, add a local plugin and enter `http://localhost:4317/`. Use a disposable knowledge base and a single installation of this plugin ID. Reload the local plugin after a rebuild.

```sh
npx playwright install chromium
npm run verify
```

Verification checks formatting and types, runs the regression suite, validates the manifest, builds the production archive and exercises both widgets in Chromium. `npm run build` creates **PluginZip.zip** for the RemNote plugin upload flow. See [maintenance and release checks](docs/MAINTAINING.md).

## Credits

Created by [Nathan Solis](https://github.com/coldenate). Thanks to [bjsi](https://github.com/bjsi) for technical help, [lumoe’s Obsidian plugin](https://github.com/lumoe/obsidian-rollover-daily-todos) for the inspiration and [moritzwa](https://twitter.com/MoritzW42) for the idea and naming. [MIT license](LICENSE).

## Full walkthrough

Eight chapters follow one project from its first rollover through a missed day, a weekly agenda and recovery. Both videos include narration and on-screen captions.

| Start | Chapter | Start | Chapter |
| --- | --- | --- | --- |
| 0:00 | The daily routine | 0:53 | Add a project |
| 1:31 | Preview or run now | 2:26 | Schedule and sources |
| 3:23 | Move and exclusions | 4:14 | Use a weekly agenda |
| 4:42 | Three optional Labs | 6:14 | Phone and recovery |

[**Download the full walkthrough (7:10)**](https://github.com/coldenate/rollover-daily-todos/releases/download/v2.0.0/Rollover-Daily-Todos-2.0.mp4) · [Read the transcript and shortcuts](docs/WALKTHROUGH.md) · [Download captions](https://github.com/coldenate/rollover-daily-todos/releases/download/v2.0.0/Captions.srt)

[![Full walkthrough. Preview shows two open tasks and one skipped task in a project. Download the 7-minute, 10-second video.](docs/images/walkthrough.png)](https://github.com/coldenate/rollover-daily-todos/releases/download/v2.0.0/Rollover-Daily-Todos-2.0.mp4)
