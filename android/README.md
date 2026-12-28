# ChapterCast for Android

The Kotlin app uses Jetpack Compose and a Media3 playback service. It streams from
the same private ChapterCast server as the web player. The phone needs Tailscale
and access to the server's HTTPS port. To connect your workspace, open **Notion → Connect to Notion**, approve
access in your browser and return to the app. The server keeps the sign-in.
Selected text works without connecting a workspace. The server also supports
the original read-only internal connection.

## Build and install

Use JDK 21 and the Android SDK with platform 36. From this directory, run
`./gradlew testDebugUnitTest assembleDebug` and install
`app/build/outputs/apk/debug/app-debug.apk`. Android 8 or later is required.
The debug app has its own package ID. On the first launch, enter the server's
HTTPS address including its port. The debug variant also accepts
`http://127.0.0.1:18773` for an isolated test server with an ADB reverse port.

To preconfigure a private build, pass
`-PchaptercastServer=https://studio.example.ts.net:8448` with your own host
and port. Keep personalised builds private. For a signed APK, set
`CHAPTERCAST_KEYSTORE` to the absolute path of a private keystore with alias
`chaptercast` and set `CHAPTERCAST_KEY_PASSWORD` to the shared store and key
password in your build environment. Run `./gradlew assembleRelease lintRelease`.
Keep the signing key outside Git and back it up securely for future updates.
Without a keystore the release artefact is unsigned.

To make a verified, signed APK available over Tailscale, place it in the deployed
server’s `src/chaptercast/static/ChapterCast.apk`. The web app checks for that
file when you open **Help**. Keep a copy outside the deployment directory for
future upgrades. The service worker never includes the APK in its offline cache.

## Check a build

1. Confirm the library and installed voices match the server. Try disconnecting
   Tailscale and refreshing, then reconnect and refresh.
2. With [Notion connected](../docs/DEPLOYMENT.md#connect-notion), use **Notion**
   to search by title, load recent pages or paste a link. You can also share a
   link from Notion to ChapterCast. Sharing fills the field without submitting it.
3. Without a workspace connection, select a passage in an app that supports
   Android text selection or Share, then choose **ChapterCast**. Alternatively,
   open **Notion → Shared text** and paste the text. Check the title and passage.
   A URL alone requires the server connection to read the whole page.
4. Tap **Create audio** once. Follow progress in **Queue** and play the result.
   Try the same request again to check recording reuse.
5. Check the seek bar, rewind, skip, speed and sleep timer. Minimise the player,
   leave the app, check Android media controls, then pause and reopen the app.
   Positions are local to the phone. Streaming prefers Opus because some older
   fragmented M4A recordings cannot seek on Android.
