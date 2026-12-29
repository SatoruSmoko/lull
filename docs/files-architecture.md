# Lull Files: Architecture and Implementation Blueprint

Status: **implemented** in this repo (kept as the architecture reference). It describes exactly what was built and why; the application implementation lives in the files listed in §4.

Target repo: `O:\Ai\apps\lull` (Electron + plain Node servers, no build step for `src/` or `relay/`).

---

## 1. Summary

Add a **Files** view to Lull's phone remote. A paired phone can:

- browse local drives/folders starting from quick roots (Home, Desktop, Documents, Downloads, Music, Pictures, Videos, drive letters);
- view files: images, text/code previews, PDFs, and file details;
- play audio and video with native HTML controls, including seeking (HTTP Range);
- **rename** or **move** files and folders (same drive, never overwriting);
- do all of the above both over the **LAN remote** and through the **Render cloud relay**.

The desktop window stays as it is (Timer + Processes). The Files feature is a phone-remote feature; the shared file service is still reusable from the desktop later.

### Fixed decisions (do not re-litigate during implementation)

| Topic | Decision |
| --- | --- |
| Surface | Phone remote `src/remote/` only. No `preload.js` or renderer changes. |
| Filesystem authority | Electron main process, new pure-Node `src/files.js`. No native helper exe. |
| Access model | Local absolute drive paths (`C:\...`). No UNC, device, or relative paths. OS ACLs apply. |
| Transports | One HTTP contract with two implementations: LAN (`src/remote.js`) and cloud relay (`relay/server.js` + `src/cloud.js`). Responses are identical. |
| Moves | One source item per request. Same-volume atomic `fs.rename`; cross-volume returns `409` with a clear message. Never overwrite. Conflict policy is `error` (default) or `rename` ("keep both", appends ` (2)`). |
| Delete/copy/upload/edit | Out of scope. No endpoints, no UI. |
| Preview formats | Images (jpg/jpeg/png/gif/webp/bmp/avif), text/code (extension list), PDF (open link), audio, video. Everything else shows metadata only. |
| Playback | Native `<audio controls>` / `<video controls playsinline>`; no custom player, no transcoding, no HLS. Seeking relies on HTTP Range. |
| Desktop side effects | **Viewing/playing only reads bytes to the phone.** Never launch the file, its default app, Explorer, or a desktop media player (no ShellExecute/`shell.openPath`/child process). Rename/move only change names/parent folders. |
| Thumbnails / metadata extraction | Out of scope for v1. List rows use kind icons only. |
| Auth for media | Short-lived unguessable **tickets** in server memory. Media elements cannot send `X-Lull-Token`. |
| Relay streaming | New outbound binary stream pipe (`/agent/stream/:id`) so video bytes never pass through the 2 MB JSON command result channel. |
| Remote video | **Required, not optional:** video must play with seek over the Render cloud relay from a phone off the LAN, not just over LAN. |
| Dependencies | None added. Node built-ins (`fs`, `path`, `http`, `https`, `crypto`, `stream`) only. |

### Remote video playback guarantee (required acceptance gate)

Viewing video **remotely — from outside the home network through the Render cloud relay — is a must-have part of this feature, not an optional enhancement**. The implementation is not complete unless all of the following are true:

- A phone on cellular data (or another Wi-Fi network) opens Lull through the relay URL, goes to **Files**, opens a video, sees native `<video controls playsinline>` controls, plays, pauses, seeks forward/backward, and opens another video.
- The bytes travel `phone <-- HTTPS relay <-- outbound POST /agent/stream/:id <-- FileManager.openStream(...)`. There must be **no** fallback that downloads the whole video into a JSON result, base64, data URL, or Blob, and no requirement that the phone be on the LAN.
- Long videos are not cut off by an arbitrary timeout: the relay's Node HTTP server must set `server.requestTimeout = 0` (see §7.2) because Node's 5-minute default would kill a long `/agent/stream` upload. Render documents a 100-minute limit per HTTP response; browsers re-request ranges after seeks, errors, or a closed stream, so normal playback/seek must recover by issuing a new Range request.
- Seeking must work with HTTP Range (`206 Partial Content`) through both LAN and relay, and aborting/leaving the viewer/tab must release the PC's file handle and outbound upload.
- Lull streams the **original bytes**; it does not transcode. Playback therefore requires a container/codec the phone browser can decode. Baseline that must work and be tested: **MP4 (H.264 video + AAC audio)** in mobile Chrome/Safari; WebM (VP8/VP9 + Opus) on Android Chrome; audio MP3/M4A/WAV. MKV, AVI, WMV, HEVC, and some MOV/FLV files may not play depending on the phone browser; the viewer must show a clear "This browser can't play this video" message rather than hang. If future requirements demand arbitrary non-browser formats, that is a separate ffmpeg transcoding feature (new dependency/CPU cost), explicitly outside this handoff.

---

## 2. What exists today (facts the implementer must respect)

| File | Current behavior relevant to Files |
| --- | --- |
| `src/main.js` | Starts `createRemoteControl({ actions })` for LAN and `createCloudAgent({ actions })` for the relay. Creates managers like `appManager = createAppManager(...)` in `init()`. `before-quit` stops `inputController`, `remoteControl`, `cloudAgent`. |
| `src/remote.js` | LAN HTTP server on `43110` (+ next 9 ports). `createRemoteControl` owns `STATIC_ROUTES`, token auth (`X-Lull-Token`), `handleApi(req, res, pathname)`, `readJsonBody(req)` with `MAX_BODY_BYTES = 4096`, and `runAction` (which returns `{ ok, state }`). `handle(req, res)` calls `handleApi(req, res, url.pathname)` — the query string is currently discarded. Static routes are served from `src/remote/`. |
| `src/cloud.js` | Outbound relay agent. Registers, pushes state, long-polls `/agent/commands?wait=...`, and runs `handleCommand` **serially** in `runLoop`. `handleCommand` calls `actions[command.action](payload)`, posts `/agent/result` as `{ id, ok, state, data?, error?, status? }`, and only then returns to polling. `requestJson` uses `fetch` + JSON. |
| `relay/server.js` | Zero-dependency Render service. Serves `src/remote/` static files and the same phone API. `ACTIONS` maps POST paths to command actions. `enqueueCommand(action, payload)` queues `{ id, action, payload }` and waits for `/agent/result`. `MAX_BODY_BYTES = 4096`; `MAX_AGENT_RESULT_BYTES = 2 MB`; default command timeout **10 s**. Phone tokens live in a `Set` in memory. `handleAgent` only understands `/agent/*`; `/agent/result` goes through `readJsonBody`. `PAGE_CSP` is defined at the top and in `src/remote/index.html`. |
| `src/apps.js` | Good reference for a manager module: `codedError(message, statusCode, code)`, `execFile` helper, cached state, dataDir JSON persistence. |
| `src/remote/index.html` | Tab bar `#m-tab-timer`, `#m-tab-apps`, `#m-tab-processes`, `#m-tab-mouse`; matching `<main>` views. Overlays (`#detail-overlay`, `#screen-overlay`) sit after `#app-view`. CSP meta tag allows `script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'`. |
| `src/remote/remote.js` | Single classic script (2160 lines). `apiFetch(path, {method, body})` adds `X-Lull-Token`, parses JSON, returns `{ ok:true, ... }` or `{ ok:false, error, unauthorized? }` — it **does not throw**. `setMobileView(view)` whitelists `'timer' | 'apps' | 'processes' | 'mouse'`, toggles views/classes/aria, starts/stops polling, calls `window.scrollTo(0, 0)`. `startApp()` and startup are at the bottom. |
| `src/remote/remote.css` | Dark theme variables (`--bg`, `--text`, `--amber`, `--mint`, `--danger`, borders). `.app-view.is-processes/is-apps/is-mouse` get `height: 100dvh; overflow: hidden`. `.view-switch` is a centered flex pill; 5 tabs will be tight on narrow phones. |
| `scripts/package.js` | Packages `src/`, `native/`, `assets/`; ignores `release`, `scripts`, `.git`, `relay`, `render.yaml`, `README.md`. Requires existing helper exes (no new one is needed). |

### Why the existing command channel cannot stream video

`/agent/commands` → `/agent/result` carries JSON. Results are capped at **2 MB**, commands at **4 KB**, and commands are serialized through one long-poll loop with a 10-second default timeout. Base64 video inside that channel would be slow, memory-heavy, and would block timer/process commands while playing. Therefore:

- small metadata and text previews use normal JSON commands;
- bytes for media/images/PDFs use a dedicated streaming path on LAN, and a dedicated raw-byte upload pipe on the relay.

---

## 3. Target architecture

```
                         Phone browser (src/remote/)
        ┌───────────────────────────────────────────────────────────┐
        │ index.html + remote.css + remote.js                       │
        │ files.css + files.js  (window.LullFiles)                  │
        └───────────────┬───────────────────────────┬───────────────┘
                        │ JSON fetch + X-Lull-Token │ <img>/<video>/<audio>/fetch(ticket URL)
          ┌─────────────▼─────────────┐   ┌─────────▼────────────────────────────┐
          │ LAN remote (src/remote.js)│   │ Cloud relay (relay/server.js)         │
          │ :43110                    │   │ HTTPS on Render                       │
          │ - token auth              │   │ - phone tokens, ticket store          │
          │ - ticket store            │   │ - JSON API -> enqueueCommand          │
          │ - actions -------------+  │   │ - /api/files/content (ticket, Range)  │
          └─────────────────────────┼──┘   └──────────┬─────────────────▲─────────┘
                                    │                 │ long-poll       │ POST /agent/stream/:id
                                    │                 │ commands        │ (raw bytes, backpressure)
                                    │        ┌────────▼─────────────────┴─────────┐
                                    │        │ Cloud agent (src/cloud.js)          │
                                    │        │ - long-poll, post /agent/result     │
                                    │        │ - fire-and-forget stream upload     │
                                    │        └────────┬───────────────────┬────────┘
                                    │                 │                   │
                                    ▼                 ▼                   ▼
                         ┌──────────────────────────────────────────────────────┐
                         │ FileManager  (src/files.js + src/files/*.js)         │
                         │ listRoots/listDirectory/statFile/readText/           │
                         │ renameEntry/moveEntry/openStream                     │
                         │ Node fs.promises + Readable streams; no Electron API │
                         └──────────────────────────┬───────────────────────────┘
                                                    ▼
                                        Local Windows filesystem
```

### Design rules

1. **One filesystem authority.** Only `FileManager` touches user files. `remote.js`, `relay/server.js`, `cloud.js`, and the phone UI never re-implement path or move rules.
2. **One API shape on both transports.** Same paths, methods, JSON bodies, and response JSON. The UI never branches on LAN vs relay.
3. **Bytes never enter the JSON command channel.** Only metadata (`FileStreamMeta`) does; raw bytes use LAN direct piping or the relay stream pipe.
4. **End-to-end backpressure.** Use streams (`pipe`/`pipeline`) everywhere. Do not buffer a whole file, do not base64 media, do not `await` an upload inside the cloud command loop.
5. **No active content from the remote origin.** User files must never be served as `text/html`, JavaScript, or `image/svg+xml`. Text-like formats are rendered as text; risky types are served as `text/plain`.
6. **Never overwrite.** Moves/renames fail with `409` unless the caller explicitly asks for `conflict:'rename'`.

---

## 4. Files to add and change

### New files

| File | Purpose |
| --- | --- |
| `src/files.js` | `createFileManager({ knownFolders, log })` façade; all filesystem operations; streaming metadata. |
| `src/files/paths.js` | Path normalization/validation, Windows filename rules, child joining, containment checks, conflict-name generation. Pure functions. |
| `src/files/kinds.js` | Extension → `{ kind, mime }` classification, text-kind predicate. Pure data/functions. |
| `src/files/range.js` | `parseRange(header, size)` and response-header helpers (`buildStreamHeaders`, `contentDisposition`). Pure functions. |
| `src/files/tickets.js` | `createTicketStore({ ttlMs, max, now, randomBytes })`; pure Node, required by both `src/remote.js` and `relay/server.js`. |
| `src/remote/files.js` | Phone Files UI controller, exposed as `window.LullFiles` (`init`, `activate`, `deactivate`, `onPageHide`). |
| `src/remote/files.css` | Styles for the Files tab, rows, and overlays (loaded after `remote.css`). |
| `tests/files.test.js`, `tests/tickets.test.js`, `tests/remote-files.test.js`, `tests/relay-files.test.js` | `node:test` coverage (see §11). |

### Modified files

| File | Changes |
| --- | --- |
| `src/main.js` | Create `fileManager` in `init()`; add LAN file actions; add cloud file actions including `filesOpenStream`. |
| `src/remote.js` | Add static routes `/files.css` and `/files.js`; add ticket store; extend `readJsonBody(req, maxBytes)`; add `/api/files/*` routes; add unauthenticated ticket-only `/api/files/content`; pass full `url` to `handleApi`. |
| `src/cloud.js` | Special-case `filesOpenStream` to return stream handle separately; add detached raw-byte upload to `/agent/stream/:id`; track and abort uploads in `stop()`. |
| `relay/server.js` | Add static routes for `files.css`/`files.js`; add phone `/api/files/*` routes; relay-side ticket store; content tunnel; `/agent/stream/:id` raw upload endpoint; pending stream bookkeeping. |
| `src/remote/index.html` | Add Files tab button, Files `<main>`, Files overlays, links to `files.css` and `files.js`. |
| `src/remote/remote.js` | Add tab/view element refs; allow `'files'` in `setMobileView`; initialize/activate/deactivate `window.LullFiles`; call `onPageHide`. |
| `src/remote/remote.css` | Add `.app-view.is-files`; make 5-tab `.view-switch` fit/scroll on narrow screens. |
| `scripts/package.js` | Add `/docs($|\/)` and `/tests($|\/)` to `ignore` so docs/tests are not packed into the app. |
| `README.md` | Document the Files tab, limits, streaming over relay, API endpoints, and security notes (see §12). |

No changes to `package.json` dependencies, `scripts/build-helper.ps1`, `native/`, `src/preload.js`, or `src/renderer/`.

---

## 5. Core file service

### 5.1 Constants

Put in `src/files.js` (export the ones used by tests):

```js
MAX_PATH_CHARS = 4096;
MAX_NAME_CHARS = 255;
MAX_DIRECTORY_ENTRIES = 2000;
MAX_TEXT_BYTES = 256 * 1024;
NAME_CONFLICT_ATTEMPTS = 1000;
MUTATION_STAT_CONCURRENCY = 32; // per-entry stat concurrency while listing
```

Ticket constants in `src/files/tickets.js`:

```js
TICKET_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
MAX_TICKETS = 500;
TICKET_BYTES = 32; // randomBytes(32) -> 64 hex chars
```

HTTP limits in both servers:

```js
MAX_FILE_BODY_BYTES = 32 * 1024; // file JSON bodies may contain two long paths (JSON-escaped)
MAX_ACTIVE_STREAMS = 16;         // concurrent content streams per server process
```

### 5.2 Error model

Use the existing `codedError` pattern from `src/apps.js`:

```js
function codedError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}
```

Messages are user-facing and must not expose stack traces. Codes are internal/test-facing. HTTP layers send `{ ok:false, error }` and use `error.statusCode`; for status ≥ 500 they replace the message with a generic fallback and log the real error.

| Code | HTTP | When |
| --- | --- | --- |
| `invalid_path` | 400 | Not an absolute local drive path, empty, NUL/control chars, too long, UNC/device path. |
| `invalid_name` | 400 | Rename target is empty, too long, contains separators/illegal characters, ends in dot/space, is `.`/`..`, or is a reserved device name. |
| `invalid_request` | 400 | Bad `conflict` value, `sources` not a string, etc. |
| `not_a_directory` | 400 | Listing a file, or move destination is a file. |
| `not_a_file` | 400 | `stat`/`readText`/`openStream` target is a folder (except `readText` on folder). |
| `not_text` | 415 | `readText` on a file whose kind is not `text`. |
| `not_found` | 404 | Source/destination/target does not exist. |
| `access_denied` | 403 | `EACCES`/`EPERM` from Windows ACLs. |
| `destination_exists` | 409 | Move conflict with `conflict:'error'`, or rename target already exists (and is not a case-only rename). |
| `move_into_self` | 409 | Destination is inside the source folder being moved. |
| `cross_device` | 409 | `fs.rename` returned `EXDEV` (different drive). |
| `same_location` | 400 | Move destination is already the item's parent folder. |
| `path_too_long` | 400 | Surpassed `MAX_PATH_CHARS`/`MAX_NAME_CHARS` or Windows returns `ENAMETOOLONG`. |
| `stream_limit` | 503 | More than `MAX_ACTIVE_STREAMS` streams open. |
| `helper_failed`-style fallback | 500 | Unexpected filesystem error. HTTP message: `The file command failed on the PC.` |

Map Node errors in one `mapFsError(error, fallbackMessage)` helper:

- `ENOENT` → `not_found`/404
- `EACCES`, `EPERM` → `access_denied`/403
- `ENOTDIR` → `not_a_directory`/400
- `EISDIR` → `not_a_file`/400
- `ENAMETOOLONG` → `path_too_long`/400
- `EEXIST` → `destination_exists`/409
- `EXDEV` → `cross_device`/409
- anything else → 500.

### 5.3 Path rules (`src/files/paths.js`)

All filesystem logic is Windows-oriented. Use `path.win32` explicitly so behavior does not depend on `path` aliases.

#### `normalizeAbsolutePath(input)`

1. `typeof input === 'string'`, length 1..`MAX_PATH_CHARS`.
2. Reject if it contains `\0` or any character `< 0x20` or `0x7f`.
3. Reject if it starts with `\\` (this rejects UNC `\\server\share` and device `\\?\...`, `\\.\...`). Also reject `/^\\\\[?.]/`.
4. Accept only `/^[A-Za-z]:[\\/]/` (e.g. `C:\` or `C:/Users`). Reject bare `C:` and drive-relative `C:foo`.
5. Replace `/` with `\`, run `path.win32.normalize`, uppercase the drive letter, and remove a trailing backslash unless the result is a drive root (`C:\` stays `C:\`; `C:\Users\` becomes `C:\Users`).
6. Return the normalized string.

Use this for **every** path from a request before touching the filesystem: list, stat, text, rename source, move source, move destination, ticket issue is validated again when the stream opens.

#### Other helpers

- `isDriveRoot(p)` — `path.win32.parse(p).root.toLowerCase() === p.toLowerCase()`.
- `childPath(dir, name)` — `path.win32.join(dir, name)`; caller must validate `name` (no separators).
- `dirname(p)` — `path.win32.dirname(p)`.
- `isSameOrInside(candidate, dir)` — lowercase both, strip trailing `\` (except roots), return `candidate === dir || candidate.startsWith(dir + '\\')`.
- `validateEntryName(name)`:
  - string, length 1..`MAX_NAME_CHARS` (do not trim; preserve user's name);
  - not `.` and not `..`;
  - no `/`, `\`, `\0`, control chars (`< 0x20`, `0x7f`);
  - no `< > : " | ? *`;
  - must not end with `.` or space;
  - basename (before the first dot) uppercased must not be a reserved device: `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9` (reject with or without extension).
  - Return the name unchanged.
- `autoRenameCandidate(originalName, isDirectory, attempt)`:
  - attempt starts at 2.
  - Folders: `${originalName} (${attempt})`.
  - Files: split at the **last** dot if `lastDot > 0`; `${stem} (${attempt})${ext}`. Dotfiles (`.env`) keep `.env (2)`; no extension → `name (2)`.
  - Ensure candidate length ≤ `MAX_NAME_CHARS` by truncating the stem before adding the suffix.
- `isCaseOnlyRename(oldPath, newPath)` — `oldPath.toLowerCase() === newPath.toLowerCase()` and not equal.

#### Client-side path joining

The UI receives `data.path` from the server and entry `name`s (no per-entry path). `files.js` must join with:

```js
function joinPath(dir, name) {
  return dir.endsWith('\\') ? dir + name : dir + '\\' + name;
}
```

Server listing `data.parent` is authoritative for the Up button.

### 5.4 Kinds and MIME (`src/files/kinds.js`)

Classification is by lowercase extension of the file name. Folders are always `{ kind: 'folder', mime: null }`.

| Kind | Extensions | MIME used by content endpoint |
| --- | --- | --- |
| `video` | `.mp4` `.m4v` `.webm` `.mov` `.mkv` `.ogv` `.3gp` | `video/mp4`, `video/x-m4v`, `video/webm`, `video/quicktime`, `video/x-matroska`, `video/ogg`, `video/3gpp` |
| `audio` | `.mp3` `.m4a` `.aac` `.wav` `.ogg` `.oga` `.opus` `.flac` | `audio/mpeg`, `audio/mp4`, `audio/aac`, `audio/wav`, `audio/ogg` (for ogg/oga/opus), `audio/flac` |
| `image` | `.jpg` `.jpeg` `.png` `.gif` `.webp` `.bmp` `.avif` | `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/bmp`, `image/avif` |
| `text` | `.txt` `.md` `.markdown` `.json` `.csv` `.tsv` `.log` `.ini` `.cfg` `.conf` `.yml` `.yaml` `.xml` `.html` `.htm` `.css` `.js` `.mjs` `.cjs` `.jsx` `.ts` `.tsx` `.py` `.ps1` `.psm1` `.sh` `.bat` `.cmd` `.c` `.h` `.cpp` `.hpp` `.cs` `.java` `.go` `.rs` `.sql` `.env` `.gitignore` `.svg` | content endpoint always uses `text/plain; charset=utf-8` |
| `pdf` | `.pdf` | `application/pdf` |
| `other` | everything else | `application/octet-stream` |

**Active-content rule:** `.html`, `.htm`, `.xml`, `.svg`, `.js`, etc. are `text` and are served as `text/plain; charset=utf-8` if someone requests content for them. Never return `text/html`, `application/xhtml+xml`, `image/svg+xml`, or `text/javascript` from `/api/files/content`. The text preview endpoint returns JSON `{ text }`, which the UI puts in `textContent`.

Codec caveat (document in README): the content endpoint serves bytes with the correct MIME type; whether a format actually plays depends on the phone browser. MP4 (H.264/AAC), WebM, MP3, M4A, WAV are the safest; MKV, AVI, HEVC, and some FLAC-in-MKV combinations may not play on iOS. The UI must show a clear message when the media element fires `error`.

Exports from `kinds.js`:

```js
classifyFile(name) -> { kind, mime }   // for files only
isTextKind(kind) -> boolean
TEXT_EXTENSIONS, KIND_BY_EXTENSION     // for tests
```

### 5.5 `FileManager` contract (`src/files.js`)

```js
function createFileManager({ knownFolders = {}, log = console } = {}) { ... }
module.exports = { createFileManager, ...constantsForTests };
```

`knownFolders` has the shape:

```js
{
  home: 'C:\\Users\\Name',
  desktop: 'C:\\Users\\Name\\Desktop',
  documents: 'C:\\Users\\Name\\Documents',
  downloads: 'C:\\Users\\Name\\Downloads',
  music: 'C:\\Users\\Name\\Music',
  pictures: 'C:\\Users\\Name\\Pictures',
  videos: 'C:\\Users\\Name\\Videos'
}
```

`main.js` builds it with `app.getPath('home' | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos')`. `FileManager` itself must be requireable in tests without Electron.

All returned paths are normalized with `normalizeAbsolutePath`. All timestamps are ISO-8601 strings (`new Date(ms).toISOString()`).

#### Data schemas

```ts
Root = { id: string, label: string, path: string }

FileEntry = {
  name: string,
  type: 'folder' | 'file',
  kind: 'folder' | 'video' | 'audio' | 'image' | 'text' | 'pdf' | 'other',
  size: number | null,       // null for folders
  modifiedAt: string,        // ISO
  mime: string | null        // null for folders; application/octet-stream for unknown files
}

DirectoryListing = {
  path: string,
  parent: string | null,     // null at a drive root
  name: string,              // basename, or "C:\\" for a drive root
  entries: FileEntry[],
  total: number,             // count before truncation
  truncated: boolean,
  scannedAt: string          // ISO
}

FileStat = {
  path, name, type: 'folder' | 'file', kind, mime,
  size: number | null,
  modifiedAt: string,
  createdAt: string
}

TextPreview = {
  path, name,
  text: string,
  byteLength: number,        // full file size in bytes
  returnedBytes: number,     // bytes actually read (<= MAX_TEXT_BYTES)
  truncated: boolean,
  encoding: 'utf-8'
}

StreamMeta = {
  status: 200 | 206 | 416,
  headers: {
    'Content-Type'?: string,
    'Content-Length': string,
    'Content-Range'?: string,
    'Accept-Ranges': 'bytes',
    'Content-Disposition'?: string,
    'Last-Modified'?: string
  }
}
```

#### Methods

| Method | Returns | Notes |
| --- | --- | --- |
| `listRoots()` | `{ roots: Root[] }` | Home first, then existing known folders in order Desktop, Documents, Downloads, Music, Pictures, Videos; then drive roots `C:`..`Z:` that exist. `id`: `home`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, `drive-c`…; labels: `Home`, `Desktop`, … and `Local Disk (C:)` / `C:` for drives. Include only paths that pass `normalizeAbsolutePath` and exist; never throw because one known folder is missing. |
| `listDirectory(inputPath)` | `DirectoryListing` | Validate + stat directory. `readdir(dir, { withFileTypes:true })`. For each entry, `stat` the full path (follows links) with concurrency 32; skip entries that vanish/throw. Classify: `isDirectory()` → `type:'folder'`, `kind:'folder'`, `size:null`, `mime:null`; `isFile()` → file classification. Ignore non-regular entries. Sort: folders first, then `Intl.Collator(undefined, { numeric:true, sensitivity:'base' })` on `name`, tie-break by raw name. `total = sorted.length`; if `total > MAX_DIRECTORY_ENTRIES`, return first 2000 and `truncated:true`. `parent = isDriveRoot(path) ? null : dirname(path)`. |
| `statFile(inputPath)` | `FileStat` | Validate + `stat`. File or folder. Does not throw for a folder. |
| `readText(inputPath)` | `TextPreview` | Validate + stat; must be file; `classifyFile`. If kind ≠ `text` throw `not_text`/415. Open/read at most `MAX_TEXT_BYTES` from offset 0; `returnedBytes = bytesRead`; `truncated = stat.size > returnedBytes`; decode UTF-8 (`new TextDecoder('utf-8').decode(buffer)`), strip a leading `\uFEFF`. Do not follow with a second full read. |
| `renameEntry(inputPath, inputName)` | `{ from, to, name }` | See algorithm below. |
| `moveEntry({ source, destinationDir, conflict = 'error' })` | `{ from, to, type, name }` | See algorithm below. |
| `openStream(inputPath, rangeHeader, { head = false, download = false } = {})` | `{ meta: StreamMeta, stream: Readable \| null }` | See §5.7. |

All mutating calls (`renameEntry`, `moveEntry`) run inside one promise-chain mutex (`withMutationLock(fn)`) so two rapid phone requests cannot race.

#### Listing details

- Use `fs.promises.opendir`/`readdir` then bounded-concurrency stat. Do not block the main process with sync fs calls.
- `name` for drive root: `path.win32.parse(path).root` (e.g. `C:\`). `name` for other paths: `path.win32.basename(path)`.
- Do not recurse. Do not filter hidden/system entries. Access errors on the directory itself propagate through `mapFsError` (`EACCES` → 403). Entries that individually throw are skipped.

#### `renameEntry` algorithm

Inside the mutation lock:

1. `source = normalizeAbsolutePath(inputPath)`; `name = validateEntryName(inputName)`.
2. `stat(source)` (propagate 404); reject drive roots (`isDriveRoot(source)` → `invalid_path`/400).
3. `destination = childPath(dirname(source), name)`; normalize.
4. If `destination === source` exactly → return `{ from: source, to: destination, name }` (idempotent no-op).
5. Check destination existence with `lstat`:
   - If `isCaseOnlyRename(source, destination)`: allow (Windows case-only rename).
   - Else if destination exists → `destination_exists`/409.
6. `fs.promises.rename(source, destination)`.
7. Translate `EXDEV` → `cross_device`/409, `EPERM`/`EACCES` → 403, `ENOENT` → 404.
8. Return `{ from: source, to: destination, name }`.

#### `moveEntry` algorithm

Input is one object; validate `conflict` is exactly `'error'` or `'rename'` (default `'error'`).

Inside the mutation lock:

1. `source = normalizeAbsolutePath(payload.source)`.
2. `destDirInput = normalizeAbsolutePath(payload.destinationDir)`.
3. Reject `isDriveRoot(source)` (`invalid_path`/400: can't move a drive root).
4. Resolve real paths: `destDir = await fs.promises.realpath(destDirInput)` (map errors; 404 if missing). If Node returns an extended prefix (`\\?\C:\...`), remove the `\\?\` prefix before normalizing. `destStat = await fs.promises.stat(destDir)`; if not directory → `not_a_directory`/400. Normalize `destDir`.
5. `srcStat = await fs.promises.lstat(source)`; if missing → 404. Determine `type = srcStat.isDirectory() ? 'folder' : 'file'`. If source is neither file/dir (device) reject `invalid_path`.
6. `srcParent = dirname(source)`. If `destDir.toLowerCase() === srcParent.toLowerCase()` → `same_location`/400 (use Rename for a new name).
7. If source is a directory: `sourceReal = await fs.promises.realpath(source)`; if `isSameOrInside(destDir, sourceReal)` → `move_into_self`/409. (This also catches moving `C:\a` into `C:\a\sub` and junctions pointing inside.)
8. `target = childPath(destDir, path.win32.basename(source))`. Check `lstat(target)`:
   - exists and `conflict === 'error'` → `destination_exists`/409.
   - exists and `conflict === 'rename'` → loop attempt 2..1000: candidate = `childPath(destDir, autoRenameCandidate(basename(source), type === 'folder', attempt))`; use first candidate that `lstat` reports missing. If all exist → `destination_exists`/409. Set `target = candidate`.
9. `fs.promises.rename(source, target)`.
10. Map errors: `EXDEV` → `cross_device`/409 with message `"Moving between drives isn't supported yet. Move the item to a folder on the same drive."`; `EEXIST`/`EPERM` where target exists → re-check and return `destination_exists`/409; `EACCES` → 403; `ENOENT` → 404.
11. Return `{ from: source, to: target, type, name: path.win32.basename(target) }`.

No copy fallback. No overwrite path, even for `conflict:'rename'` (the loop only picks a non-existent candidate).

### 5.6 `openStream` and Range handling

`openStream(inputPath, rangeHeader, { head = false, download = false } = {})`:

1. `filePath = normalizeAbsolutePath(inputPath)`.
2. Open with `fs.promises.open(filePath, 'r')`; `stat = await handle.stat()`. If not a regular file → close, throw `not_a_file`/400. If path is a directory, Windows may open successfully; the `stat.isFile()` check catches it.
3. `size = stat.size`; `mime = contentTypeForFile(filePath)` (`classifyFile(name).mime`; for text kinds always `text/plain; charset=utf-8`; unknown `application/octet-stream`). `download` determines `Content-Disposition` (`attachment` vs `inline`).
4. Parse `rangeHeader` with `parseRange(rangeHeader, size)` (`src/files/range.js`):
   - No header → `{ status: 200, start: 0, end: size - 1 }` (for `size === 0`, `end = -1`, length 0).
   - Single `bytes=` range:
     - `bytes=start-end` (both present): start = integer; end = min(integer, size - 1); if start > end or start >= size → unsatisfiable.
     - `bytes=start-`: end = size - 1; start >= size → unsatisfiable.
     - `bytes=-suffix`: last `suffix` bytes; suffix ≤ 0 → unsatisfiable; start = max(0, size - suffix); end = size - 1.
     - `size === 0` with any range → unsatisfiable.
   - Malformed, non-`bytes` unit, or multiple comma-separated ranges → **ignore** the header and serve `200` full content (safe; browsers only send single ranges).
   - Unsatisfiable → close handle, return `{ meta: { status: 416, headers: { 'Content-Range': 'bytes */' + size, 'Content-Length': '0', 'Accept-Ranges': 'bytes' } }, stream: null }`. No exception.
5. Build meta:
   - `200`: `Content-Type: mime`, `Content-Length: String(size)`, `Accept-Ranges: bytes`, `Content-Disposition`, `Last-Modified: stat.mtime.toUTCString()`.
   - `206`: same plus `Content-Range: bytes ${start}-${end}/${size}`, `Content-Length: String(end - start + 1)`.
6. If `head` or `status === 416` or `size === 0`: close the handle, return `{ meta, stream: null }`.
7. Otherwise create `stream = handle.createReadStream({ start, end, autoClose: true })` and return `{ meta, stream }`. The stream owns the handle; HTTP layers must destroy the stream on client abort. On stream error, handle closes.

`buildStreamHeaders` / `contentDisposition` (`src/files/range.js`):

- `contentDisposition(name, download)`:
  - ASCII fallback: strip/replace characters outside printable ASCII and `"`/`\`; if empty use `file`.
  - `type = download ? 'attachment' : 'inline'`;
  - value: `${type}; filename="${fallback}"; filename*=UTF-8''${encodeRFC5987(name)}` where `encodeURIComponent(name)` is followed by replacing `'`→`%27`, `(`→`%28`, `)`→`%29`, `*`→`%2A`.
  - Never allow CR/LF (control chars are rejected earlier; still strip `\r\n` from the fallback).
- Response HTTP layers always add these headers themselves (not from meta): `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Referrer-Policy: no-referrer`.

Range tests must cover: `bytes=0-0`, `bytes=0-99`, `bytes=-500`, `bytes=100-`, end beyond size (clamped), start beyond size (416), suffix larger than size (full), malformed (`items=0-1`, `bytes=abc` → 200), multi-range (`bytes=0-1,4-5` → 200), zero-byte file.

### 5.7 Ticket store (`src/files/tickets.js`)

Pure Node module usable from both `src/remote.js` and `relay/server.js` (relay already reaches into `../src/remote` and `../assets`, so `require('../src/files/tickets')` is acceptable; do not require Electron there).

```js
function createTicketStore({
  ttlMs = TICKET_TTL_MS,
  max = MAX_TICKETS,
  now = Date.now,
  randomBytes = crypto.randomBytes
} = {}) {
  // issue({ path, download = false }) -> { ticket, expiresAt }
  // get(ticket) -> { path, download } | null   (deletes expired; returns null unknown)
  // clear()
  // size()
}
```

- Ticket = `randomBytes(32).toString('hex')` (64 chars).
- Record `{ path, download, expiresAt }`, issued at `now()`; `expiresAt` returned as ISO string and numeric internal.
- `get`: reject non-string / pattern not `^[a-f0-9]{64}$`; delete expired record; return `{ path, download }`.
- On `issue`: prune expired; if size ≥ `max`, evict oldest inserted (Map iteration order) until below max; store.
- Not persisted. A Lull restart/relay restart invalidates all tickets; the UI reopens files on demand, and an in-flight media element shows an error which the viewer handles.

---

## 6. LAN HTTP API (`src/remote.js`)

### 6.1 Common conventions

- All file JSON endpoints require `X-Lull-Token` (the existing global check after `/api/pair`).
- JSON response envelopes: success `{ ok: true, data: ... }`; error `{ ok: false, error: string }`. File commands do **not** include `state` (unlike timer actions) — mirror the process/app endpoints.
- `POST` bodies are JSON objects, read with `readJsonBody(req, MAX_FILE_BODY_BYTES)`. Extend the existing `readJsonBody(req)` to `readJsonBody(req, maxBytes = MAX_BODY_BYTES)` and swap the literal limit.
- Path/name validation in the HTTP layer is limited to shape/type/length (strings, booleans, conflict enum). `FileManager` is authoritative for path/name rules. Return `400` for malformed shapes before calling actions.
- Every handler checks the action function exists (same pattern as `actions.listProcesses` → `500 { ok:false, error:'File access is not available.' }`).

### 6.2 Routing change

`handle(req, res)` currently calls `handleApi(req, res, url.pathname)`. Change to pass the parsed URL (`handleApi(req, res, url)`) and derive `const pathname = url.pathname;` inside `handleApi`. This is needed for `GET /api/files/content?ticket=...`.

Inside `handleApi`:

1. `/api/pair` handling stays first.
2. **Before** the `X-Lull-Token` check, add:
   ```js
   if (pathname === '/api/files/content') {
     await handleFileContent(req, res, url);
     return;
   }
   ```
   `handleFileContent` authenticates by ticket only.
3. Existing token check and existing endpoints remain.
4. Add `/api/files/*` branches below (or in a helper `handleFilesApi(req, res, url)` called before the timer switch).

### 6.3 Endpoint reference (identical on relay)

| Method | Path | Auth | Request body | Success `data` |
| --- | --- | --- | --- | --- |
| `GET` | `/api/files/roots` | token | — | `{ roots: Root[] }` |
| `POST` | `/api/files/list` | token | `{ path: string }` | `DirectoryListing` |
| `POST` | `/api/files/stat` | token | `{ path: string }` | `FileStat` |
| `POST` | `/api/files/text` | token | `{ path: string }` | `TextPreview` |
| `POST` | `/api/files/rename` | token | `{ path: string, name: string }` | `{ from, to, name }` |
| `POST` | `/api/files/move` | token | `{ source: string, destinationDir: string, conflict?: 'error' \| 'rename' }` | `{ from, to, type, name }` |
| `POST` | `/api/files/ticket` | token | `{ path: string, download?: boolean }` | `{ ticket, url, expiresAt }` |
| `GET`/`HEAD` | `/api/files/content?ticket=...` | **ticket only** | — (`Range` header optional) | Binary stream (not JSON) |

`/api/files/ticket` response `url` is always the relative same-origin path `/api/files/content?ticket=<ticket>` so the UI can use it unchanged on LAN and relay. `expiresAt` is an ISO string.

### 6.4 LAN handler details

Inside `createRemoteControl`, create `const fileTickets = createTicketStore();` per server instance.

`handleFilesApi` pseudo-code:

```js
// helper
async function fileAction(req, res, handler, args, fallback) {
  if (typeof handler !== 'function') {
    sendJson(res, 500, { ok:false, error:'File access is not available.' }); return;
  }
  try {
    const data = await handler(...args);
    sendJson(res, 200, { ok:true, data });
  } catch (error) {
    const status = Number.isInteger(error && error.statusCode) ? error.statusCode : 500;
    if (status >= 500) log.error('[lull] File command failed:', error);
    sendJson(res, status, {
      ok: false,
      error: status < 500 && error && error.message ? error.message : fallback
    });
  }
}
```

- `/api/files/roots`: GET only; `fileAction(..., actions.filesRoots, [], 'Could not load folders.')`.
- `/api/files/list`: POST; read body; `path` must be a string length 1..`MAX_PATH_CHARS` else 400 `{ error:'path is required.' }`; call `actions.filesList(path)`.
- `/api/files/stat`: same with `actions.filesStat(path)`.
- `/api/files/text`: same with `actions.filesText(path)`.
- `/api/files/rename`: POST; `path` string, `name` string non-empty length ≤ `MAX_NAME_CHARS`; call `actions.filesRename(path, name)`.
- `/api/files/move`: POST; `source`, `destinationDir` strings non-empty; `conflict = body.conflict === undefined ? 'error' : body.conflict`; must be `'error'` or `'rename'` else 400; call `actions.filesMove({ source, destinationDir: path, conflict })` or individual args (choose one and use it identically in relay/cloud; recommended: `actions.filesMove(body)` receives normalized subset `{ source, destinationDir, conflict }`, cloud handler calls `fileManager.moveEntry(payload)`). For LAN define `actions.filesMove: (payload) => fileManager.moveEntry(payload)`.
- `/api/files/ticket`: POST; path string; `download = body.download === true` (if provided and not boolean → 400); check `actions.filesOpenStream` exists; issue `const issued = fileTickets.issue({ path, download });` return `{ ok:true, data: { ticket: issued.ticket, url: `/api/files/content?ticket=${issued.ticket}`, expiresAt: issued.expiresAt } }`. No filesystem call here.
- Any other `/api/files/...` → 404 unknown endpoint (existing final switch).

`handleFileContent(req, res, url)`:

```js
if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); sendJson(res, 405, {ok:false,error:'Method not allowed.'}); return; }
const ticket = fileTickets.get(url.searchParams.get('ticket') || '');
if (!ticket) { sendJson(res, 403, {ok:false,error:'This file link has expired. Open the file again.'}); return; }
if (typeof actions.filesOpenStream !== 'function') { sendJson(res,500,{...}); return; }
if (activeStreams >= MAX_ACTIVE_STREAMS) { sendJson(res,503,{ok:false,error:'Too many open file streams. Try again in a moment.'}); return; }
try {
  const { meta, stream } = await actions.filesOpenStream(ticket.path, req.headers.range || null, {
    head: req.method === 'HEAD', download: ticket.download
  });
  res.writeHead(meta.status, {
    ...meta.headers,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer'
  });
  if (req.method === 'HEAD' || !stream) { if (stream) stream.destroy(); res.end(); return; }
  activeStreams += 1;
  const done = () => { ... decrement once ... };
  res.once('close', () => { stream.destroy(); done(); });
  stream.once('error', (error) => { log.error(...); res.destroy(error); done(); });
  res.once('finish', done);
  stream.pipe(res);
} catch (error) {
  sendFileError(res, error, 'Could not open the file.');
}
```

Notes:

- `activeStreams` counts only streams currently piping to a response (increment before `pipe`, decrement exactly once).
- For `meta.status === 416`, `stream` is null; send the 416 headers and `end()`.
- Use `sendFileError` with the shared `status < 500 ? message : generic` rule, logging 500s.
- Do not call `res.end()` twice; guard finish/close decrement with a boolean.

### 6.5 `src/main.js` wiring

Top require: `const { createFileManager } = require('./files');`.

Module variable: `let fileManager = null;` (or create in `init()` and pass around).

In `init()` before `registerIpc()`/`setupRemoteServer()`:

```js
fileManager = createFileManager({
  knownFolders: {
    home: app.getPath('home'),
    desktop: app.getPath('desktop'),
    documents: app.getPath('documents'),
    downloads: app.getPath('downloads'),
    music: app.getPath('music'),
    pictures: app.getPath('pictures'),
    videos: app.getPath('videos')
  },
  log: console
});
```

In `setupRemoteServer()` `actions` add:

```js
filesRoots: () => fileManager.listRoots(),
filesList: (path) => fileManager.listDirectory(path),
filesStat: (path) => fileManager.statFile(path),
filesText: (path) => fileManager.readText(path),
filesRename: (path, name) => fileManager.renameEntry(path, name),
filesMove: (payload) => fileManager.moveEntry(payload),
filesOpenStream: (path, range, options) => fileManager.openStream(path, range, options),
```

LAN actions return raw data/objects (not `{ data }`); cloud actions wrap in `{ data }` as described in §7.

---

## 7. Cloud relay and cloud agent

### 7.1 Relay JSON endpoints (`relay/server.js`)

The relay must expose the same phone API as §6.3. Add static routes:

```js
'/files.css': { file: 'files.css', type: 'text/css; charset=utf-8' },
'/files.js':  { file: 'files.js',  type: 'text/javascript; charset=utf-8' },
```

Both servers' `STATIC_ROUTES` must match (LAN `src/remote.js` too).

Inside `createRelayServer` create `const fileTickets = createTicketStore({ ttlMs: TICKET_TTL_MS, max: MAX_TICKETS });`.

#### Phone API additions

In `handlePhoneApi(req, res, pathname)`:

1. Keep `/api/pair` first.
2. **Before** the `if (!isPhoneAuthorized(req))` check, handle `pathname === '/api/files/content'` via `handleRelayFileContent(req, res, url)` (ticket-only). `handlePhoneApi` must receive `url` instead of only `pathname` (change its signature and the call in `handle`).
3. After phone auth, add file branches:
   - `GET /api/files/roots` → check method, online → `enqueueCommand('filesRoots', {})` → `{ok:true,data: result.data ?? null}`.
   - `POST /api/files/ticket` → check method, read JSON (`MAX_FILE_BODY_BYTES`), validate `path` string 1..`MAX_PATH_CHARS`, optional boolean `download`; issue in `fileTickets`; return `{ok:true,data:{ticket,url:'/api/files/content?ticket='+ticket,expiresAt}}`. **No agent round-trip.**
   - `POST /api/files/list` → validate `path` string; online; `enqueueCommand('filesList', { path })`; return data.
   - `POST /api/files/stat` → `enqueueCommand('filesStat', { path })`.
   - `POST /api/files/text` → `enqueueCommand('filesText', { path })`.
   - `POST /api/files/rename` → validate `path`, `name` strings; `enqueueCommand('filesRename', { path, name })`.
   - `POST /api/files/move` → validate `source`, `destinationDir` strings, `conflict` enum default `'error'`; `enqueueCommand('filesMove', { source, destinationDir, conflict })`.
   - Helper `runFileCommand(res, action, payload, fallback)` checks `isAgentOnline()` (503 with existing offline wording), awaits `enqueueCommand`, on `!result.ok` sends `result.status || 500` with `result.error || fallback`, otherwise `{ok:true,data: result.data !== undefined ? result.data : null}`. Mirror the existing `/api/processes` and `/api/apps` patterns.
4. Online check and error shapes must match existing endpoints (`Lull on your PC is offline. Make sure Lull is running and connected to the relay.`).

The relay does not need to understand `MAX_DIRECTORY_ENTRIES`, kind maps, or path normalization; the desktop's `FileManager` does. It only validates basic JSON shape so garbage doesn't enter the command queue.

#### `cloud.js` action wrapping

In `main.js` `setupCloudAgent()` actions add:

```js
filesRoots: async () => ({ data: await fileManager.listRoots() }),
filesList: async (payload) => ({ data: await fileManager.listDirectory(payload.path) }),
filesStat: async (payload) => ({ data: await fileManager.statFile(payload.path) }),
filesText: async (payload) => ({ data: await fileManager.readText(payload.path) }),
filesRename: async (payload) => ({ data: await fileManager.renameEntry(payload.path, payload.name) }),
filesMove: async (payload) => ({ data: await fileManager.moveEntry(payload) }),
filesOpenStream: async (payload) => {
  const { meta, stream } = await fileManager.openStream(payload.path, payload.range, {
    head: payload.head === true,
    download: payload.download === true
  });
  return { data: meta, stream }; // stream is non-JSON; cloud.js strips it
},
```

Existing `cloud.js` `handleCommand` only copies `actionResult.data` into the result. That stays true for `data`; `stream` is handled separately (next section). If `filesOpenStream` throws, existing catch posts `{ok:false, error, status}` and no upload happens.

### 7.2 Relay streaming tunnel

This is the only new protocol. It lets the PC push bytes **outbound** to Render without exposing the PC to inbound connections, and lets the relay pipe them to the phone with backpressure.

#### Actors and state

Relay keeps:

```js
// per active/pending phone content request
pendingStreams = new Map(); // streamId -> {
//   res,                 // phone ServerResponse
//   phoneReq,            // phone IncomingMessage (for close detection)
//   meta: null,          // StreamMeta from desktop
//   metaReady: Promise,  // resolves when meta arrives; rejects on failure/timeout
//   resolveMeta, rejectMeta,
//   uploadReq: null,     // desktop POST /agent/stream/:id IncomingMessage while piping
//   uploadTimer: null,
//   finished: false,
// }
```

`activeRelayStreams` count = `pendingStreams.size`; enforce a cap (e.g. 64 pending/active streams; beyond → 503 JSON "Too many open file streams. Try again in a moment.").

#### Sequence

```
Phone                         Relay                              Cloud agent (PC)
  |-- POST /api/files/ticket --->|                                  |
  |<-- {ticket,url,expiresAt} ---|                                  |
  |                              |                                  |
  |-- GET /api/files/content?ticket=..&Range: bytes=0-   (no token header) -->|
  |                              | validate ticket                    |
  |                              | create streamId, register pending  |
  |                              | enqueueCommand('filesOpenStream', {streamId,path,range,head,download})
  |                              |--- next long-poll delivers command ---------------->|
  |                              |                                  | fileManager.openStream(...)
  |                              |<-- POST /agent/result {ok:true, data: StreamMeta} ---|
  |                              | resolve meta, write headers/flush |
  |                              |<-- POST /agent/stream/:streamId (raw bytes) ---------|
  |<-- 206 Content-Range ... ----|  pipeline(uploadReq -> res)       |  pipe(fileStream -> upload request)
  |                              |                                  |
  | (phone seeks / closes)       | res 'close' -> uploadReq.destroy()| upload request errors -> destroy read stream
  |                              | cleanup pendingStreams.delete(id)  |
```

#### Relay: `handleRelayFileContent(req, res, url)`

1. Method must be GET or HEAD, else 405 with `Allow: GET, HEAD`.
2. `ticketRecord = fileTickets.get(url.searchParams.get('ticket') || '')`. Missing/expired → `403 {ok:false,error:'This file link has expired. Open the file again.'}`.
3. If `!isAgentOnline()` → `503 {ok:false,error:'Lull on your PC is offline. Make sure Lull is running and connected to the relay.'}`.
4. If `pendingStreams.size >= MAX_RELAY_STREAMS` → `503`.
5. Create `streamId = crypto.randomUUID()`.
6. Create a promise (`metaReady`) with stored `resolveMeta/rejectMeta`. Register `pendingStreams.set(streamId, entry)`.
7. Start a **cleanup timer** (e.g. 35 s) for the whole pending entry: if not finished, reject meta / destroy phone response / destroy `uploadReq` / delete map / clear timers.
8. `const result = await enqueueCommand('filesOpenStream', { streamId, path: ticketRecord.path, range: req.headers.range || null, head: req.method === 'HEAD', download: ticketRecord.download });` — the default 10 s command timeout applies to this metadata round-trip. If enqueue times out (`result.ok === false`) → cleanup entry, send `504` JSON (`result.error`).
9. If `!result.ok` → cleanup entry, send `result.status || 500` with `result.error || 'Could not open the file.'`.
10. Validate `result.data` is an object with a numeric `status` (`200`, `206`, or `416`) and a `headers` object of string values. Only allow header names (case-insensitive): `content-type`, `content-length`, `content-range`, `accept-ranges`, `content-disposition`, `last-modified`. Ignore everything else. If invalid → 502 JSON `Could not open the file.` and cleanup.
11. Store `entry.meta = { status, headers }`; `resolveMeta(entry.meta)`.
12. For HEAD, 416, or `Number(headers['content-length']) === 0`: write status + allowlisted headers + security headers, `res.end()`, cleanup (no upload will arrive). Note: the agent must not start an upload for these cases.
13. Otherwise: write status + headers + security headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Referrer-Policy: no-referrer`), then `res.flushHeaders()`. Start the **upload wait timer** (30 s) within cleanup timer. Do not `end()`.
    - `<video>` sends its Range header; the relay forwards it verbatim to the desktop, which returns 206 with exact Content-Length. If the phone sent no Range, desktop returns 200 full size.
14. When `/agent/stream/:streamId` receives the upload:
    - Auth agent key, method POST, find `entry = pendingStreams.get(streamId)`; if absent → respond `404` and `req.resume()`/destroy (do not read the body into memory).
    - If `entry.aborted` → destroy `req`, respond 410.
    - Wait for `metaReady` (already resolved in normal flow; await with timeout if upload raced ahead of `/agent/result`).
    - Clear upload wait timer; store `entry.uploadReq = req`.
    - Check `Content-Length` header if present equals expected length? Not mandatory, but if present and mismatched, destroy both sides; desktop is trusted.
    - `pipeline(req, res, callback)`: `req` (desktop upload) → `res` (phone). **Do not write a JSON response to the agent upload with `sendJson` until the pipeline is finished**; when finished, if `!res.writableEnded` end it, respond `200 {ok:true}` on the agent upload response (if not already destroyed), cleanup the pending entry.
    - Use `stream.pipeline` from `node:stream` so backpressure, errors, and aborts propagate.
15. Phone abort (`res.on('close')` before finish): mark `aborted = true`; `if (uploadReq) uploadReq.destroy()`; reject/cleanup; `pendingStreams.delete(streamId)`; clear timers. Do not throw on already-closed sockets.
16. `cleanup(streamId, { destroyResponse })`: idempotent via `entry.finished`; clears timers; deletes from map; optionally `res.destroy()`/`uploadReq.destroy()`; reject meta promise if pending. Ensure `res` close handler cannot leak entries.

Important: `sendJson` checks `res.writableEnded` only; make sure not to call `sendJson` on the phone `res` after `writeHead`/`flushHeaders` was already called. Use raw `res.end()` for phone content responses.

#### Relay: `/agent/stream/:streamId` routing

In `handleAgent(req, res, url)` after `agentAuthorized(req)` and `markAgentSeen()`:

```js
if (url.pathname.startsWith('/agent/stream/')) {
  await handleAgentStream(req, res, url);
  return;
}
```

`handleAgentStream` must be handled **before** any JSON body reader. It receives up to a whole range (could be hundreds of MB) as a raw request body. It must never call `readJsonBody`.

- Extract `streamId = decodeURIComponent(url.pathname.slice('/agent/stream/'.length))`; validate UUID-ish length (or just lookup in `pendingStreams`).
- If not found: `res.writeHead(404, ...); res.end(); req.resume()` — then `req.destroy()` after `res` finishes (or immediately) so the desktop's upload stops quickly. Desktop's upload will see 404/connection close and must destroy the file stream.
- On success, use `stream.pipeline(req, entry.res, cb)`; don't call `readJsonBody`.
- If phone aborted while waiting for upload, entry is already removed → 404/410.

#### Cloud agent: `src/cloud.js` changes

Add an upload helper using Node `http`/`https` (not `fetch`, to preserve streaming/backpressure cleanly). Parse `baseUrl` with `new URL(baseUrl)`; pick `https` for `https:` and `http` for `http:`; build path as `baseUrlPath + '/agent/stream/' + encodeURIComponent(streamId)` (preserve any path prefix in `baseUrl`, e.g. `https://host/prefix`).

```js
function startStreamUpload(streamId, stream, length) {
  // http(s).request(url, {
  //   method: 'POST',
  //   headers: {
  //     'X-Lull-Agent-Key': key,
  //     'Content-Type': 'application/octet-stream',
  //     'Content-Length': String(length),
  //     'Connection': 'keep-alive'
  //   }
  // })
  // pipeline(stream, uploadReq, callback)  // streams both directions
  // Track { stream, uploadReq } in activeUploads; on stop(): destroy all.
  // Consume the relay's response (uploadReq.on('response', r => r.resume())).
  // On error / non-2xx response: destroy stream and uploadReq; do not throw unhandled errors.
}
```

- `handleCommand` needs the raw `stream` from `actionResult` **without** serializing it into the JSON result. Change the flow:

  ```js
  const actionResult = await handler(payload);
  const result = { ok: true, state: getState() };
  const stream = actionResult && actionResult.stream ? actionResult.stream : null;
  if (actionResult && typeof actionResult === 'object' && actionResult.data !== undefined) {
    result.data = actionResult.data;
  }
  try {
    await postResult(id, result);
  } catch (error) {
    if (stream) stream.destroy();
    throw error;
  }
  if (stream && command.action === 'filesOpenStream') {
    const headers = (result.data && result.data.headers) || {};
    const length = Number(headers['Content-Length']);
    startStreamUpload(payload.streamId, stream, Number.isFinite(length) ? length : 0);
  }
  ```

- **Do not `await` `startStreamUpload` inside `handleCommand`.** `runLoop` must return to long-polling immediately after posting the result; otherwise timer/process commands stall for the whole video. Uploads run detached and are tracked in `activeUploads`.
- In `stop()`: set a stopping flag, destroy every `activeUploads` entry (`uploadReq.destroy()` and `stream.destroy()`), clear the set. Handle upload errors by removing the entry; never throw unhandled rejections.
- HEAD / 416 / zero-length results have `stream: null`, so no upload is started.
- `payload` includes `streamId`; if `streamId` is missing/invalid, destroy stream and skip upload.
- Potential race: upload POST can arrive at the relay before `/agent/result` is processed. Relay's `metaReady` promise covers this (upload waits for meta). The agent must not wait for the relay's response to the upload before returning to polling (it is detached).
- Content-Length in the upload must equal `meta.headers['Content-Length']` (range length, not necessarily full file size). The `fs.ReadStream` created with `{start,end}` emits exactly that many bytes.

#### Relay memory/latency notes

- The relay never buffers complete media; `pipe`/`pipeline` streams through with OS backpressure. If the phone pauses reading, TCP backpressure slows `res`, which slows the desktop upload, which slows `fs.ReadStream` (no unbounded memory).
- Each browser seek/range request creates a new `filesOpenStream` command and streamId. That is expected. The phone browser will abort the previous request; relay/desktop must release it promptly (step 15).
- The relay's default `enqueueCommand` timeout (10 s) covers only metadata. Uploads are not commands and have no 10 s limit; they are bound by socket/cleanup timers.
- **Disable Node's request-receive timeout for the relay server:** in `createRelayServer`, immediately after `const server = http.createServer(...)`, set `server.requestTimeout = 0;`. Node's default is 300,000 ms (5 min) for receiving a complete request, which would abort a long `/agent/stream/:id` upload mid-movie. Keep `headersTimeout` at its normal value (headers still arrive immediately). Small JSON endpoints remain bounded by `MAX_BODY_BYTES`/`MAX_FILE_BODY_BYTES`; do not add a client request timeout to the desktop's upload `http(s).request` either.
- Render allows an HTTP response to stay open for up to 100 minutes (platform limit). Do not build a custom player around that limit; native `<video>` re-requests ranges on seek or interruption. If a single playback connection reaches the platform limit, the browser issues a new Range request and playback continues.
- **Required test:** assert `relay.server.requestTimeout === 0` in `tests/relay-files.test.js`, and make the manual remote-video check in §11.5 (cellular/relay, play + seek) a release gate.

---

## 8. Phone remote Files UI (`src/remote/`)

### 8.1 Script and style loading

In `src/remote/index.html`:

- `<head>`: after `<link rel="stylesheet" href="/remote.css" />`, add `<link rel="stylesheet" href="/files.css" />`.
- Before `<script src="/remote.js"></script>`, add `<script src="/files.js"></script>`.
- CSP meta tag does not need changes: all requests are same-origin, images/media use `'self'`, and no inline scripts/styles are added. Do not use `blob:` URLs.

Add `STATIC_ROUTES` entries in **both** `src/remote.js` and `relay/server.js` (names exactly):

```js
'/files.css': { file: 'files.css', type: 'text/css; charset=utf-8' },
'/files.js': { file: 'files.js', type: 'text/javascript; charset=utf-8' },
```

### 8.2 Tab and view markup (`src/remote/index.html`)

Add a fifth tab to `.view-switch`, ordered **Timer, Desktop, Files, Processes, Mouse** (any order works functionally, but keep it consistent in tests/selectors):

```html
<button id="m-tab-files" class="view-tab" type="button" role="tab"
        aria-selected="false" aria-controls="files-view">Files</button>
```

Add the Files `<main>` after the Desktop view and before the process view (or after process/mouse; ensure it is inside `#app-view` and has `hidden` by default):

```html
<main class="files-view" id="files-view" role="tabpanel" aria-labelledby="m-tab-files" hidden>
  <div class="files-roots" id="files-roots" aria-label="Quick folders"></div>

  <div class="files-toolbar">
    <button class="icon-btn" id="files-up" type="button" title="Up one folder" aria-label="Up one folder">…svg…</button>
    <div class="files-location" id="files-location" title="Current folder"></div>
    <button class="icon-btn" id="files-refresh" type="button" title="Refresh folder" aria-label="Refresh folder">…svg…</button>
  </div>

  <label class="process-search files-search">
    …search svg…
    <input id="files-search" type="search" placeholder="Filter this folder…" autocomplete="off"
           spellcheck="false" aria-label="Filter files in this folder" />
  </label>

  <div class="process-meta files-meta">
    <span id="files-summary">Loading…</span>
    <span id="files-truncated" hidden></span>
  </div>

  <div class="files-scroll" id="files-scroll">
    <div class="files-list" id="files-list" role="list"></div>
    <div class="files-empty" id="files-empty" hidden>
      <div class="files-empty-title" id="files-empty-title">This folder is empty</div>
      <div class="files-empty-sub" id="files-empty-sub">Nothing to show here.</div>
    </div>
  </div>

  <p class="process-error files-error" id="files-error" role="alert" hidden></p>
</main>
```

Overlays go after `#screen-overlay` (outside `#app-view`, alongside `#detail-overlay`, so they cover the full viewport). Use exact IDs so the controller and tests agree:

1. **Item actions overlay** (`#files-actions-overlay`, class `detail-overlay files-overlay`, hidden): a small bottom sheet with `#files-actions-title`, `#files-actions-rename` (button), `#files-actions-move` (button), `#files-actions-cancel` (button). Opened by the row `⋯` button for folders or files.
2. **Viewer overlay** (`#files-viewer-overlay`, class `detail-overlay files-overlay`, hidden):
   - `#files-viewer-name`, `#files-viewer-close`, `#files-viewer-loading` (shown while fetching),
   - `#files-viewer-image` (`<img>` hidden), `#files-viewer-video` (`<video controls playsinline preload="metadata">` hidden), `#files-viewer-audio` (`<audio controls preload="metadata">` hidden),
   - `#files-viewer-text` (`<pre>` hidden), `#files-viewer-pdf` (container hidden, contains `<a id="files-viewer-pdf-link" target="_blank" rel="noopener">Open PDF</a>`),
   - `#files-viewer-message` (placeholder for `other` or media errors),
   - `#files-viewer-meta` (details rows: size, modified, path),
   - footer buttons: `#files-viewer-rename`, `#files-viewer-move`, `#files-viewer-close-btn`.
   - All media/pre elements are hidden except the active kind. Reset `src`/text between files.
3. **Rename overlay** (`#files-rename-overlay`): `<form id="files-rename-form">`, `#files-rename-title`, `#files-rename-input` (type text, maxlength 255, autocomplete off, spellcheck false), `#files-rename-error` (role alert), `#files-rename-cancel` (type button), `#files-rename-save` (type submit). Submitting while busy is disabled.
4. **Move overlay** (`#files-move-overlay`): `#files-move-title`, `#files-move-roots`, `#files-move-up` button, `#files-move-path`, `#files-move-list` (folders only, role list), `#files-move-empty`, `#files-move-error`, footer `#files-move-cancel` and `#files-move-here` (disabled until a valid destination is selected).

Reuse existing SVG icons from `index.html` (`icon-btn`, close X, search magnifier) and the existing `detail-overlay`/`detail-sheet` structure/styles as the base for the new overlays; use `.files-*` classes for specific layout.

### 8.3 `window.LullFiles` controller (`src/remote/files.js`)

Wrap everything in an IIFE and expose only:

```js
window.LullFiles = { init, activate, deactivate, onPageHide };
```

`init(context)` is called once by `remote.js` before startup; context:

```js
{
  apiFetch,      // remote.js apiFetch: (path, {method, body}) => Promise<{ok:true,data,...}|{ok:false,error,unauthorized?}>
  showToast,     // remote.js showToast(message, kind)
  isVisible      // () => mobileView === 'files' && activeView === 'app' && !document.hidden
}
```

State (module-local):

```js
let ctx = null;
let initialized = false;
let active = false;
let roots = null;              // Root[] | null
let current = null;            // DirectoryListing | null
let query = '';
let loadSeq = 0;               // increment on every load; ignore stale responses
let loading = false;
const overlays = {
  actions: { open: false, entry: null },
  viewer:  { open: false, entry: null, seq: 0, media: null },
  rename:  { open: false, entry: null, busy: false },
  move:    { open: false, entry: null, destPath: null, destListing: null, seq: 0, busy: false }
};
```

Core helpers:

- `joinPath(dir, name)` as in §5.3.
- `formatBytes(n)` (reuse logic from `remote.js`/`renderer.js`: B, KB, MB, GB) and `formatDateTime(iso)` (`toLocaleString` with short month/day/hour/minute; guard invalid dates).
- `kindLabel(kind)` → `Folder`, `Video`, `Audio`, `Image`, `Text`, `PDF`, `File`.
- All DOM text from server/file data uses `textContent`; **never** `innerHTML` with names, paths, file text, or errors from the server. Static SVG markup may be created from fixed strings/templates, but easiest is to clone/define icons as static strings not containing user data. Prefer `document.createElement` + `textContent`.
- Every async load increments a sequence number and ignores responses whose sequence is stale (user navigated/closed meanwhile).

#### Lifecycle

- `init(ctx)`: cache context; attach all DOM listeners once; do not fetch.
- `activate()`:
  - `active = true`; if first activation, `loadRootsAndOpenHome()`; else if `current`, silently reload `current.path` (keep showing old list while loading) and re-render.
  - If a viewer was open before deactivation it was already closed; no stale media.
- `deactivate()`: `active = false`; close viewer (releases media), close actions/rename/move overlays, increment `loadSeq`/viewer/move seqs to drop in-flight responses. Keep `current` and roots cached for next activation.
- `onPageHide()`: close viewer immediately (release media) and overlays. Called from `remote.js`'s existing `pagehide` listener.
- `loadRootsAndOpenHome()`:
  - `apiFetch('/api/files/roots')`; on success `roots = res.data.roots`, render root chips; open the `home` root (or first root) via `loadDirectory(root.path)`.
  - On failure/empty show error in `#files-error` with a retry action via Refresh; empty state text.
- Root chip click → `loadDirectory(root.path)`.
- `#files-up` click → if `current && current.parent` loadDirectory(current.parent). Disable button when no parent.
- `#files-refresh` click → reload current path (or roots if none).
- Filter input (`input` event) → set `query`, re-render list from `current.entries` without a network call; trim/lowercase for matching.
- Leaving the Files tab is handled by `remote.js` calling `deactivate()`.

#### Rendering the file list

`renderList()`:

- Source entries = `current.entries` filtered by `name.toLowerCase().includes(query.trim().toLowerCase())` (preserves server sort: folders first).
- `#files-location.textContent = current.path`; title attribute too.
- `#files-summary.textContent`: e.g. `${visibleCount} item(s)` or `${folderCount} folders · ${fileCount} files`; when query active mention filter count.
- `#files-truncated`: visible only if `current.truncated`: `Showing first ${current.entries.length} of ${current.total} items`.
- Each row (role `listitem`):
  ```html
  <div class="files-row" role="listitem">
    <button class="files-row-main" type="button">          <!-- ~flex:1, opens folder/file -->
      <span class="files-icon files-icon-{kind}">…svg…</span>
      <span class="files-row-text">
        <span class="files-row-name">NAME</span>
        <span class="files-row-sub">Folder · modified … | 4.2 MB · modified …</span>
      </span>
    </button>
    <button class="files-row-more" type="button" aria-label="Rename or move NAME">⋯</button>
  </div>
  ```
  - Row main click: `entry.type === 'folder'` → `loadDirectory(joinPath(current.path, entry.name))`; file → `openViewer(entry)`.
  - More button click: `openActions(entry)`.
  - Use `aria-label` and real `<button>` elements so touch targets are ≥ 44 px.
- Empty state: if loading show `Loading…`; if query and no matches: title `No matches`, sub `Try a different filter.`; if folder empty: `This folder is empty`.
- Errors: `showListError(message)` sets `#files-error` text and unhides; success hides it. On load error keep the previous listing visible if there was one; if initial load failed show empty title/sub with retry via Refresh.

#### Loading a directory

```js
async function loadDirectory(path, { quiet = false } = {}) {
  const seq = ++loadSeq;
  loading = true;
  if (!quiet) showListLoading();
  const res = await ctx.apiFetch('/api/files/list', { method: 'POST', body: { path } });
  if (seq !== loadSeq || !active) return;
  loading = false;
  if (!res.ok) { showListError(res.error || 'Could not open this folder.'); return; }
  current = res.data;
  query = ''; els.filesSearch.value = '';
  renderList();
}
```

When navigating into a new folder, scroll `#files-scroll` to top. On refresh of the same folder, preserve scroll if practical (not required).

#### Viewer

`openViewer(entry)`:

1. Close any previous viewer media; set state `{ open:true, entry, seq: ++viewerSeq, media:null }`; show overlay; reset all body children hidden; set header name; show loading; hide error/message; meta rows (size/kind/modified/path) rendered from entry immediately.
2. Increment seq; branch on `entry.kind`:
   - `text`: `apiFetch('/api/files/text', { method:'POST', body:{ path: entryPath } })`. If stale/closed ignore. On error show message (for 415/etc.). On success set `#files-viewer-text.textContent = res.data.text`; unhide; show a note "Showing the first 256 KB." if `truncated`.
   - `image`, `audio`, `video`, `pdf`: `apiFetch('/api/files/ticket', { method:'POST', body:{ path: entryPath, download:false } })`. If stale/closed ignore. On error show message. On success:
     - image: set `img.src = res.data.url`; unhide img; on `load` hide loading; on `error` hide img, show message `This image couldn't be displayed.`
     - video: create/assign `video.src = url`; unhide; `video.load()`; on `loadedmetadata`/`canplay` hide loading; on `error` hide video, show message `This browser can't play this video. The format or codec may not be supported.`
     - audio: same with audio; show message on error `This browser can't play this audio file. The format or codec may not be supported.`
     - pdf: set `#files-viewer-pdf-link.href = url`; unhide container; hide loading. (No fetch of bytes in JS; clicking opens the browser's PDF viewer. If the browser downloads instead, that's acceptable.)
   - `other`: hide loading, show message `No preview is available for this file type.`
3. Listener cleanup: store media element reference and remove/replace `onerror`/`onloadedmetadata` handlers when closing/reopening; don't accumulate listeners across opens (use `element.onerror = ...`, `element.onloadedmetadata = ...` or AbortController and remove on close).

Notes:

- For `<video>/<audio>`, playback starts only when the user taps the native play control. Do not call `.play()` automatically (mobile autoplay restrictions). The video should fit in the sheet (`max-width:100%; max-height:60dvh; object-fit:contain; background:#000`) and have `playsinline` so iOS doesn't force full-screen unexpectedly.
- Path for an entry: `viewerEntryPath = entryPath` passed in; `entry` should carry `path` in module state (attach `path: joinPath(current.path, entry.name)` when rendering), even though the server entry has no `path`. Viewer `entry.path`, rename/move source, and ticket requests use that joined path.
- `closeViewer()`:
  - increment `viewer.seq` (drop pending ticket/text responses);
  - if `video`/`audio`: `pause()`, `removeAttribute('src')`, `load()`; set `img.src = ''` after `img.removeAttribute('src')`; clear `pre.textContent`; clear pdf href; reset `onerror`/`onloadedmetadata` handlers;
  - hide overlay, `viewer.open = false`.
- Focus: remember the triggering row button and restore focus on close if still in DOM.

#### Actions (rename/move) flows

Shared helper `closeAllSheets()` closes actions, rename, move overlays (not viewer unless requested).

`openActions(entry)` sets `actions.entry`, updates title (`entry.name`), shows overlay.

Rename:

1. From actions or viewer: `openRename(entry)` closes actions, sets rename state, fills `#files-rename-input.value = entry.name`, shows `#files-rename-overlay`, focuses/selects input (select basename excluding extension for files if simple; optional), clears error.
2. Submit handler: prevent default; if busy return; `name = input.value`; basic client check: non-empty, no `\` or `/`, length ≤255; if invalid show inline error and return (do not rely only on server).
3. `busy = true`; disable save; `apiFetch('/api/files/rename', { method:'POST', body:{ path: entry.path, name } })`.
4. On `res.ok`: close rename; if viewer open for this entry, close viewer; `ctx.showToast('Renamed')`; reload current directory silently (`loadDirectory(current.path, { quiet:true })`).
5. On error: show `res.error` in `#files-rename-error`; keep sheet open; busy false.
6. Cancel/backdrop/Escape closes unless busy.

Move:

1. `openMove(entry)` closes actions; sets `move = { open:true, entry, destPath: current.path, destListing:null, seq: ++moveSeq, busy:false }`; shows overlay; title `Move "${entry.name}"`; loads destination folder listing for `current.path` via `loadMoveDirectory(current.path)`.
2. `loadMoveDirectory(path)`: similar `apiFetch('/api/files/list', {body:{path}})` with `moveSeq`; on success set `destPath = data.path`, `destListing = data`, render folders only (filter `entry.type === 'folder'`); render `#files-move-roots` from cached `roots`; update `#files-move-path.textContent = data.path`; update Move-here enabled state; hide error. On error show error inline.
3. Move sheet interactions: folder row click → `loadMoveDirectory(joinPath(destPath, folder.name))`; `#files-move-up` → if `destListing.parent` load parent; root chip → load root path. `#files-move-here` click:
   - Validate `destPath` is not `current.path` (source parent) and, if source is folder, `destPath` is not `source.path` or inside it (compare lowercase; helper `isSameOrInsideClient(dest, src)`); if invalid, show hint and keep disabled.
   - `busy=true`; disable buttons; `apiFetch('/api/files/move', {method:'POST', body:{ source: entry.path, destinationDir: destPath, conflict:'rename' }})`.
   - On `res.ok`: close move; if viewer open for entry, close viewer; toast: if `res.data.name !== entry.name` → `Moved as ${res.data.name}`, else `Moved`; reload current directory silently (if `res.data.from` was in the current listing; it is because moves are initiated from the current folder or its viewer). If source was the folder currently being viewed? Source rows are children of `current`, so never current itself; still safe.
   - On error: show `res.error` in `#files-move-error`; busy false; re-enable.
4. `Move here` button disabled when busy, `destListing` null, `destPath` equals source parent, or (source is folder and dest is same/inside source).
5. `conflict:'rename'` is intentionally hard-coded in the UI so moves never overwrite and don't dead-end on a duplicate name. The API's default remains `'error'` for other callers/tests.

Sheet closing rules:

- Backdrop click (click directly on overlay, not sheet) closes unless busy.
- `Escape` closes the topmost open overlay (rename/move/actions/viewer) unless busy. Implement one `document.addEventListener('keydown', ...)` in `files.js`.
- Closing rename/move/actions returns focus to the originating row or viewer button.

#### `remote.js` integration (minimal diff)

1. `els`: add `mTabFiles: document.getElementById('m-tab-files')`, `filesView: document.getElementById('files-view')`.
2. `const filesUi = window.LullFiles;` (or reference `window.LullFiles` directly). After `apiFetch`/`showToast` are defined and before startup, call:
   ```js
   if (window.LullFiles) {
     window.LullFiles.init({
       apiFetch: (path, options) => apiFetch(path, options),
       showToast: (message, kind, duration) => showToast(message, kind, duration),
       isVisible: () => mobileView === 'files' && activeView === 'app' && !document.hidden
     });
   }
   ```
   Place this after all function definitions, e.g. immediately before the "Startup" comment near the bottom of `remote.js`.
3. `setMobileView(view)`:
   - Change the whitelist to include `'files'`.
   - `const isFiles = view === 'files';`
   - `els.filesView.hidden = !isFiles;`
   - `els.appView.classList.toggle('is-files', isFiles);`
   - `els.mTabFiles.classList.toggle('is-active', isFiles);`
   - `els.mTabFiles.setAttribute('aria-selected', String(isFiles));`
   - When `isFiles`: `if (window.LullFiles) window.LullFiles.activate();` (after toggling visibility).
   - When leaving files (`previous === 'files' && !isFiles`): `if (window.LullFiles) window.LullFiles.deactivate();`
   - Keep existing process/apps/mouse handling unchanged. Files has no polling timer to start/stop.
4. Add click listener near the other tab listeners: `els.mTabFiles.addEventListener('click', () => setMobileView('files'));`.
5. In the existing `pagehide` listener (`window.addEventListener('pagehide', ...)` around the mouse cleanup code): `if (window.LullFiles) window.LullFiles.onPageHide();`.
6. `setMobileView` currently calls `hideMobileDetail({ refresh: false })` when leaving processes; that's unrelated. Ensure switching from files to mouse also releases media through `deactivate()`.
7. `startApp()` / pairing flow calls `setMobileView('timer')`; no change required. First time the user taps Files, `activate()` loads roots.

### 8.4 Styling (`src/remote/files.css`, `src/remote/remote.css`)

Keep the existing dark visual language (`var(--bg)`, `var(--text)`, `var(--amber)`, `var(--mint)`, `var(--danger)`, border tokens, `icon-btn`/`process-search`/`process-meta` patterns).

`remote.css` edits:

```css
.app-view.is-files {
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
}
```

Five tabs need to fit narrow phones: update `.view-switch` to `max-width: calc(100vw - 24px); overflow-x: auto; scrollbar-width: none;` and reduce `.view-tab` horizontal padding under `@media (max-width: 430px)` (e.g. `padding: 0 11px; font-size: 12px;`) or let the pill scroll. Ensure tabs remain individually tappable and `white-space: nowrap`.

`files.css` responsibilities:

- `.files-view`: `display:flex; flex:1; flex-direction:column; width:100%; min-height:0; padding:6px 0 4px;` (when hidden, `[hidden]` global rule wins).
- `.files-roots`: horizontal scrolling chip row; `.files-root-chip` pill buttons; active state optional (current path equals root.path).
- `.files-toolbar`: row of Up button, location (flex:1, monospace-ish or truncated ellipsis), Refresh button; reuse `.icon-btn` sizes (46 px).
- `.files-location`: one-line ellipsis, muted background, readable font size 13–14 px; `direction: rtl` optional not needed.
- `.files-search`: can reuse `.process-search` classes plus width 100%.
- `.files-scroll`: `flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain;` padding bottom for safe area.
- `.files-row`: flex row, border-bottom/hairline, min-height ~58 px; `.files-row-main`: flex button, transparent, left-aligned, `min-width:0`; `.files-row-more`: 44×44 px icon-only button, subtle; `.files-row-name` ellipsis; `.files-row-sub` smaller muted text; `.files-icon` 34×34 tinted badge per kind (folder amber, video/image blue/mint, audio purple/mint, text muted, pdf red-ish; use CSS classes `.files-icon-folder`, etc.).
- `.files-empty`, `.files-error`: mirror `.process-empty`/`.process-error`.
- Overlays: reuse `.detail-overlay`/`.detail-sheet` container classes where possible (e.g. `class="detail-overlay files-overlay"` and `class="detail-sheet files-sheet"`), so dim background, z-index, sheet positioning match existing overlays. Add `.files-sheet` max-height/safe area; `.files-viewer-body` centers media; `img/video { max-width:100%; }`; `pre` `white-space:pre-wrap; word-break:break-word; overflow:auto; max-height:55dvh; font-family: ui-monospace, ...; font-size:12.5px;`.
- Move/rename sheets: compact forms, input styled like `.pair-input`/search input, inline `.files-sheet-error { color: var(--danger) }`, footer button rows using existing `.btn`/`.btn-primary`/`.btn-ghost`.
- `z-index`: sheets appended after `#screen-overlay`; existing overlay z-indexes should cover app; verify viewer sits above tabs; no new stacking contexts on `#app-view` that trap fixed overlays (overlays are siblings of `#app-view`, as existing ones are).

---

## 9. Security, privacy, and limits

1. **Trust model.** A paired phone already has `X-Lull-Token` and can move the mouse, type, open Start Menu apps, end processes, and take desktop screenshots. Files access runs as the same Windows user with no elevation; OS ACLs remain the boundary. Still apply all rules below.
2. **JSON auth.** All `/api/files/*` JSON endpoints except `/api/files/content` require `X-Lull-Token` (LAN) / phone token (relay). `/api/files/content` and `/api/files/content?ticket=` are authorized **only** by an unguessable ticket.
3. **Tickets.**
   - 256-bit random, hex, `TTL = 6 h`, bounded store (500), in-memory only.
   - Scoped to one path and `download` flag; GET/HEAD only.
   - Bearer secret: do not log ticket values or full content URLs; never include them in error messages; `Referrer-Policy: no-referrer` on content responses and remote pages; `Cache-Control: no-store`.
   - Issued only after phone auth. Relay tickets are issued by the relay itself; LAN tickets by `remote.js`.
   - If a ticket is expired/invalid, respond 403; the UI shows `This file link has expired. Open the file again.`
4. **Paths.** Absolute local drive paths only; reject UNC (`\\server\share`), device (`\\?\`, `\\.\`), relative, bare drive, NUL/control chars, and overlong paths. Normalize with `path.win32`. Never concatenate untrusted names without `validateEntryName`.
5. **Moves/renames.**
   - Never overwrite: `destination_exists` unless `conflict:'rename'`.
   - Never move drive roots; never move a folder into itself/descendant (realpath check); reject destination is file; cross-device is rejected.
   - Only rename/move; no delete/copy/write APIs.
6. **Active content.** Content endpoint never returns `text/html`, `application/xhtml+xml`, `image/svg+xml`, `text/javascript`, or any script-capable type. `.html`, `.svg`, `.js` etc. are `text` and return `text/plain; charset=utf-8`. `X-Content-Type-Options: nosniff` + `Content-Security-Policy: default-src 'none'; sandbox` + `Referrer-Policy: no-referrer` on every content response. UI never inserts server/file strings via `innerHTML`; text previews use `textContent`.
7. **Denial-of-service bounds.**
   - `MAX_FILE_BODY_BYTES = 32 KB` for file JSON bodies.
   - Directory listing capped at 2000 entries (`truncated: true`, `total` reported).
   - Text preview capped at 256 KB.
   - Ticket store capped at 500 with expiry eviction.
   - `MAX_ACTIVE_STREAMS = 16` per LAN server / `MAX_RELAY_STREAMS = 64` pending+active streams per relay; excess returns 503 and never queues unbounded state.
   - Relay pipeline uses streaming + backpressure; no whole-file buffers. Pending entries clean up on abort/timeout.
8. **Relay visibility.** Media bytes and previews traverse Render when using the cloud relay; the relay can observe them in transit (same as desktop previews today). LAN mode keeps traffic on the local network. Mention in README.
9. **No persistence.** Tickets and directory cache are memory-only; nothing is written to `%APPDATA%\Lull` for Files. No telemetry.

---

## 10. Implementation order (work packages)

Do them in order; each ends with runnable tests/checks. Do not start a package before the previous one's contract is stable.

### Package A — Core file service + unit tests

Files: `src/files.js`, `src/files/paths.js`, `src/files/kinds.js`, `src/files/range.js`, `src/files/tickets.js`, `tests/files.test.js`, `tests/tickets.test.js`.

Tasks:

1. Implement `paths.js`, `kinds.js`, `range.js`, `tickets.js` as pure functions.
2. Implement `FileManager` methods per §5.
3. Write `node:test` tests using `fs.mkdtemp` under `os.tmpdir()`: list/sort/truncation/classification, stat, readText (UTF-8, truncation, BOM, non-text 415), rename rules (valid, reserved names, separators, trailing dot/space, existing target, case-only), move rules (file, folder, conflict error, conflict rename with escaping names, same location, into self, dest is file, drive root, missing), range parsing/openStream metadata + actual stream bytes, tickets (issue/get, invalid, expiry with fake `now`, max eviction).

Definition of done: `node --test tests/files.test.js tests/tickets.test.js` passes on Windows; no Electron imports; `node --check` clean.

### Package B — LAN API + main wiring + integration tests

Files: `src/files` remains source of truth; modify `src/remote.js`, `src/main.js`; add `tests/remote-files.test.js`.

Tasks:

1. `remote.js`: `readJsonBody(req, maxBytes)`; pass `url` into `handleApi`; add ticket store; add JSON endpoints and content handler per §6; static routes for `files.css`/`files.js` (assets created in Package C or stub now).
2. `main.js`: create `fileManager`, wire `actions` for LAN per §6.5.
3. Integration test using `createRemoteControl` with real `FileManager` and temp dir: start on port `0`? (`createRemoteControl` supports `port: 0`; get actual port via `getInfo`/status or adapt test helper; existing `start()` returns `{port}`), use token from `getCredentials()` (remember `formatPairCode` etc.), call endpoints via `fetch`, verify ticket/content/HEAD/Range/416/auth failures and JSON error statuses. Expose/import factory cleanly; don't require Electron.
4. Verify `remote.js` existing endpoints/tests unaffected.

Definition of done: `node --test tests/remote-files.test.js` passes; manual `curl`/PowerShell not required; LAN server serves content bytes identical to temp files, no token accepted on content without ticket.

### Package C — Phone Files UI

Files: `src/remote/index.html`, `src/remote/files.css`, `src/remote/files.js`, `src/remote/remote.js`, `src/remote/remote.css`.

Tasks:

1. Add markup per §8.2, script/css links, static routes already added in both servers (relay route in Package D; add it now in relay too so static serving is consistent).
2. Implement `window.LullFiles` per §8.3 and `remote.js` integration per §8.3.
3. Style per §8.4.
4. Manual test via `npm start` and phone on LAN (or desktop browser at `http://localhost:<port>/?t=<token>` from desktop panel): all flows below.

Definition of done (LAN manual checklist):

- Files tab appears; five tabs fit/scroll on a 360 px-wide phone viewport.
- Roots load; Home opens; up/refresh/root chips/filter work; empty state appears in an empty folder.
- Image opens; text opens without HTML injection; video/audio play with native controls and can seek; leaving Files tab or closing viewer stops playback/network; unsupported media shows the friendly error.
- Rename file and folder; move file and folder; conflict creates ` (2)` name; moving folder into itself is disabled/rejected; error messages are readable; list refreshes after mutation.
- No CSP violations in browser console; no use of `innerHTML` with server data.

### Package D — Relay JSON API + streaming tunnel + cloud agent

Files: modify `src/cloud.js`, `src/main.js` (cloud actions per §7.1), `relay/server.js`; add `tests/relay-files.test.js`.

Tasks:

1. `relay/server.js`: add static routes; ticket store; phone endpoints per §7.1; `/api/files/content` ticket handler; `/agent/stream/:streamId`; pending stream bookkeeping, caps, timeouts, cleanup per §7.2; set `server.requestTimeout = 0` on the relay server. Pass `url` to `handlePhoneApi`/content handler.
2. `src/cloud.js`: special-case `filesOpenStream`; detached upload helper using `http`/`https`; active upload tracking and abort in `stop()`; don't serialize `stream` into result JSON.
3. `main.js`: cloud actions per §7.1.
4. Integration test `tests/relay-files.test.js`: start `createRelayServer({ agentKey })` on an ephemeral port (its `server` is returned; call `.listen(0)`), simulate desktop agent with real `FileManager` polling `/agent/commands` and posting results/uploading stream, simulate phone with `X-Lull-Token` obtained via pair? Phone tokens are only created by `/api/pair` when agent registered pair code — simpler: test can pair through `/api/pair` after fake agent registers; assert:
   - pair, register, file JSON commands round-trip with same data shapes as LAN;
   - ticket issue, content GET full and Range 206 with exact bytes and headers (`Content-Range`, `Content-Length`, `Content-Type`);
   - HEAD returns headers and no body;
   - a second Range request (for example `bytes=4-11`) after a first stream returns the exact seek slice (simulates seeking);
   - aborting phone response destroys upload (fake agent observes request close/stream destruction);
   - unknown/expired ticket 403; offline agent 503; method 405; stream cap maybe unit-optional;
   - `relay.server.requestTimeout === 0`;
   - result data for `filesOpenStream` contains no `stream` property.

Definition of done: tests pass; manually redeploy relay (or run locally with `AGENT_KEY`) + restart desktop with cloud config; **remote video gate:** phone on cellular data (so traffic uses the relay, not LAN) plays a real MP4, pauses, seeks forward and backward, and leaves/reopens the viewer. No command loop starvation: while a video streams, timer state/process commands still work (verify or reason from detached upload).

### Package E — Docs and packaging polish

Files: `README.md`, `scripts/package.js`.

Tasks:

1. Update `scripts/package.js` ignore list: `/docs($|\/)`, `/tests($|\/)`.
2. README updates per §12.
3. Run syntax checks on all changed JS (`node --check`), all tests, `npm run package` if appropriate for the machine (optional; package output is large).

Definition of done: docs match implementation; no new helper needed; packaging succeeds; git diff contains only intended changes (note existing uncommitted README change in the repo — do not revert it).

---

## 11. Test plan details

Use built-in `node:test` with `node --test tests/*.test.js`. Tests are Windows-only (the app is Windows-only). Each test creates a temp dir with `fs.promises.mkdtemp(path.join(os.tmpdir(), 'lull-files-'))` and cleans it in `after`. Do not require Electron or start real Lull.

### 11.1 `tests/files.test.js`

- `listRoots`: missing known folder skipped; order home → known → drives; duplicates handled; paths normalized.
- `listDirectory`: folders first; natural sort (`file2` before `file10`); files classified; size/ISO fields; `parent` and drive-root `parent:null`; missing → 404; file target → 400 `not_a_directory`; listing >2000 entries: create 2001 tiny names (or inject constant? create files is fine), expect `entries.length === 2000`, `total === 2001`, `truncated === true`.
- `statFile`: file and folder fields; missing 404.
- `readText`: ASCII/UTF-8 (é, emoji); BOM stripped; file larger than 256 KB truncated with `byteLength` full size and `returnedBytes === 262144`; `.png` → 415; missing 404.
- `kinds`: table sanity: `.html`/`.svg`/`.js` are text and content endpoint MIME would be handled by `openStream` (test `openStream` meta Content-Type starts with `text/plain`, never `text/html`); `.mp4` video; `.mp3` audio; `.jpg` image; `.pdf`; `.xyz` other/octet.
- `range`: unit-test `parseRange` directly (cases listed in §5.6); `openStream` for range returns meta 206 and stream bytes match slice; suffix; `416` meta with `Content-Range: bytes */size` and `stream:null`; `HEAD` returns no stream; `download:true` gives `attachment` disposition; unicode filename disposition encoded.
- `renameEntry`: success file/folder; `validateEntryName` table (`.`, `..`, `CON`, `con.txt`, `COM1`, `LPT9.log`, trailing dot/space, `a/b`, `a\\b`, `a:b`, `a*b`, empty, >255); target exists → 409; case-only `foo.txt`→`FOO.txt` allowed; missing → 404; drive root → 400.
- `moveEntry`: file into subfolder; folder into subfolder; destination is a file → 400; same parent → 400 `same_location`; into own descendant → 409 `move_into_self`; destination already has same name: `conflict:'error'` 409, `conflict:'rename'` returns `name (2).ext` and original stays, second conflict ` (3)`; folder conflict `Folder (2)`; dotfile `.env` → `.env (2)`; missing source/dest 404; drive root source 400; invalid conflict 400; cross-device can be simulated by stubbing? optional (mock `fs.promises.rename` to throw EXDEV via dependency injection or skip on single-drive machine; at minimum test mapping helper directly if extracted).

### 11.2 `tests/tickets.test.js`

- issue returns 64-char hex, URL-safe, `expiresAt` ISO; get returns path/download; invalid/unknown returns null; expiry with injected `now` and `ttlMs`; max eviction (oldest removed); `clear`; `download` default false; no ticket collisions with injected `randomBytes`.

### 11.3 `tests/remote-files.test.js`

Start `createRemoteControl` (`port: 0`, temp `dataDir`, real `FileManager` actions wired). Get actual port from `start()` result (`{ok:true, port}`). Token from `getCredentials().token` (note `getCredentials` returns `{token, pairCode}`; `pairCode` formatted, token raw lowercase hex). Use `fetch` with `X-Lull-Token`.

- Unauthorized JSON returns 401; unknown file route 404; wrong method 405.
- `GET /api/files/roots` shape; list/stat/text/rename/move flows; error status mapping (404/409/415/400).
- Ticket: no token needed on content; invalid ticket 403; GET full 200 with `Content-Length`, `Accept-Ranges`, `Content-Type`, `Cache-Control`, CSP; `Range: bytes=2-5` → 206, `Content-Range`, 4 bytes exact; HEAD no body; `Range: bytes=999999-` → 416; HTML file content via ticket is `text/plain` (not `text/html`); ticket for moved/deleted file returns 404.
- `readJsonBody` rejects a >32 KB body with 413; path body within limit accepted.

### 11.4 `tests/relay-files.test.js`

Start `createRelayServer({ agentKey: 'test-key' })`, `server.listen(0, '127.0.0.1')`. Get port. Simulate desktop agent with `fetch` poll loops (or direct HTTP) and real `FileManager`/temp dir; simulate phone pair (`/api/pair` after agent `POST /agent/register {pairCode}`), phone token.

- JSON parity: roots/list/stat/text/rename/move return same `data` as LAN for same temp fixture.
- Ticket issued by relay; content GET/HEAD/Range through fake agent upload; assert phone bytes equal file slice; headers match LAN (`Content-Range`, `Content-Length`, `Content-Type`, security headers).
- Stream upload uses raw POST `/agent/stream/:id`; assert no `stream` property in `/agent/result` JSON (fake agent can log result body size < 4 KB).
- Phone abort: issue content GET with a large file, read a few bytes then cancel/abort; fake agent's upload request should emit `close`/`error`/aborted; relay pending map empties (expose nothing? test observable via subsequent request works / upload gets 404). Allow short wait.
- Timeouts: fake agent returns no result for `filesOpenStream` -> 504? That takes default 10 s; allow `commandTimeoutMs` injection when constructing relay (existing option) set low in test; assert 504/entry cleanup.
- Offline: before registering agent, file JSON endpoints 503; unknown ticket 403; method 405.
- Ticket expiry with injected now? Relay creates store internally; can test via unit store; optional.

### 11.5 Manual UI checks (record in PR/commit message)

Use desktop Chrome/phone viewport (or real phone on LAN and via relay):

- Browse roots, navigate deep, Up, refresh, filter, empty folder, huge folder truncated notice.
- Open image (natural display), text (no HTML execution: create `.html` with `<script>alert(1)</script>` and confirm it shows as text), PDF (open link), video (play, pause, seek forward/back), audio.
- **Remote video gate (must pass before handoff):** disconnect the phone from Wi-Fi (or otherwise force the relay URL, not the LAN URL), open a real MP4 (H.264/AAC) of at least ~60 seconds from **Files** through the cloud relay, play it, seek forward and backward at least twice, pause/resume, then open a second video. Confirm the desktop's `/agent/stream` upload starts and stops with playback/close, and that timer/process tabs still respond while the video is playing.
- Unsupported file shows message; corrupt extension shows media error message.
- Leave Files tab while video plays → playback stops and request aborts (verify PC upload stops via network/task).
- Rename/move file and folder; conflict rename; move folder into itself blocked in UI and by API; cross-drive move shows clear error if a second drive exists.
- Switch between all five tabs; no stuck overlays; back/gesture behavior acceptable.
- Repeat playback/move via relay.

---

## 12. README updates (Package E)

Add to `README.md`:

- **What it does**: bullet for the **Files tab** — browse PC drives/folders from the phone, preview images/text/PDF, play audio/video with seeking, rename and move files/folders without overwriting (same drive). Note that Files is part of the phone remote.
- **Phone remote** section: new **Files tab** bullet describing browse/preview/play/move, conflict behavior ("keep both" adds ` (2)`), same-drive-only moves, codec caveat, and that closing the viewer/tab stops playback.
- **Cloud relay**: note that Files API and media streams travel through the relay (bandwidth/data usage; LAN is faster for large videos); relay must be redeployed for the new `/agent/stream` routes and the desktop app updated together.
- **How it works** table: add rows for `src/files.js` (+ `src/files/*`), `src/remote/files.js`, and update `src/remote.js`, `src/cloud.js`, `relay/server.js` descriptions.
- **Phone API** table: add the endpoints from §6.3 with a note that `/api/files/content` is ticket-authenticated and supports `Range`.
- **Security/notes**: filesystem access runs as the Windows user; paired phone is trusted as before; media tickets are random, in-memory, expire in 6 hours; active content is never served as HTML/SVG; files content goes through Render only when using the cloud relay; no delete/copy/upload.
- **Run from source**: no new build step; `npm run build:helper` unchanged.

---

## 13. Pitfall checklist for the implementing agent

- [ ] `HTMLMediaElement` cannot send `X-Lull-Token`; use `/api/files/ticket` → `/api/files/content?ticket=...`; do not put the Lull token in query strings.
- [ ] Relay `/api/files/content` must be routed **before** phone token auth and before any `readJsonBody` call.
- [ ] Relay `/agent/stream/:id` must be routed **before** any JSON body parsing; never buffer the upload; never call `readJsonBody` on it.
- [ ] Set `relay.server.requestTimeout = 0` (Node's default 5-minute request-receive timeout would kill long video uploads); do not set a timeout on the desktop upload `http(s).request`. Remote video over the relay is mandatory and must be manually verified on cellular/LAN-disabled phone.
- [ ] Do not `await` `startStreamUpload` in `cloud.js` `handleCommand`; the command loop must keep polling while a video streams.
- [ ] Destroy both sides on any error/abort/timeout to avoid leaked file handles/streams; cleanup map entries idempotently.
- [ ] Do not include the `stream` object in `result` passed to `postResult`; only `data` (meta) is JSON.
- [ ] For HEAD/416/zero-length, no upload starts (`stream: null`); relay ends the phone response immediately.
- [ ] HTTP layers add `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Referrer-Policy: no-referrer`; whitelist meta headers in relay.
- [ ] `Content-Length` on 206 equals `end - start + 1`; `Content-Range: bytes start-end/size`; Range end is inclusive.
- [ ] `readJsonBody` for files must accept up to 32 KB (existing default 4 KB would reject long paths). Relay already accepts a second `maxBytes` argument; LAN must add it.
- [ ] Relative ticket URLs keep the phone on the same origin (LAN or relay) — never hard-code host/port or `https://relay`.
- [ ] Windows path handling: use `path.win32`; client joins with `\`; raw user paths in query strings are not used (all JSON bodies except ticket retrieval).
- [ ] Active content: `.html`/`.svg`/`.js` must be served as `text/plain` if streamed; UI uses `textContent`, never `innerHTML` for data.
- [ ] `apiFetch` returns `{ok:false}` instead of throwing; every UI call site checks `res.ok`.
- [ ] `setMobileView` currently rejects unknown views; add `'files'`; add `.app-view.is-files` CSS; do not call `window.scrollTo` into a fixed-layout scroll issue (existing call is harmless, but `.files-scroll` owns scrolling).
- [ ] Close/release media (`pause()`, remove `src`, `load()`) on viewer close, tab leave, and `pagehide`; increment sequence counters so stale async responses cannot reopen media.
- [ ] `screen-overlay`/`detail-overlay` stay working; new overlays appended outside `#app-view` with proper `hidden` attribute.
- [ ] Static routes `/files.css` and `/files.js` must be added in **both** `src/remote.js` and `relay/server.js` or LAN/relay will 404 the UI assets.
- [ ] Relay uses its own ticket store; LAN uses its own. Tickets are not transferable between them.
- [ ] No delete, overwrite, copy, or upload behavior sneaks into move/rename; `conflict:'rename'` picks a fresh name only.
- [ ] `scripts/package.js` ignore `/docs` and `/tests`; keep `src/files*` packaged (`src/` is included by default).
- [ ] Existing uncommitted changes in `README.md` (if present) must be preserved; edit around them.

---

## 14. Definition of done (overall)

1. Package A–E complete; all new Node tests pass; existing app (`npm start`) still runs and all current tabs work.
2. LAN and relay expose identical Files JSON contracts; LAN and relay both stream full/range content with correct headers and cancellation.
3. Phone Files tab works on a mobile viewport: browse, preview image/text/PDF, play/seek audio/video, rename, move files and folders, handle conflicts via keep-both, show clear errors for unsupported media/cross-drive/self-move/permission denied.
4. **Remote video works over the cloud relay from outside the LAN** (cellular test in §11.5): a browser-playable video (baseline MP4 H.264/AAC) plays, pauses and seeks forward/backward; LAN status does not affect it. Browser-unsupported codecs show a clear error, not a hang.
5. No media bytes traverse the JSON command result channel; streaming uses backpressure and cleans up on seek/abort/tab close; timer/process commands remain responsive during playback.
6. Security rules from §9 hold (ticket-only media auth, no active MIME types, no overwrite, bounded resources).
7. README and package ignore list updated; no new npm dependencies; no native helper changes.
