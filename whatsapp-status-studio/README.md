# WhatsApp Status Studio

An **independent, standalone-capable** audio & video clipper that cuts any selected segment (`15s` / `30s` / `45s` / `60s` / custom) from an MP3, audio track, or video — renders a vertical **9:16 WhatsApp Status MP4** (with live waveform!), trimmed **MP4 video**, or **MP3 snippet** — and shares directly to **any WhatsApp mobile number** (`wa.me/<number>` or native file share on phones).

## Run Standalone (Zero Dependencies except `ffmpeg`)
Copy this `whatsapp-status-studio/` folder anywhere and run:
```bash
python3 studio.py
```
Open **http://127.0.0.1:8090**.

*(Optional env vars: `STUDIO_PORT=8090`, `STUDIO_HOST=127.0.0.1`)*

## Use Embedded Inside Baytul-Eman
Mounted automatically at **`/status-studio/`** and **`/api/status-studio/*`** inside `Baytul-Eman`:
- Clicking **`✂ Status`** while playing any bayan opens `/status-studio/?trackId=<id>&t=<currentTime>` pre-loaded at your exact playing timestamp!
- Clips expire and auto-clean after 24 hours so server disk space stays clean.
