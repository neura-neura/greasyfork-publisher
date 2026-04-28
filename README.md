# Greasy Fork Publisher

Reusable Playwright automation for publishing or updating Greasy Fork userscripts through Microsoft Edge with a persistent local session.

## What it does

- Opens Greasy Fork's "new script" page in Edge.
- Reuses a persistent automation profile so you usually do not need to log in every time.
- Stores a local session backup and restores cookies plus local storage when possible.
- Fills the script code automatically from any `.user.js` file.
- Uses a companion `*.greasyfork.md` file as the Greasy Fork "additional information" body when present.
- Falls back to a generated Markdown description from the userscript metadata block when no companion Markdown file exists.
- Waits for an explicit submit or cancel command before finishing.

## Security

This repository is intentionally configured **not** to commit personal browser data.

Ignored by Git:

- `.automation/`
- `node_modules/`
- `*.log`

That means Edge profiles, cookies, session exports, status files, and command files stay local on your machine and are not part of the repository.

By default, local runtime data is stored outside the repository at:

```text
%LOCALAPPDATA%\GreasyForkPublisher\automation
```

You can override that location with the `GREASYFORK_PUBLISHER_HOME` environment variable.

## Requirements

- Windows
- Microsoft Edge installed
- Node.js 18+

## Install

```powershell
npm install
npx playwright install chromium
```

## Basic usage

Publish any userscript:

```powershell
npm run publish -- --script "C:\path\to\your-script.user.js"
```

Publish with a custom Markdown description:

```powershell
npm run publish -- --script "C:\path\to\your-script.user.js" --additional-info "C:\path\to\your-script.greasyfork.md"
```

Use a named persistent session profile:

```powershell
npm run publish -- --script "C:\path\to\your-script.user.js" --profile "main"
```

When the form is ready in Edge, submit it:

```powershell
npm run submit
```

Or cancel it:

```powershell
npm run cancel
```

## Recommended file layout

For a userscript named `my-script.user.js`, keep an optional Markdown file beside it:

- `my-script.user.js`
- `my-script.greasyfork.md`

If the Markdown file exists, it will be used as the Greasy Fork description body.

## How session persistence works

Local files are kept under `.automation/`:

- `profiles/<profile>/` for the persistent Edge automation profile
- `sessions/<profile>.json` for the exported session backup
- `status/<script>.json` for the latest run state
- `commands/<script>.txt` for submit or cancel signals

Under the default configuration, that means:

```text
%LOCALAPPDATA%\GreasyForkPublisher\automation
```

If Greasy Fork expires your session, you usually only need to log in once again in the opened Edge window. The refreshed session is then saved for the next run.

## Status files

Each run writes a JSON status file under:

```text
.automation/status/<script-slug>.json
```

The status file includes the resolved script path, the active profile, the command file path, and the current state such as `starting`, `login_required`, `ready_to_submit`, `submitted`, `cancelled`, or `error`.

## Example AI prompt

You can give the following prompt to an AI assistant so it uses this repository correctly:

```text
We are working in C:\Users\neura\repos\greasyfork-publisher.

Please use the reusable Greasy Fork publisher already present in this repository instead of building a new one.

Requirements:
- Reuse `greasyfork-publisher.js`.
- Reuse the persistent Edge session under `.automation/` so I do not have to log in again unless Greasy Fork has actually expired the session.
- If the userscript already has a companion `*.greasyfork.md` file, use it as the additional information body.
- If it does not exist, create one in Markdown with a clean Greasy Fork description.
- Prefer publishing through:
  `npm run publish -- --script "<ABSOLUTE_PATH_TO_USER_SCRIPT>"`
- If needed, use `--additional-info "<ABSOLUTE_PATH_TO_MARKDOWN_FILE>"`.
- Wait before final submission unless I explicitly tell you to publish.
- If login is required because the session truly expired, let me log in once and then persist the refreshed session for future runs.

When you finish preparing the form, tell me:
- which script was loaded
- which Markdown description file was used
- where the status file is
- whether the session was reused or I had to log in again
```

## Notes

- Run only one publishing session at a time.
- This tool currently targets the Greasy Fork "new script" publishing flow.
- The automation assumes the Greasy Fork form supports Markdown in the additional information field.
