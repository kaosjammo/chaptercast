# Install ChapterCast

Set up ChapterCast on a Linux computer that can stay awake while you generate or stream audio. Your iPhone or Android phone opens the app in a browser. If you already have a private ChapterCast link, go straight to [add ChapterCast to your phone](USER-GUIDE.md#add-chaptercast-to-your-phone).

- [Install on the computer](#1-install-on-the-computer)
- [Check your first recording](#2-check-your-first-recording)
- [Connect your phone privately](#3-connect-your-phone-privately)
- [Start, stop and update ChapterCast](#start-stop-and-update-chaptercast)

## 1. Install on the computer

These commands are for **Ubuntu or Debian**. On other Linux distributions, install the equivalent packages using your package manager. The commands use Python 3.11 managed by uv, which includes the virtual environment tools needed to install a voice. If you choose a system Python instead, install the matching `venv` package (usually `python3-venv` on Debian or Ubuntu). Allow several gigabytes of free disk space for dependencies, voices and recordings, and an internet connection for the initial downloads.

1. Open **Terminal** and install Git, FFmpeg and Poppler. FFmpeg includes `ffprobe`, which ChapterCast uses to check its audio. Poppler is needed for PDF import.

   ```sh
   sudo apt update
   sudo apt install git curl ffmpeg poppler-utils
   ```

2. Install **uv**, which manages ChapterCast’s Python environment. Skip the installer if `uv --version` already works. After installation, open a fresh terminal and run `uv --version` to check it. [Official uv installation instructions](https://docs.astral.sh/uv/getting-started/installation/)

   ```sh
   curl -LsSf https://astral.sh/uv/install.sh | sh
   ```

3. Download ChapterCast and install the locked dependencies. Run these commands from the directory where you want to keep the `chaptercast` folder.

   ```sh
   git clone https://github.com/kaosjammo/chaptercast.git
   cd chaptercast
   uv sync --locked --managed-python --python 3.11
   ```

   Prefer a download? On GitHub choose **Code → Download ZIP**, extract it, and open a terminal in the extracted folder. Run `uv sync --locked --managed-python --python 3.11`, then continue to step 4. A Git clone makes future updates easier.

4. Start ChapterCast and leave this terminal open.

   ```sh
   uv run --no-sync chaptercast
   ```

5. On the same computer, open [http://127.0.0.1:8000/](http://127.0.0.1:8000/) and choose **Activity → Set up narration**. ChapterCast checks the computer and suggests Kokoro or Piper. Choose **Install** for the model you want and wait for it to finish. Model setup needs internet access. If setup reports missing audio tools, check that `ffmpeg` and `ffprobe` both work in the terminal where you start ChapterCast.

## 2. Check your first recording

1. Open **Import**, choose **Pasted text** and enter a title and a short paragraph. For example, use *The rain stopped at dawn. A magpie landed on the fence and sang.*
2. Choose **Import chapter**, then **Listen → Library** and **Generate audio** beside that title.
3. Follow the job in **Activity**. When the recording is ready, choose **Play** in the library. In the player, open **Playback options** and try **Download M4A**.

You can now use ChapterCast on the computer. For the full import and listening workflow, read the [user guide](USER-GUIDE.md).

## 3. Connect your phone privately

ChapterCast has no account system of its own. Use **Tailscale Serve** over HTTPS and allow only people and devices you trust to reach it. Anyone who can reach the app can access its library and recordings. Keep ChapterCast bound to its default loopback address and use Serve for private access.

### Set up Tailscale

1. Install Tailscale on the [Linux computer](https://tailscale.com/docs/install/linux) and [iPhone](https://tailscale.com/docs/install/ios) or [Android phone](https://tailscale.com/docs/install/android). Sign in and connect both devices to the same private Tailscale network, called a *tailnet*. For a shared tailnet, have its administrator check the access rules for this computer and port before serving ChapterCast. [Tailscale quickstart](https://tailscale.com/docs/how-to/quickstart)
2. In the Tailscale admin console’s **Machines** page, find the Linux computer and copy its full MagicDNS name, ending in `.ts.net`. The examples here use `chaptercast.example.ts.net`. Substitute the name of your own computer. Serve uses MagicDNS and HTTPS certificates. Follow the Tailscale prompt if your network still needs HTTPS certificates enabled. [Tailscale Serve setup](https://tailscale.com/docs/features/tailscale-serve)

### Start private HTTPS access

1. On the computer, stop ChapterCast with **Ctrl+C**, then restart it from the same `chaptercast` folder. Set the exact hostname from the previous step, without `https://`, a port or a trailing slash.

   ```sh
   CHAPTERCAST_TRUSTED_HOSTS=chaptercast.example.ts.net \
     uv run --no-sync chaptercast
   ```

2. In a second terminal on the computer, check the existing Serve and Funnel settings and the ports already in use.

   ```sh
   tailscale serve status --json
   tailscale funnel status --json
   ss -ltn
   ```

   Choose an unused HTTPS port for ChapterCast. The example uses `8443`. If the port appears in any of those outputs, choose another. If this machine already hosts services you share with others, use the [deployment runbook](DEPLOYMENT.md#controller-add-one-private-https-port) to check the new route before you add it.

3. Start Serve in that second terminal. If the command requires administrator privileges on your computer, run it with `sudo`.

   ```sh
   tailscale serve --https=8443 http://127.0.0.1:8000
   ```

   Serve prints your private HTTPS address. Leave both terminals running and open that exact address on the phone, including the port if shown. If you changed the local ChapterCast port, use that port in the `http://127.0.0.1` target. Use **Serve** for the private link and leave **Funnel** disabled for the ChapterCast port. [Serve command reference](https://tailscale.com/docs/reference/tailscale-cli/serve)

4. Play your test recording on the phone. Try importing a short second sample from the phone to confirm that the private link also works for submitting work. Then [add ChapterCast to your home screen](USER-GUIDE.md#add-chaptercast-to-your-phone).

For automatic startup and a persistent private route on Linux, follow the [systemd and Tailscale deployment runbook](DEPLOYMENT.md). For optional Notion import, [connect your Notion workspace](DEPLOYMENT.md#connect-notion). With the default setup, the token file goes at `.runtime/notion-token` on the computer.

## Start, stop and update ChapterCast

- **Start again.** Open a terminal in the same `chaptercast` folder and repeat your start command. If you use the foreground Serve setup, start Serve in a second terminal again. Keep the computer awake for generation and streaming.
- **Stop.** Press **Ctrl+C** in the Serve terminal to stop phone access, then **Ctrl+C** in the ChapterCast terminal. Your library, recordings and model files stay on disk.
- **Back up.** With ChapterCast stopped, copy the full `.runtime` folder (or your configured `CHAPTERCAST_DATA_DIR`) somewhere private. It contains imported text, the library database, audio, models and any Notion token. In many Linux file managers, **Ctrl+H** shows hidden folders such as `.runtime`.
- **Update a Git clone.** Stop the app and back up first. In the same `chaptercast` folder, run `git pull --ff-only` and `uv sync --locked --inexact`, then start ChapterCast again. The update command keeps previously installed voice dependencies. If **Activity** reports that narration is unavailable, open **Set up narration** on the computer. If you originally installed with Debian or Ubuntu’s system Python and voice setup cannot create its runtime, install the matching `venv` package for that Python version and retry.
- **Update a ZIP install.** In the old folder, run `uv run --no-sync python --version` and note whether it uses Python 3.11 or 3.12. Download and extract the new source into a separate folder. With the old app stopped, copy the private data folder into the new checkout under the same name, or point `CHAPTERCAST_DATA_DIR` to the same external private directory. Run `uv sync --locked --managed-python --python 3.11` in the new folder, substituting `3.12` if that was the old version, then start ChapterCast. If you change Python versions or move the library to another computer, open **Activity → Set up narration** and choose **Reinstall** for an incompatible model. This keeps your Library and recordings. If you installed Kokoro manually, follow the [manual setup instructions](../README.md#manual-kokoro-setup) in the new checkout. Keep the old backup until you have checked playback.
