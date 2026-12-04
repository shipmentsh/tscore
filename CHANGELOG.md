# Changelog

## 0.1.0

The first release: one TypeScript core, compiled by scriptc to native code for iOS, macOS, Android, Windows and Linux, with a typed API for SwiftUI, Jetpack Compose, WinUI or WPF, and GTK, and imported directly on the web.

- `state`, `input`, `derived`, `events`, `action`, `native` and `background`, with `keep`, `private` and `sample`.
- `fetch`, `WebSocket`, `setTimeout` and `setInterval` on every platform, checked against the core's grants.
- `crypto.subtle` on each platform's own crypto: hashes, HMAC, AES-GCM, PBKDF2, HKDF, ECDSA, ECDH, Ed25519, X25519 and RSA signatures.
- `sqlite`, `kv`, `secrets` and `files` from `tscore/native`, on every platform and the web.
- `tscore/vite`, so `keep` saves values on the web too.
- `tscore dev`: reloads the core in about 30 ms, and SwiftUI and Compose views in about half a second.
- `tscore check`, `tscore build`, `tscore state` and `tscore call`.
- `npm create tscore`: a starter with an app for each platform and the web.
