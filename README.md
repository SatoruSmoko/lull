# Lull

Lull is a tiny Windows tray app that puts your **monitors** to sleep on a timer while keeping the **PC** (and any servers running on it) awake.

Think of it as a screen sleep timer, not a PC sleep timer. It also has a phone remote — on your local Wi-Fi by default, or from anywhere through an optional Render-hosted cloud relay.

## What it does

- **Display timer** — pick 15 min, 30 min, 45 min, 1 hour, 1.5 hr, 2 hours, or type a custom duration (up to 23 hr 59 min).
- **Keeps the PC awake** — while Lull is open, it holds a Windows execution power request so Windows will not automatically sleep from inactivity. Your local servers keep serving even after the displays go dark.
- **Keeps displays on during the countdown** — while a timer is running, Lull also holds a display power request so the monitors stay on until the timer actually ends.
- **Turns monitors off at zero and enters Lull mode** — releases the display request, asks Windows to power down the monitors (`WM_SYSCOMMAND` / `SC_MONITORPOWER`), and keeps the execution request held.
- **Real display-state sensing** — Lull's native `DisplayState.exe` helper subscribes to Windows' console display power notifications (`GUID_CONSOLE_DISPLAY_STATE`) and reports **on**, **off**, or **dimmed**, including the current state as soon as it registers. The desktop window, tray tooltip, and phone remote show the reported state (and update live if the monitors sleep/wake on their own); only if the helper is unavailable do they fall back to the commanded timer state.
- **Lull mode** — when the timer ends (or you choose **Turn displays off now**), Lull enters Lull mode: displays off, PC awake. Running apps are left alone.
- **Pause / Resume / +5 min / Cancel** — while a timer is running or paused.
- **Turn displays off now** — available in the timer view, in the finished state, in the tray menu, and on the phone remote.
- **Processes tab** — switch from **Timer** to **Processes** in the title bar to see every running process with CPU, memory, threads, handles, session, start time and path. Search by name/PID/path, sort by memory/CPU/name, open a process for detailed info (parent, user, command line, description/company/version, working/private/virtual memory, priorities, window title and more) and **End process** after confirming. Core Windows processes and Lull itself are protected.
- **Phone mouse & keyboard** — the phone remote has a **Mouse** tab with a touchpad, click, scroll and drag buttons, plus a text box and quick keys to type on the PC.
- **Desktop apps from your phone** — the phone remote's **Desktop** tab lists the applications in your Start Menu with open apps first, shows whether each is currently open on the PC, lets you search and pin favorites, opens any listed app with a tap, and shows a **desktop snapshot** so you can see what's on the PC screen (over LAN or the cloud relay).
- **Files from your phone** — the phone remote's **Files** tab shows a 3×4 thumbnail tray of PC files (image and video previews, larger tiles), loading more when you reach the bottom, with two-level sorting and collapsible type groups, a full-screen viewer with Prev/Next, previews, playback with seeking, multi-select galleries for images, and rename or move (same drive, never overwriting). Works over LAN and the Render cloud relay.
- **Lives in the system tray** — closing the window (X) hides Lull to the tray; it keeps running and keeping the PC awake. The tray menu shows the countdown and lets you open, pause, resume, cancel, turn displays off, or **Quit Lull (allow sleep)**.
- **Honest quit** — quitting Lull from the tray menu, the footer's Quit link, or the phone remote releases the power requests, so Windows goes back to its normal sleep settings.

Lull does not take over manual sleep/shutdown or lid-close power actions. It only blocks automatic idle sleep while it is running.

## Phone remote

Click **Phone** in Lull's title bar to show a QR code and an 8-character pairing code.

1. By default your phone must be on the **same Wi-Fi** as the PC. (With the optional [Render cloud relay](#cloud-relay-render--access-from-anywhere) configured, it works from cellular or anywhere else too.)
2. Scan the QR code with your phone camera — it opens `http://<pc-lan-ip>:43110/?t=…` on LAN, or `https://<your-relay>.onrender.com/?c=…` through the cloud relay — or open the base address and enter the code shown in the Phone panel.
3. That's it. The phone remembers its pairing. Add it to your home screen if you like.

From the phone you can use all the controls. The **Timer / Desktop / Files / Processes / Mouse** view switcher sits at the **bottom** of the page (above the phone's bottom safe area):

- See the live countdown, status, and Lull mode.
- Start a timer from presets or a custom hours/minutes duration.
- Pause, resume, +5 min, cancel.
- **Turn displays off now** / **Turn displays off again**.
- **Wake displays** — including while Lull mode is active.
- **Show on PC** — brings the Lull window up on the PC.
- **Desktop tab** — a toolbar of your pinned apps plus a searchable list of Start Menu applications, with open apps listed first. Each app shows **Open** or **Closed** based on running processes on the PC; tap an app to open it, or **Pin** / **Unpin** favorites. Tap the monitor button in the Desktop toolbar to capture and view a snapshot of the PC's desktop; tap the image to refresh (captured on demand, not streamed). Works over LAN and the Render relay.
- **Files tab** — browse quick folders (Home, Desktop, Documents, Downloads, Music, Pictures, Videos, drives) as a **3×4 thumbnail tray** (12 items per load, larger tiles/icons) with image and video previews. The top is just a path row (Up, path, Refresh); **Folders**, **Filter**, **Sort** and **Select** live in a bottom Files dock above the Timer/Desktop/Files/Processes/Mouse tab bar, with Folders/Sort sheets and an expandable filter row. Sort by Type to get collapsible **Folders / Images / Videos / Audio / Text / PDFs / Other** group headers (collapse Images to see Videos); each group starts with its own 3×4 tray and loading more adds the next 12 per group. Combine two sort levels (e.g. Sort = Type, Then = Newest) and scroll to the bottom to automatically load more files. Tap a folder to open it or a file to preview it in a full-screen viewer with **‹ Prev** / **Next ›** (and arrow keys) plus a fullscreen button; the media stage uses about 70% of screen height, and the fullscreen icon moves to the top-right for videos so it never covers native playback-speed/fullscreen controls. Images, text/code, PDFs (open link), and audio/video with native play/pause/seek controls are supported. Use **Select** to pick multiple images and **Open N images** to view them together as a gallery. The tile's **⋯** button or the viewer's actions rename or move items; moves never overwrite (a duplicate name becomes `name (2).ext`), and a folder can't be moved into itself. Works over LAN and the Render relay. See [Files tab](#files-tab).
- **Processes tab** — the same process list, search, sort, detailed info and **End process** controls as the desktop app (including over the Render relay). Protected Windows processes and Lull itself cannot be ended from here.
- **Mouse tab** — use the phone as a touchpad and keyboard: drag one finger to move the pointer, tap to left-click, drag two fingers to scroll, two-finger tap to right-click. The buttons below the pad cover Left, Right, Middle, Double, Scroll up/down and **Drag** (toggles holding the left button for drag-and-drop). Type in the text box and tap **Send** to type on the PC, or use the quick keys (Enter, Backspace, Tab, Esc, arrows). Works on LAN; over the Render relay, clicks and typing work, while pointer movement is choppier because each command travels through the internet.
- **Quit Lull** — asks for confirmation, then quits Lull on the PC (Windows may sleep again).

### Wake displays

`native/DisplayOff.exe --wake` sends a legacy monitor-on message and then nudges the mouse pointer 1 pixel right and back with `SendInput`, which makes Windows wake the monitors. The cursor ends up where it started.

- Tapping **Wake displays** on the phone while Lull mode is active wakes the monitors and leaves Lull mode (back to idle: PC still awake, no timer).
- The **Wake displays** link in the phone footer works in any state — for example if Windows turned the monitors off on its own while Lull was idle. Outside Lull mode it does not change the timer state.

This wakes **displays**, not the PC from a full system sleep. System wake (a Task Scheduler wake timer or a waitable-timer/device wake source) is not implemented.

### Mouse & keyboard control

The **Mouse** tab sends small input commands to the PC. Lull starts `native/InputHelper.exe` hidden the first time input is used and keeps it running while Lull is open; the helper injects mouse movement, buttons, scrolling, Unicode text and named keys with Windows `SendInput`. No driver or extra permissions are needed.

- One-finger dragging moves the cursor relative to finger movement; a short tap without moving left-clicks.
- Two-finger dragging scrolls vertically; a two-finger tap right-clicks.
- **Drag** holds the left mouse button down until you tap the pad again, toggle **Drag** off, leave the Mouse tab, or hide/close the page. As a safety net, a held button is also released after 30 seconds without input and when Lull quits.
- Text is typed into whichever app has keyboard focus on the PC, and quick keys go to that same app.
- LAN input is sent immediately, with queued movement coalesced so fast swipes stay smooth. Through the cloud relay, long-poll round trips add latency; the phone sends one input at a time and merges waiting moves, so taps and text work reliably but drags feel choppy. Only one phone should use the Mouse tab at a time.

### Desktop apps

The **Desktop** tab discovers installed applications from the user and common Start Menu folders (`native/AppHelper.exe list`), including `.lnk` and `.appref-ms` shortcuts. Uninstallers, blocked helper hosts (such as script hosts), unsupported target types and shortcuts whose target is missing are skipped. Each app gets a short stable ID derived from its shortcut path.

- **Pinned** — pin up to 24 apps. Pinned IDs are saved in `%APPDATA%\Lull\apps.json`, so the toolbar is the same on every paired phone. Tap a pinned tile to open it or the small **×** to unpin it.
- **All apps** — search by name or folder, tap an app row to open it, and use **Pin** / **Unpin** to add it to the toolbar.
- **Open / Closed** — Lull maps each shortcut's target executable (for example `firefox` or `chrome`) to running process names and refreshes the list while the Desktop tab is visible. This is a name-based indicator; an app can show **Open** when another window of the same program is running. Apps that are currently open are sorted to the top of the pinned toolbar, the **All apps** list and search results; within each group, pinned apps keep their pin order and other apps are alphabetical.
- **Opening apps** — the phone only sends an app ID from the cached catalog; Lull resolves it to the original Start Menu shortcut and launches it with `UseShellExecute`. No arbitrary paths or command lines are accepted from the phone. Icons are fetched separately from the app list and cached by the phone, so regular status refreshes stay small.
- **Desktop snapshot** — tap the monitor button in the Desktop toolbar to see what's currently on the PC desktop (`GET /api/desktop/screenshot`). Lull captures the virtual desktop across all monitors with GDI, scales it down to at most 1600 px on the longest side, and returns a JPEG data URL; the phone displays it in a viewer with **Refresh** (also by tapping the image) and **Close**. Captures are on-demand only. When displays are off in Lull mode the snapshot is usually black; it is a still image, not a live stream or video, and the mouse pointer is not included.

### Files tab

The **Files** tab is a phone file browser and media player for the PC.

- **Browse & grid** — the top of Files is just the path row (Up, current path, Refresh) and the scrollable grid. Quick root chips moved into a **Folders** bottom sheet; items appear in a **3-column × 4-row tray (12 tiles per batch)** with larger tiles and larger icons (72 px fallback icons). The Files view uses compact chrome and a 70dvh flex target so the scrollable grid fills ~70–80% of the phone viewport, and its side padding is only `max(6px, env(safe-area-inset-left/right))` so the three columns expand close to the physical screen edges while still respecting notches/safe areas automatically. Scrolling near the bottom (or the bottom sentinel becoming visible) automatically loads more items while keeping the ones already shown (`Showing 24 of 60 · scroll for more`); there are no page Prev/Next buttons. Image and video tiles show real **thumbnails** on the grid itself, generated on the PC by `ThumbnailHelper.exe` using Windows Shell thumbnail providers (the helper only extracts a small JPEG preview; it never opens the file or launches an app). Other kinds show larger icons. Every tile has a **⋯** actions button. Very large folders still show the first 2,000 entries with a notice; hidden/system files are not filtered specially and Windows permissions apply.
- **Type grouping & collapse** — when **Sort = Type**, the grid becomes collapsible sections in order **Folders, Images, Videos, Audio, Text, PDFs, Other** with chevron headers, names and item counts. Tap a header to collapse/expand that group; collapsing Images immediately reveals Videos, Text, etc. Each expanded group has its own 3×4 tray (12 items initially) and reaching the bottom loads the next 12 in each group, so a huge Images group never hides the Videos section. Applying any other primary sort shows the normal flat tray.
- **Bottom Files dock** — directly above the main tab bar, **Folders · Filter · Sort · Select** keep every control thumb-reachable without using top-of-page rows. **Folders** opens a sheet of root chips; **Filter** expands a single search row that closes/clears with its × or the Filter button; **Sort** opens a sheet with the **Sort** and **Then** selectors and shows the active combination under the dock icon (e.g. `Type → Newest`); **Select** toggles multi-image selection in place with the selection bar appearing above the dock. Each selector offers Name A–Z / Z–A, Newest, Oldest, Type, Largest, Smallest; **Then** also has None. For example, Sort = Type with Then = Newest groups images, videos, audio, text and PDFs and orders each group newest-first. Folders always stay first, and a name sort is the final tie-breaker. The filter narrows the current folder before sorting; both sort choices are remembered on the phone.
- **Full-screen viewer & navigation** — the viewer is a full-screen overlay (`100dvh`) with the image/video stage at **70% of viewport height** (`70dvh`). For images, a circular **fullscreen icon sits at the bottom-right of the image stage**. For videos, the icon moves to the **top-right** so it never covers the native playback-speed/menu/fullscreen controls at the bottom of the video; in immersive video mode the Prev/Next bar sits below the video rather than over its controls. Tapping the icon uses the browser Fullscreen API where available (Android Chrome/desktop), and on phones without the element Fullscreen API (e.g. iPhone Safari) it switches to a CSS immersive mode that fills the screen with the media, swaps the icon to “exit fullscreen”, and keeps **‹ Prev** / **Next ›** available. **‹ Prev** / **Next ›** buttons (and arrow keys) move through the folder's viewable files in both normal and fullscreen viewing; the counter (`3 / 25`) shows your place. Pictures display inline, text/code files show up to the first 256 KB as plain text (HTML/SVG/JS are never rendered or executed), PDFs have an **Open PDF** link for the phone's PDF viewer, and other files show their details (name, kind, size, modified time, path). Viewer buttons also offer Rename and Move.
- **Multiple images** — tap **Select** to enter selection mode, tap image tiles to check them, then tap **Open N images** to open just those images as a gallery with **‹ Prev** / **Next ›** navigation and fullscreen. Non-image tiles are dimmed in selection mode; exiting selection or changing folders clears it.
- **Play** — audio and video use the phone browser's native player with pause and seek. The PC streams the original file bytes with HTTP Range support, so seeking works without downloading the whole file first (a ticket URL is used because media elements cannot send the `X-Lull-Token` header). Playback works over both LAN and the Render cloud relay. **MKV files are supported:** when you tap an `.mkv`, Lull asks the PC's `ffmpeg` to prepare a browser-playable MP4 in the background (fast stream-copy remux for H.264 + AAC/MP3; H.264/AAC transcode for HEVC, VP9, DTS, 10-bit and other codecs), shows `Preparing MKV for playback…` with progress, then plays/seek the cached MP4. The cache lives in `%APPDATA%\Lull\transcodes` and is reused on later opens. **Other containers are not transcoded:** the phone browser must support them — MP4 with H.264/AAC is the safest baseline, WebM (VP8/VP9 + Opus) works on Android Chrome, plus MP3/M4A/WAV audio. AVI, WMV, HEVC-in-MP4 and some MOV files may not play; Lull shows “This browser can't play this video…” instead of hanging. Closing the viewer and leaving the Files tab or page stops playback and releases the stream on the PC.
- **Rename / Move** — use **⋯** on a tile or the viewer actions. Rename validates Windows naming rules (illegal characters, reserved names like `CON`, trailing dot/space). Move opens a folder picker (roots + folder list) and moves one item at a time; the destination must be on the same drive (cross-drive moves are refused with a message), and a folder cannot move into itself or a subfolder. Existing names are never overwritten: the phone sends `conflict: 'rename'`, so a duplicate becomes `name (2).ext` (or `Folder (2)`) and the toast says “Moved as …”. The API default is to return a conflict error instead.
- **No desktop playback side effects** — tapping a file to view or play it on the phone only reads its bytes and streams them to the phone. Lull never launches the file with its Windows default app, never opens a media player or Explorer window on the PC, and never calls ShellExecute for the Files feature. Rename and Move only change names/parent folders. This is enforced by a regression test (`tests/files.test.js`).
- **Remote video through Render** — when using the cloud relay, video and image bytes travel phone ← HTTPS relay ← outbound `POST /agent/stream/:id` from the PC. They never pass through the 2 MB JSON command result channel. Start/seek creates fresh Range requests; leaving or closing cancels the upload on the PC. This uses the relay's bandwidth and mobile data; LAN playback stays local and is faster for large videos. Relay and desktop must be updated together (redeploy the relay after pulling this change), and Render allows a single HTTP response for up to 100 minutes (normal seeks simply start a new Range request).
- **Limits / privacy** — Files access runs as the Windows user, so OS permissions apply; a paired phone already has the same access as the mouse/keyboard/apps/process controls. No delete, copy, upload, or edit operations exist. Grid previews request up to 30 small JPEG thumbnails per API call, but the phone now asks in **small chunks of 4 (2 chunks in flight, top rows first)** and paints each chunk as it arrives, so the first row appears immediately instead of waiting for the whole tray. Thumbnails are cached on the PC both in memory (600 entries) and on disk in `%APPDATA%\Lull\thumbnails` (keyed by path/size/mtime, capped at 3,000 files / 150 MB) so revisits and app restarts are instant, and returned as data URLs (not media streams). Media ticket URLs are random 256-bit values kept in server memory for 6 hours (max 500), are scoped to one file, and log out on restart. Text previews are capped at 256 KB, folders at 2,000 entries, and file JSON bodies at 32 KB. With the cloud relay, thumbnails, file previews and media bytes pass through Render while being viewed; without the relay, Files traffic stays on the LAN.

### Phone remote security & details

- The LAN remote is a local-network web server inside Lull, listening on port `43110` (it tries `43110`–`43119` if the port is taken; the Phone panel shows the actual address).
- By default it is **LAN-only**. If the optional Render cloud relay is configured, the desktop app also makes outbound HTTPS connections to that relay (long-poll + state pushes); the PC never accepts inbound internet connections. There is no telemetry.
- Both LAN and relay APIs require a secret token. LAN uses a persistent 128-bit token from `%APPDATA%\Lull\remote.json`; the cloud relay issues per-phone session tokens after pairing. Pairing needs the 8-character code, is rate-limited after 10 failed attempts per IP within 5 minutes, and the agent key protects the desktop↔relay link.
- LAN credentials (`token` and `pairCode`) are stored in `%APPDATA%\Lull\remote.json`. Delete that file and restart Lull to rotate the pairing code and invalidate old phones/LAN links.
- The phone polls state once per second while its screen is on and pauses polling when the browser tab is hidden.
- If Windows asks whether Lull may use the network (Windows Firewall prompt), allow Private networks. Phones on guest/isolated Wi-Fi may not be able to reach the PC.

## Cloud relay (Render) — access from anywhere

Lull itself cannot run on a Render server: turning off monitors and keeping the PC awake only work on the Windows desktop. What runs on Render is a small, dependency-free **relay** (`relay/server.js`) that serves the same phone web app over HTTPS and bridges it to the desktop Lull app, which connects outbound.

```
Phone (anywhere) ──HTTPS──▶ lull-relay on Render ◀──outbound HTTPS long-poll── Lull desktop on the PC
```

Every command still executes locally on the PC. The relay only sees timer state, command payloads/results, and desktop snapshots while a preview is open. With the Files tab it also sees ticket-authorized file metadata/text previews and pipes media/image/PDF bytes through `/agent/stream/:id` without storing them. **Files and streaming require this version of both the relay and the desktop app** — redeploy `relay/server.js` together with updating Lull; older relays do not have `/api/files/*` or `/agent/stream/:id`.

What is in the repo for Render:

- `relay/server.js` — relay server; zero npm dependencies; listens on `$PORT`, requires `AGENT_KEY`.
- `render.yaml` — Render Blueprint: free `node` web service `lull-relay`, region `oregon`, start `node relay/server.js`, health check `/healthz`, prompts for `AGENT_KEY`.
- `src/cloud.js` — desktop outbound agent: registers the pairing code, pushes state, long-polls `/agent/commands?wait=20000`, posts results, reconnects with backoff, and opens detached outbound byte uploads to `/agent/stream/:id` for Files playback.

### Deploy steps

1. Push the Lull repo (`O:\Ai\apps\lull`) to GitHub.
2. In Render: **New + → Blueprint**, pick the repo, and apply `render.yaml`. Enter an `AGENT_KEY` value (a long random string you keep) when prompted. Wait for the service to go live; open `https://<service>.onrender.com/healthz` and expect `{"ok":true,...}`.
3. On the PC, tell the desktop Lull app where the relay is by creating `%APPDATA%\Lull\cloud.json`:

   ```json
   {
     "url": "https://<service>.onrender.com",
     "agentKey": "<the same AGENT_KEY you entered in Render>"
   }
   ```

   Or set environment variables `LULL_CLOUD_URL` and `LULL_CLOUD_AGENT_KEY` before starting Lull.
4. Restart Lull. The **Phone** panel switches to **“Works anywhere via cloud relay”**: its QR code opens the Render HTTPS URL with `?c=<pair code>`, and scanning it on your phone auto-pairs over the internet. The same code still works on the LAN; the panel keeps the local URL as a hint and falls back to the LAN QR if the relay is unreachable.
5. After entering the code (or scanning the cloud QR) the phone stays paired to the relay and the full remote UI — including **Wake displays** while Lull mode is active — works over cellular.

### Render free-plan notes

- Free web services sleep after 15 minutes without traffic. While the cloud relay is configured and Lull is running, the desktop long-polls the relay every 20 seconds, which keeps the service awake — and uses up Render free instance hours (750/month per workspace). If Lull quits or the PC goes offline, the relay sleeps; the next phone request (or desktop reconnect) wakes it, which can take up to a minute.
- Render restarts clear relay memory: phone session tokens are lost, so phones may ask for the pairing code again (scanning the desktop Phone QR auto-pairs), and the desktop re-registers automatically. Use a paid always-on instance if you want to avoid cold starts.
- Keep `AGENT_KEY` secret. Anyone with the Render URL and the 8-character pairing code can control Lull on the PC; delete/rotate `remote.json` to change the code, and change `AGENT_KEY` in both Render and `cloud.json` to revoke the desktop link.

## Run from source

Requirements: Windows 10/11, Node.js 20+ (built with Node 26 / Electron 45). Optional: `ffmpeg.exe` for MKV playback — the portable build bundles it from `O:\Ai\_runtime\ffmpeg.exe` when present; `npm start` looks for `LULL_FFMPEG`, `native\ffmpeg.exe`, `O:\Ai\_runtime\ffmpeg.exe`, then `ffmpeg` on PATH.

```powershell
cd O:\Ai\apps\lull
npm install
npm run build:helper   # compiles native/DisplayOff.exe, DisplayState.exe, ProcessHelper.exe, InputHelper.exe, AppHelper.exe and ThumbnailHelper.exe with Windows' built-in C# compiler
npm start
```

## Build the portable app

```powershell
npm run package
```

This produces:

- `release/Lull-win32-x64/Lull.exe` — portable folder app
- `release/Lull-1.0.0-win-x64.zip` — the same folder zipped

You can move either the folder or the zip anywhere (for example to a Desktop folder) and run `Lull.exe`. No installer is required.

To rebuild the icons (optional, needs Python + Pillow):

```powershell
py scripts/make_icons.py
```

## How it works

| Piece | Role |
| --- | --- |
| `src/main.js` | Timer state machine, tray menu, window, power requests via Electron's `powerSaveBlocker`, phone remote wiring, file manager wiring. |
| `src/remote.js` | LAN HTTP server, pairing/token auth, rate limiting, QR code generation, static files, the token-protected JSON API, and ticket-authenticated Files content streaming with HTTP Range. |
| `src/files.js` + `src/files/` | Main-process file service (pure Node, no Electron/native helper): quick roots, folder listing, stat, text preview, Windows path/name validation, same-drive rename/move with conflict handling, and range-aware file streams. |
| `src/processes.js` | Wrapper around `ProcessHelper.exe`: cached process snapshots, details, PID validation, ending processes with protected-process rules. |
| `src/input.js` | Validates phone mouse/keyboard requests and manages the persistent `InputHelper.exe` process, including idle/quit release of held buttons. |
| `src/apps.js` | Start Menu app catalog from `AppHelper.exe` (cached list + icons), running-app detection, open-first sorting, pinned IDs in `apps.json`, safe launch by app ID, and on-demand desktop snapshot capture. |
| `src/cloud.js` | Outbound desktop agent for the optional cloud relay: registration, state push, long-poll for commands, reconnect/backoff, and detached raw-byte uploads for Files media streams. |
| `src/display-state.js` | Main-process wrapper around `DisplayState.exe`: spawns the watcher hidden, parses its JSON display-state reports, exposes the latest reported state, and restarts the helper if it exits unexpectedly. |
| `src/thumbnails.js` | Main-process thumbnail service for the Files grid: validates image/video paths, runs `ThumbnailHelper.exe` with a small concurrency pool, validates JPEG data URLs, and caches previews in memory by path/size/mtime/output size and on disk. |
| `src/video-prepare.js` | Main-process MKV preparation: probes codecs with ffmpeg, remuxes H.264 + AAC/MP3 to MP4 (stream copy) or transcodes unsupported codecs to H.264/AAC, reports progress, caches MP4s in `%APPDATA%\Lull\transcodes`, prunes old files, and stops ffmpeg jobs on quit. |
| `relay/server.js` | Dependency-free Render relay: serves the phone web app, pairs phones, bridges commands/state to the desktop agent, issues Files tickets, and pipes `/api/files/content` ranges from agent `/agent/stream/:id` uploads to the phone. |
| `render.yaml` | Render Blueprint for the `lull-relay` web service. |
| `src/remote/` | Responsive phone web app (`index.html`, `remote.css`, `remote.js`, `files.css`, `files.js`, `manifest.webmanifest`). |
| `src/preload.js` | Minimal `contextBridge` API exposed as `window.lull`. |
| `src/renderer/` | Frameless desktop UI (countdown ring, presets, custom duration, controls, status, footer, Phone pairing panel). |
| `native/DisplayOff.cs` | Tiny C# helper: no args turns every display off; `--wake` wakes displays; `--check` verifies it runs. |
| `native/DisplayState.cs` | C# display-state watcher: registers for Windows' `GUID_CONSOLE_DISPLAY_STATE` power notification and writes JSON `on`/`off`/`dimmed` reports to stdout (including the current state on startup); `--check` verifies it runs. |
| `native/ThumbnailHelper.cs` | C# grid-thumbnail helper (`thumb <path> [size]`): uses Windows Shell `IShellItemImageFactory` thumbnail providers (with a GDI+ image fallback) to return a small JPEG data URL for images/videos without opening the file or launching an app; `--check` verifies it runs. |
| `native/ProcessHelper.cs` | C# process helper (`list`, `detail`, `kill`): samples CPU over ~300 ms, reads .NET process metrics + WMI (command line, parent, owner), checks protected processes, and ends a process by PID. |
| `native/InputHelper.cs` | C# input helper: reads mouse/keyboard commands from stdin and injects relative mouse moves, buttons, wheel, Unicode text and key combos with `SendInput`. |
| `native/AppHelper.cs` | C# app helper (`list`, `processes`, `open`, `capture`): enumerates Start Menu shortcuts with icons, snapshots running process names, launches a validated shortcut path, and captures a scaled JPEG snapshot of the virtual desktop. |
| `assets/` | Generated moon-and-sparkle app/tray icons (`icon.ico`, `icon.png`, `tray.ico`, `tray.png`). |

Power requests held while Lull runs:

- Always: `prevent-app-suspension` → `PowerRequestExecutionRequired` (blocks automatic system sleep, allows displays to sleep).
- While a timer is running: additionally `prevent-display-sleep` → `PowerRequestDisplayRequired` (keeps displays on until the timer fires).

When the timer ends, the display request is released and `native/DisplayOff.exe` is spawned to switch the monitors off. The execution request remains held for as long as Lull runs.

### Phone API

The LAN server and the cloud relay expose the same phone API. All endpoints except `POST /api/pair` require the `X-Lull-Token` header; timer/mouse commands return `{ ok, state }`, while Files/processes/apps data endpoints return `{ ok, data }` (errors are `{ ok: false, error }`). The Files content endpoint is authenticated by a ticket instead (HTML media elements cannot send custom headers).

Agent-only endpoints on the relay (`/agent/register`, `/agent/state`, `/agent/commands`, `/agent/result`, and the raw stream upload `/agent/stream/:id`) require the `X-Lull-Agent-Key` header and are used only by the desktop app.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/pair` `{code}` | Exchange the 8-character pairing code for the access token. |
| `GET /api/state` | Current timer state. |
| `POST /api/start` `{seconds}` | Start a timer. |
| `POST /api/pause`, `/api/resume`, `/api/cancel` | Timer controls. |
| `POST /api/extend` `{seconds}` | Extend the current timer (default 300 seconds). |
| `POST /api/displays-off` | Enter Lull mode (turn displays off, keep PC awake). |
| `POST /api/wake` | Wake displays; exits Lull mode if active. |
| `POST /api/show` | Bring the desktop window to the front. |
| `GET /api/processes` | Process snapshot: per-process CPU %, CPU time, memory, threads, handles, session, start time, path and protected/Lull flags. |
| `POST /api/processes/detail` `{pid}` | Full detail for one process (WMI command line, owner/user, parent, version info, virtual/peak/paged memory, priority, window title, etc.). |
| `POST /api/processes/end` `{pid}` | End a process (403 for protected Windows processes and Lull itself). |
| `GET /api/apps` | Start Menu app catalog, open apps first: `{apps: [{id, name, folder, running, pinned, hasIcon}], pinned, total, scannedAt}`. No file paths or icons are sent. |
| `GET /api/apps/icons` | Icon data URLs keyed by app ID (`{icons: {id: "data:image/png;base64,…"}}`), fetched separately from the list. |
| `POST /api/apps/open` `{id}` | Launch a discovered Start Menu app by its 12-character hex ID. |
| `POST /api/apps/pin` `{id, pinned}` | Pin or unpin an app; returns the ordered `pinned` ID list. |
| `GET /api/desktop/screenshot` | Capture the PC desktop on demand: `{image: "data:image/jpeg;base64,…", width, height, capturedAt}` (scaled to at most 1600 px on the longest side, under 1.5 MB). |
| `POST /api/mouse` `{op, ...}` | Inject phone mouse/keyboard input on the PC. `op` is `move` (`dx`, `dy`), `click` (`button`, optional `count` 1–3), `down` / `up` (`button`), `wheel` / `hwheel` (`delta`, 120 per notch), `text` (`text`, up to 500 characters) or `key` (`key`, e.g. `enter`, `backspace`, `ctrl+a`). |
| `GET /api/files/roots` | Quick roots: `{ roots: [{id, label, path}] }` (Home, existing known folders, local drives). |
| `POST /api/files/list` `{path}` | Folder listing with entries `{name, type, kind, size, modifiedAt, mime}`, `parent`, `total`, `truncated`, `scannedAt`. |
| `POST /api/files/stat` `{path}` | Metadata for one file or folder. |
| `POST /api/files/text` `{path}` | Text preview `{text, byteLength, returnedBytes, truncated, encoding}`; non-text files return 415. |
| `POST /api/files/rename` `{path, name}` | Rename a file or folder (409 if the name exists; case-only rename allowed). |
| `POST /api/files/move` `{source, destinationDir, conflict?}` | Move one file/folder on the same drive; `conflict` is `error` (default) or `rename` (keep both). 409 for existing name, cross-drive move or moving a folder into itself. |
| `POST /api/files/ticket` `{path, download?}` | Issue a 6-hour media ticket `{ticket, url, expiresAt}`; no token is needed on the returned `url`. |
| `POST /api/files/thumbnails` `{paths}` | Up to 30 file paths → `{thumbs: {path: "data:image/jpeg;base64,…" \| null}}` for grid previews of images/videos (other kinds return `null`). |
| `POST /api/files/prepare` `{path}` | Prepare an `.mkv` for browser playback: `{status:'preparing', progress?, mode?}`, `{status:'ready', path}` (cached MP4 path), or `{status:'error', error}`. Poll until ready, then request a ticket for the returned `path`. |
| `GET`/`HEAD` `/api/files/content?ticket=…` | Stream file bytes with `Range`/`206`, `416`, `HEAD`, safe MIME/CSP headers and `Content-Disposition`; ticket-authenticated only. |
| `POST /api/quit` | Quit Lull (allows Windows to sleep again). |

The mouse endpoint accepts relative pointer moves and injects them directly into Windows, so treat a paired phone like physical access to the PC's mouse and keyboard. Likewise, the apps endpoints can launch any application in the PC's Start Menu, and the Files endpoints read and move files on the PC's local drives as the Windows user. The screenshot endpoint only returns an image when a paired phone explicitly asks for one, but through the cloud relay that image passes through Render; Files previews and media streams also pass through Render when the cloud relay is used. Leave the relay unconfigured if you don't want that traffic leaving your LAN.

## Notes

- The native helpers are intentionally dependency-free (compiled with the .NET Framework C# compiler that ships with Windows) and are resolved relative to the app, so the portable folder can live anywhere.
- Electron's `sandbox`, `contextIsolation: true`, and a strict CSP are enabled in the desktop renderer and remote pages.
- Timer state lives in the main process, so the timer keeps counting accurately while the window is hidden or the renderer is throttled.
- Process details come from `native/ProcessHelper.exe` (compiled by `npm run build:helper`). CPU % is sampled over ~300 ms and normalised across logical processors like Task Manager. Ending processes owned by another user or an elevated process may fail with “Access is denied” unless Lull runs as administrator.
- Phone mouse/keyboard input comes from `native/InputHelper.exe`. Relative movements go through the normal Windows pointer-speed/acceleration setting, and text/keys are delivered to the foreground app on the PC. On Windows, input injection from a normal-privilege app may not reach apps running elevated as administrator.
- Desktop app discovery, running-process snapshots, launching and desktop capture come from `native/AppHelper.exe` (compiled by `npm run build:helper`). The first catalog scan reads Start Menu shortcuts and extracts icons and can take a couple of seconds; Lull caches the catalog and icons in memory and refreshes them in the background. Apps that are not in the Start Menu (for example Store/MSIX-only apps without a shortcut) are not listed, and a pinned app stays saved but is ignored if its shortcut is later removed. Desktop snapshots use GDI `CopyFromScreen` across the DPI-aware virtual screen, scale down to at most 1600 px on the longest side and encode JPEG at decreasing quality to stay under the relay's 2 MB result limit; when displays are off (Lull mode or Windows idle) the capture is typically black, and the mouse cursor is not drawn.
- **MKV playback and ffmpeg.** Tapping `.mkv` starts a preparation job on the PC (`src/video-prepare.js`): ffmpeg probes the streams and either stream-copies (`-c:v copy -c:a copy`, fast) when the file is H.264 with `yuv420p` + AAC/MP3, or transcodes to H.264/AAC (`libx264 -preset veryfast -crf 23`, `aac 128k`). Output goes to `%APPDATA%\Lull\transcodes\<hash>.mp4` (temp `.part-*.mp4` then atomic rename), keyed by source path/size/mtime; up to 24 files / 20 GB are kept. The phone polls `/api/files/prepare` and shows progress, then streams the prepared MP4 with the normal Range/ticket path. ffmpeg is resolved from `LULL_FFMPEG`, the app's `native\ffmpeg.exe` (bundled in the portable release), `O:\Ai\_runtime\ffmpeg.exe`, then PATH. Only reading/encoding happens; nothing is opened on the desktop.
- Grid thumbnails come from `native/ThumbnailHelper.exe` (compiled by `npm run build:helper`) through Windows Shell `IShellItemImageFactory` thumbnail providers, with a direct GDI+ decode fallback for still images. Video previews require a registered Shell thumbnail provider/codec; when extraction fails the tile falls back to its kind icon. The helper only produces a small JPEG preview and never opens files or launches applications. The main process runs up to **8 helper extractions concurrently**, gives each file a **5-second timeout**, caches previews in memory (600 entries, LRU) and on disk in `%APPDATA%\Lull\thumbnails` (pruned to 3,000 files / 150 MB), and the phone requests thumbnails in progressive **chunks of 4 with 2 concurrent requests**, in visible row order, applying each chunk immediately. The grid uses an IntersectionObserver sentinel plus a scroll fallback to load the next batch automatically.
- **Display state is reported, not guessed.** `native/DisplayState.exe` listens for `PBT_POWERSETTINGCHANGE` / `GUID_CONSOLE_DISPLAY_STATE` and emits `{"event":"display","state":"on|off|dimmed","value":...}` lines. Windows sends the current value immediately when the notification is registered and again on every console display-state change, so waking monitors with the mouse/keyboard or Windows idle sleep immediately updates the desktop chip, dial subtitle, tray tooltip, and phone remote (through LAN state or relay-pushed state; the relay's state sanitizer preserves `displayState`/`displayStateAt`). If the helper is missing or crashes, `src/display-state.js` retries it and the UI temporarily falls back to the timer/Lull mode until a report arrives. This tracks Windows' console display state, not per-monitor DDC/CI power or the monitor's own power button; a monitor powered off at its own switch while Windows still thinks the console is on cannot be distinguished.
- Lull makes no outbound network requests and sends no telemetry unless the optional cloud relay is configured; then it only talks to your configured Render URL.
- The Files feature needs **no new native helper and no new npm dependency**: `src/files.js` and `src/files/*` use Node's built-in `fs`, `path`, `crypto`, and streams inside the Electron main process. The phone UI lives in `src/remote/files.js`/`files.css`.
- Tests for the Files backend use Node's built-in test runner: `node --test tests/*.test.js` from `O:\Ai\apps\lull` (covers path/name rules, listing, range parsing, tickets, download stream metadata, LAN HTTP API, relay JSON parity, remote Range/seek playback, abort cleanup, and the relay's long-upload timeout configuration).
