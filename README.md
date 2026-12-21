# TV Home

A minimal black home screen for a 2017 Samsung TV (UN55MU800D, Tizen 3.0, firmware 1410.1),
run as a [TizenBrew](https://github.com/reisxd/TizenBrew) app module.

- Four app tiles: **Netflix, YouTube, Hulu, Spotify** (opened through the TV's own app launcher).
- Control row: **HDMI 1, HDMI 2, TV, Settings, Power** (sent through Home Assistant, because
  the TV refuses remote key presses from its own apps).
- Remote: arrows to move, OK to open. Back does nothing on this screen. Power needs OK twice.
- **Auto-return:** when an app opened from here is closed with Back, the helper notices within
  about two seconds and brings this screen back. Pressing **Home** on the remote inside an app
  still goes to Samsung's own home bar (the app keeps running, so nothing is brought back), and
  opening another app from Samsung's bar is left alone.
- **Diagnostics:** Up from the app row. OK there turns auto-return off or on (remembered).
- No ads, no recommendations, no network calls except to the TV itself and Home Assistant.

## How it works

| Part | File | Runs where |
|---|---|---|
| Page | `app/index.html`, `app/style.css`, `app/home.js` | TizenBrew's browser on the TV (ES5, Chromium ~47) |
| Helper | `service/service.js` | TizenBrew's Node sandbox on the TV, `127.0.0.1:8113` only (port is 8100 + minor version) |
| Webhook | `homeassistant/automation.yaml` | Home Assistant (10.0.30.50) |

The page asks the helper to list apps and open them (`tizen.application`, which only the
helper can use), and to POST button presses to a local-only Home Assistant webhook, which
sends the matching key to the TV with the Samsung Smart TV integration.

## Install

1. Home Assistant: add `homeassistant/automation.yaml` as an automation.
2. UniFi: allow 10.0.20.32 -> 10.0.30.50 TCP 80 (policy "Aviv TV to HA webhooks").
3. TizenBrew on the TV: Module Manager -> add `gh/Tw1tchy0/tv-home@<full commit hash>`.
   Pinning a commit means the TV never picks up a change you did not choose.
4. TizenBrew -> Settings -> Autolaunch -> Home. On the TV: Settings -> General ->
   Smart Features -> Autorun Last App -> On.

## Getting back to Samsung's home screen

- Inside any app: press **Home** on the remote.
- On this screen: the **TizenBrew** tile opens TizenBrew's menu (autolaunch is paused for
  20 seconds so it does not jump straight back here); from there press Home.
- At power-on: hold **Up** while TizenBrew starts to skip the autolaunch for that start.
- To stop auto-return only: Up for diagnostics, then OK.

## Undo

Remove the module in TizenBrew, turn off autolaunch, delete the automation and the UniFi rule.

## Credits

Netflix, Hulu and Spotify tile logos: [selfh.st icons](https://github.com/selfhst/icons) (CC BY 4.0),
loaded at runtime from jsDelivr. YouTube tile icon: Samsung's TV app store image.
All logos are trademarks of their owners.
