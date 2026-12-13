# б.space code

Настольное приложение для [б.space](https://xn--90a.space): онлайн-IDE с ИИ-агентами для вашего сервера —
в отдельном окне, без браузера.

## Скачать
Windows 10 / 11 (x64, arm64): [установщик](https://xn--90a.space/download/bspace/bspace-code-0.1.0-windows-web-setup.exe).
Сборки для macOS и Linux — в разделе [Releases](../../releases).

## Что умеет
- открывает IDE б.space, вход в аккаунт сохраняется;
- ссылки `bspace://…` открываются в приложении;
- страница сайта не видит файлов компьютера (contextIsolation + sandbox), сторонние сайты открываются в обычном браузере.

## Сборка
Нужен Node.js 22.
```
npm ci
node node_modules/electron/install.js
node scripts/build.js bspace win      # или mac, linux
```
Готовые файлы — в `dist/bspace/`. Сборка для всех систем — GitHub Actions (`.github/workflows/build.yml`):
вручную («Run workflow») или тегом `v*` — тогда файлы попадут в Releases.
