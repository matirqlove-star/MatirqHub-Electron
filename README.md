# MatirqHub Electron v4.0.2

Premium Purple UI port of MatirqHub to Electron (HTML/CSS/JS), built on top of the existing product's features.

## Run

```powershell
cd app-electron
npm install
npm start
```

## Build portable zip

```powershell
npx electron-builder --win zip --x64
```

Output: `app-electron/dist/*.zip`

## What is implemented

- 3-column dashboard: sidebar, center workspace, right AI panel (matches the provided reference).
- Navigation: Главная, Чаты, Game Fusion, Декомпилятор, Оптимізація, Сжатие игры, Улучшение графики, Проекты, Профиль, Настройки.
- Chats: create/switch/delete, localStorage persistence, streaming AI output, stop/regenerate, copy message/code, safe Markdown renderer.
- AI backends: OpenCode CLI (`opencode.exe`) with streaming status, and OpenAI-compatible HTTP endpoint (including OpenRouter) with streaming SSE.
- Game tools: real local folder scanning, safe workspace copy of allowed asset types, project manifests — original games are never modified or copied.
- OTA updates via GitHub Releases with update banner and one-click apply.

## Security notes

- `contextIsolation: true`, `nodeIntegration: false`, preload bridge only.
- CSP set in `src/index.html`.
- All user text is HTML-escaped before rendering; Markdown never executes scripts.
- API keys are stored in Electron `userData/settings.json`, not in the renderer DOM.


## Release

https://github.com/matirqlove-star/MatirqHub-Electron/releases/tag/v4.0.2

Source files are in this repository (see package.json, main/, preload.js, src/, assets/).
