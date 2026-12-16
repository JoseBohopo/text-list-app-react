# Architecture

## Current structure

UI components → Zustand store → persistence adapter → IndexedDB

The store manages task operations and undo history. IndexedDB stores tasks,
filters and history locally. Account tasks also synchronize through Supabase.

## Decisions

### Account workspaces and guest copy

Supabase Auth identifies the current account. Guest and account workspaces
have separate local records. Account tasks synchronize across devices;
guest tasks, filters and undo history remain local. Workspace separation
does not protect data from someone with access to the same browser profile.

Users can select guest tasks to copy into their account workspace without
deleting the originals. The request is persisted and processed before the
account workspace is hydrated. The copy transaction checks revisions and
records the operation so that retrying it does not duplicate tasks.

Copy history records guest task identities separately for each account.
The same transaction checks whether a selected task was previously copied and
requires explicit authorization to copy it again. Older copies whose origins
cannot be established may not be marked.

After the account workspace loads, the app finalizes the pending request
automatically before showing success. If finalization fails, Retry reloads
the page so the confirmed copy can be recovered safely.

If the lists changed, the user must cancel and choose again. Other processing
errors allow retrying or cancelling; the interface warns that a copy may
already have completed.

### Local persistence

The app loads IndexedDB asynchronously before rendering the interface.
Saved data is validated before use. If reading fails, saving is disabled
for that session to avoid overwriting existing data.

Existing localStorage data is not imported automatically or deleted.
Before switching to this version, close tabs running the old version.

### Cross-tab synchronization

Each stored list has a revision. A readwrite IndexedDB transaction compares
the expected revision and writes the new value atomically.

After a successful write, BroadcastChannel notifies other tabs to refresh.
Tabs also refresh when they regain focus or become visible. Notifications
are not the source of truth: IndexedDB is.

If a tab has stale changes, its write is rejected. Its local tasks remain
available to copy before reloading; they are not merged automatically.
If synchronization fails, saving is disabled and the app shows a warning.

Previously, the app compared localStorage values under Web Locks. In a
concurrent Firefox test, both writes succeeded and a task disappeared
without a warning. The exact browser-level cause was not confirmed.

### Pending and failed saves

The app shows a saving indicator while writes are pending and registers a
beforeunload warning. Browsers control that warning, and it does not
guarantee protection in every closing scenario.

If a write fails, changes remain in memory. A later successful save includes
them. Unsaved changes can be lost when closing or reloading the page.

### Undo history

Undo uses full snapshots, limited to 20 actions. This simplifies restoration
but increases memory and storage use as the list grows. Its impact on large
lists has not been measured.

## Verification

Playwright covers synchronization, stale-tab conflicts and concurrent changes
in Chromium, Firefox and WebKit, including mobile and tablet configurations.
WebKit testing does not replace testing on real Safari or real mobile devices.
