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

Voice/video calling is an early implementation: group calls, TURN relay configuration, media uploads, push notifications, profile editing, moderation tools, Firebase Cloud Messaging push notifications and production hardening are not implemented yet.

## Firebase setup

1. Open the Firebase project `primetalk-a7094`.
2. In **Authentication → Sign-in method**, enable **Email/Password**.
3. Create a **Cloud Firestore** database.
4. Open **Firestore Database → Rules** and publish the contents of `firestore.rules`.
5. The app writes a simple presence record to Firestore; publish the updated `firestore.rules` after every rules change.
6. Keep the Firebase web config in `js/firebase.js`. Firebase web API keys identify the project; they are not admin credentials. Restrict the key in Google Cloud where practical, and never put service-account keys or private credentials in this repository.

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

In the repository, open **Settings → Pages**, choose **Deploy from a branch**, select `main` and the `/ (root)` folder, then save. Once deployment finishes, GitHub will show the public site URL in that Pages section.

## Important

This is an early MVP, not a production-ready messenger. Review Firestore rules and abuse prevention before inviting public users. Browser-local storage is not a reliable shared media backend. Voice/video calling uses Firestore for signaling and public STUN servers for initial connectivity. Some networks require a TURN relay; configure a trusted TURN service for more reliable real-world calling. Calls need HTTPS (GitHub Pages provides it) and microphone/camera permissions. Re-publish `firestore.rules` after updates so call signaling is allowed.


## Browser push notifications (setup required)

1. In Firebase Console open **Project settings → Cloud Messaging → Web Push certificates** and generate/copy the public VAPID key.
2. Paste that public key into `VAPID_PUBLIC_KEY` in `js/notifications.js`.
3. Publish the latest `firestore.rules` so each signed-in user can save their own FCM device token under `users/{uid}/fcmTokens/{tokenId}`.
4. Deploy over HTTPS, sign in, and select **Enable alerts**. The browser will ask for notification permission.

The repository includes browser token registration and a service-worker receive handler. Automatic alerts when another user sends a message still require a trusted server-side sender, such as a Firebase Cloud Function using the Firebase Admin SDK. Never put service-account credentials in browser code or this repository.
