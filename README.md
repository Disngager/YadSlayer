# YAdSlayer

[![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/empyreanlabs)

A Chrome extension that **presses Skip for you** on YouTube ads, plus an experimental Android accessibility service. Built by [Empyrean Labs](https://ko-fi.com/empyreanlabs).

Current version: **1.4.4** (Windows / Chrome).

> Unofficial. Not affiliated with or endorsed by YouTube or Google. Skipping ads may be against YouTube's Terms of Service, and YouTube may show warnings (such as "Ad blockers are not allowed") to accounts it flags. Use at your own risk, and consider a secondary profile or account.

## What it does

- Detects the ad break and clicks **Skip** the moment it unlocks, with a trusted click (via `chrome.debugger`), so it works even when the window is covered.
- For ads without a Skip button, it plays them muted at 16x and finishes them early. Back-to-back ads are handled one by one.
- Recovers ads that stall (parked paused, or stuck at the end) the same way a manual Play press would.
- Closes the usual overlays and prompts: ad corner cards, Premium bars, and the ad-blocker warning dialog (the X button only; it never clicks the call-to-action).
- A small "Ad skipped" toast and a running total on the toolbar badge. Both can be turned off in the popup.

## Install (Chrome, Windows)

1. Download or clone this repository.
2. Open `chrome://extensions` and switch **Developer mode** on.
3. Click **Load unpacked** and choose the `extension` folder.
4. Open YouTube. If a tab was already open, refresh it once (F5).

Chrome will show "YAdSlayer started debugging this browser" while it works. That is how the trusted Skip click is sent. Do not press Cancel on it.

After updating the code, click the reload arrow on the extension card, then refresh your YouTube tabs.

### Optional: click server (logging and fallback)

Skipping works without it. Run `START_CLICKSERVER.bat` if you want:

- an event log at `logs/yadslayer.jsonl` (ad start / skip / popup events with timings),
- automatic learning of new Skip-button designs,
- an OS-level click fallback if the in-browser click ever fails.

It needs Python 3.11+ and installs `opencv-python` on first run. Keep its window open while you watch.

## Repository layout

```
extension/     Chrome extension (load this folder)
vision/        Optional local click server and Skip-button matcher
android/       Experimental Android accessibility service (Kotlin)
msix-proto/    Prototype for a packaged Windows helper (Native Messaging)
assets/        Icon masters
```

## Android (experimental)

`android/` is an accessibility service that taps Skip and mutes during video ads in the YouTube app. Build it with `android/build.ps1` (JDK 17 and the Android SDK are required). On Android 13+ you must allow restricted settings for the app before enabling the service.

## Support

If it saves you time, a coffee is appreciated: **https://ko-fi.com/empyreanlabs**

## License

MIT. See [LICENSE](LICENSE). The name "Empyrean Labs" and the skull icon are not covered by the license.