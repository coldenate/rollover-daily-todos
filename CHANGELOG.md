# Release notes

## 2.0.0

Rollover can still run automatically with no daily review. Open **Preview rollover** to see what will arrive in Today’s Note, where each task lives, what will move and why anything was skipped. You can also choose a fixed document, such as a weekly agenda. New installations use live portals, grouped by source, on the first synced use of the day.

### Changes to daily use

- Omni now finds a single checkbox or a whole project independently of Daily Docs. It also works when the Daily Doc setting is Move. This addresses a reproducible case of [Omni doing nothing](https://github.com/coldenate/rollover-daily-todos/issues/39).
- Automatic runs wait for initial sync, use full local dates and can resume after a missed day. Failed and partial runs stay eligible for retry. See [scheduled runs](https://github.com/coldenate/rollover-daily-todos/issues/3) and [double runs before sync](https://github.com/coldenate/rollover-daily-todos/issues/18).
- Live portals leave the order of the original tasks alone. Earlier portals remain when a task is completed or you switch to Move. See [source order](https://github.com/coldenate/rollover-daily-todos/issues/29) and [retaining completed portals](https://github.com/coldenate/rollover-daily-todos/issues/31).
- **Do Not Rollover** applies to the entire branch. Ordinary headings no longer pull completed tasks into the list. An unfinished parent task retains its own children. See [branch exclusions](https://github.com/coldenate/rollover-daily-todos/issues/7) and the [archived Discord report](https://github.com/coldenate/rollover-daily-todos/issues/4).
- Preview includes the next scheduled check, the last local result, skip reasons and a support report with counts and outcomes. The [troubleshooting guide](README.md#why-didnt-a-task-roll-over) addresses [requests for help diagnosing empty runs](https://github.com/coldenate/rollover-daily-todos/issues/30).

### Optional Labs

- [Remind me on…](https://github.com/coldenate/rollover-daily-todos/issues/28) defers one task until a chosen date.
- [Upcoming](https://github.com/coldenate/rollover-daily-todos/issues/24) previews the next seven days. Insert a dated outline with linked checkboxes into the open document.
- [Keep until done](https://github.com/coldenate/rollover-daily-todos/issues/8) keeps selected open tasks returning after they leave the lookback. This also supports the [community request for a daily list that changes with the work](https://www.reddit.com/r/remNote/comments/1xlxumk/question_regarding_daily_notes_templates/).

### Before upgrading

Read [Upgrading and recovery](docs/UPGRADING.md), particularly if you use Move. No bulk migration runs. Existing shortcuts, tags and saved settings carry over. Automatic runs require an active client. When two devices work from different offline copies, another placement remains possible until they sync.

## 1.10.4

The [previous implementation](https://github.com/coldenate/rollover-daily-todos/commit/f7c9e095697b689af174cfe4632d195797dcb52c) is the compatibility baseline for settings and powerup IDs.
