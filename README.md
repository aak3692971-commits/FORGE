# FORGE (PC host)

Windows desktop app (Electron) that streams games from this PC to the FORGE Android receiver.

## Build the EXE

1. Use Windows 10/11 (64-bit) with Node.js 22 or newer installed.
2. Keep an internet connection for the first build (dependencies, Electron and FFmpeg are downloaded).
3. Double-click `BUILD.bat`.

The installer and portable EXE are written to `release\windows`. The log is in `build-logs`.

If the build reports "Cannot create symbolic link", turn on Windows Developer Mode and run `BUILD.bat` again.

## Layout

- `apps/host` - the app: main process (`src`), UI (`src/ui`), tests (`test`)
- `packages/shared` - protocol, input and shared types
- `scripts` - used by `BUILD.bat`; `get-sunshine.ps1` is an optional, untested download of the streaming engine
- `tools/relay` - optional relay for streaming from outside the home network

## Developer commands

- `pnpm dev:host` - build and run without packaging (run `pnpm build` once first)
- `pnpm test` - run the tests
- `pnpm patch:make` - build a patch zip for the in-app patcher

## Not included

Online auto-update is not functional: its `apply-update.ps1` script is missing. Updating from a patch file is separate.
