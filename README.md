# Accessible List Manager

## Deploy [Text List app](https://text-list-app.netlify.app/)

An accessible list manager built with React, TypeScript, and Zustand. Allows users to manage a list of text items with full keyboard navigation, undo history, and accessible UI patterns.

![Task list in dark mode](./docs/screenshots/list-dark.png)

| Empty state                                                                           | Filters                                                                | Add task                                                                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ![Empty task list in light mode](./docs/screenshots/empty-light.png)                  | ![Filter panel with a priority filter](./docs/screenshots/filters.png) | ![Add task dialog in dark mode](./docs/screenshots/add-dialog-dark.png) |
| ![Cross-tab synchronization showing both tabs](./docs/screenshots/cross-tab-sync.png) |

<img src="./docs/screenshots/mobile.png" alt="Task list on a mobile screen" width="260">

## Features

- **Add items** via a modal dialog — empty entries are rejected with inline validation
- **Select items** using their checkboxes or task buttons — multiple selections supported
- **Double-click a task** to complete or reopen it without changing its selection
- **Complete tasks** using the status button; completed tasks remain visible by default
- **Delete selected items** via the Delete button
- **Undo** up to 20 recent actions, including adding, selecting, editing, completing, and deleting tasks
- **Keyboard navigation** — Arrow keys, Home, End, Enter, Space, all supported
- **Accessible** — ARIA roles, Keyboard navigation with Tab and arrow keys, focus management, live regions
- **Portal-based modal** — rendered at the document body level to avoid stacking context issues
- **Organize tasks** by priority, category, and due date
- **Search and filter** by text, category, priority, and completion status. The filter panel closes when clicking outside or pressing Escape.
- **Persist tasks, filters and undo history** in browser IndexedDB
- **Edit items** — change their text, priority, category, or due date
- **Task status** — pending, completed, or overdue based on the local date
- **Automatic loading** — tasks appear in batches of 20 while scrolling. If IntersectionObserver is unavailable, all tasks are shown.
- **Sync across tabs** — changes are synchronized between tabs in the same browser profile. Unsaved changes in a stale tab are preserved in that tab's memory but not saved; the user can discard them and reload the latest data.
- **Accounts** — sign up and sign in with email and password
- **Guest task copy** — choose guest tasks to copy into an account workspace

## Tech Stack

- [React 19](https://react.dev/)
- [TypeScript](https://www.typescriptlang.org/)
- [Zustand](https://zustand-demo.pmnd.rs/) — state management with devtools support
- [Vite](https://vitejs.dev/) — build tool and dev server
- [Vitest](https://vitest.dev/) — unit and component testing
- [Testing Library](https://testing-library.com/) — component testing utilities
- [Playwright](https://playwright.dev/) — cross-browser end-to-end testing
- [Supabase Auth](https://supabase.com/docs/guides/auth) — account authentication
- IndexedDB — local task persistence
- CSS Modules — scoped styles

## Accounts and local workspaces

You can manage tasks without signing in. Guest tasks are stored locally in
the browser. Signing in opens a separate local workspace for that account;
signing out returns to the guest workspace.

Guest tasks remain on this device. Account tasks are stored locally and
synchronized with Supabase across devices signed in to the same account.
Filters and undo history remain local. Clearing browser data can remove
guest tasks and local changes that have not yet synchronized.

Workspace separation is not a security boundary against someone with access
to the same browser profile.

After signing in, you can choose guest tasks to copy into the account workspace.
The originals remain unchanged. Previously copied tasks are grouped separately
for each account; they must be selected explicitly to copy them again. Some older
copies may not be marked. Search preserves selections that no longer match the
filter and displays a warning before copying them.

If the copy fails, the app offers recovery; if tasks changed during the
operation, cancel and choose again.

## Project Structure

```text
src/
├── main.tsx                    # Entry point
├── AppRoot.tsx                 # Authentication and workspace composition
├── App.tsx                     # Task interface
├── components/
│   ├── Auth/                   # Accounts, workspace and guest task copy
│   ├── AddItemModal/           # Add and edit tasks
│   ├── ItemList/               # Task list and interactions
│   ├── SearchFilter/           # Search and filters
│   ├── Toolbar/                # List actions
│   ├── EmptyState/
│   └── ui/
├── hooks/                      # Authentication, navigation and filtering
├── store/                      # Zustand, IndexedDB, sync and validation
│   └── types/
├── utils/                      # Input validation and Supabase client
└── __test__/                   # Application-level tests

e2e/                            # Playwright tests
docs/                           # Architecture and screenshots
```

## Getting Started

### Prerequisites

- Node.js >=22.12.0
- pnpm 9+

### Installation

```bash
git clone https://github.com/JoseBohopo/text-list-app-react.git
cd text-list-app-react
pnpm install
```

### Authentication setup

To enable accounts locally, create a Supabase project with email/password
authentication enabled. Add the project URL and publishable key to a
`.env.local` file in the project root:

```env
VITE_SUPABASE_URL=your_project_url
VITE_SUPABASE_PUBLISHABLE_KEY=your_publishable_key
```

Use only the publishable key, never a secret or service-role key. Restart
the development server after changing these values. Without valid Supabase
configuration, account access is unavailable, but guest tasks remain local.
Depending on your Supabase settings, registration may require email
confirmation.

### Development

```bash
pnpm run dev
```

Opens the app at `http://localhost:5173`.

### Testing

```bash
pnpm test                 # watch mode
pnpm run test:run         # single run
pnpm run test:run --coverage
pnpm run test:ui          # visual test runner
```

CI requires at least 90% global line coverage.

#### End-to-end tests

Install the Playwright browsers once, then run:

```bash
pnpm exec playwright install chromium firefox webkit
pnpm run test:e2e
pnpm exec playwright test --config=playwright.auth.config.ts
```

The main suite tests the production build across Chromium, Firefox, WebKit
and mobile/tablet configurations. The separate authentication suite uses a
mocked Supabase service; it does not test a real Supabase deployment.

#### Screenshots

Generate the README screenshots separately:

```bash
pnpm run screenshots
```

This command writes images to `docs/screenshots/`.

#### Browser support

The app targets the latest versions of Chrome, Firefox and Safari. Playwright's WebKit is used as a proxy for Safari. It does not replace testing on real Safari or with real screen readers.

### Formatting

The `format` script formats project files using Prettier.

### Build

```bash
pnpm run build
```

### Continuous integration

GitHub Actions runs linting, unit tests, a production build and the Playwright end-to-end tests on every push and pull request.

## Architecture

See [architecture decisions](./docs/architecture.md) for the current
structure, trade-offs and synchronization limitations.

## State Management

Zustand manages the active workspace in memory. A persistence adapter loads
and saves its state in IndexedDB. A separate, non-persisted store tracks
persistence status and pending writes.

| State          | Type          | Description                        |
| -------------- | ------------- | ---------------------------------- |
| `items`        | `Item[]`      | Tasks in the active workspace      |
| `focusedIndex` | `number`      | Index used for keyboard navigation |
| `history`      | `Snapshot[]`  | Previous list states for undo      |
| `filters`      | `FilterState` | Search and filter settings         |

Each workspace has its own IndexedDB record and revision. Writes compare
the expected revision to prevent stale tabs from overwriting newer data.
BroadcastChannel notifies other tabs; IndexedDB remains the source of truth.

List changes save snapshots for undo. The 20 most recent snapshots are kept, including after a reload. Older saved histories are trimmed in memory and saved on the next successful write.

Task data uses IndexedDB. Previous localStorage data is not imported
automatically or deleted. Before switching versions, close tabs running
the old version.

Saved data is validated before loading. If it is invalid or uses an unsupported version, the app warns the user and disables saving for that session to avoid overwriting it.

If saving fails, changes remain in memory and the app shows a warning. A later successful save includes those changes. Copy any unsaved tasks before refreshing or closing the page.

While a save is pending, the app shows a saving indicator and requests a
browser warning before leaving. The warning is not guaranteed, particularly
on mobile devices or forced closures.

If tab synchronization fails, saving is disabled and the app shows a warning.
Copy unsaved tasks before reloading.

If another tab saves a newer list while this tab has stale changes, saving
is blocked. The warning shows the complete local task list as JSON, including
tasks hidden by filters. Copy it to a safe place before reloading, then
reapply any needed changes manually. The copy is not merged or restored
automatically and does not include undo history.

If an open edit dialog detects that the task has changed or been deleted in
the current workspace, it keeps the draft open and asks the user to copy it
before cancelling. Changes not yet synchronized to the tab are handled by
the storage revision check.

## Keyboard Shortcuts

| Key                       | Action                                                       |
| ------------------------- | ------------------------------------------------------------ |
| `Arrow Down` / `Arrow Up` | Move between task buttons; Arrow Down loads more when needed |
| `Home` / `End`            | Move to the first or last task button                        |
| `Enter` / `Space`         | Select or deselect with the task button                      |
| `Enter` / `Space`         | Complete or reopen with the status button                    |
| `Space`                   | Select or deselect the focused checkbox                      |
| `Tab`                     | Move between controls                                        |

## Accessibility

- Tasks use a semantic list with separate buttons for task actions and editing
- Keyboard navigation with Tab and arrow keys
- Modal uses `role="dialog"` with `aria-modal="true"`
- Input uses `aria-invalid` when validation fails
- Error messages use `role="alert"` for screen reader announcements
- Focus is returned to the trigger button when the modal closes
