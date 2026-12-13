# shmsw

- `admin/`   — لوحة الأدمن (static site, no build). Deploy anywhere static.
- `gateway/` — Supabase edge function `shmsw-gateway` (already deployed) + adapter tests.
- `android/` — Kotlin/Compose app. Build: push to GitHub, run the "Build Android APK" workflow, download the artifact.

## One-time Supabase setup (Authentication → URL Configuration → Redirect URLs)
Add: `shmsw://auth` (Android app) and your admin site URL (e.g. `https://<your-site>/`).

## Android app status (blueprint §16)
Done (written, not yet compiled — first CI build may need small fixes):
P0: sign-in, text chat + network errors, phone camera on request (system camera, explicit consent),
file picker (SAF: images, PDF up to 4 pages, text), consent dialog before anything is sent, Action Registry
(open_app / open_url / open_file / save_memory, each needs approval), encrypted local audit log, emergency stop.
P1: local memory (review/delete, optional sharing), multi-page PDF, voice dictation (system recognizer), status states.
Not yet: wake word, screen understanding (MediaProjection), external cameras, multi-agent, routines,
proactive conversations/intelligence, smart clipboard, live translator, cross-device, Digital Twin.
