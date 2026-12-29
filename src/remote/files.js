'use strict';

/**
 * Phone remote Files tab.
 *
 * Exposes window.LullFiles = { init, activate, deactivate, onPageHide }.
 * All filesystem work happens on the PC through the same /api/files/* contract
 * over LAN or the cloud relay. This file only handles UI and tickets.
 */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const ICONS = {
    folder: [{ tag: 'path', d: 'M3 6.5a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }],
    video: [
      { tag: 'rect', x: '3', y: '6', width: '12', height: '12', rx: '1.6' },
      { tag: 'path', d: 'm16 10 5-2.5v9L16 14z' },
    ],
    audio: [
      { tag: 'path', d: 'M9 18V5l10-2v13' },
      { tag: 'circle', cx: '6', cy: '18', r: '3' },
      { tag: 'circle', cx: '16', cy: '16', r: '3' },
    ],
    image: [
      { tag: 'rect', x: '3', y: '4', width: '18', height: '16', rx: '2' },
      { tag: 'circle', cx: '8.5', cy: '9.5', r: '1.5' },
      { tag: 'path', d: 'm21 15-4.5-4.5L6 20' },
    ],
    text: [
      { tag: 'path', d: 'M6 3h8l4 4v14H6z' },
      { tag: 'path', d: 'M14 3v4h4M9 12h6M9 16h6' },
    ],
    pdf: [
      { tag: 'path', d: 'M6 3h8l4 4v14H6z' },
      { tag: 'path', d: 'M14 3v4h4M9 12h6M9 16h4' },
    ],
    other: [
      { tag: 'path', d: 'M6 3h8l4 4v14H6z' },
      { tag: 'path', d: 'M14 3v4h4' },
    ],
  };

  const el = {};
  const ids = [
    'files-view', 'files-roots', 'files-up', 'files-location', 'files-refresh', 'files-search',
    'files-summary', 'files-truncated', 'files-scroll', 'files-list', 'files-empty',
    'files-empty-title', 'files-empty-sub', 'files-error',
    'files-actions-overlay', 'files-actions-title', 'files-actions-subtitle', 'files-actions-close',
    'files-actions-rename', 'files-actions-move', 'files-actions-cancel',
    'files-viewer-overlay', 'files-viewer-name', 'files-viewer-subtitle', 'files-viewer-close',
    'files-viewer-loading', 'files-viewer-image', 'files-viewer-video', 'files-viewer-audio',
    'files-viewer-text', 'files-viewer-pdf', 'files-viewer-pdf-link', 'files-viewer-message',
    'files-viewer-meta', 'files-viewer-rename', 'files-viewer-move', 'files-viewer-close-btn',
    'files-rename-overlay', 'files-rename-title', 'files-rename-subtitle', 'files-rename-close',
    'files-rename-form', 'files-rename-input', 'files-rename-error', 'files-rename-cancel', 'files-rename-save',
    'files-move-overlay', 'files-move-title', 'files-move-subtitle', 'files-move-close',
    'files-move-roots', 'files-move-up', 'files-move-path', 'files-move-list', 'files-move-empty',
    'files-move-error', 'files-move-cancel', 'files-move-here',
  ];

  for (const id of ids) {
    const key = id.replace(/^files-/, '').replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    el[key] = document.getElementById(id);
  }
  // Convenience aliases for the main Files view elements.
  Object.assign(el, {
    filesList: el.list,
    filesEmpty: el.empty,
    filesEmptyTitle: el.emptyTitle,
    filesEmptySub: el.emptySub,
    filesSummary: el.summary,
    filesTruncated: el.truncated,
    filesLocation: el.location,
    filesUp: el.up,
    filesSearch: el.search,
    filesScroll: el.scroll,
    filesError: el.error,
  });

  let ctx = null;
  let initialized = false;
  let active = false;

  let roots = null;
  let current = null;
  let query = '';
  let loadSeq = 0;
  let loading = false;

  const actionsState = { entry: null, returnFocus: null };
  const viewerState = { open: false, entry: null, seq: 0, media: null, returnFocus: null };
  const renameState = { open: false, entry: null, busy: false, returnFocus: null };
  const moveState = {
    open: false,
    entry: null,
    destPath: null,
    destListing: null,
    seq: 0,
    busy: false,
    returnFocus: null,
  };

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function makeIcon(kind) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const defs = ICONS[kind] || ICONS.other;
    for (const def of defs) {
      const node = document.createElementNS(SVG_NS, def.tag);
      for (const [name, value] of Object.entries(def)) {
        if (name !== 'tag') node.setAttribute(name, value);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function joinPath(dir, name) {
    return dir.endsWith('\\') ? dir + name : dir + '\\' + name;
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(2)} TB`;
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
    if (value >= 1024 ** 2) {
      const mb = value / 1024 ** 2;
      return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
    }
    if (value >= 1024) return `${Math.round(value / 1024)} KB`;
    return `${value} B`;
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function kindLabel(kind) {
    switch (kind) {
      case 'folder': return 'Folder';
      case 'video': return 'Video';
      case 'audio': return 'Audio';
      case 'image': return 'Image';
      case 'text': return 'Text';
      case 'pdf': return 'PDF';
      default: return 'File';
    }
  }

  function isSameOrInsideClient(candidate, dir) {
    const c = String(candidate || '').toLowerCase();
    const d = String(dir || '').toLowerCase();
    if (!c || !d) return false;
    if (c === d) return true;
    const prefix = d.endsWith('\\') ? d : d + '\\';
    return c.startsWith(prefix);
  }

  function entryPath(entry) {
    if (entry && typeof entry.path === 'string') return entry.path;
    return joinPath(current.path, entry.name);
  }

  function isActive() {
    return active && (typeof ctx.isVisible !== 'function' || ctx.isVisible());
  }

  function setText(node, text) {
    if (node) node.textContent = text == null ? '' : String(text);
  }

  function showListError(message) {
    el.filesError.textContent = message || 'Something went wrong.';
    el.filesError.hidden = false;
  }

  function clearListError() {
    el.filesError.textContent = '';
    el.filesError.hidden = true;
  }

  function showFormError(node, message) {
    node.textContent = message || 'Something went wrong.';
    node.hidden = false;
  }

  function clearFormError(node) {
    node.textContent = '';
    node.hidden = true;
  }

  function toast(message, kind) {
    if (ctx && typeof ctx.showToast === 'function') ctx.showToast(message, kind || 'info');
  }

  function setReturnFocus(node) {
    return node instanceof HTMLElement ? node : null;
  }

  function restoreFocus(node) {
    if (node && typeof node.focus === 'function' && document.contains(node)) {
      try {
        node.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Root chips
  // -------------------------------------------------------------------------

  function renderRoots(container, activePath, onPick) {
    if (!container) return;
    container.textContent = '';
    if (!Array.isArray(roots)) return;
    for (const root of roots) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'files-root-chip';
      button.textContent = root.label || root.id || 'Folder';
      button.title = root.path || '';
      if (activePath && root.path && activePath.toLowerCase() === root.path.toLowerCase()) {
        button.classList.add('is-active');
      }
      button.addEventListener('click', () => onPick(root.path));
      container.appendChild(button);
    }
  }

  function renderMainRoots() {
    renderRoots(el.roots, current ? current.path : null, (rootPath) => {
      loadDirectory(rootPath);
    });
  }

  // -------------------------------------------------------------------------
  // Directory list
  // -------------------------------------------------------------------------

  function showListLoading(message) {
    el.filesList.textContent = '';
    el.filesEmpty.hidden = false;
    setText(el.filesEmptyTitle, message || 'Loading…');
    setText(el.filesEmptySub, '');
    setText(el.filesSummary, 'Loading…');
    el.filesTruncated.hidden = true;
  }

  function showEmptyState(title, sub) {
    el.filesList.textContent = '';
    el.filesEmpty.hidden = false;
    setText(el.filesEmptyTitle, title || 'Nothing here');
    setText(el.filesEmptySub, sub || '');
  }

  async function loadRootsAndOpenHome() {
    clearListError();
    showListLoading('Loading folders…');
    el.filesLocation.textContent = 'Loading…';
    el.filesUp.disabled = true;
    renderRoots(el.roots, null, (rootPath) => loadDirectory(rootPath));

    const seq = ++loadSeq;
    const res = await ctx.apiFetch('/api/files/roots');
    if (seq !== loadSeq || !active) return;

    if (!res.ok) {
      showListError(res.error || 'Could not load folders.');
      showEmptyState("Couldn't load folders", 'Tap Refresh to try again.');
      el.filesLocation.textContent = '—';
      return;
    }

    roots = res.data && Array.isArray(res.data.roots) ? res.data.roots : [];
    renderRoots(el.roots, null, (rootPath) => loadDirectory(rootPath));
    if (roots.length === 0) {
      showEmptyState('No folders found', 'No quick folders or drives are available.');
      return;
    }
    const home = roots.find((root) => root.id === 'home') || roots[0];
    await loadDirectory(home.path);
  }

  async function loadDirectory(path, { quiet = false } = {}) {
    if (typeof path !== 'string' || !path) return;
    const seq = ++loadSeq;
    loading = true;
    if (!quiet) {
      clearListError();
      showListLoading('Opening…');
    }

    const res = await ctx.apiFetch('/api/files/list', { method: 'POST', body: { path } });
    if (seq !== loadSeq || !active) return;
    loading = false;

    if (!res.ok) {
      showListError(res.error || 'Could not open this folder.');
      if (current) {
        renderList();
      } else {
        showEmptyState("Couldn't open this folder", 'Tap Refresh to try again.');
        el.filesLocation.textContent = path;
      }
      return;
    }

    current = res.data;
    query = '';
    el.filesSearch.value = '';
    clearListError();
    renderList();
    el.filesScroll.scrollTop = 0;
  }

  function buildRow(entry) {
    const item = Object.assign({}, entry, { path: joinPath(current.path, entry.name) });
    const row = document.createElement('div');
    row.className = 'files-row';
    row.setAttribute('role', 'listitem');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'files-row-main';
    main.setAttribute('aria-label', `${entry.type === 'folder' ? 'Open folder' : 'Open'} ${entry.name}`);

    const icon = document.createElement('span');
    icon.className = `files-icon files-icon-${entry.kind || 'other'}`;
    icon.appendChild(makeIcon(entry.kind));

    const text = document.createElement('span');
    text.className = 'files-row-text';
    const name = document.createElement('span');
    name.className = 'files-row-name';
    name.textContent = entry.name;
    const sub = document.createElement('span');
    sub.className = 'files-row-sub';
    const when = formatDateTime(entry.modifiedAt);
    if (entry.type === 'folder') {
      sub.textContent = `Folder${when ? ` · ${when}` : ''}`;
    } else {
      const size = formatBytes(entry.size);
      sub.textContent = `${kindLabel(entry.kind)}${size ? ` · ${size}` : ''}${when ? ` · ${when}` : ''}`;
    }
    text.append(name, sub);
    main.append(icon, text);

    main.addEventListener('click', () => {
      if (entry.type === 'folder') loadDirectory(item.path);
      else openViewer(item);
    });

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'files-row-more';
    more.textContent = '⋯';
    more.setAttribute('aria-label', `Rename or move ${entry.name}`);
    more.addEventListener('click', () => openActions(item));

    row.append(main, more);
    return row;
  }

  function renderList() {
    if (!current) return;
    renderMainRoots();

    el.filesLocation.textContent = current.path || '';
    el.filesLocation.title = current.path || '';
    el.filesUp.disabled = !current.parent;

    const filter = query.trim().toLowerCase();
    const all = Array.isArray(current.entries) ? current.entries : [];
    const visible = filter ? all.filter((entry) => String(entry.name).toLowerCase().includes(filter)) : all;
    const folderCount = all.filter((entry) => entry.type === 'folder').length;
    const fileCount = all.length - folderCount;

    if (filter) {
      setText(el.filesSummary, `${visible.length} of ${all.length} item${all.length === 1 ? '' : 's'}`);
    } else {
      setText(el.filesSummary, `${folderCount} folder${folderCount === 1 ? '' : 's'} · ${fileCount} file${fileCount === 1 ? '' : 's'}`);
    }

    if (current.truncated) {
      el.filesTruncated.hidden = false;
      setText(el.filesTruncated, `Showing first ${all.length} of ${current.total} items`);
    } else {
      el.filesTruncated.hidden = true;
      setText(el.filesTruncated, '');
    }

    el.filesList.textContent = '';
    if (visible.length === 0) {
      if (filter) showEmptyState('No matches', 'Try a different filter.');
      else showEmptyState('This folder is empty', 'Nothing to show here.');
      return;
    }

    el.filesEmpty.hidden = true;
    const fragment = document.createDocumentFragment();
    for (const entry of visible) fragment.appendChild(buildRow(entry));
    el.filesList.appendChild(fragment);
  }

  // -------------------------------------------------------------------------
  // Item actions sheet
  // -------------------------------------------------------------------------

  function openActions(entry) {
    actionsState.entry = entry;
    actionsState.returnFocus = setReturnFocus(document.activeElement);
    setText(el.actionsTitle, entry.name);
    setText(el.actionsSubtitle, entry.type === 'folder' ? 'Folder' : kindLabel(entry.kind));
    el.actionsOverlay.hidden = false;
  }

  function closeActions({ restore = true } = {}) {
    if (!actionsState.entry) {
      el.actionsOverlay.hidden = true;
      return;
    }
    const focus = actionsState.returnFocus;
    actionsState.entry = null;
    actionsState.returnFocus = null;
    el.actionsOverlay.hidden = true;
    if (restore) restoreFocus(focus);
  }

  // -------------------------------------------------------------------------
  // Viewer
  // -------------------------------------------------------------------------

  function showViewerMessage(message) {
    el.viewerLoading.hidden = true;
    setText(el.viewerMessage, message || 'No preview is available.');
    el.viewerMessage.hidden = false;
  }

  function resetViewerMedia() {
    const video = el.viewerVideo;
    if (video) {
      try { video.pause(); } catch { /* ignore */ }
      video.onloadedmetadata = null;
      video.oncanplay = null;
      video.onerror = null;
      video.removeAttribute('src');
      try { video.load(); } catch { /* ignore */ }
      video.hidden = true;
    }
    const audio = el.viewerAudio;
    if (audio) {
      try { audio.pause(); } catch { /* ignore */ }
      audio.onloadedmetadata = null;
      audio.oncanplay = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      try { audio.load(); } catch { /* ignore */ }
      audio.hidden = true;
    }
    const image = el.viewerImage;
    if (image) {
      image.onload = null;
      image.onerror = null;
      image.removeAttribute('src');
      image.hidden = true;
    }
    if (el.viewerText) {
      el.viewerText.textContent = '';
      el.viewerText.hidden = true;
    }
    if (el.viewerPdf) el.viewerPdf.hidden = true;
    if (el.viewerPdfLink) el.viewerPdfLink.removeAttribute('href');
    el.viewerLoading.hidden = true;
    setText(el.viewerMessage, '');
    el.viewerMessage.hidden = true;
    viewerState.media = null;
  }

  function addMetaRow(label, value) {
    if (value === undefined || value === null || value === '') return;
    const row = document.createElement('div');
    row.className = 'files-meta-row';
    const labelNode = document.createElement('span');
    labelNode.className = 'files-meta-label';
    labelNode.textContent = label;
    const valueNode = document.createElement('span');
    valueNode.className = 'files-meta-value';
    valueNode.textContent = value;
    row.append(labelNode, valueNode);
    el.viewerMeta.appendChild(row);
  }

  function renderViewerMeta(entry, note) {
    el.viewerMeta.textContent = '';
    addMetaRow('Kind', entry.type === 'folder' ? 'Folder' : kindLabel(entry.kind));
    if (entry.type !== 'folder' && entry.size !== null && entry.size !== undefined) {
      addMetaRow('Size', formatBytes(entry.size));
    }
    addMetaRow('Modified', formatDateTime(entry.modifiedAt));
    addMetaRow('Path', entry.path);
    if (note) addMetaRow('Preview', note);
  }

  async function openViewer(entry) {
    if (!entry) return;
    closeActions({ restore: false });
    resetViewerMedia();

    viewerState.open = true;
    viewerState.entry = entry;
    viewerState.seq += 1;
    viewerState.returnFocus = setReturnFocus(document.activeElement);
    const seq = viewerState.seq;

    setText(el.viewerName, entry.name);
    setText(el.viewerSubtitle, kindLabel(entry.kind));
    el.viewerOverlay.hidden = false;
    el.viewerLoading.hidden = false;
    setText(el.viewerLoading, 'Opening…');
    setText(el.viewerMessage, '');
    el.viewerMessage.hidden = true;
    renderViewerMeta(entry);

    const path = entryPath(entry);

    if (entry.kind === 'text') {
      const res = await ctx.apiFetch('/api/files/text', { method: 'POST', body: { path } });
      if (seq !== viewerState.seq || !viewerState.open) return;
      if (!res.ok) {
        showViewerMessage(res.error || 'Could not read this file.');
        return;
      }
      el.viewerLoading.hidden = true;
      el.viewerText.textContent = res.data.text;
      el.viewerText.hidden = false;
      if (res.data.truncated) {
        renderViewerMeta(entry, 'Showing the first 256 KB');
      }
      return;
    }

    if (entry.kind === 'image' || entry.kind === 'audio' || entry.kind === 'video' || entry.kind === 'pdf') {
      const res = await ctx.apiFetch('/api/files/ticket', { method: 'POST', body: { path, download: false } });
      if (seq !== viewerState.seq || !viewerState.open) return;
      if (!res.ok) {
        showViewerMessage(res.error || 'Could not open this file.');
        return;
      }
      const url = res.data.url;

      if (entry.kind === 'image') {
        const image = el.viewerImage;
        image.alt = entry.name;
        image.onload = () => {
          if (seq !== viewerState.seq) return;
          el.viewerLoading.hidden = true;
        };
        image.onerror = () => {
          if (seq !== viewerState.seq) return;
          image.hidden = true;
          showViewerMessage("This image couldn't be displayed. The format may not be supported.");
        };
        image.src = url;
        image.hidden = false;
        return;
      }

      if (entry.kind === 'audio' || entry.kind === 'video') {
        const media = entry.kind === 'video' ? el.viewerVideo : el.viewerAudio;
        viewerState.media = media;
        media.onloadedmetadata = () => {
          if (seq !== viewerState.seq) return;
          el.viewerLoading.hidden = true;
        };
        media.oncanplay = () => {
          if (seq !== viewerState.seq) return;
          el.viewerLoading.hidden = true;
        };
        media.onerror = () => {
          if (seq !== viewerState.seq) return;
          media.hidden = true;
          showViewerMessage(
            entry.kind === 'video'
              ? "This browser can't play this video. The format or codec may not be supported."
              : "This browser can't play this audio file. The format or codec may not be supported.",
          );
        };
        media.src = url;
        media.hidden = false;
        try { media.load(); } catch { /* ignore */ }
        return;
      }

      // PDF: open in the phone's PDF viewer / download app via the ticket URL.
      el.viewerPdfLink.href = url;
      el.viewerPdf.hidden = false;
      el.viewerLoading.hidden = true;
      return;
    }

    showViewerMessage('No preview is available for this file type.');
  }

  function closeViewer({ restore = true } = {}) {
    if (!viewerState.open) {
      resetViewerMedia();
      el.viewerOverlay.hidden = true;
      return;
    }
    viewerState.seq += 1;
    viewerState.open = false;
    viewerState.entry = null;
    const focus = viewerState.returnFocus;
    viewerState.returnFocus = null;
    resetViewerMedia();
    el.viewerOverlay.hidden = true;
    if (restore) restoreFocus(focus);
  }

  // -------------------------------------------------------------------------
  // Rename
  // -------------------------------------------------------------------------

  function openRename(entry) {
    if (!entry) return;
    closeActions({ restore: false });
    renameState.open = true;
    renameState.entry = entry;
    renameState.busy = false;
    renameState.returnFocus = setReturnFocus(document.activeElement);
    clearFormError(el.renameError);
    el.renameSave.disabled = false;
    setText(el.renameSubtitle, entry.name);
    el.renameInput.value = entry.name;
    el.renameOverlay.hidden = false;

    // Select the base name (without extension) for files.
    const value = entry.name;
    let selectEnd = value.length;
    if (entry.type !== 'folder') {
      const dot = value.lastIndexOf('.');
      if (dot > 0) selectEnd = dot;
    }
    try {
      el.renameInput.focus();
      el.renameInput.setSelectionRange(0, selectEnd);
    } catch {
      // Ignore focus errors.
    }
  }

  function closeRename({ force = false, restore = true } = {}) {
    if (renameState.busy && !force) return;
    const focus = renameState.returnFocus;
    renameState.open = false;
    renameState.entry = null;
    renameState.busy = false;
    renameState.returnFocus = null;
    el.renameOverlay.hidden = true;
    el.renameSave.disabled = false;
    clearFormError(el.renameError);
    if (restore) restoreFocus(focus);
  }

  async function submitRename(event) {
    event.preventDefault();
    if (!renameState.open || renameState.busy || !renameState.entry) return;
    const entry = renameState.entry;
    const name = el.renameInput.value;

    clearFormError(el.renameError);
    if (!name) {
      showFormError(el.renameError, 'Enter a name.');
      return;
    }
    if (name.length > 255) {
      showFormError(el.renameError, 'Names must be 255 characters or fewer.');
      return;
    }
    if (/[\\/]/.test(name)) {
      showFormError(el.renameError, 'A name cannot contain \\ or /.');
      return;
    }
    if (name === '.' || name === '..') {
      showFormError(el.renameError, 'That name is not allowed.');
      return;
    }

    renameState.busy = true;
    el.renameSave.disabled = true;
    const res = await ctx.apiFetch('/api/files/rename', {
      method: 'POST',
      body: { path: entry.path, name },
    });
    if (!renameState.open) return;

    if (!res.ok) {
      renameState.busy = false;
      el.renameSave.disabled = false;
      showFormError(el.renameError, res.error || 'Could not rename that item.');
      return;
    }

    renameState.busy = false;
    el.renameSave.disabled = false;
    if (viewerState.open && viewerState.entry && viewerState.entry.path === entry.path) {
      closeViewer({ restore: false });
    }
    closeRename({ restore: false });
    toast('Renamed', 'success');
    if (current) {
      await loadDirectory(current.path, { quiet: true });
    }
  }

  // -------------------------------------------------------------------------
  // Move
  // -------------------------------------------------------------------------

  function updateMoveHereState() {
    if (!moveState.open || moveState.busy || !moveState.entry) {
      el.moveHere.disabled = true;
      return;
    }
    const dest = moveState.destPath;
    const startParent = current ? current.path : '';
    let disabled = !dest || !moveState.destListing;
    if (!disabled && startParent && dest.toLowerCase() === startParent.toLowerCase()) disabled = true;
    if (!disabled && moveState.entry.type === 'folder' && isSameOrInsideClient(dest, moveState.entry.path)) {
      disabled = true;
    }
    el.moveHere.disabled = disabled;
    if (disabled) {
      if (dest && moveState.entry.type === 'folder' && isSameOrInsideClient(dest, moveState.entry.path)) {
        el.moveHere.title = "A folder can't be moved into itself or its subfolders.";
      } else if (dest && startParent && dest.toLowerCase() === startParent.toLowerCase()) {
        el.moveHere.title = 'This is already the item’s folder. Open a different folder.';
      } else {
        el.moveHere.title = '';
      }
    } else {
      el.moveHere.title = `Move to ${dest}`;
    }
  }

  function renderMoveDirectory() {
    const dest = moveState.destListing;
    if (!dest) return;
    setText(el.movePath, dest.path);
    el.movePath.title = dest.path || '';
    el.moveUp.disabled = !dest.parent;
    renderRoots(el.moveRoots, dest.path, (rootPath) => loadMoveDirectory(rootPath));

    el.moveList.textContent = '';
    const folders = (dest.entries || []).filter((entry) => entry.type === 'folder');
    if (folders.length === 0) {
      el.moveEmpty.hidden = false;
      setText(el.moveEmpty.querySelector('.files-empty-title'), 'No folders here');
      setText(el.moveEmpty.querySelector('.files-empty-sub'), 'Use Move here to choose this folder.');
    } else {
      el.moveEmpty.hidden = true;
      const fragment = document.createDocumentFragment();
      for (const folder of folders) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'files-move-folder';
        const icon = document.createElement('span');
        icon.className = 'files-icon files-icon-folder';
        icon.appendChild(makeIcon('folder'));
        const name = document.createElement('span');
        name.className = 'files-move-folder-name';
        name.textContent = folder.name;
        button.append(icon, name);
        const folderPath = joinPath(dest.path, folder.name);
        button.addEventListener('click', () => loadMoveDirectory(folderPath));
        fragment.appendChild(button);
      }
      el.moveList.appendChild(fragment);
    }
    updateMoveHereState();
  }

  async function loadMoveDirectory(path) {
    if (!moveState.open) return;
    const seq = ++moveState.seq;
    clearFormError(el.moveError);
    el.moveList.textContent = '';
    el.moveEmpty.hidden = false;
    setText(el.moveEmpty.querySelector('.files-empty-title'), 'Loading…');
    setText(el.movePath, path || '—');
    updateMoveHereState();

    const res = await ctx.apiFetch('/api/files/list', { method: 'POST', body: { path } });
    if (seq !== moveState.seq || !moveState.open) return;
    if (!res.ok) {
      moveState.destListing = null;
      el.moveEmpty.hidden = false;
      setText(el.moveEmpty.querySelector('.files-empty-title'), "Couldn't open this folder");
      setText(el.moveEmpty.querySelector('.files-empty-sub'), '');
      showFormError(el.moveError, res.error || 'Could not open this folder.');
      updateMoveHereState();
      return;
    }
    moveState.destListing = res.data;
    moveState.destPath = res.data.path;
    renderMoveDirectory();
  }

  function openMove(entry) {
    if (!entry) return;
    closeActions({ restore: false });
    moveState.open = true;
    moveState.entry = entry;
    moveState.destPath = null;
    moveState.destListing = null;
    moveState.seq += 1;
    moveState.busy = false;
    moveState.returnFocus = setReturnFocus(document.activeElement);

    setText(el.moveTitle, `Move “${entry.name}”`);
    clearFormError(el.moveError);
    el.moveHere.disabled = true;
    el.moveList.textContent = '';
    el.moveEmpty.hidden = false;
    setText(el.moveEmpty.querySelector('.files-empty-title'), 'Loading…');
    setText(el.moveEmpty.querySelector('.files-empty-sub'), '');
    renderRoots(el.moveRoots, null, (rootPath) => loadMoveDirectory(rootPath));
    el.moveOverlay.hidden = false;

    const startPath = current ? current.path : null;
    if (startPath) {
      loadMoveDirectory(startPath);
    } else {
      setText(el.moveEmpty.querySelector('.files-empty-title'), 'Choose a folder');
    }
  }

  function closeMove({ force = false, restore = true } = {}) {
    if (moveState.busy && !force) return;
    const focus = moveState.returnFocus;
    moveState.open = false;
    moveState.entry = null;
    moveState.destPath = null;
    moveState.destListing = null;
    moveState.busy = false;
    moveState.returnFocus = null;
    el.moveOverlay.hidden = true;
    el.moveHere.disabled = true;
    clearFormError(el.moveError);
    if (restore) restoreFocus(focus);
  }

  async function moveHere() {
    if (!moveState.open || moveState.busy || !moveState.entry || el.moveHere.disabled) return;
    const entry = moveState.entry;
    const destinationDir = moveState.destPath;
    const startParent = current ? current.path : '';

    clearFormError(el.moveError);
    if (!destinationDir || destinationDir.toLowerCase() === startParent.toLowerCase()) {
      showFormError(el.moveError, 'Choose a different destination folder.');
      updateMoveHereState();
      return;
    }
    if (entry.type === 'folder' && isSameOrInsideClient(destinationDir, entry.path)) {
      showFormError(el.moveError, "A folder can't be moved into itself or one of its subfolders.");
      updateMoveHereState();
      return;
    }

    moveState.busy = true;
    el.moveHere.disabled = true;
    const res = await ctx.apiFetch('/api/files/move', {
      method: 'POST',
      body: { source: entry.path, destinationDir, conflict: 'rename' },
    });
    if (!moveState.open) return;

    if (!res.ok) {
      moveState.busy = false;
      updateMoveHereState();
      showFormError(el.moveError, res.error || 'Could not move that item.');
      return;
    }

    moveState.busy = false;
    const moved = res.data || {};
    if (viewerState.open && viewerState.entry && viewerState.entry.path === entry.path) {
      closeViewer({ restore: false });
    }
    closeMove({ restore: false });
    toast(moved.name && moved.name !== entry.name ? `Moved as ${moved.name}` : 'Moved', 'success');
    if (current) {
      await loadDirectory(current.path, { quiet: true });
    }
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  function forceCloseAll(restoreFocus) {
    closeActions({ restore: restoreFocus });
    closeRename({ force: true, restore: restoreFocus });
    closeMove({ force: true, restore: restoreFocus });
    closeViewer({ restore: restoreFocus });
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    if (moveState.open) {
      event.preventDefault();
      closeMove();
      return;
    }
    if (renameState.open) {
      event.preventDefault();
      closeRename();
      return;
    }
    if (viewerState.open) {
      event.preventDefault();
      closeViewer();
      return;
    }
    if (actionsState.entry) {
      event.preventDefault();
      closeActions();
    }
  }

  function wireEvents() {
    // Main list controls.
    el.up.addEventListener('click', () => {
      if (current && current.parent) loadDirectory(current.parent);
    });
    el.refresh.addEventListener('click', () => {
      if (current) loadDirectory(current.path, { quiet: false });
      else loadRootsAndOpenHome();
    });
    el.search.addEventListener('input', () => {
      query = el.search.value || '';
      renderList();
    });

    // Actions sheet.
    el.actionsClose.addEventListener('click', () => closeActions());
    el.actionsCancel.addEventListener('click', () => closeActions());
    el.actionsOverlay.addEventListener('click', (event) => {
      if (event.target === el.actionsOverlay) closeActions();
    });
    el.actionsRename.addEventListener('click', () => {
      const entry = actionsState.entry;
      if (entry) openRename(entry);
    });
    el.actionsMove.addEventListener('click', () => {
      const entry = actionsState.entry;
      if (entry) openMove(entry);
    });

    // Viewer.
    el.viewerClose.addEventListener('click', () => closeViewer());
    el.viewerCloseBtn.addEventListener('click', () => closeViewer());
    el.viewerOverlay.addEventListener('click', (event) => {
      if (event.target === el.viewerOverlay) closeViewer();
    });
    el.viewerRename.addEventListener('click', () => {
      if (viewerState.entry) openRename(viewerState.entry);
    });
    el.viewerMove.addEventListener('click', () => {
      if (viewerState.entry) openMove(viewerState.entry);
    });

    // Rename.
    el.renameForm.addEventListener('submit', submitRename);
    el.renameClose.addEventListener('click', () => closeRename());
    el.renameCancel.addEventListener('click', () => closeRename());
    el.renameOverlay.addEventListener('click', (event) => {
      if (event.target === el.renameOverlay) closeRename();
    });

    // Move.
    el.moveClose.addEventListener('click', () => closeMove());
    el.moveCancel.addEventListener('click', () => closeMove());
    el.moveOverlay.addEventListener('click', (event) => {
      if (event.target === el.moveOverlay) closeMove();
    });
    el.moveUp.addEventListener('click', () => {
      if (moveState.destListing && moveState.destListing.parent) {
        loadMoveDirectory(moveState.destListing.parent);
      }
    });
    el.moveHere.addEventListener('click', moveHere);

    document.addEventListener('keydown', onKeyDown);

    // A network failure while opening media leaves the element in an error
    // state; the handlers above show the message. Also handle stalled loads
    // when the tab is about to go away (pagehide calls onPageHide).
  }

  // -------------------------------------------------------------------------
  // Public lifecycle
  // -------------------------------------------------------------------------

  function init(context) {
    if (initialized) return;
    ctx = context || {};
    initialized = true;
    wireEvents();
  }

  function activate() {
    active = true;
    if (!current && !roots) {
      loadRootsAndOpenHome();
      return;
    }
    if (!roots) {
      loadRootsAndOpenHome();
      return;
    }
    renderMainRoots();
    if (current) {
      renderList();
      loadDirectory(current.path, { quiet: true });
    }
  }

  function deactivate() {
    active = false;
    loadSeq += 1;
    viewerState.seq += 1;
    moveState.seq += 1;
    forceCloseAll(false);
  }

  function onPageHide() {
    active = false;
    loadSeq += 1;
    viewerState.seq += 1;
    moveState.seq += 1;
    forceCloseAll(false);
  }

  window.LullFiles = { init, activate, deactivate, onPageHide };
})();
