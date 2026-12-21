# TV Home

A minimal black home screen for a 2017 Samsung TV (UN55MU800D, Tizen 3.0, firmware 1410.1),
run as a [TizenBrew](https://github.com/reisxd/TizenBrew) app module.

- Three app tiles: **YouTube, Hulu, Spotify** (opened through the TV's own app launcher).
- Control row: **HDMI 1, HDMI 2, TV, Settings, Power** (sent through Home Assistant, because
  the TV refuses remote key presses from its own apps).
- Remote: arrows to move, OK to open. Back does nothing on this screen. Power needs OK twice.
- No ads, no recommendations, no network calls except to the TV itself and Home Assistant.

## How it works

| Part | File | Runs where |
|---|---|---|
| Page | `app/index.html`, `app/style.css`, `app/home.js` | TizenBrew's browser on the TV (ES5, Chromium ~47) |
| Helper | `service/service.js` | TizenBrew's Node sandbox on the TV, `127.0.0.1:8094` only |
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

## Undo

Remove the module in TizenBrew, turn off autolaunch, delete the automation and the UniFi rule.
