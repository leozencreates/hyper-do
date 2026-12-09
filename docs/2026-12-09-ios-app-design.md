# iOS app (iPhone / iPad) — design (9 Dec 2026)

## Goal

A native iOS app next to the Android one, from the same Capacitor adapter (`platform.capacitor.ts`), so reminders
arrive while the app is closed (the PWA only notifies while it is open).

## Behaviour

- [x] `@capacitor/ios` + `ios/` Xcode project (Swift Package Manager, no CocoaPods), bundle id `com.hyperdo.app`,
  iOS 15+, `npm run ios:sync` (build web + copy) / `npm run ios:open`. Generated `ios/App/App/public` is git-ignored.
- [x] App icon + launch image rendered from the logo shapes by `scripts/ios-assets.swift` (opaque 1024 px icon).
- [x] **64-notification limit**: iOS keeps only the 64 soonest pending local notifications per app. On iOS the
  planner reserves digests + keep-alive + test, shares the rest between tasks (`room`), cuts the chronological plan
  to it, and — when it had to cut — moves the "open the app" keep-alive to one minute after the last planned
  reminder (instead of +47 h). The nag plan only contains what was really scheduled.
- [x] `HyperDoApi.os?: 'android' | 'ios'` (capacitor only): Settings shows `ios_note` / `s_escalation_d_ios`
  instead of the Android texts (no notification channels on iOS; level 2 is the 🚨 title).
- [x] Notification buttons (Done / 30 min / Focus), digests, WebDAV + Hyper Do server sync (`CapacitorHttp`, no
  CORS), attachments (IndexedDB) come from the shared adapter. Info.plist: camera / microphone usage texts (the file
  picker's "Take Photo or Video"), `ITSAppUsesNonExemptEncryption = false`, URL scheme `com.hyperdo.app`.

## Verified / not verified

- Verified: `xcodebuild` Debug build for the simulator, launch on an iPhone simulator (first screen renders).
- **Not verified**: notifications and their buttons, sync, attachments on a real device.
- **Not done**: Share → Hyper Do (needs a Share Extension target), Google Calendar sign-in (the URL scheme is
  registered, but the flow was never tried with an iOS OAuth client, so the Google block says "not supported" on iOS;
  ICS feeds work), exact
  "time sensitive" interruption level, signing / TestFlight / App Store (needs an Apple Developer team).
