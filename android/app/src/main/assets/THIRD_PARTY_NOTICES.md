# Third-party notices

FORGE is built on open-source software. This page credits it and gives the license of each part.

<!--dev:begin-->
Developer notes (not shown in the app): ship this file with every release (installer, portable build and APK) together with the full license texts. After editing it, run `node host/scripts/sync-licenses.mjs` to refresh the Settings pages. Re-check every entry against the exact versions you ship.
<!--dev:end-->

## Desktop app (PC host)

| Component | Version | License | Source |
| --- | --- | --- | --- |
| Electron (includes Chromium) | 38.2.0 | MIT, plus Chromium's own licenses | https://www.electronjs.org |
| node-datachannel (wraps libdatachannel) | 0.33.7 | MPL-2.0 | https://github.com/murat-dogan/node-datachannel |
| ws | 8.18.3 | MIT | https://github.com/websockets/ws |
| koffi | 3.3.2 | MIT | https://koffi.dev |
| FFmpeg (LGPL-only Windows build, run as a separate program) | LGPL build | LGPL-2.1-or-later | https://ffmpeg.org, builds from https://github.com/BtbN/FFmpeg-Builds |

### FFmpeg (LGPL)

FORGE runs FFmpeg as a separate program (ffmpeg.exe) and does not link it into its own code. Its source is available from the links above. You can replace it with your own build: FORGE reads its location from the streaming.ffmpegPath setting.

<!--dev:begin-->
Do not swap in a GPL build of FFmpeg (for example one with x264 built in) without first deciding to license FORGE as GPL.
<!--dev:end-->

### node-datachannel / libdatachannel (MPL-2.0)

The source code of this library is available from the link above.

<!--dev:begin-->
MPL-2.0 is file-level. If you change the library's own files, you must publish those changes. Using it unmodified only requires keeping the license notice and a link to its source.
<!--dev:end-->

## Android app (receiver)

| Component | Version | License | Source |
| --- | --- | --- | --- |
| OkHttp | 4.12.0 | Apache-2.0 | https://square.github.io/okhttp |
| Bouncy Castle (bcprov) | 1.80 | Bouncy Castle License (MIT-style) | https://www.bouncycastle.org |
| ZXing core | 3.5.3 | Apache-2.0 | https://github.com/zxing/zxing |
| Kotlin standard library and AndroidX | via Gradle | Apache-2.0 | https://kotlinlang.org |

Apache-2.0 components are used under the Apache License, Version 2.0.

<!--dev:begin-->
Apache-2.0 requires keeping the license text and any NOTICE files from these libraries in the release.
<!--dev:end-->

## Programs built into FORGE

| Program | Where it runs | Version | License | Source |
| --- | --- | --- | --- | --- |
| Sunshine (streaming engine) | PC, started by FORGE in the background | latest at build time | GPL-3.0 | https://github.com/LizardByte/Sunshine |
| Moonlight (player) | Phone, inside the FORGE app | see android/moonlight/SOURCE.txt | GPL-3.0 | https://github.com/moonlight-stream/moonlight-android |

Moonlight's code is part of the FORGE phone app. Sunshine runs as its own program next to FORGE on the PC. Both are used under the GNU General Public License, version 3. This FORGE build is for its owner's private use and has not been given to anyone else.

<!--dev:begin-->
GPL-3.0 applies to anything FORGE hands to other people. If you ever share or sell this build, you must also release FORGE's phone app source under GPL-3.0 and give people the Sunshine and Moonlight source or a written offer for it. Until then keep it private. Moonlight's own library credits (jMDNS, JCodec, Bouncy Castle and others) are inside android/moonlight and in its README.
<!--dev:end-->

## Game data and logos

FORGE can show information from Steam, GOG, RAWG, IGDB, PCGamingWiki and Wikipedia. Wikipedia text is available under CC BY-SA 4.0. Service names and logos belong to their owners. FORGE is not affiliated with or endorsed by them.

<!--dev:begin-->
Check each provider's current terms before releasing. Some require a visible credit or a link back. The review-source logos in `ui/assets/review-sources/` (Epic, IGDB, IGN, Metacritic, MobyGames, RAWG, Steam) are trademarks of their owners.

Artwork: confirm you have the right to distribute the background and promo images in `ui/assets/` (earth-orbit, forest-vista, nebula, space-horizon, forge-wallpaper, hero-art-concept-crop, promo-controller). If any came from a stock or open-licensed source, add its credit above.
<!--dev:end-->
