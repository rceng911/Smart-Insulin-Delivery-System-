# Smart Care — 4 Roles + Automatic Render AI

The primary entry roles are patient, doctor, emergency, and family. The embedded AI Agent uses a **same-origin** `/chat` endpoint hosted by the same Render Node service that serves the exported Expo web app. The OpenAI key is server-side only.

Deployment: upload repository contents (not an extra directory level), connect GitHub in Render as a Blueprint using root `render.yaml`, set `OPENAI_API_KEY` in the `smart-care-app` service environment and redeploy. Verify `/status` and send an actual test message in the assistant.

The device uses `POST /device/ingest` with `X-Device-Key`, which must match server `DEVICE_INGEST_KEY`. The application reads `GET /device/status`. Both return **lab ADC** only, never medical glucose. The water-only pump is locally tested and never remotely activated by AI.

For mobile Expo Go, configure `EXPO_PUBLIC_AGENT_BASE_URL=https://YOUR-SERVICE.onrender.com` in a local `app/.env.local`, then `npx expo start --clear`. See `START-HERE-AR.md` for full Arabic instructions.

**Safety:** demonstration data only; no real patient use, diagnosis, insulin dosing or emergency dispatch. Public demo endpoint has basic rate limiting, not production-grade identity control or abuse protection. Set appropriate OpenAI project usage limits.
