# PrimeTalk

PrimeTalk is a responsive, dark-blue social messaging web app built with vanilla HTML, CSS and JavaScript modules, Firebase Authentication and Cloud Firestore.

## Included so far

- Email/password sign up and login
- Public profile handles (generated at signup)
- Real-time private text conversations
- Friend requests and friend list
- Create group conversations and invite members by handle
- One-to-one voice and video call interface using WebRTC, with incoming-call prompt and call controls
- Short voice messages recorded in-browser and stored as compact Firestore message data
- Live typing indicator and basic online/offline presence
- Editable public profile (display name, bio and compressed profile photo)
- Compressed image sharing in private and group chats
- Unread chat badges and per-user read markers for newly sent messages
- Responsive desktop and mobile dashboard

Voice/video calling currently supports one-to-one calls with incoming-call UI, best-effort in-page ringtone, mute/camera controls and per-conversation call history. Group calls, TURN relay configuration and automatic server-triggered push alerts remain future work. Chat includes message search, swipe reply/reaction gestures, long-press actions, forwarding, copy, reactions and profile shortcuts. Media is currently stored as compressed data URLs in Firestore, not Firebase Storage.

## Firebase setup

1. Open the Firebase project `primetalk-a7094`.
2. In **Authentication → Sign-in method**, enable **Email/Password**.
3. Create a **Cloud Firestore** database.
4. Open **Firestore Database → Rules** and publish the contents of `firestore.rules`.
5. The app writes a simple presence record to Firestore; publish the updated `firestore.rules` after every rules change.
6. Deploy the composite index in `firestore.indexes.json` from Firebase Console or with `firebase deploy --only firestore:indexes` so incoming-call lookup works.
7. Keep the Firebase web config in `js/firebase.js`. Firebase web API keys identify the project; they are not admin credentials. Restrict the key in Google Cloud where practical, and never put service-account keys or private credentials in this repository.

The app uses Firestore collections:
- `users/{uid}` — private account profile
- `publicProfiles/{uid}` — discoverable profile and public handle
- `friendRequests/{fromUid_toUid}` — friend requests
- `users/{uid}/friends/{friendUid}` — accepted friend links
- `chats/{chatId}` and `chats/{chatId}/messages/{messageId}` — conversations, text and short voice clips
- `presence/{uid}` — basic online/offline and last-seen status
- `chats/{chatId}/calls/{callId}` — WebRTC call offers/answers and `callerCandidates` / `calleeCandidates` subcollections

## Run locally

Because the app uses browser ES modules, serve the repository with a local static web server (not by opening the HTML file directly). For example, use VS Code Live Server or `python -m http.server 8000`, then visit `http://localhost:8000`.

## GitHub Pages

The repository includes a GitHub Actions workflow at `.github/workflows/pages.yml`. In **Settings → Pages**, set **Build and deployment → Source** to **GitHub Actions**. Pushes to `main` then trigger a deployment. GitHub shows the public site URL in the Pages section.

## Progressive Web App (PWA)

PrimeTalk includes a web app manifest, 192px and 512px icons, an install prompt where supported, and a service worker that caches the app shell for repeat visits and basic offline navigation. The same service worker handles Firebase Cloud Messaging background notifications so the app and push worker do not compete for the same scope.

- Serve over HTTPS (GitHub Pages does this) or localhost.
- Open PrimeTalk once while online so the app shell can be cached.
- On supported browsers, use the install prompt; on iPhone/iPad, use Safari's **Share → Add to Home Screen**.
- Offline mode only caches the application shell; Firebase sign-in, live chat, calls, and remote data still need an internet connection.
- Push notifications require user permission, a valid VAPID public key, and a trusted server-side sender for automatic new-message alerts.

## Important

This is an early MVP, not a production-ready messenger. Review Firestore rules and abuse prevention before inviting public users. Browser-local storage is not a reliable shared media backend. Voice/video calling uses Firestore for signaling and public STUN servers for initial connectivity. Some networks require a TURN relay; configure a trusted TURN service for more reliable real-world calling. Calls need HTTPS (GitHub Pages provides it) and microphone/camera permissions. Re-publish `firestore.rules` after updates so call signaling is allowed.


## Browser push notifications (setup required)

1. In Firebase Console open **Project settings → Cloud Messaging → Web Push certificates** and generate/copy the public VAPID key.
2. Paste that public key into `VAPID_PUBLIC_KEY` in `js/notifications.js`.
3. Publish the latest `firestore.rules` so each signed-in user can save their own FCM device token under `users/{uid}/fcmTokens/{tokenId}`.
4. Deploy over HTTPS, sign in, and select **Enable alerts**. The browser will ask for notification permission.

The repository includes browser token registration and a service-worker receive handler. Automatic alerts when another user sends a message still require a trusted server-side sender, such as a Firebase Cloud Function using the Firebase Admin SDK. Never put service-account credentials in browser code or this repository.


## Background incoming-call alerts (Cloudflare Worker)

PrimeTalk includes a secure Cloudflare Worker implementation for sending FCM incoming-call alerts without Firebase Cloud Functions or Firebase Storage. See [cloudflare-worker/README.md](cloudflare-worker/README.md) for Google service-account permissions, Cloudflare secrets, deployment, and connecting the Worker URL in `js/calls.js`. The Worker must be deployed and configured by the project owner; background alerts will not work until that setup and per-device **Enable alerts** permission are complete. Calls are allowed to ring regardless of stale presence state so a closed PWA can still receive a push. Tapping a notification opens PrimeTalk, where the recipient can answer; this is not a native Android/WhatsApp call screen.
