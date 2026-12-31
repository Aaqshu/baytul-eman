# Baytul-Eman

**Life for souls** — A web-based media player designed for your shared Google Drive **`byans`** folder (`1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o`), built with zero external dependencies (**Python 3 + SQLite + modern HTML/CSS/JS**).

## Features
- **Eye-catching dark emerald & gold UI** — responsive across desktop, tablet, and mobile
- **Recursive Google Drive sync** — automatically discovers all subfolders, **MP3**, and **WMA** records from `byans` and caches metadata in SQLite
- **Full media player controls** — play/pause, scrubbing seek bar, `-15s/+15s` skip, previous/next, shuffle, repeat (`off` / `all` / `one`), playback speed (`0.5×–2×`), sleep timer (`15–90m`), volume & mute, queue drawer, keyboard shortcuts, and OS MediaSession keys
- **Now Playing overlay** — expanded medallion view with animated frequency visualizer
- **Google Sign-In + SQLite database** — browsing & playing work without login; creating playlists, saving favorites, and syncing resume history require **Sign in with Google** and persist in `data/baytuleman.db`
- **Smart `.wma` handling** — browsers cannot natively play `.wma`, so `.wma` tracks show an amber badge with direct Download / Open in Drive buttons

---

## Quick Start (Local)

1. Open Terminal in this folder and run:
   ```bash
   python3 server.py
   ```
2. Open **http://127.0.0.1:8000** in your browser.
   Your real `byans` folder hierarchy is already pre-seeded!

---

## Connect Your Two Free Google Keys

Edit `.env` (already created with your folder ID `1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o`):

### 1. `GOOGLE_DRIVE_API_KEY` *(required to sync & stream all 130+ MP3s)*
1. Sign into **`aaquibdata@gmail.com`** and open [Google Cloud Console](https://console.cloud.google.com/).
2. Create a project and enable **Google Drive API**.
3. Go to **APIs & Services → Credentials → Create Credentials → API key**.
4. *(Recommended)* Click **Edit API key** and restrict it to **Google Drive API**.
5. Paste the key into `GOOGLE_DRIVE_API_KEY=` in `.env`, restart `python3 server.py`, and click **Sync Drive**.

### 2. `GOOGLE_CLIENT_ID` *(required for Google Sign-In & playlists)*
1. In Google Cloud Console, go to **APIs & Services → OAuth consent screen**:
   - Choose **External** → fill in App name & support email (`aaquibdata@gmail.com`).
2. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID** → **Web application**.
3. Under **Authorized JavaScript origins**, add:
   - `http://127.0.0.1:8000`
   - `http://localhost:8000`
   - *(plus your live hosting URL later, e.g. `https://baytuleman-audio.onrender.com`)*
4. Paste the Client ID into `GOOGLE_CLIENT_ID=` in `.env` and restart `python3 server.py`.

---

## Keyboard Shortcuts
- `Space` — Play / Pause
- `←` / `→` — Rewind / Forward 10 seconds
- `Shift + ←` / `Shift + →` — Previous / Next track
- `M` — Mute / Unmute
- `S` — Shuffle
- `R` — Cycle Repeat mode
- `L` — Toggle Favorite
- `/` — Focus search bar
- `Esc` — Close modal / overlay / queue

---

## Free Web Hosting (`render.yaml` included)
1. Push this folder to a **GitHub** repo (`.env` and `data/` are already in `.gitignore`).
2. On [Render](https://render.com), create a **New Blueprint** pointing to the repo (it reads `render.yaml`).
3. Set `GOOGLE_DRIVE_API_KEY` and `GOOGLE_CLIENT_ID` in Render's Environment tab.
4. Add your Render URL (`https://<your-app>.onrender.com`) to Google Cloud OAuth **Authorized JavaScript origins**.
5. *Important note on SQLite:* Render's free tier wipes local files on redeploy/sleep. For permanent user playlists on free hosting, either connect a free [Turso](https://turso.tech) cloud SQLite database or host on a persistent server (e.g. Oracle Cloud Always Free VM).

---

## Optional: Convert the 21 `.wma` Files to `.mp3`
If you want all 21 `.wma` bayans to stream directly inside browsers too, convert them locally with `ffmpeg`:
```bash
ffmpeg -i "input.wma" -codec:a libmp3lame -qscale:a 4 "output.mp3"
```
Upload the `.mp3` versions back to the same Google Drive folder and click **Sync Drive**.
