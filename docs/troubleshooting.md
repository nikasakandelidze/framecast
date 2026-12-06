# Troubleshooting

## Installing and starting

| Problem | Fix |
|---|---|
| `ffmpeg: command not found`, or exports fail right away | Install ffmpeg and make sure it's on your `PATH`: `brew install ffmpeg` (macOS), `sudo apt install ffmpeg` (Debian/Ubuntu), `winget install ffmpeg` (Windows). Check with `ffmpeg -version`. |
| `EADDRINUSE: address already in use :::4317` | Another copy of Framecast (or something else) is using the port. Stop it, or set `API_PORT` (see [Configuration](configuration.md)). |
| "Can't reach the Framecast server" in the app | The API server isn't running or crashed. Check the terminal running `npm run dev` for errors. |
| Node errors about syntax or missing APIs | Use Node.js 20 or newer: `node -v`. |

## Recording

| Problem | Fix |
|---|---|
| "Microphone / camera permission was denied" | Allow camera and microphone for `localhost` in the browser's site settings, then reload. On macOS, also allow your browser under **System Settings → Privacy & Security → Camera / Microphone**. |
| The screen picker shows nothing, or recording is black | On macOS, allow your browser under **System Settings → Privacy & Security → Screen & System Audio Recording**, then restart the browser. |
| My external mic doesn't show up | Plug it in before opening the recorder, then reopen it. The list only shows devices after mic permission is granted. |
| No system audio | Chrome can capture audio from a tab. Whole-screen audio depends on the OS (supported on Windows and ChromeOS, not on macOS). Tick "Share audio" in the picker. |
| The Framecast tab appears in my video | Share a single window or tab instead of the entire screen, or use **Crop to window**. |
| "Crop to window" or the teleprompter says it couldn't build the helper | Both are macOS-only and compiled with `swiftc` on first use. Install the Xcode command line tools (`xcode-select --install`), check `swiftc --version`, then try again. To force a rebuild, delete `data/bin/` and restart the server. |
| "Crop to window" lists no windows, or window names are missing | macOS only reports other apps' windows to processes with screen recording permission. Allow the terminal you run `npm run dev` from under **System Settings → Privacy & Security → Screen & System Audio Recording**, then restart it. |
| The teleprompter doesn't show up | It's macOS only. On Macs without a notch it appears at the top of the screen; switch to **Floating** in **Prompter settings** to drag it anywhere. |

## Exporting

| Problem | Fix |
|---|---|
| The export is choppy or takes much longer than the video | Keep the editor tab visible and in front while it renders. Browsers throttle background tabs. Close heavy tabs and apps, or export at 30 fps or 720p. |
| The export finishes but the audio sounds off | Turn off **Studio sound** in the **Audio** tab and export again to compare. |
| I can't find the file | Click it under **Previous exports** in the export dialog, or look in `data/projects/<id>/exports/`. |

## Claude and MCP

See the [MCP troubleshooting table](mcp.md#troubleshooting).

## Still stuck?

[Open an issue](https://github.com/nikasakandelidze/framecast/issues/new/choose) with your OS, browser, Node version (`node -v`), ffmpeg version (`ffmpeg -version`) and the terminal output.
