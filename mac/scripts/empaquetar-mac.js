'use strict';
// Arma "Zahid Studio.app" (universal: Apple Silicon + Intel) y el .dmg. SOLO corre en macOS
// (lo usa el workflow de GitHub Actions; ver ci/mac-dmg.yml). Sin cuenta de Apple Developer:
// la app se firma "ad-hoc" (sin identidad), por eso Gatekeeper pide abrirla con clic derecho.
//   node scripts/empaquetar-mac.js            -> dist/Zahid Studio-<version>.dmg
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

if (process.platform !== 'darwin') { console.error('Esto solo corre en una Mac (o en el runner macOS de GitHub).'); process.exit(1); }
const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ver = JSON.parse(fs.readFileSync(path.join(ROOT, 'core', 'core.json'), 'utf8')).version;
const run = (cmd, args, opts) => { console.log('> ' + [cmd, ...args].join(' ')); cp.execFileSync(cmd, args, Object.assign({ stdio: 'inherit' }, opts || {})); };

(async () => {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  // ---- icono .icns desde scripts/icono-1024.png
  const set = path.join(DIST, 'icono.iconset');
  fs.mkdirSync(set);
  const src = path.join(__dirname, 'icono-1024.png');
  for (const s of [16, 32, 128, 256, 512]) {
    run('sips', ['-z', String(s), String(s), src, '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
    run('sips', ['-z', String(s * 2), String(s * 2), src, '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
  }
  const icns = path.join(DIST, 'icono.icns');
  run('iconutil', ['-c', 'icns', set, '-o', icns]);

  // ---- la app
  const pk = require('@electron/packager');
  const packager = pk.packager || pk.default || pk;
  const [appDir] = await packager({
    dir: ROOT,
    out: DIST,
    name: 'Zahid Studio',
    executableName: 'Zahid Studio',
    platform: 'darwin',
    arch: 'universal',
    appVersion: ver,
    buildVersion: ver,
    appBundleId: 'com.zahidangeless.zahidstudio',
    appCategoryType: 'public.app-category.video',
    icon: icns,
    overwrite: true,
    prune: true,
    asar: false,          // la parte que se actualiza (core) se lee como archivos normales
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/ci($|\/)/, /^\/scripts($|\/)/, /^\/README/, /^\/publicacion-mac\.json$/, /^\/entrega-mac($|\/)/],
    extendInfo: {
      LSMinimumSystemVersion: '12.0',
      NSHumanReadableCopyright: '@zahidangeless',
      // para poder soltar un video sobre el icono del Dock o usar "Abrir con"
      CFBundleDocumentTypes: [{ CFBundleTypeName: 'Video o audio', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.movie', 'public.audio', 'public.mpeg-4', 'com.apple.quicktime-movie'] }]
    }
  });
  const app = path.join(appDir, 'Zahid Studio.app');

  // ---- firma ad-hoc (sin esto, en Mac con chip Apple sale "está dañada")
  run('codesign', ['--force', '--deep', '--sign', '-', app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);

  // ---- .dmg: la app + acceso directo a Aplicaciones + instrucciones
  const stage = path.join(DIST, 'dmg');
  fs.mkdirSync(stage);
  run('ditto', [app, path.join(stage, 'Zahid Studio.app')]);
  fs.symlinkSync('/Applications', path.join(stage, 'Aplicaciones'));
  fs.copyFileSync(path.join(__dirname, 'como-abrir.txt'), path.join(stage, 'Cómo abrir Zahid Studio.txt'));
  const dmg = path.join(DIST, `Zahid Studio-${ver}.dmg`);
  run('hdiutil', ['create', '-volname', 'Zahid Studio', '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg]);
  console.log('\nListo: ' + dmg);
})().catch(e => { console.error(e); process.exit(1); });
