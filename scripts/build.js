// Сборка установщиков: node scripts/build.js [бренд] [win|mac|linux|all]
//   win   — один установщик .exe для x64 и arm64 (сам ставит нужную версию), без прав администратора;
//   mac   — .dmg «universal» (Intel и Apple Silicon в одном файле) — собирать на Mac (или в GitHub Actions);
//   linux — AppImage (запускается на любом дистрибутиве) + .deb, x64 и arm64.
// Бренд берётся из brands/<id>.json: название, сайт, значок, адреса — так другой бренд собирается той же командой.
'use strict';

const fs = require('fs');
const path = require('path');
const builder = require('electron-builder');

const ROOT = path.join(__dirname, '..');
const brandId = process.argv[2] || process.env.BRAND || 'bspace';
const target = process.argv[3] || ({ win32: 'win', darwin: 'mac', linux: 'linux' })[process.platform];
const brand = JSON.parse(fs.readFileSync(path.join(ROOT, 'brands', `${brandId}.json`), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const icon = path.join(ROOT, brand.icon);
if (!fs.existsSync(icon)) {
  console.error(`Нет значка ${brand.icon} (PNG не меньше 512×512) — положите его и запустите снова`);
  process.exit(1);
}
// Бренд и значок — рядом с main.js: приложение читает их при запуске
fs.copyFileSync(icon, path.join(ROOT, 'src', 'icon.png'));
// 19.12 (0.1.6): для Windows — свой значок с узкими полями (tools/make_app_icon.py → icon-win.png): в панели задач
// рисунок по сетке Apple выглядел мелким рядом с VS Code / Chrome
const winIcon = icon.replace(/\.png$/i, '-win.png');
const hasWinIcon = fs.existsSync(winIcon);
if (hasWinIcon) fs.copyFileSync(winIcon, path.join(ROOT, 'src', 'icon-win.png'));
fs.writeFileSync(path.join(ROOT, 'src', 'brand.json'), JSON.stringify(brand, null, 2));

const ru = brand.lang === 'ru';
// 14.12: установщик «по шагам» вместо «в одно нажатие» (просьба Ильи — красивее): картинка сбоку и шапка в нашем стиле
// (build/installerSidebar.bmp, build/installerHeader.bmp — tools/make_app_icon.py), выбор папки, «Запустить после
// установки». Ставится в профиль человека без прав администратора (по умолчанию «только для меня»; «для всех» — с UAC).
// Автообновления идут тихо (/S) — страниц не показывают.
const WIZARD = {
  oneClick: false, perMachine: false, selectPerMachineByDefault: false, allowToChangeInstallationDirectory: true,
  runAfterFinish: true, deleteAppDataOnUninstall: false,
};
const config = {
  appId: brand.appId,
  productName: brand.productName,
  executableName: brand.executableName,
  copyright: `© ${new Date().getFullYear()} ${brand.company}`,
  directories: { output: path.join('dist', brand.id), buildResources: 'build' },
  files: ['src/**/*', 'package.json'],
  icon,
  artifactName: `${brand.artifactName}-\${version}-\${os}-\${arch}.\${ext}`,
  protocols: [{ name: brand.productName, schemes: [brand.protocol] }],
  extraMetadata: { name: brand.executableName, productName: brand.productName, main: 'src/main.js' },
  asar: true,
  // терминал «Моего компьютера»: нативный pty.node и conpty (Windows) должны лежать файлами, не внутри asar
  asarUnpack: ['node_modules/@lydell/**'],
  // По умолчанию только x64 (Windows 10–11 на обычных ПК и ноутбуках): ~120 МБ. BCODE_WIN_ARCH=x64,arm64 — один
  // установщик на обе архитектуры (~240 МБ, сам ставит нужную). Потом — «nsis-web»: маленький установщик качает свою.
  // BCODE_WIN_WEB=1 — «nsis-web»: крошечный установщик (~1–2 МБ) сам определяет x64 / arm64 и докачивает свою версию
  // с нашего сайта (brand.site + /download/<id>/); пакеты .7z выкладываются туда же. Это и есть «один файл для всех».
  win: { ...(hasWinIcon ? { icon: winIcon } : {}), target: process.env.BCODE_WIN_WEB === '1'
    ? [{ target: 'nsis-web', arch: ['x64', 'arm64'] }]
    : [{ target: 'nsis', arch: (process.env.BCODE_WIN_ARCH || 'x64').split(',') }] },
  nsisWeb: {
    ...WIZARD, createDesktopShortcut: true, createStartMenuShortcut: true,
    shortcutName: brand.productName,
    artifactName: `${brand.artifactName}-\${version}-windows-web-setup.\${ext}`,
    installerLanguages: ru ? ['ru_RU', 'en_US'] : ['en_US'],
    language: ru ? '1049' : '1033',
  },
  publish: [{ provider: 'generic', url: `${brand.site}/download/${brand.id}/` }],
  nsis: {
    ...WIZARD,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: brand.productName,
    artifactName: `${brand.artifactName}-\${version}-windows-setup.\${ext}`,
    installerLanguages: ru ? ['ru_RU', 'en_US'] : ['en_US'],
    language: ru ? '1049' : '1033',
  },
  mac: {
    target: [{ target: 'dmg', arch: ['universal'] }],
    category: 'public.app-category.developer-tools',
    // 25.12: Live-агент — без этих строк macOS закрывает приложение при первом обращении к микрофону
    extendInfo: ru ? { NSMicrophoneUsageDescription: 'Live-агент слышит вас, пока он включён. Речь распознаётся на этом компьютере.', NSScreenCaptureUsageDescription: 'Live-агент смотрит на экран, пока вы это разрешаете.' }
      : { NSMicrophoneUsageDescription: 'The Live agent hears you while it is on. Speech is recognised on this computer.', NSScreenCaptureUsageDescription: 'The Live agent looks at the screen while you allow it.' },
    // В обе половины universal попадают ОБА готовых pty.node (darwin-x64 и darwin-arm64) — одинаковые файлы, берём из x64
    x64ArchFiles: '**/node_modules/@lydell/node-pty-darwin-*/**',
    artifactName: `${brand.artifactName}-\${version}-mac.\${ext}`,
  },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64', 'arm64'] }, { target: 'deb', arch: ['x64', 'arm64'] }],
    category: 'Development',
    maintainer: brand.company,
    synopsis: brand.productName,
  },
};

const platforms = target === 'all' ? ['win', 'mac', 'linux'] : [target];
if (platforms.some(p => !['win', 'mac', 'linux'].includes(p))) {
  console.error('Цель: win | mac | linux | all');
  process.exit(1);
}

console.log(`Сборка ${brand.productName} ${pkg.version} → ${platforms.join(', ')}`);
const options = { config };
platforms.forEach(p => { options[p] = []; });     // [] — цели из config (nsis / dmg / AppImage + deb)
builder.build(options)
  .then(files => { console.log('Готово:\n' + files.map(f => '  ' + f).join('\n')); })
  .catch(err => { console.error(err); process.exit(1); });
