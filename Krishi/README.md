# Smart Krishi

ESP32 + Firebase Realtime Database static farm dashboard. It has no Node/Express runtime.

## Deploy

1. Firebase and Gemini browser configuration are in `public/firebase-config.js`.
2. Ensure Anonymous Authentication is enabled in Firebase for the dashboard, and Email/Password for the ESP32 device account.
3. Deploy `firebase-rules.json`.
4. Upload the contents of `public/` to Firebase Hosting, GitHub Pages, Netlify, or another static host.

Live readings, history charts, and relay controls connect directly to Firebase. AI calls `gemini-3.5-flash-lite` from the browser because Google no longer makes Gemini 2.5 Flash Lite available to new API users. Static code cannot keep the configured key secret.

## ESP32

Open `firmware/smart_krishi.ino`, set Wi-Fi/Firebase credentials, pins, relay polarity, and calibrate the dry/wet soil values. Install the Firebase ESP Client and DHT libraries, then flash the board.

The firmware and dashboard share `/agriculture`, `/agriculture_history`, and `/relay_control`. Supported modes are `manual`, `auto`, and `scheduled`. Scheduled mode reads `/relay_control/schedule` and uses India local time by default. Deploy the latest `firebase-rules.json` before using schedule controls.
