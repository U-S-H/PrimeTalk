# PrimeTalk incoming-call push worker

This Cloudflare Worker sends a high-priority Firebase Cloud Messaging (FCM) notification when a signed-in PrimeTalk user starts a one-to-one call. It verifies the caller's Firebase ID token, checks the call and chat membership in Firestore, then reads only the recipient's registered FCM tokens. It does not use Firebase Storage or Cloud Functions.

## 1. Google/Firebase setup

1. In Google Cloud Console, select Firebase project `primetalk-a7094`.
2. Enable **Firebase Cloud Messaging API**.
3. Create a dedicated service account for this worker.
4. Grant it **Cloud Datastore User** (Firestore read access) and **Firebase Cloud Messaging API Admin** permissions. Use a dedicated account and least privilege.
5. Create a JSON key for that service account. Keep it private; do not commit it or paste it into the website.
6. In Firebase Console → Project settings → Cloud Messaging → Web Push certificates, confirm the VAPID public key is configured in `js/notifications.js`.

## 2. Deploy on Cloudflare

1. Create a Worker named `primetalk-call-push` in the Cloudflare dashboard.
2. Paste the contents of `call-push-worker.js` into its editor and deploy.
3. Under Worker → Settings → Variables and Secrets, add:
   - Variable `FIREBASE_PROJECT_ID` = `primetalk-a7094`
   - Variable `APP_ORIGIN` = the origin shown by GitHub Pages, e.g. `https://u-s-h.github.io` (origin only; no trailing slash)
   - Variable `APP_BASE_PATH` = `/PrimeTalk` for this GitHub Pages project site (verify the exact path in Settings → Pages)
   - Secret `GOOGLE_CLIENT_EMAIL` = the service account email
   - Secret `GOOGLE_PRIVATE_KEY` = the complete private key from the service-account JSON, including BEGIN/END lines. Preserve newlines.
4. Save and redeploy the Worker.
5. Copy the Worker URL, e.g. `https://primetalk-call-push.<your-subdomain>.workers.dev`.

## 3. Connect PrimeTalk

In `js/calls.js`, replace `https://YOUR-CLOUDFLARE-WORKER.workers.dev` in `CALL_PUSH_WORKER_URL` with the actual Worker URL, then commit/push the change.

## 4. Enable notifications on both devices

On the receiving Chrome/PWA device:
1. Open PrimeTalk while online and sign in.
2. Tap **Enable alerts** and allow notifications.
3. Keep the PWA installed and make sure Android/Chrome notifications are not blocked by system battery/background restrictions.

## Notes and limits

- This sends a push alert while the PWA is backgrounded or closed, provided Android/Chrome permits Web Push and the device has connectivity. Delivery is not guaranteed by FCM.
- Tapping the notification opens the dashboard. The in-app incoming-call panel then offers Answer/Decline; the web app cannot provide Android Telecom/WhatsApp-native call UI.
- A push notification is an alert, not a live media session. WebRTC audio/video starts after the recipient opens PrimeTalk and answers.
- Browser permission, a registered FCM token, working VAPID configuration, service-account IAM, and the deployed Worker URL are all required.
- The Worker checks the call document before sending. The app no longer rejects calls solely because a presence record says offline; this is necessary because a closed PWA can still receive push.
- Never expose the service-account private key in client code, GitHub, or screenshots. Rotate it immediately if exposed.
- Cloudflare Workers has a free tier, but quotas and terms can change. Firebase FCM itself does not require Firebase Storage. This setup avoids Cloud Functions; it does not promise unlimited free usage.
