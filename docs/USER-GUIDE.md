# ChapterCast user guide

ChapterCast turns written chapters into spoken audio. The computer running ChapterCast stores your library and makes the recordings. You can send it chapters from your phone, stream the audio or download an M4A to listen later.

- [Add ChapterCast to your phone](#add-chaptercast-to-your-phone)
- [Import a chapter and make audio](#import-a-chapter-and-make-audio)
- [Listen to a Notion page](#listen-to-a-notion-page)
- [Choose a voice and manage recordings](#choose-a-voice-and-manage-recordings)
- [Play and resume](#play-and-resume)
- [Download for offline listening](#download-for-offline-listening)
- [Troubleshooting](#troubleshooting)

## Add ChapterCast to your phone

You need the **private HTTPS address** of a running ChapterCast computer, and access to its Tailscale network. If you’re setting up your own computer, follow the [installation guide](INSTALL.md). If someone else runs it, ask them for the address and access to their private network. On Android you can use the native app. The web app also works in Safari and Chrome.

### Native Android app

Open **Help → Download the native Android app** on your private server if available and install the signed APK, or follow the [Android build guide](../android/README.md). Open **ChapterCast** with Tailscale connected. If prompted, enter the private HTTPS address. You can change it under **Server settings**.

**Library** has your chapters. **Notion** lets you search for a title, browse **Recent pages** or paste a page link. Tap **Create audio** beside a page to request narration. You can also share a link from Notion to ChapterCast and tap **Create audio**. **Queue** shows progress and offers playback when the recording is ready.

To narrate a passage before connecting your workspace, select text in Notion and share the selection with ChapterCast if the app offers that option. You can also paste the passage under **Notion → Shared text**. Check the text and tap **Create audio**. The server saves the passage and narration in your private library. Sharing just a link requires the Notion connection.

Use the timeline to seek, go back 15 seconds, skip ahead 30 seconds, change speed or set a sleep timer. Minimise the player to browse while listening. You can use Android media controls while the app is in the background. Keep Tailscale connected for streaming. The app remembers your position on this phone.

### Web app

1. Open Tailscale on your phone and check that it is connected to the correct network.
2. Open the private address in your phone’s browser. Include the port if it appears in the link. You should see **Listen**, **Import**, **Activity** and **Transcribe**.
3. Follow the steps below to add a home screen icon, or keep using ChapterCast in the browser.

### iPhone or iPad

1. Open the ChapterCast address in **Safari**.
2. Tap **Share**. If it’s hidden, open Safari’s page menu first.
3. Tap **Add to Home Screen**. If the action is missing from the list, look under **Edit Actions**.
4. Turn on **Open as Web App** if offered, then tap **Add**. Open ChapterCast from the new icon. [Apple’s Safari instructions](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26)

### Android browser shortcut

1. Open the ChapterCast address in **Chrome**.
2. Tap **⋮** and look for **Install app**, **Add to Home screen** or **Install and create shortcut**. The label varies by Chrome version.
3. Choose **Install** if offered. If Chrome offers a shortcut, you can use that to open ChapterCast in Chrome. [Google’s Chrome instructions](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=en)

## Import a chapter and make audio

Open **Import**, select the source and optionally supply a title. Use text and files you’re entitled to process.

| Source | What to do |
| --- | --- |
| Pasted text | Paste the chapter into **Chapter text**. Use blank lines between paragraphs. |
| TXT | Choose **PDF, TXT or EPUB upload** and select a UTF-8 `.txt` file up to 1 MiB. |
| PDF | Use the same upload option. ChapterCast reads selectable text in page order from PDFs up to 10 MiB. If a scan has no selectable text, run text recognition (OCR) first or paste the text yourself. |
| EPUB | Upload an unencrypted `.epub` up to 10 MiB. Select one chapter from the list and choose **Import selected chapter**. Repeat for each chapter you want. |
| AO3 | Choose **AO3 or FanFiction.net link** and paste a public HTTPS link. A work link imports the first chapter. To import a later chapter, copy its own link. |
| FanFiction.net | Choose the same link option and paste the HTTPS link to one chapter. If the site blocks the request, use pasted text or a file. |

**Skip author notes** skips recognised author notes and notes marked as such in an EPUB. Edit the pasted text yourself if you need to remove unlabelled notes.

Choose **Import chapter** for pasted text, TXT, PDF or a chapter link. For EPUB, choose it once to list the chapters, then import your selection. The chapter appears under **Listen → Library**. Choose **Generate audio** on its card. Use **Activity** to follow the job, then return to **Listen** when it says **Ready to play**.

Make one recording per chapter. If a source is too long, paste or upload it in smaller sections. A generation accepts up to 100,000 characters after processing and can produce up to one hour of audio.

## Listen to a Notion page

On a personal server with browser sign-in, open **Notion** on Android or
**Create from Notion** on the web. Choose **Connect to Notion**, select your
workspace and approve the request. Return to ChapterCast. Your phone needs
Tailscale during sign-in and playback. No token needs to be copied.

Notion may offer editing permissions. ChapterCast only reads pages. Other
people with access to this server can read and play saved chapters. Use
**Manage Notion connection** to disconnect. Saved recordings stay in the
library. Large or incomplete pages may need to be split into shorter passages.

Once connected, open **Create from Notion → Find a page in Notion** on the web or **Notion** on Android. Search by title or choose **Recent pages**, then tap **Create audio** beside the page. Only pages available to the connection can be narrated. If a newly shared page is missing from search, try its link directly.

If your server uses an internal Notion connection instead, follow these steps.

1. Ask the person who runs ChapterCast to set up the [read-only Notion connection](DEPLOYMENT.md#connect-notion) and grant it access to the page. If you run ChapterCast yourself, this is a one-time setup for the workspace plus access to the pages you want to read.
2. In Notion, choose **Share → Copy link** on the page. Use the workspace link that contains the page ID.
3. In ChapterCast, open **Listen**, paste the link and tap **Create audio**. You can follow progress there or find the recording later in the library.
4. Tap **Play** when the recording is ready. If you submit an unchanged page with the same narration settings, ChapterCast can reuse its existing recording.

ChapterCast reads supported page text, including headings, lists, quotes, callouts, toggles and simple tables. It skips media, code blocks, linked databases and separate subpages. To narrate a subpage, submit its own link after granting access.

## Choose a voice and manage recordings

- **Voice and narration speed.** Open **Default voice** to choose a voice and narration speed from 0.5× to 2×. Use **Generate voice sample** to hear a short preview. The selection applies to the next recording, including from Notion.
- **Progress and cancellation.** **Activity** shows the queue and progress. At 100% synthesis the computer may still be encoding and checking the audio. You can close the page while a job runs. To stop it, find the job under **Activity** and choose **Cancel narration**.
- **Try another voice or speed.** Change the narration settings, then choose **Generate audio** on the chapter again. The previous recording stays available while the new one runs and if the new job fails.
- **Find or remove an older recording.** Open **Recordings** on the chapter card to play, download or delete an older recording. **Delete** removes the selected recording from the server. The saved text, other recordings and files already downloaded stay available.
- **Remove an entire chapter.** In **Listen → Library**, open **Chapter options**, **History** or **Recordings** on the chapter, then choose **Remove chapter** and confirm. This deletes the saved text and recordings used only by that chapter. Shared recordings and files already downloaded stay available.

## Play and resume

1. Under **Listen → Library**, tap **Play** or **Play previous audio** on a chapter with a completed recording. Use the **Previous page** and **Next page** controls if the library spans multiple pages.
2. Pause, drag the position slider or use **−15s** and **+15s** to skip. Open **Playback options** to change the **Playback speed** or switch **Audio format**. Try M4A if Opus won’t play on your device.
3. Reopen ChapterCast at the same address in the same browser or home screen app to resume. Tap **Play** if needed. Playback position is saved on the device for each recording. It can be lost if you clear site data and it does not sync between devices.

Streaming requires the computer to be awake, ChapterCast and the private route running, and the phone connected to the tailnet. Lock screen controls and screen-off playback depend on your device and browser. Test with a short chapter before relying on them.

## Download for offline listening

1. While connected, open a completed recording. Under **Playback options**, choose **Download M4A** and wait for it to finish. You can also download from the generation’s entry in the library. If the home screen app doesn’t save the file, open the same ChapterCast address in Safari or Chrome and download it there.
2. Find the `.m4a` file on your phone and open it in a compatible audio player.
   - **iPhone or iPad.** Open **Files → Browse → Downloads**, or use Safari’s downloads button. Check **iCloud Drive → Downloads** if needed. For a trip without internet, keep a copy in **On My iPhone** or **On My iPad** if you use iCloud downloads. [Apple’s Files instructions](https://support.apple.com/en-au/102570)
   - **Android.** Open **Files → Downloads** or find the file under **Chrome → ⋮ → Downloads**. [Google’s download instructions](https://support.google.com/chrome/answer/95759?co=GENIE.Platform%3DAndroid&hl=en)
3. To check that the audio is saved before leaving, turn on airplane mode and start the downloaded file from the audio player.

The home screen app can cache its interface. To view the library, import, generate, stream or start a new download, reconnect to the computer. ChapterCast doesn’t submit requests made while offline when you reconnect.

## Troubleshooting

| What you see | What to try |
| --- | --- |
| The computer can’t open ChapterCast | Check the start command is still running. Open `http://127.0.0.1:8000/` on the computer. If the terminal reports a port conflict, stop any duplicate ChapterCast instance or choose an unused port with `CHAPTERCAST_PORT` and use it consistently in the browser and Serve target. |
| The phone can’t connect | Confirm Tailscale is connected to the correct network, both the ChapterCast and Serve processes are running and the computer is awake. Copy the full HTTPS address from Serve, including its port, then use **Help → Check connection** if the interface opens. |
| The phone shows `Invalid host header` | Restart ChapterCast with `CHAPTERCAST_TRUSTED_HOSTS` set to the exact MagicDNS hostname. Leave out the scheme, port and path. |
| The home screen option is missing | Open the HTTPS address directly in Safari or Chrome, outside any in-app browser. A browser bookmark or shortcut still gives you access. |
| Narration is unavailable or the queue doesn’t move | Open **Activity → Set up narration** on the computer running ChapterCast. Check that `ffmpeg` and `ffprobe` are installed. Use one ChapterCast instance per data folder and wait for earlier recordings to finish. |
| A Notion page can’t be read | Check that the internal connection has **Read content**, the page has been shared with it, and the host has the token. Copy the page’s workspace link again. |
| A PDF or fanfiction link won’t import | For a PDF, try selecting and copying a line first. Use OCR for scans, or paste the text. If FanFiction.net blocks the link, use pasted text or upload a file. |
| Playback stops when you lock the phone or leave the network | Download the M4A first and play the saved copy from your phone’s audio player. |

For bugs, report the ChapterCast version or commit, your operating system and browser, and the steps that reproduce the problem. Omit private chapter text, tokens, recordings and private links. [ChapterCast issues](https://github.com/kaosjammo/chaptercast/issues)
