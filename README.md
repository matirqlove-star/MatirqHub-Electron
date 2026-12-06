# MatirqHub Electron v11.0.2

Premium Purple AI Gaming Platform (Electron) — sleek UI, smooth animations, local workspace tools.

**Portable release:** https://github.com/matirqlove-star/MatirqHub-Electron/releases/tag/v11.0.2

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
- AI backends: OpenCode CLI (`opencode.exe`) with live status/activity, and OpenAI-compatible HTTP endpoint (OpenRouter / any compatible API) with streaming SSE.
- Command Palette (`Ctrl+K`): quick navigation, actions, and chat jump.
- Live Pulse dashboard: animated local status, session/project/workdir overview.
- Game tools: real local folder scanning, safe workspace copy of allowed asset types, project manifests — original games are never modified or copied.
- OTA updates via GitHub Releases with update banner and one-click apply.

## Security notes

- `contextIsolation: true`, `nodeIntegration: false`, preload bridge only.
- CSP set in `src/index.html`.
- All user text is HTML-escaped before rendering; Markdown never executes scripts.
- API keys are stored in Electron `userData/settings.json`, not in the renderer DOM.
