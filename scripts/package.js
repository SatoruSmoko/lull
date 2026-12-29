const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const releaseDir = path.join(root, 'release');

async function main() {
  for (const helper of [
    'DisplayOff.exe',
    'ProcessHelper.exe',
    'InputHelper.exe',
    'AppHelper.exe',
    'DisplayState.exe',
    'ThumbnailHelper.exe',
  ]) {
    if (!fs.existsSync(path.join(root, 'native', helper))) {
      throw new Error(`native/${helper} is missing. Run "npm run build:helper" first.`);
    }
  }

  const icon = path.join(root, 'assets', 'icon.ico');
  if (!fs.existsSync(icon)) {
    throw new Error('assets/icon.ico is missing. Run "npm run build:icons" first.');
  }

  fs.mkdirSync(releaseDir, { recursive: true });

  const { packager } = await import('@electron/packager');

  const appPaths = await packager({
    dir: root,
    out: releaseDir,
    name: 'Lull',
    executableName: 'Lull',
    appVersion: pkg.version,
    buildVersion: pkg.version,
    platform: 'win32',
    arch: 'x64',
    electronVersion: require('electron/package.json').version,
    overwrite: true,
    prune: true,
    asar: false,
    icon,
    appCopyright: `Copyright © ${new Date().getFullYear()} Lull`,
    win32metadata: {
      CompanyName: 'Lull',
      FileDescription: 'Lull — screen sleep timer that keeps your PC awake',
      ProductName: 'Lull',
      InternalName: 'Lull',
      OriginalFilename: 'Lull.exe',
    },
    ignore: [
      /^\/release($|\/)/,
      /^\/scripts($|\/)/,
      /^\/\.git($|\/)/,
      /^\/\.gitignore$/,
      /^\/\.cache/,
      /^\/relay($|\/)/,
      /^\/render\.yaml$/,
      /^\/README\.md$/,
      /^\/docs($|\/)/,
      /^\/tests($|\/)/,
    ],
  });

  const output = appPaths[0];
  console.log('Packaged app:', output);

  // Ship a zip alongside the folder for easy copying to another PC.
  const zipPath = path.join(releaseDir, `Lull-${pkg.version}-win-x64.zip`);
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Compress-Archive -Path '${output}' -DestinationPath '${zipPath}' -CompressionLevel Optimal`,
    ],
    { stdio: 'inherit' },
  );
  console.log('Zip archive:', zipPath);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
