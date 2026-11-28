# fraud_watch

Fraud alerts and investigations on Android and iOS. Powered by GraceGate Technologies.

The Fraud Watch app for Financial Fraud Detection analysts: work the alert queue, investigate
cases, add notes and approve escalated case closures from your phone.

## Running

```
flutter pub get
flutter run --dart-define=API_BASE_URL=https://api.example.com
```

Without `API_BASE_URL` the app talks to a local API on port 8300 (`localhost` on the iOS
simulator, `10.0.2.2` on the Android emulator). Push notifications need the
`FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID` and `FIREBASE_PROJECT_ID`
dart-defines; without them the app works and reports push as not set up.

## Checks

```
dart format -l 100 lib test
flutter analyze
flutter test
```
