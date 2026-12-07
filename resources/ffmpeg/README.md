# ffmpeg for live streaming

The live stream feature (Broadcast → Live stream to platforms) encodes with ffmpeg. The app looks for it in this order:

1. the binary chosen in the live stream settings;
2. the one shipped with the app (`resources/ffmpeg/ffmpeg(.exe)` in the installed app, `resources/ffmpeg/<platform>-<arch>/` while developing);
3. `ffmpeg` on PATH.

Put a build here with `node scripts/fetch-ffmpeg.cjs` before `npm run build`. Binaries are not committed.

## Licence

Only an **LGPL** build may be shipped with the app. That means no `--enable-gpl` (so no x264/x265) and no `--enable-nonfree`. The script refuses other builds. H.264 comes from the graphics card instead: NVENC, Quick Sync, AMF, Media Foundation or VideoToolbox. OpenH264 is the software fallback.

When shipping:

- keep `LICENSE.txt` next to the binary;
- name the FFmpeg project and where its source is: <https://ffmpeg.org>, and for the Windows build <https://github.com/BtbN/FFmpeg-Builds>.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.
