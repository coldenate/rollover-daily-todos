# Upgrading and recovery

## Before the first run

1. Let RemNote finish syncing on your devices. If you rely on Move, make a current backup or export. To review every change first, enable **Manual only** before upgrading.
2. Update the existing plugin. Avoid running two versions of the same plugin ID against one knowledge base.
3. Open **Settings → Plugin Settings → Rollover Daily Todos**. Check the schedule, lookback and **Use live portals for Daily Docs**. A saved **off** value still means Move.
4. Run **Preview rollover**. Verify the destination and expand the skipped items. Follow a source link for any task you do not recognize. Tasks marked **Move** carry their whole subtree with them, including completed subtasks.
5. Apply once, then open Preview again. The same portal tasks should now count as already present. A moved task belongs to the new destination. Turn off **Manual only** when you are comfortable with the next scheduled check.

## How settings carry over

| Existing state | 2.0 behavior |
| --- | --- |
| Manual rollover enabled by disabling automation | Manual only stays on. |
| Valid saved local time | The Default schedule uses that time, including a saved 23:00. |
| Prior run date but no saved time | Default uses 23:00 local time. |
| No valid saved time or run record | RemNote supplies no installation-age signal here. Default uses first synced use. Choose **At a local time** for the old timing. |
| Saved lookback, grouping or portal choice | Saved values are respected. A new or unset grouping choice defaults to grouping by source. |
| Existing Omni, Do Not Rollover and RO tags | The original powerup codes remain in use. No retagging is required. |
| Old portals or empty headings | Existing links count towards duplicate detection. Older containers have no verified 2.0 ownership record, so cleanup leaves them in place. |

The first completed or empty automatic run records a local date for the current knowledge base. An older account-wide run record is used as a fallback until then. A manual run can be repeated and leaves that date alone. Automatic catch-up writes to the current day only. The lookback still limits how far back it searches.

## What changes in the knowledge base

- A portal shows the original Rem. Checking, editing or deleting a task through the portal can affect the original. Use the portal’s own controls to remove an unwanted view. Check that you are acting on the portal before removing it.
- An open parent todo represents one task in Preview. Its notes and subtasks stay together. A finished parent, an exclusion or a future reminder blocks that branch. The plugin avoids bringing a protected child along inside an otherwise eligible parent.
- An inserted Upcoming view records dates as of insertion. Checkboxes and source references remain live. Reinserting can add a later entry for a rescheduled task. It preserves the earlier entry so it remains available as history.
- RemNote can add its own backlink view when a source reference first appears. Rollover ignores that view when scanning the original tasks.
- A fixed destination collects new work in place. Completing tasks, disabling Labs or changing the destination leaves earlier rows alone.

## If something goes wrong

| Symptom | Recovery |
| --- | --- |
| Nothing happened | In **Preview rollover**, inspect the destination, next run and skipped counts. Check that the original task is unfinished and within the lookback, or give it an Omni tag. |
| The destination is unavailable | Restore the document, pick another with **Use this document as rollover destination**, or choose **Reset to Today**. To bypass the saved document temporarily, switch off **Use saved destination**. |
| An action was interrupted | Let sync finish. Reopen Preview, confirm the remaining tasks and run again. A competing session’s claim normally expires in a minute. |
| A task should stay where it is | Put **Do Not Rollover** on the task or an ancestor. Remove it later with **Remove rollover exclusion**. If an existing link is unwanted, remove only that view in RemNote. |
| Another device also ran | Let both devices finish syncing before retrying. Verify the original task before removing a redundant view. Automatic cleanup intentionally avoids ambiguous data. |
| A disabled Lab command is still visible | Commands check the setting again before acting. Reload the plugin to refresh the command menu. |

For support use **Preview rollover → Diagnostics → Copy support report**. Add platform, RemNote version and reproduction steps using sample names. Keep personal content out of [public issues](https://github.com/coldenate/rollover-daily-todos/issues/new/choose).

## Pausing or rolling back

1. Turn on **Manual only** or disable the plugin on active clients. Allow pending writes to finish and sync. Disabling the plugin leaves native RemNote content intact.
2. To undo a Move, use RemNote’s undo if the operation is still available and verify the result. Otherwise move the original Rem back using the source references, or restore from a known backup. Installing a different build cannot reverse an earlier move.
3. For a code rollback, test the previous version in a disposable knowledge base first. Version 1.10.4 does not understand the new ownership markers, saved destination or Labs. Its Move cleanup can remove an apparently empty tagged portal. Keep that cleanup disabled and avoid running 1.x against unreviewed 2.0 content.
4. For a store rollback the maintainer needs a reviewed replacement with a higher version number. Preserve the last known good package, the affected version and a sanitized diagnostic report.
