'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const {
  createFileManager,
  MAX_DIRECTORY_ENTRIES,
  MAX_TEXT_BYTES,
} = require('../src/files');
const {
  normalizeAbsolutePath,
  validateEntryName,
  autoRenameCandidate,
  isSameOrInside,
  isDriveRoot,
} = require('../src/files/paths');
const { parseRange, contentDisposition } = require('../src/files/range');
const { classifyFile, contentTypeForFile } = require('../src/files/kinds');

async function makeTempDir(t) {
  const created = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-files-test-'));
  t.after(async () => {
    await fsp.rm(created, { recursive: true, force: true });
  });
  // On Windows os.tmpdir() may use an 8.3 short path; realpath keeps
  // path comparisons consistent with FileManager's realpath handling.
  return fsp.realpath(created);
}

async function write(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content);
}

function managerFor(dir) {
  return createFileManager({
    knownFolders: { home: dir },
    log: { warn() {}, error() {} },
  });
}

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function expectStatus(fn, statusCode, code) {
  return assert.rejects(fn, (error) => {
    assert.equal(error.statusCode, statusCode);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test('paths: normalizeAbsolutePath accepts only local absolute drive paths', () => {
  assert.equal(normalizeAbsolutePath('c:/Users/Test/'), 'C:\\Users\\Test');
  assert.equal(normalizeAbsolutePath('C:\\Users\\..\\Users\\Test'), 'C:\\Users\\Test');
  assert.equal(normalizeAbsolutePath('C:\\'), 'C:\\');
  assert.equal(normalizeAbsolutePath('D:/'), 'D:\\');

  for (const bad of [
    '',
    'relative\\path',
    'C:',
    'C:relative',
    '\\\\server\\share',
    '//server/share',
    '\\\\?\\C:\\Users',
    '\\\\.\\NUL',
    'C:\\bad\u0000name',
    null,
    123,
  ]) {
    assert.throws(() => normalizeAbsolutePath(bad), (error) => error.statusCode === 400 && error.code === 'invalid_path');
  }
});

test('paths: helper predicates', () => {
  assert.equal(isDriveRoot('C:\\'), true);
  assert.equal(isDriveRoot('C:\\Users'), false);
  assert.equal(isSameOrInside('C:\\A\\B', 'C:\\A'), true);
  assert.equal(isSameOrInside('C:\\A', 'C:\\A'), true);
  assert.equal(isSameOrInside('C:\\AB', 'C:\\A'), false);
  assert.equal(isSameOrInside('D:\\A\\B', 'D:\\A'), true);
  assert.equal(isSameOrInside('D:\\', 'D:\\'), true);
});

test('paths: validateEntryName enforces Windows rules', () => {
  for (const good of ['notes.txt', 'My Folder', '.env', 'a.b.c', 'café.mp4', 'x'.repeat(255)]) {
    assert.equal(validateEntryName(good), good);
  }
  for (const bad of [
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    'a:b',
    'a*b',
    'a?b',
    'a"b',
    'a<b',
    'a>b',
    'a|b',
    'trailing.',
    'trailing ',
    'CON',
    'con.txt',
    'PRN.log',
    'AUX',
    'NUL',
    'COM1',
    'COM9.txt',
    'LPT1',
    'lpt9.log',
    'x'.repeat(256),
    'bad\u0001name',
  ]) {
    assert.throws(() => validateEntryName(bad), (error) => error.statusCode === 400 && error.code === 'invalid_name', bad);
  }
});

test('paths: autoRenameCandidate keeps extensions and handles folders/dotfiles', () => {
  assert.equal(autoRenameCandidate('photo.jpg', false, 2), 'photo (2).jpg');
  assert.equal(autoRenameCandidate('archive.tar.gz', false, 3), 'archive.tar (3).gz');
  assert.equal(autoRenameCandidate('.env', false, 2), '.env (2)');
  assert.equal(autoRenameCandidate('README', false, 2), 'README (2)');
  assert.equal(autoRenameCandidate('Holiday', true, 2), 'Holiday (2)');
  const long = autoRenameCandidate('a'.repeat(255), false, 2);
  assert.ok(long.length <= 255);
  assert.ok(long.endsWith(' (2)'));
});

test('kinds: classification and safe content types', () => {
  assert.deepEqual(classifyFile('movie.MP4'), { kind: 'video', mime: 'video/mp4' });
  assert.deepEqual(classifyFile('song.flac'), { kind: 'audio', mime: 'audio/flac' });
  assert.deepEqual(classifyFile('photo.jpeg'), { kind: 'image', mime: 'image/jpeg' });
  assert.equal(classifyFile('doc.pdf').kind, 'pdf');
  assert.equal(classifyFile('archive.xyz').kind, 'other');

  for (const name of ['page.html', 'drawing.svg', 'script.js', 'data.csv', 'notes.txt', 'config.json']) {
    assert.equal(classifyFile(name).kind, 'text', name);
    assert.equal(contentTypeForFile(name), 'text/plain; charset=utf-8', name);
  }
  assert.equal(contentTypeForFile('movie.mp4'), 'video/mp4');
  assert.equal(contentTypeForFile('archive.xyz'), 'application/octet-stream');
});

test('range: parseRange cases', () => {
  assert.deepEqual(parseRange(null, 100), { status: 200, start: 0, end: 99 });
  assert.deepEqual(parseRange('', 100), { status: 200, start: 0, end: 99 });
  assert.deepEqual(parseRange(null, 0), { status: 200, start: 0, end: -1 });
  assert.deepEqual(parseRange('bytes=0-0', 100), { status: 206, start: 0, end: 0 });
  assert.deepEqual(parseRange('bytes=0-99', 100), { status: 206, start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=10-199', 100), { status: 206, start: 10, end: 99 });
  assert.deepEqual(parseRange('bytes=90-', 100), { status: 206, start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { status: 206, start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-500', 100), { status: 206, start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=100-', 100), { status: 416, start: null, end: null });
  assert.deepEqual(parseRange('bytes=100-200', 100), { status: 416, start: null, end: null });
  assert.deepEqual(parseRange('bytes=50-10', 100), { status: 416, start: null, end: null });
  assert.deepEqual(parseRange('bytes=0-', 0), { status: 416, start: null, end: null });
  assert.deepEqual(parseRange('bytes=abc', 100), { status: 200, start: 0, end: 99 });
  assert.deepEqual(parseRange('items=0-10', 100), { status: 200, start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=0-1,4-5', 100), { status: 200, start: 0, end: 99 });
});

test('range: contentDisposition encodes unicode names', () => {
  const inline = contentDisposition('café menu.pdf', false);
  assert.match(inline, /^inline; filename="caf_ menu\.pdf"; filename\*=UTF-8''caf%C3%A9%20menu\.pdf$/);
  const attachment = contentDisposition('a"b\\c.txt', true);
  assert.match(attachment, /^attachment; /);
  assert.ok(!attachment.includes('\r'));
  assert.ok(!attachment.includes('\n'));
});

test('listRoots: home first, existing known folders, drive roots', async (t) => {
  const home = await makeTempDir(t);
  const desktop = path.join(home, 'Desktop');
  await fsp.mkdir(desktop);
  const manager = createFileManager({
    knownFolders: {
      home,
      desktop,
      documents: path.join(home, 'Does Not Exist'),
      downloads: desktop, // duplicate path should be skipped
    },
    log: { warn() {}, error() {} },
  });
  const { roots } = await manager.listRoots();
  assert.equal(roots[0].id, 'home');
  assert.equal(roots[0].label, 'Home');
  assert.equal(roots[0].path, home);
  assert.equal(roots[1].id, 'desktop');
  assert.equal(roots[1].path, desktop);
  assert.ok(!roots.some((root) => root.id === 'documents'));
  assert.ok(!roots.some((root) => root.path.toLowerCase() === desktop.toLowerCase() && root.id === 'downloads'));
  const driveLetter = path.parse(home).root.slice(0, 1).toLowerCase();
  const drive = roots.find((root) => root.id === `drive-${driveLetter}`);
  assert.ok(drive);
  assert.equal(drive.path, `${driveLetter.toUpperCase()}:\\`);
});

test('listDirectory: sorts folders first, classifies entries, reports parent', async (t) => {
  const dir = await makeTempDir(t);
  await write(path.join(dir, 'file10.txt'), 'ten');
  await write(path.join(dir, 'file2.txt'), 'two');
  await write(path.join(dir, 'movie.mp4'), 'video');
  await write(path.join(dir, 'song.mp3'), 'audio');
  await write(path.join(dir, 'photo.jpg'), 'image');
  await write(path.join(dir, 'doc.pdf'), 'pdf');
  await write(path.join(dir, 'data.bin'), 'bin');
  await write(path.join(dir, 'page.html'), '<script>alert(1)</script>');
  await fsp.mkdir(path.join(dir, 'FolderB'));
  await fsp.mkdir(path.join(dir, 'foldera'));

  const manager = managerFor(dir);
  const listing = await manager.listDirectory(dir);
  assert.equal(listing.path, dir);
  assert.equal(listing.parent, path.dirname(dir));
  assert.equal(listing.name, path.basename(dir));
  assert.equal(listing.truncated, false);
  assert.equal(listing.total, 10);
  assert.equal(typeof listing.scannedAt, 'string');

  const names = listing.entries.map((entry) => entry.name);
  assert.deepEqual(names.slice(0, 2), ['foldera', 'FolderB']);
  assert.ok(names.indexOf('file2.txt') < names.indexOf('file10.txt'));

  const byName = Object.fromEntries(listing.entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.foldera.type, 'folder');
  assert.equal(byName.foldera.kind, 'folder');
  assert.equal(byName.foldera.size, null);
  assert.equal(byName.foldera.mime, null);
  assert.equal(byName['movie.mp4'].kind, 'video');
  assert.equal(byName['movie.mp4'].mime, 'video/mp4');
  assert.equal(byName['song.mp3'].kind, 'audio');
  assert.equal(byName['photo.jpg'].kind, 'image');
  assert.equal(byName['doc.pdf'].kind, 'pdf');
  assert.equal(byName['data.bin'].kind, 'other');
  assert.equal(byName['page.html'].kind, 'text');
  assert.equal(byName['file2.txt'].size, 3);
  assert.match(byName['file2.txt'].modifiedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('listDirectory: truncates at MAX_DIRECTORY_ENTRIES and reports the total', async (t) => {
  const dir = await makeTempDir(t);
  const count = MAX_DIRECTORY_ENTRIES + 1;
  for (let i = 0; i < count; i += 1) {
    await fsp.writeFile(path.join(dir, `f${String(i).padStart(4, '0')}.txt`), '');
  }
  const manager = managerFor(dir);
  const listing = await manager.listDirectory(dir);
  assert.equal(listing.entries.length, MAX_DIRECTORY_ENTRIES);
  assert.equal(listing.total, count);
  assert.equal(listing.truncated, true);
  assert.equal(listing.entries[0].name, 'f0000.txt');
});

test('listDirectory: errors and drive root parent', async (t) => {
  const dir = await makeTempDir(t);
  const file = path.join(dir, 'file.txt');
  await write(file, 'x');
  const manager = managerFor(dir);

  await expectStatus(() => manager.listDirectory(file), 400, 'not_a_directory');
  await expectStatus(() => manager.listDirectory(path.join(dir, 'missing')), 404, 'not_found');
  await expectStatus(() => manager.listDirectory('relative'), 400, 'invalid_path');

  const root = `${path.parse(dir).root.slice(0, 1).toUpperCase()}:\\`;
  const listing = await manager.listDirectory(root);
  assert.equal(listing.parent, null);
  assert.equal(listing.name, root);
});

test('statFile: file and folder metadata', async (t) => {
  const dir = await makeTempDir(t);
  const file = path.join(dir, 'clip.mp4');
  await write(file, '0123456789');
  const manager = managerFor(dir);

  const fileStat = await manager.statFile(file);
  assert.equal(fileStat.name, 'clip.mp4');
  assert.equal(fileStat.type, 'file');
  assert.equal(fileStat.kind, 'video');
  assert.equal(fileStat.mime, 'video/mp4');
  assert.equal(fileStat.size, 10);
  assert.match(fileStat.createdAt, /^\d{4}-\d{2}-\d{2}T/);

  const dirStat = await manager.statFile(dir);
  assert.equal(dirStat.type, 'folder');
  assert.equal(dirStat.kind, 'folder');
  assert.equal(dirStat.size, null);
  await expectStatus(() => manager.statFile(path.join(dir, 'missing')), 404, 'not_found');
});

test('readText: utf-8, BOM stripping, truncation, and rejection of non-text files', async (t) => {
  const dir = await makeTempDir(t);
  const manager = managerFor(dir);

  const utf8 = path.join(dir, 'utf8.txt');
  await fsp.writeFile(utf8, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('héllo 😀\n', 'utf8')]));
  const preview = await manager.readText(utf8);
  assert.equal(preview.text, 'héllo 😀\n');
  assert.equal(preview.truncated, false);
  assert.equal(preview.encoding, 'utf-8');
  assert.equal(preview.returnedBytes, preview.byteLength);
  assert.equal(preview.returnedBytes, 15);
  assert.equal(Buffer.byteLength(preview.text), 12);

  const big = path.join(dir, 'big.log');
  const bigBuffer = Buffer.alloc(MAX_TEXT_BYTES + 5000, 0x61);
  await fsp.writeFile(big, bigBuffer);
  const bigPreview = await manager.readText(big);
  assert.equal(bigPreview.truncated, true);
  assert.equal(bigPreview.byteLength, MAX_TEXT_BYTES + 5000);
  assert.equal(bigPreview.returnedBytes, MAX_TEXT_BYTES);
  assert.equal(Buffer.byteLength(bigPreview.text), MAX_TEXT_BYTES);

  const html = path.join(dir, 'page.html');
  await write(html, '<script>alert(1)</script>');
  assert.equal((await manager.readText(html)).text, '<script>alert(1)</script>');

  const empty = path.join(dir, 'empty.txt');
  await fsp.writeFile(empty, '');
  const emptyPreview = await manager.readText(empty);
  assert.equal(emptyPreview.text, '');
  assert.equal(emptyPreview.returnedBytes, 0);
  assert.equal(emptyPreview.truncated, false);

  const png = path.join(dir, 'image.png');
  await write(png, 'not really png');
  await expectStatus(() => manager.readText(png), 415, 'not_text');
  await expectStatus(() => manager.readText(dir), 400, 'not_a_file');
  await expectStatus(() => manager.readText(path.join(dir, 'missing.txt')), 404, 'not_found');
});

test('openStream: full, range, suffix, HEAD, 416, download and safe MIME', async (t) => {
  const dir = await makeTempDir(t);
  const manager = managerFor(dir);
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const movie = path.join(dir, 'clip.mp4');
  await fsp.writeFile(movie, bytes);

  const full = await manager.openStream(movie, null);
  assert.equal(full.meta.status, 200);
  assert.equal(full.meta.headers['Content-Type'], 'video/mp4');
  assert.equal(full.meta.headers['Content-Length'], '256');
  assert.equal(full.meta.headers['Accept-Ranges'], 'bytes');
  assert.match(full.meta.headers['Content-Disposition'], /^inline; /);
  assert.ok(full.meta.headers['Last-Modified']);
  assert.deepEqual(await streamToBuffer(full.stream), bytes);

  const part = await manager.openStream(movie, 'bytes=2-5');
  assert.equal(part.meta.status, 206);
  assert.equal(part.meta.headers['Content-Range'], 'bytes 2-5/256');
  assert.equal(part.meta.headers['Content-Length'], '4');
  assert.deepEqual(await streamToBuffer(part.stream), Buffer.from([2, 3, 4, 5]));

  const suffix = await manager.openStream(movie, 'bytes=-4');
  assert.equal(suffix.meta.status, 206);
  assert.equal(suffix.meta.headers['Content-Range'], 'bytes 252-255/256');
  assert.deepEqual(await streamToBuffer(suffix.stream), Buffer.from([252, 253, 254, 255]));

  const openEnded = await manager.openStream(movie, 'bytes=250-');
  assert.equal(openEnded.meta.headers['Content-Range'], 'bytes 250-255/256');
  await streamToBuffer(openEnded.stream);

  const head = await manager.openStream(movie, 'bytes=10-19', { head: true });
  assert.equal(head.meta.status, 206);
  assert.equal(head.stream, null);

  const unsatisfiable = await manager.openStream(movie, 'bytes=999-');
  assert.equal(unsatisfiable.meta.status, 416);
  assert.equal(unsatisfiable.meta.headers['Content-Range'], 'bytes */256');
  assert.equal(unsatisfiable.meta.headers['Content-Length'], '0');
  assert.equal(unsatisfiable.stream, null);

  const download = await manager.openStream(movie, null, { download: true });
  assert.match(download.meta.headers['Content-Disposition'], /^attachment; /);
  download.stream.destroy();

  const html = path.join(dir, 'page.html');
  await write(html, '<h1>hello</h1>');
  const htmlStream = await manager.openStream(html, null);
  assert.equal(htmlStream.meta.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.ok(!/html/i.test(htmlStream.meta.headers['Content-Type']));
  await streamToBuffer(htmlStream.stream);

  const emptyFile = path.join(dir, 'empty.bin');
  await fsp.writeFile(emptyFile, '');
  const empty = await manager.openStream(emptyFile, null);
  assert.equal(empty.meta.status, 200);
  assert.equal(empty.meta.headers['Content-Length'], '0');
  assert.equal(empty.stream, null);

  const emptyRange = await manager.openStream(emptyFile, 'bytes=0-');
  assert.equal(emptyRange.meta.status, 416);

  await expectStatus(() => manager.openStream(dir, null), 400, 'not_a_file');
  await expectStatus(() => manager.openStream(path.join(dir, 'missing.mp4'), null), 404, 'not_found');
});

test('renameEntry: files, folders, case-only, conflicts and invalid names', async (t) => {
  const dir = await makeTempDir(t);
  const manager = managerFor(dir);
  const file = path.join(dir, 'note.txt');
  await write(file, 'hello');
  const other = path.join(dir, 'other.txt');
  await write(other, 'other');
  await fsp.mkdir(path.join(dir, 'Folder'));
  await fsp.mkdir(path.join(dir, 'Taken'));

  const renamedFile = await manager.renameEntry(file, 'renamed.md');
  assert.equal(renamedFile.from, file);
  assert.equal(renamedFile.to, path.join(dir, 'renamed.md'));
  assert.equal(renamedFile.name, 'renamed.md');
  assert.equal(await fsp.readFile(renamedFile.to, 'utf8'), 'hello');

  const renamedFolder = await manager.renameEntry(path.join(dir, 'Folder'), 'Renamed Folder');
  assert.equal(renamedFolder.to, path.join(dir, 'Renamed Folder'));
  assert.ok((await fsp.stat(renamedFolder.to)).isDirectory());

  // No-op with the current name.
  const same = await manager.renameEntry(renamedFile.to, 'renamed.md');
  assert.equal(same.to, renamedFile.to);

  // Case-only rename is allowed on Windows.
  const caseOnly = await manager.renameEntry(renamedFile.to, 'RENAMED.MD');
  assert.equal(caseOnly.to.toLowerCase(), renamedFile.to.toLowerCase());
  assert.equal(await fsp.readFile(caseOnly.to, 'utf8'), 'hello');
  await fsp.rename(caseOnly.to, renamedFile.to);

  await expectStatus(() => manager.renameEntry(renamedFile.to, 'other.txt'), 409, 'destination_exists');
  await expectStatus(() => manager.renameEntry(renamedFile.to, 'bad/name.txt'), 400, 'invalid_name');
  await expectStatus(() => manager.renameEntry(renamedFile.to, 'CON'), 400, 'invalid_name');
  await expectStatus(() => manager.renameEntry(path.join(dir, 'missing.txt'), 'x.txt'), 404, 'not_found');
  await expectStatus(() => manager.renameEntry(`${path.parse(dir).root.slice(0, 1)}:\\`, 'x'), 400, 'invalid_path');
});

test('moveEntry: moves files and folders, preserves contents, never overwrites', async (t) => {
  const dir = await makeTempDir(t);
  const manager = managerFor(dir);
  const src = path.join(dir, 'src');
  const dest = path.join(dir, 'dest');
  const nested = path.join(dest, 'nested');
  await fsp.mkdir(src);
  await fsp.mkdir(nested, { recursive: true });
  const file = path.join(src, 'file.txt');
  await write(file, 'abc');
  await write(path.join(src, 'folder', 'inner.txt'), 'inner');

  const movedFile = await manager.moveEntry({ source: file, destinationDir: nested });
  assert.equal(movedFile.from, file);
  assert.equal(movedFile.to, path.join(nested, 'file.txt'));
  assert.equal(movedFile.type, 'file');
  assert.equal(movedFile.name, 'file.txt');
  assert.equal(await fsp.readFile(movedFile.to, 'utf8'), 'abc');

  const movedFolder = await manager.moveEntry({ source: path.join(src, 'folder'), destinationDir: nested });
  assert.equal(movedFolder.to, path.join(nested, 'folder'));
  assert.equal(movedFolder.type, 'folder');
  assert.equal(await fsp.readFile(path.join(nested, 'folder', 'inner.txt'), 'utf8'), 'inner');

  // Conflict: default error, rename keeps both.
  const existing = path.join(nested, 'file.txt');
  const second = path.join(src, 'file.txt');
  await write(second, 'second');
  await expectStatus(() => manager.moveEntry({ source: second, destinationDir: nested }), 409, 'destination_exists');
  assert.equal(await fsp.readFile(existing, 'utf8'), 'abc');

  const keepBoth = await manager.moveEntry({ source: second, destinationDir: nested, conflict: 'rename' });
  assert.equal(keepBoth.name, 'file (2).txt');
  assert.equal(keepBoth.to, path.join(nested, 'file (2).txt'));
  assert.equal(await fsp.readFile(existing, 'utf8'), 'abc');
  assert.equal(await fsp.readFile(keepBoth.to, 'utf8'), 'second');

  const third = path.join(src, 'file.txt');
  await write(third, 'third');
  const thirdMove = await manager.moveEntry({ source: third, destinationDir: nested, conflict: 'rename' });
  assert.equal(thirdMove.name, 'file (3).txt');

  // Folder conflict rename.
  const folderA = path.join(src, 'Photos');
  const folderB = path.join(src, 'Photos2');
  await write(path.join(folderA, 'a.txt'), 'a');
  await write(path.join(folderB, 'b.txt'), 'b');
  const movedA = await manager.moveEntry({ source: folderA, destinationDir: nested, conflict: 'rename' });
  assert.equal(movedA.name, 'Photos');
  const movedB = await manager.moveEntry({ source: folderB, destinationDir: nested, conflict: 'rename' });
  assert.equal(movedB.name, 'Photos2');

  const dupFolder = path.join(src, 'Photos');
  await fsp.mkdir(dupFolder);
  const dupResult = await manager.moveEntry({ source: dupFolder, destinationDir: nested, conflict: 'rename' });
  assert.equal(dupResult.name, 'Photos (2)');

  // Dotfile rename candidate.
  const dot = path.join(src, '.env');
  await write(dot, 'x');
  await write(path.join(nested, '.env'), 'y');
  const dotMoved = await manager.moveEntry({ source: dot, destinationDir: nested, conflict: 'rename' });
  assert.equal(dotMoved.name, '.env (2)');
});

test('opening, playing and previewing never launches anything on the PC desktop', async (t) => {
  const srcDir = path.join(__dirname, '..', 'src');
  const sources = [
    path.join(srcDir, 'files.js'),
    ...fs.readdirSync(path.join(srcDir, 'files')).map((name) => path.join(srcDir, 'files', name)),
  ];
  for (const sourcePath of sources) {
    const content = fs.readFileSync(sourcePath, 'utf8');
    // Ignore comments: the invariant is about executable code, not docs.
    const code = content.replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /child_process|shell\.open(Path|External)|openPath|openExternal/, sourcePath);
  }

  const childProcess = require('node:child_process');
  const methodNames = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
  const originals = {};
  const calls = [];
  for (const name of methodNames) {
    originals[name] = childProcess[name];
    childProcess[name] = (...args) => {
      calls.push({ name, args });
      throw new Error(`Unexpected desktop launch attempt: ${name}`);
    };
  }

  try {
    const dir = await makeTempDir(t);
    const manager = managerFor(dir);
    const dest = path.join(dir, 'Dest');
    await fsp.mkdir(dest);
    const movie = path.join(dir, 'movie.mp4');
    await fsp.writeFile(movie, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    const note = path.join(dir, 'note.txt');
    await write(note, 'hello');

    await manager.statFile(movie);
    await manager.readText(note);
    const full = await manager.openStream(movie, null);
    assert.deepEqual(await streamToBuffer(full.stream), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    const part = await manager.openStream(movie, 'bytes=2-5');
    assert.deepEqual(await streamToBuffer(part.stream), Buffer.from([3, 4, 5, 6]));
    await manager.renameEntry(note, 'renamed.txt');
    await manager.moveEntry({ source: path.join(dir, 'renamed.txt'), destinationDir: dest });

    // File contents must only be read; no app/player/Explorer was launched.
    assert.deepEqual(calls, []);
    assert.equal(await fsp.readFile(movie).then((b) => b.length), 8);
  } finally {
    for (const name of methodNames) childProcess[name] = originals[name];
  }
});

test('moveEntry: rejects invalid moves', async (t) => {
  const dir = await makeTempDir(t);
  const manager = managerFor(dir);
  const parentDir = path.join(dir, 'Parent');
  const childDir = path.join(parentDir, 'Child');
  await fsp.mkdir(childDir, { recursive: true });
  const file = path.join(parentDir, 'file.txt');
  await write(file, 'x');

  await expectStatus(() => manager.moveEntry({ source: file, destinationDir: parentDir }), 400, 'same_location');
  await expectStatus(() => manager.moveEntry({ source: parentDir, destinationDir: childDir }), 409, 'move_into_self');
  await expectStatus(() => manager.moveEntry({ source: parentDir, destinationDir: parentDir }), 409, 'move_into_self');
  await expectStatus(() => manager.moveEntry({ source: file, destinationDir: file }), 400, 'not_a_directory');
  await expectStatus(() => manager.moveEntry({ source: file, destinationDir: path.join(dir, 'missing') }), 404, 'not_found');
  await expectStatus(() => manager.moveEntry({ source: path.join(parentDir, 'missing.txt'), destinationDir: dir }), 404, 'not_found');
  await expectStatus(
    () => manager.moveEntry({ source: file, destinationDir: dir, conflict: 'replace' }),
    400,
    'invalid_request',
  );
  await expectStatus(
    () => manager.moveEntry({ source: `${path.parse(dir).root.slice(0, 1)}:\\`, destinationDir: dir }),
    400,
    'invalid_path',
  );
  await expectStatus(() => manager.moveEntry({ source: 'relative', destinationDir: dir }), 400, 'invalid_path');
});
