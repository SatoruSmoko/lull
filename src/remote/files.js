'use strict';

/**
 * Phone remote Files tab: 5 x 5 thumbnail grid with paging, sorting,
 * image/video previews, multi-image selection and a prev/next gallery viewer.
 *
 * Exposes window.LullFiles = { init, activate, deactivate, onPageHide }.
 * All filesystem work happens on the PC through /api/files/* over LAN or the
 * cloud relay. Thumbnails are small JPEG data URLs from the PC's thumbnail
 * helper; only selected/viewed files are streamed.
 */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const BATCH_SIZE = 12; // 3 x 4 tray, loaded as the user reaches the bottom
  const SORT_STORAGE_KEY = 'lull.files.sort';
  const SORT_STORAGE_KEY_SECONDARY = 'lull.files.sortSecondary';
  const SORT_VALUES = new Set([
    'name-asc', 'name-desc', 'date-desc', 'date-asc', 'type-asc', 'size-desc', 'size-asc',
  ]);
  const SECONDARY_SORT_VALUES = new Set(['none', ...SORT_VALUES]);
  const KIND_RANK = { folder: 0, image: 1, video: 2, audio: 3, text: 4, pdf: 5, other: 6 };
  const GROUP_ORDER = ['folder', 'image', 'video', 'audio', 'text', 'pdf', 'other'];
  const GROUP_LABELS = {
    folder: 'Folders',
    image: 'Images',
    video: 'Videos',
    audio: 'Audio',
    text: 'Text',
    pdf: 'PDFs',
    other: 'Other',
  };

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
    'files-view', 'files-up', 'files-location', 'files-refresh', 'files-search',
    'files-search-row', 'files-filter-clear', 'files-sort', 'files-sort-secondary',
    'files-select', 'files-selection-bar', 'files-selection-count', 'files-selection-open',
    'files-selection-cancel', 'files-page-info', 'files-summary', 'files-truncated',
    'files-scroll', 'files-list', 'files-empty', 'files-empty-title', 'files-empty-sub',
    'files-error', 'files-sentinel', 'files-sentinel-text',
    'files-dock-folders', 'files-dock-filter', 'files-dock-sort', 'files-dock-sort-summary',
    'files-dock-select-label',
    'files-folders-overlay', 'files-folders-close', 'files-folders-done', 'files-folders-roots',
    'files-sort-overlay', 'files-sort-close', 'files-sort-done',
    'files-actions-overlay', 'files-actions-title', 'files-actions-subtitle', 'files-actions-close',
    'files-actions-rename', 'files-actions-move', 'files-actions-cancel',
    'files-viewer-overlay', 'files-viewer-name', 'files-viewer-subtitle', 'files-viewer-close',
    'files-viewer-fullscreen', 'files-viewer-media',
    'files-viewer-loading', 'files-viewer-image', 'files-viewer-video',
    'files-viewer-audio', 'files-viewer-text', 'files-viewer-pdf', 'files-viewer-pdf-link',
    'files-viewer-message', 'files-viewer-meta', 'files-viewer-rename', 'files-viewer-move',
    'files-viewer-close-btn', 'files-viewer-nav', 'files-viewer-prev', 'files-viewer-next',
    'files-viewer-counter',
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
  let sortOption = readStoredSort();
  let sortSecondary = readStoredSecondarySort();
  let loadedCount = 0;
  let loadingMore = false;
  let loadSeq = 0;
  let loading = false;
  let sentinelObserver = null;
  const collapsedGroups = new Set(); // kinds collapsed while Sort = Type

  let selectMode = false;
  const selected = new Set(); // absolute paths of selected images
  const thumbCache = new Map(); // path -> data URL | null
  const thumbPending = new Set();
  let thumbRequestToken = 0;

  const actionsState = { entry: null, returnFocus: null };
  const viewerState = {
    open: false,
    entry: null,
    gallery: [],
    index: 0,
    seq: 0,
    media: null,
    immersiveFallback: false,
    returnFocus: null,
  };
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

  function readStoredSort() {
    try {
      const stored = window.localStorage.getItem(SORT_STORAGE_KEY);
      if (stored && SORT_VALUES.has(stored)) return stored;
    } catch {
      // Ignore storage errors (private mode etc.).
    }
    return 'name-asc';
  }

  function readStoredSecondarySort() {
    try {
      const stored = window.localStorage.getItem(SORT_STORAGE_KEY_SECONDARY);
      if (stored && SECONDARY_SORT_VALUES.has(stored)) return stored;
    } catch {
      // Ignore storage errors.
    }
    return 'none';
  }

  function storeSort(value) {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, value);
    } catch {
      // Ignore storage errors.
    }
  }

  function storeSecondarySort(value) {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY_SECONDARY, value);
    } catch {
      // Ignore storage errors.
    }
  }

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

  function decorate(entry) {
    return Object.assign({}, entry, { path: joinPath(current.path, entry.name) });
  }

  function compareNames(a, b) {
    const compared = String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
    if (compared !== 0) return compared;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  }

  function compareByCriterion(a, b, criterion) {
    const dateOf = (item) => {
      const value = Date.parse(item.modifiedAt || '');
      return Number.isFinite(value) ? value : 0;
    };
    switch (criterion) {
      case 'name-asc':
        return compareNames(a, b);
      case 'name-desc':
        return -compareNames(a, b);
      case 'date-desc':
        return dateOf(b) - dateOf(a);
      case 'date-asc':
        return dateOf(a) - dateOf(b);
      case 'type-asc':
        return (KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9);
      case 'size-desc':
        return (Number(b.size) || 0) - (Number(a.size) || 0);
      case 'size-asc':
        return (Number(a.size) || 0) - (Number(b.size) || 0);
      default:
        return 0;
    }
  }

  function compareEntries(a, b) {
    // Folders always stay first so navigation remains predictable.
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    let compared = compareByCriterion(a, b, sortOption);
    if (compared !== 0) return compared;
    if (sortSecondary !== 'none') {
      compared = compareByCriterion(a, b, sortSecondary);
      if (compared !== 0) return compared;
    }
    return compareNames(a, b);
  }

  function sortedEntries({ applyFilter = true } = {}) {
    if (!current) return [];
    const all = Array.isArray(current.entries) ? current.entries : [];
    const filter = applyFilter ? query.trim().toLowerCase() : '';
    return all
      .filter((entry) => !filter || String(entry.name).toLowerCase().includes(filter))
      .map(decorate)
      .sort(compareEntries);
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

  const SORT_LABELS = {
    'name-asc': 'Name A–Z',
    'name-desc': 'Name Z–A',
    'date-desc': 'Newest',
    'date-asc': 'Oldest',
    'type-asc': 'Type',
    'size-desc': 'Largest',
    'size-asc': 'Smallest',
  };

  function sortSummaryText() {
    const primary = SORT_LABELS[sortOption] || SORT_LABELS['name-asc'];
    if (sortSecondary === 'none') return primary;
    return `${primary} → ${SORT_LABELS[sortSecondary] || ''}`.trim();
  }

  function updateSortDock() {
    if (!el.dockSortSummary) return;
    const summary = sortSummaryText();
    setText(el.dockSortSummary, summary);
    el.dockSort.title = `Sort: ${summary}`;
  }

  function renderMainRoots() {
    renderRoots(el.foldersRoots, current ? current.path : null, (rootPath) => {
      closeFoldersSheet();
      loadDirectory(rootPath);
    });
  }

  // -------------------------------------------------------------------------
  // Grid, paging, sorting, selection and thumbnails
  // -------------------------------------------------------------------------

  function showListLoading(message) {
    el.filesList.textContent = '';
    el.filesEmpty.hidden = false;
    setText(el.filesEmptyTitle, message || 'Loading…');
    setText(el.filesEmptySub, '');
    setText(el.filesSummary, 'Loading…');
    setText(el.pageInfo, 'Loading…');
    el.sentinel.hidden = true;
    updateSelectionUi();
  }

  function showEmptyState(title, sub) {
    el.filesList.textContent = '';
    el.filesEmpty.hidden = false;
    setText(el.filesEmptyTitle, title || 'Nothing here');
    setText(el.filesEmptySub, sub || '');
    setText(el.pageInfo, 'Showing 0 of 0');
    el.sentinel.hidden = true;
  }

  function updateSelectionUi() {
    if (!el.selectionBar) return;
    el.selectionBar.hidden = !selectMode;
    el.select.classList.toggle('is-active', selectMode);
    el.select.setAttribute('aria-pressed', String(selectMode));
    setText(el.dockSelectLabel, selectMode ? 'Done' : 'Select');

    const count = selected.size;
    setText(el.selectionCount, `${count} image${count === 1 ? '' : 's'} selected`);
    el.selectionOpen.disabled = count === 0;
    setText(el.selectionOpen, count > 0 ? `Open ${count} image${count === 1 ? '' : 's'}` : 'Open images');
  }

  function toggleSelectMode(force) {
    const next = force === undefined ? !selectMode : Boolean(force);
    if (next === selectMode) return;
    selectMode = next;
    selected.clear();
    renderList({ reset: false });
  }

  function openFoldersSheet() {
    renderMainRoots();
    el.foldersOverlay.hidden = false;
  }

  function closeFoldersSheet() {
    el.foldersOverlay.hidden = true;
  }

  function openSortSheet() {
    el.sort.value = sortOption;
    el.sortSecondary.value = sortSecondary;
    updateSortDock();
    el.sortOverlay.hidden = false;
  }

  function closeSortSheet() {
    el.sortOverlay.hidden = true;
  }

  function setFilterOpen(open, { focus = true } = {}) {
    const next = Boolean(open);
    el.searchRow.hidden = !next;
    el.dockFilter.classList.toggle('is-active', next);
    el.dockFilter.setAttribute('aria-pressed', String(next));
    if (next) {
      if (focus) {
        try { el.search.focus(); } catch { /* ignore */ }
      }
      return;
    }
    if (query) {
      query = '';
      el.search.value = '';
      renderList();
    }
  }

  function toggleSelected(path) {
    if (selected.has(path)) selected.delete(path);
    else selected.add(path);
    renderGridTiles(visibleEntries(), { reset: true, requestThumbs: false });
    updateSelectionUi();
  }

  function isGrouped() {
    return sortOption === 'type-asc';
  }

  function activeEntries() {
    const list = sortedEntries();
    if (!isGrouped()) return list;
    return list.filter((entry) => !collapsedGroups.has(entry.kind));
  }

  function visibleEntries() {
    const list = activeEntries();
    // In grouped mode each expanded group shows its own first loadedCount
    // tiles (renderGridTiles slices per group); otherwise the tray is global.
    if (isGrouped()) return list;
    return list.slice(0, Math.min(loadedCount, list.length));
  }

  function updatePager(total, shownOverride) {
    const shown = shownOverride === undefined
      ? Math.min(loadedCount, total)
      : Math.min(shownOverride, total);
    const listed = current && Array.isArray(current.entries) ? current.entries.length : total;
    const truncated = current && current.truncated ? ` · first ${listed} of ${current.total}` : '';
    let text;
    if (total <= 0) {
      text = 'Showing 0 of 0';
    } else if (shown >= total) {
      text = `Showing all ${total} item${total === 1 ? '' : 's'}${truncated}`;
    } else {
      text = `Showing ${shown} of ${total} · scroll for more${truncated}`;
    }
    setText(el.pageInfo, text);
    el.pageInfo.title = text;
    const hasMore = shown < total;
    el.sentinel.hidden = !hasMore;
    if (hasMore) setText(el.sentinelText, `Loading more… ${total - shown} remaining`);
  }

  function groupedLoadedCounts(entries) {
    const counts = new Map();
    for (const entry of entries) counts.set(entry.kind, (counts.get(entry.kind) || 0) + 1);
    return counts;
  }

  function groupedShownTotal(active, perGroupLimit) {
    let shown = 0;
    for (const count of groupedLoadedCounts(active).values()) shown += Math.min(count, perGroupLimit);
    return shown;
  }

  function scheduleSentinelCheck() {
    if (!el.sentinel || el.sentinel.hidden || !current || loadingMore) return;
    if (typeof window.requestAnimationFrame !== 'function') return;
    window.requestAnimationFrame(() => {
      if (!active || !current || loadingMore || el.sentinel.hidden) return;
      const root = el.filesScroll;
      const rootRect = root.getBoundingClientRect();
      const sentinelRect = el.sentinel.getBoundingClientRect();
      if (sentinelRect.top <= rootRect.bottom + 4) loadMoreTiles();
    });
  }

  function loadMoreTiles() {
    if (!active || !current || loadingMore) return;
    if (isGrouped()) {
      const active = activeEntries();
      const hasMore = [...groupedLoadedCounts(active).values()].some((count) => count > loadedCount);
      if (!hasMore) {
        updatePager(active.length, groupedShownTotal(active, loadedCount));
        return;
      }
      loadingMore = true;
      loadedCount += BATCH_SIZE;
      renderGridTiles(active, { reset: true, requestThumbs: false });
      updatePager(active.length, groupedShownTotal(active, loadedCount));
      loadingMore = false;
      requestThumbnails(active);
      scheduleSentinelCheck();
      return;
    }
    const all = activeEntries();
    if (loadedCount >= all.length) {
      updatePager(all.length);
      return;
    }
    loadingMore = true;
    const start = loadedCount;
    const nextCount = Math.min(all.length, start + BATCH_SIZE);
    loadedCount = nextCount;
    const newEntries = all.slice(start, nextCount);
    renderGridTiles(visibleEntries(), { reset: true, requestThumbs: false });
    updatePager(all.length);
    loadingMore = false;
    requestThumbnails(newEntries);
    scheduleSentinelCheck();
  }

  async function loadRootsAndOpenHome() {
    clearListError();
    showListLoading('Loading folders…');
    el.filesLocation.textContent = 'Loading…';
    el.filesUp.disabled = true;
    renderRoots(el.foldersRoots, null, (rootPath) => {
      closeFoldersSheet();
      loadDirectory(rootPath);
    });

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
    renderRoots(el.foldersRoots, null, (rootPath) => {
      closeFoldersSheet();
      loadDirectory(rootPath);
    });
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
        renderList({ reset: false });
      } else {
        showEmptyState("Couldn't open this folder", 'Tap Refresh to try again.');
        el.filesLocation.textContent = path;
      }
      return;
    }

    current = res.data;
    query = '';
    el.filesSearch.value = '';
    el.searchRow.hidden = true;
    el.dockFilter.classList.remove('is-active');
    el.dockFilter.setAttribute('aria-pressed', 'false');
    loadedCount = 0;
    loadingMore = false;
    selectMode = false;
    selected.clear();
    thumbCache.clear();
    thumbPending.clear();
    thumbRequestToken += 1;
    clearListError();
    renderList();
    el.filesScroll.scrollTop = 0;
  }

  function onTileClick(item) {
    if (selectMode) {
      if (item.kind !== 'image') {
        toast('Only images can be selected to open together.', 'info', 2600);
        return;
      }
      toggleSelected(item.path);
      return;
    }
    if (item.type === 'folder') {
      loadDirectory(item.path);
      return;
    }
    openViewer(item, buildGalleryFor(item));
  }

  function buildGalleryFor(item) {
    const viewable = new Set(['image', 'video', 'audio', 'text', 'pdf']);
    const gallery = sortedEntries().filter((entry) => entry.type === 'file' && viewable.has(entry.kind));
    if (!gallery.some((entry) => entry.path === item.path)) return [item];
    return gallery;
  }

  function openSelectedImages() {
    if (!current || selected.size === 0) return;
    const images = sortedEntries({ applyFilter: false }).filter(
      (entry) => entry.kind === 'image' && selected.has(entry.path),
    );
    if (images.length === 0) return;
    selectMode = false;
    selected.clear();
    updateSelectionUi();
    openViewer(images[0], images);
  }

  function createTileElement(item) {
    const wrap = document.createElement('div');
    wrap.className = 'files-tile-wrap';
    wrap.setAttribute('role', 'listitem');

    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'files-tile';
    tile.dataset.path = item.path;
    tile.dataset.kind = item.kind || 'other';
    const selectable = item.kind === 'image';
    if (selectMode && selectable && selected.has(item.path)) tile.classList.add('is-selected');
    if (selectMode && !selectable) tile.classList.add('is-unselectable');
    const action = selectMode
      ? selectable
        ? selected.has(item.path) ? 'Deselect' : 'Select'
        : ''
      : item.type === 'folder' ? 'Open folder' : 'Open';
    tile.setAttribute('aria-label', `${action ? `${action} ` : ''}${item.name}`.trim());

    const preview = document.createElement('span');
    preview.className = 'files-tile-preview';

    const wantsThumb = item.kind === 'image' || item.kind === 'video';
    const thumb = wantsThumb ? thumbCache.get(item.path) : undefined;
    if (wantsThumb && typeof thumb === 'string' && thumb.startsWith('data:image/')) {
      const img = document.createElement('img');
      img.className = 'files-tile-img';
      img.alt = '';
      img.draggable = false;
      img.loading = 'lazy';
      img.src = thumb;
      preview.appendChild(img);
    } else {
      if (wantsThumb && thumb === undefined) preview.classList.add('is-loading');
      preview.appendChild(makeIcon(item.kind));
    }

    if (item.kind === 'video') {
      const play = document.createElement('span');
      play.className = 'files-tile-play';
      play.setAttribute('aria-hidden', 'true');
      play.textContent = '▶';
      preview.appendChild(play);
    }

    const name = document.createElement('span');
    name.className = 'files-tile-name';
    name.textContent = item.name;

    const check = document.createElement('span');
    check.className = 'files-tile-check';
    check.setAttribute('aria-hidden', 'true');
    if (selectMode && selectable && selected.has(item.path)) check.textContent = '✓';

    tile.append(preview, name, check);
    tile.addEventListener('click', () => onTileClick(item));

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'files-tile-more';
    more.textContent = '⋯';
    more.setAttribute('aria-label', `Actions for ${item.name}`);
    more.addEventListener('click', (event) => {
      event.stopPropagation();
      openActions(item);
    });

    wrap.append(tile, more);
    return wrap;
  }

  function toggleGroupCollapsed(kind) {
    if (collapsedGroups.has(kind)) collapsedGroups.delete(kind);
    else collapsedGroups.add(kind);
    renderList({ reset: false });
  }

  function renderGridTiles(entries, { requestThumbs = true, reset = true } = {}) {
    if (!current) return;
    const grouped = isGrouped();
    if (reset) el.filesList.textContent = '';
    el.filesList.classList.toggle('is-selecting', selectMode);
    el.filesList.classList.toggle('is-grouped', grouped);

    const shownItems = [];
    if (grouped) {
      const all = sortedEntries();
      const fragment = document.createDocumentFragment();
      for (const kind of GROUP_ORDER) {
        const groupEntries = all.filter((entry) => entry.kind === kind);
        if (groupEntries.length === 0) continue;
        const collapsed = collapsedGroups.has(kind);
        const section = document.createElement('section');
        section.className = `files-group${collapsed ? ' is-collapsed' : ''}`;
        section.dataset.kind = kind;

        const header = document.createElement('button');
        header.type = 'button';
        header.className = 'files-group-head';
        header.setAttribute('aria-expanded', String(!collapsed));
        const chevron = document.createElementNS(SVG_NS, 'svg');
        chevron.setAttribute('viewBox', '0 0 16 16');
        chevron.setAttribute('aria-hidden', 'true');
        chevron.setAttribute('class', 'files-group-chevron');
        const chevronPath = document.createElementNS(SVG_NS, 'path');
        chevronPath.setAttribute('d', 'm4 6 4 4 4-4');
        chevron.appendChild(chevronPath);
        const label = document.createElement('span');
        label.className = 'files-group-name';
        label.textContent = GROUP_LABELS[kind] || kind;
        const count = document.createElement('span');
        count.className = 'files-group-count';
        count.textContent = String(groupEntries.length);
        header.append(chevron, label, count);
        header.addEventListener('click', () => toggleGroupCollapsed(kind));
        section.appendChild(header);

        if (!collapsed) {
          const grid = document.createElement('div');
          grid.className = 'files-group-grid';
          // Each expanded group gets its own 3 x 4 tray (loadedCount per group).
          for (const item of groupEntries.slice(0, loadedCount)) {
            grid.appendChild(createTileElement(item));
            shownItems.push(item);
          }
          section.appendChild(grid);
        }
        fragment.appendChild(section);
      }
      el.filesList.appendChild(fragment);
    } else if (entries.length > 0) {
      const fragment = document.createDocumentFragment();
      for (const item of entries) {
        fragment.appendChild(createTileElement(item));
        shownItems.push(item);
      }
      el.filesList.appendChild(fragment);
    }

    if (requestThumbs && shownItems.length > 0) requestThumbnails(shownItems);
  }

  function applyThumbnails(paths) {
    const wanted = new Set(paths);
    const tiles = el.filesList.querySelectorAll('.files-tile');
    for (const tile of tiles) {
      const tilePath = tile.dataset.path;
      if (!wanted.has(tilePath)) continue;
      const thumb = thumbCache.get(tilePath);
      if (typeof thumb !== 'string' || !thumb.startsWith('data:image/')) continue;
      const preview = tile.querySelector('.files-tile-preview');
      if (!preview) continue;
      preview.classList.remove('is-loading');
      let img = preview.querySelector('.files-tile-img');
      if (!img) {
        const svg = preview.querySelector('svg');
        if (svg) svg.remove();
        img = document.createElement('img');
        img.className = 'files-tile-img';
        img.alt = '';
        img.draggable = false;
        img.loading = 'lazy';
        preview.prepend(img);
      }
      img.src = thumb;
    }
  }

  const THUMB_CHUNK_SIZE = 4;
  const THUMB_CHUNK_CONCURRENCY = 2;

  async function requestThumbnails(entries) {
    const paths = [];
    for (const entry of entries) {
      if ((entry.kind === 'image' || entry.kind === 'video') &&
          !thumbCache.has(entry.path) && !thumbPending.has(entry.path)) {
        paths.push(entry.path);
      }
    }
    if (paths.length === 0 || !ctx) return;

    for (const itemPath of paths) thumbPending.add(itemPath);

    // Request small chunks in display order so the first visible row appears
    // immediately instead of waiting for every thumbnail in the tray. Two
    // chunks run at once so a slow thumbnail never blocks the whole batch.
    const chunks = [];
    for (let i = 0; i < paths.length; i += THUMB_CHUNK_SIZE) {
      chunks.push(paths.slice(i, i + THUMB_CHUNK_SIZE));
    }
    let nextChunk = 0;

    async function worker() {
      for (;;) {
        const index = nextChunk;
        nextChunk += 1;
        if (index >= chunks.length) return;
        const chunk = chunks[index];
        let res = null;
        try {
          res = await ctx.apiFetch('/api/files/thumbnails', {
            method: 'POST',
            body: { paths: chunk },
          });
        } catch {
          res = null;
        }
        for (const itemPath of chunk) thumbPending.delete(itemPath);

        if (res && res.ok && res.data && res.data.thumbs && typeof res.data.thumbs === 'object') {
          for (const itemPath of chunk) {
            const value = res.data.thumbs[itemPath];
            thumbCache.set(
              itemPath,
              typeof value === 'string' && value.startsWith('data:image/') ? value : null,
            );
          }
          if (active && current) applyThumbnails(chunk);
        } else {
          // Avoid endlessly retrying a failed chunk on every re-render.
          for (const itemPath of chunk) thumbCache.set(itemPath, null);
        }
      }
    }

    const workerCount = Math.min(THUMB_CHUNK_CONCURRENCY, chunks.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  function renderList({ reset = true } = {}) {
    if (!current) return;
    renderMainRoots();

    el.filesLocation.textContent = current.path || '';
    el.filesLocation.title = current.path || '';
    el.filesUp.disabled = !current.parent;
    el.sort.value = sortOption;
    el.sortSecondary.value = sortSecondary;

    const all = Array.isArray(current.entries) ? current.entries : [];
    const filtered = sortedEntries();
    const active = activeEntries();
    const totalFiltered = filtered.length;
    const totalActive = active.length;
    const grouped = isGrouped();
    if (reset) loadedCount = BATCH_SIZE;
    if (loadedCount <= 0) loadedCount = BATCH_SIZE;
    if (!grouped && reset) loadedCount = Math.min(BATCH_SIZE, totalActive);

    const filter = query.trim().toLowerCase();
    const folderCount = all.filter((entry) => entry.type === 'folder').length;
    const fileCount = all.length - folderCount;
    if (filter) {
      setText(el.filesSummary, `${totalFiltered} of ${all.length} item${all.length === 1 ? '' : 's'}`);
    } else {
      setText(el.filesSummary, `${folderCount} folder${folderCount === 1 ? '' : 's'} · ${fileCount} file${fileCount === 1 ? '' : 's'}`);
    }

    updateSelectionUi();

    if (totalFiltered === 0) {
      updatePager(0);
      if (filter) showEmptyState('No matches', 'Try a different filter.');
      else showEmptyState('This folder is empty', 'Nothing to show here.');
      return;
    }

    el.filesEmpty.hidden = true;
    if (grouped) {
      const shownTotal = groupedShownTotal(active, loadedCount);
      updatePager(totalActive, shownTotal);
      if (totalActive === 0) {
        setText(el.pageInfo, 'All groups collapsed');
        el.pageInfo.title = 'All groups collapsed';
      }
    } else {
      updatePager(totalActive);
    }
    renderGridTiles(visibleEntries(), { reset: true });
    scheduleSentinelCheck();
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
  // Viewer (single file or gallery with Prev / Next)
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

  function updateViewerNav() {
    const total = viewerState.gallery.length;
    if (!el.viewerNav) return;
    el.viewerNav.hidden = total <= 1;
    setText(el.viewerCounter, `${viewerState.index + 1} / ${Math.max(1, total)}`);
    el.viewerPrev.disabled = viewerState.index <= 0;
    el.viewerNext.disabled = viewerState.index >= total - 1;
  }

  function isViewerFullscreen() {
    const fs = document.fullscreenElement;
    return Boolean(fs && (fs === el.viewerOverlay || el.viewerOverlay.contains(fs)));
  }

  function updateFullscreenUi() {
    const full = isViewerFullscreen() || viewerState.immersiveFallback;
    if (el.viewerFullscreen) {
      el.viewerFullscreen.setAttribute('aria-label', full ? 'Exit fullscreen' : 'Enter fullscreen');
      el.viewerFullscreen.title = full ? 'Exit fullscreen' : 'Fullscreen';
    }
    el.viewerOverlay.classList.toggle('is-immersive', full);
    el.viewerOverlay.classList.toggle('is-fullscreen', full);
  }

  async function toggleViewerFullscreen() {
    // Exit native browser fullscreen if active.
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch { /* ignore */ }
      viewerState.immersiveFallback = false;
      updateFullscreenUi();
      return;
    }
    // Exit the CSS immersive fallback if active.
    if (viewerState.immersiveFallback) {
      viewerState.immersiveFallback = false;
      updateFullscreenUi();
      return;
    }
    // Prefer the real Fullscreen API where the phone browser supports it.
    const target = el.viewerOverlay;
    const request = target.requestFullscreen || target.webkitRequestFullscreen;
    if (typeof request === 'function') {
      try {
        const result = request.call(target);
        if (result && typeof result.then === 'function') await result;
        updateFullscreenUi();
        return;
      } catch {
        // Fall through to the CSS immersive mode (e.g. iPhone Safari).
      }
    }
    // iPhone Safari has no element Fullscreen API: use a full-viewport
    // immersive CSS mode with the same Prev/Next controls and the
    // fullscreen button bottom-right to exit.
    viewerState.immersiveFallback = true;
    updateFullscreenUi();
  }

  function openViewer(entry, gallery) {
    if (!entry) return;
    closeActions({ restore: false });
    const list = Array.isArray(gallery) && gallery.length > 0 ? gallery : [entry];
    let index = list.findIndex((item) => item.path === entry.path);
    if (index < 0) index = 0;
    viewerState.open = true;
    viewerState.gallery = list;
    viewerState.index = index;
    viewerState.returnFocus = setReturnFocus(document.activeElement);
    el.viewerOverlay.hidden = false;
    showViewerAt(index, { preserveFocus: true });
  }

  async function prepareMkvForPlayback(path, seq) {
    for (;;) {
      if (seq !== viewerState.seq || !viewerState.open) return null;
      const res = await ctx.apiFetch('/api/files/prepare', {
        method: 'POST',
        body: { path },
      });
      if (seq !== viewerState.seq || !viewerState.open) return null;
      if (!res.ok) {
        showViewerMessage(res.error || "Couldn't prepare this MKV for playback.");
        return null;
      }
      const data = res.data || {};
      if (data.status === 'ready' && typeof data.path === 'string' && data.path) {
        return data.path;
      }
      if (data.status === 'error') {
        showViewerMessage(data.error || "Couldn't convert this MKV for playback.");
        return null;
      }
      const progress = Number.isFinite(data.progress)
        ? Math.max(0, Math.min(99, Math.round(data.progress)))
        : null;
      el.viewerLoading.hidden = false;
      setText(
        el.viewerLoading,
        progress === null
          ? 'Preparing MKV for playback…'
          : `Preparing MKV for playback… ${progress}%`,
      );
      await new Promise((resolve) => setTimeout(resolve, 650));
    }
  }

  function showViewerAt(index, { preserveFocus = false } = {}) {
    if (!viewerState.open) return;
    const gallery = viewerState.gallery;
    if (index < 0 || index >= gallery.length) return;
    const entry = gallery[index];
    const hadFocus = preserveFocus ? null : document.activeElement;
    viewerState.index = index;
    viewerState.entry = entry;
    viewerState.seq += 1;
    const seq = viewerState.seq;

    resetViewerMedia();
    const isVideo = entry.kind === 'video';
    el.viewerOverlay.classList.toggle('is-video', isVideo);
    el.viewerMedia.classList.toggle('kind-video', isVideo);
    setText(el.viewerName, entry.name);
    setText(el.viewerSubtitle, kindLabel(entry.kind));
    el.viewerLoading.hidden = false;
    setText(el.viewerLoading, 'Opening…');
    renderViewerMeta(entry);
    updateViewerNav();

    const path = entryPath(entry);

    (async () => {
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
        if (res.data.truncated) renderViewerMeta(entry, 'Showing the first 256 KB');
        return;
      }

      if (entry.kind === 'image' || entry.kind === 'audio' || entry.kind === 'video' || entry.kind === 'pdf') {
        let mediaPath = path;
        if (entry.kind === 'video' && /\.mkv$/i.test(entry.name)) {
          // MKV containers are not reliably playable in phone browsers.
          // Ask the PC to prepare/cached a browser-friendly MP4 first.
          const prepared = await prepareMkvForPlayback(path, seq);
          if (!prepared) return;
          mediaPath = prepared;
        }
        const res = await ctx.apiFetch('/api/files/ticket', { method: 'POST', body: { path: mediaPath, download: false } });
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

        el.viewerPdfLink.href = url;
        el.viewerPdf.hidden = false;
        el.viewerLoading.hidden = true;
        return;
      }

      showViewerMessage('No preview is available for this file type.');
    })();

    if (!preserveFocus && hadFocus instanceof HTMLElement && document.contains(hadFocus)) {
      // Moving to the next/previous file should keep keyboard focus on the
      // navigation button that was pressed.
      restoreFocus(hadFocus);
    }
  }

  function closeViewer({ restore = true } = {}) {
    if (!viewerState.open) {
      resetViewerMedia();
      el.viewerOverlay.hidden = true;
      updateViewerNav();
      return;
    }
    if (isViewerFullscreen() && typeof document.exitFullscreen === 'function') {
      try {
        const result = document.exitFullscreen();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // Ignore fullscreen exit errors.
      }
    }
    viewerState.seq += 1;
    viewerState.open = false;
    viewerState.entry = null;
    viewerState.gallery = [];
    viewerState.index = 0;
    viewerState.immersiveFallback = false;
    const focus = viewerState.returnFocus;
    viewerState.returnFocus = null;
    resetViewerMedia();
    el.viewerOverlay.hidden = true;
    el.viewerOverlay.classList.remove('is-video');
    el.viewerMedia.classList.remove('kind-video');
    updateViewerNav();
    updateFullscreenUi();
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
    if (handleEscapeKey(event)) return;

    if (viewerState.open && !moveState.open && !renameState.open && !actionsState.entry) {
      if (event.key === 'ArrowLeft' && viewerState.index > 0) {
        event.preventDefault();
        showViewerAt(viewerState.index - 1);
      } else if (event.key === 'ArrowRight' && viewerState.index < viewerState.gallery.length - 1) {
        event.preventDefault();
        showViewerAt(viewerState.index + 1);
      }
    }
  }

  function handleEscapeKey(event) {
    if (event.key !== 'Escape') return false;
    if (moveState.open) {
      event.preventDefault();
      closeMove();
      return true;
    }
    if (renameState.open) {
      event.preventDefault();
      closeRename();
      return true;
    }
    if (actionsState.entry) {
      event.preventDefault();
      closeActions();
      return true;
    }
    if (!el.foldersOverlay.hidden) {
      event.preventDefault();
      closeFoldersSheet();
      return true;
    }
    if (!el.sortOverlay.hidden) {
      event.preventDefault();
      closeSortSheet();
      return true;
    }
    if (viewerState.open && viewerState.immersiveFallback) {
      event.preventDefault();
      viewerState.immersiveFallback = false;
      updateFullscreenUi();
      return true;
    }
    if (viewerState.open) {
      event.preventDefault();
      closeViewer();
      return true;
    }
    return false;
  }

  function wireEvents() {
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
      el.filesScroll.scrollTop = 0;
    });
    el.sort.addEventListener('change', () => {
      const next = el.sort.value;
      sortOption = SORT_VALUES.has(next) ? next : 'name-asc';
      storeSort(sortOption);
      updateSortDock();
      renderList();
      el.filesScroll.scrollTop = 0;
    });
    el.sortSecondary.addEventListener('change', () => {
      const next = el.sortSecondary.value;
      sortSecondary = SECONDARY_SORT_VALUES.has(next) ? next : 'none';
      storeSecondarySort(sortSecondary);
      updateSortDock();
      renderList();
      el.filesScroll.scrollTop = 0;
    });
    el.select.addEventListener('click', () => toggleSelectMode());
    el.selectionCancel.addEventListener('click', () => toggleSelectMode(false));
    el.selectionOpen.addEventListener('click', openSelectedImages);

    // Bottom Files dock and its sheets.
    el.dockFolders.addEventListener('click', openFoldersSheet);
    el.dockFilter.addEventListener('click', () => setFilterOpen(el.searchRow.hidden));
    el.dockSort.addEventListener('click', openSortSheet);
    el.filterClear.addEventListener('click', () => setFilterOpen(false));

    // Folders sheet.
    el.foldersClose.addEventListener('click', closeFoldersSheet);
    el.foldersDone.addEventListener('click', closeFoldersSheet);
    el.foldersOverlay.addEventListener('click', (event) => {
      if (event.target === el.foldersOverlay) closeFoldersSheet();
    });

    // Sort sheet.
    el.sortClose.addEventListener('click', closeSortSheet);
    el.sortDone.addEventListener('click', closeSortSheet);
    el.sortOverlay.addEventListener('click', (event) => {
      if (event.target === el.sortOverlay) closeSortSheet();
    });

    // Infinite tray loading: load the next 4 x 4 batch when the bottom of
    // the shown items nears (plus a plain scroll fallback).
    el.filesScroll.addEventListener('scroll', () => {
      if (!current || loadingMore || el.sentinel.hidden) return;
      const root = el.filesScroll;
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 140) loadMoreTiles();
    }, { passive: true });
    if (typeof window.IntersectionObserver === 'function') {
      sentinelObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreTiles();
      }, { root: el.filesScroll, rootMargin: '0px', threshold: 0.01 });
      sentinelObserver.observe(el.sentinel);
    }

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
    el.viewerFullscreen.addEventListener('click', toggleViewerFullscreen);
    document.addEventListener('fullscreenchange', updateFullscreenUi);
    el.viewerOverlay.addEventListener('click', (event) => {
      if (event.target === el.viewerOverlay) closeViewer();
    });
    el.viewerRename.addEventListener('click', () => {
      if (viewerState.entry) openRename(viewerState.entry);
    });
    el.viewerMove.addEventListener('click', () => {
      if (viewerState.entry) openMove(viewerState.entry);
    });
    el.viewerPrev.addEventListener('click', () => {
      if (viewerState.index > 0) showViewerAt(viewerState.index - 1);
    });
    el.viewerNext.addEventListener('click', () => {
      if (viewerState.index < viewerState.gallery.length - 1) showViewerAt(viewerState.index + 1);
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
  }

  // -------------------------------------------------------------------------
  // Public lifecycle
  // -------------------------------------------------------------------------

  function init(context) {
    if (initialized) return;
    ctx = context || {};
    initialized = true;
    el.sort.value = sortOption;
    el.sortSecondary.value = sortSecondary;
    updateSortDock();
    setFilterOpen(false, { focus: false });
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
      renderList({ reset: false });
      loadDirectory(current.path, { quiet: true });
    }
  }

  function deactivate() {
    active = false;
    loadSeq += 1;
    viewerState.seq += 1;
    moveState.seq += 1;
    thumbRequestToken += 1;
    forceCloseAll(false);
  }

  function onPageHide() {
    active = false;
    loadSeq += 1;
    viewerState.seq += 1;
    moveState.seq += 1;
    thumbRequestToken += 1;
    forceCloseAll(false);
  }

  window.LullFiles = { init, activate, deactivate, onPageHide };
})();
