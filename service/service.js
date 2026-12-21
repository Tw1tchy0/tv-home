// TV Home helper service. Runs inside TizenBrew's Node sandbox on the TV, which has the
// `tizen` object that the page itself does not get. ES5 only (the TV's Node is very old)
// and Node built-in modules only.
//
// Listens on 127.0.0.1 only (port 8100 + minor version), so nothing else on the network can reach it.
//   GET /ping              -> {ok, tizen}
//   GET /apps              -> {apps: [{id, name, icon}]}
//   GET /launch?id=APP_ID  -> {ok, error}
//   GET /icon?path=PATH    -> an app icon file from the TV
//   GET /ha?action=NAME    -> asks Home Assistant to do NAME (hdmi1, hdmi2, tv, settings, power, youtube)
var http = require('http');
var url = require('url');
var fs = require('fs');

// Each version listens on its own port (8100 + minor version) so an older copy that TizenBrew
// keeps running can never answer for a newer page.
var VERSION = '1.7.0';
var PORT = 8107;

// Home Assistant webhook. Local-network only in Home Assistant; the TV may reach
// Home Assistant on TCP 80 only (UniFi policy "Aviv TV to HA webhooks").
var HA_HOST = '10.0.30.50';
var HA_PORT = 80;
var HA_WEBHOOK = 'aviv_tv_home_53c6375dcec2c37313127d84';
var HA_ACTIONS = { hdmi1: 1, hdmi2: 1, tv: 1, settings: 1, power: 1, youtube: 1 };

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(body));
}

function hasTizen() {
  return typeof tizen !== 'undefined';
}

function listApps(res) {
  if (!hasTizen()) return json(res, 500, { apps: [], error: 'no tizen object in the service' });
  try {
    tizen.application.getAppsInfo(function (list) {
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        if (a.show && a.name) out.push({ id: a.id, name: a.name, icon: a.iconPath || '' });
      }
      json(res, 200, { apps: out });
    }, function (e) {
      json(res, 500, { apps: [], error: e.name + ': ' + e.message });
    });
  } catch (e) {
    json(res, 500, { apps: [], error: String(e.message || e) });
  }
}

function launch(res, id) {
  if (!hasTizen()) return json(res, 200, { ok: false, error: 'no tizen object in the service' });
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return json(res, 400, { ok: false, error: 'bad app id' });
  // Method 1: plain launch. Method 2 (if 1 fails): app control with the default operation,
  // which some store apps (YouTube's Cobalt builds) answer to when a plain launch does not.
  function viaAppControl(firstError) {
    try {
      var ctl = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, []);
      tizen.application.launchAppControl(ctl, id, function () {
        json(res, 200, { ok: true, method: 'appcontrol' });
      }, function (e) {
        json(res, 200, { ok: false, error: 'launch: ' + firstError + '; appcontrol: ' + e.name + ': ' + e.message });
      });
    } catch (e) {
      json(res, 200, { ok: false, error: 'launch: ' + firstError + '; appcontrol: ' + String(e.message || e) });
    }
  }
  try {
    tizen.application.launch(id, function () {
      json(res, 200, { ok: true, method: 'launch' });
    }, function (e) {
      viaAppControl(e.name + ': ' + e.message);
    });
  } catch (e) {
    viaAppControl(String(e.message || e));
  }
}

function icon(res, path) {
  path = String(path || '').replace(/^file:\/\//, '');
  // App icons only: an image file under the TV's app folders.
  if (!/^\/opt\/usr\/(apps|globalapps|home)\//.test(path) || path.indexOf('..') !== -1 ||
      !/\.(png|jpe?g)$/i.test(path)) {
    res.writeHead(404);
    return res.end();
  }
  fs.readFile(path, function (err, data) {
    if (err) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': /\.png$/i.test(path) ? 'image/png' : 'image/jpeg',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'max-age=86400'
    });
    res.end(data);
  });
}

function homeAssistant(res, action) {
  if (!HA_ACTIONS[action]) return json(res, 400, { ok: false, error: 'unknown action' });
  var body = JSON.stringify({ action: action });
  var req = http.request({
    host: HA_HOST,
    port: HA_PORT,
    method: 'POST',
    path: '/api/webhook/' + HA_WEBHOOK,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
  }, function (r) {
    r.resume();
    json(res, 200, { ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode });
  });
  req.setTimeout(5000, function () {
    req.abort();
  });
  req.on('error', function (e) {
    json(res, 200, { ok: false, error: 'Home Assistant unreachable: ' + e.message });
  });
  req.end(body);
}

var server = http.createServer(function (req, res) {
  var q = url.parse(req.url, true);
  try {
    if (q.pathname === '/ping') return json(res, 200, { ok: true, tizen: hasTizen(), version: VERSION });
    if (q.pathname === '/apps') return listApps(res);
    if (q.pathname === '/launch') return launch(res, String(q.query.id || ''));
    if (q.pathname === '/icon') return icon(res, q.query.path);
    if (q.pathname === '/ha') return homeAssistant(res, String(q.query.action || ''));
    json(res, 404, { error: 'no route' });
  } catch (e) {
    json(res, 500, { error: String(e.message || e) });
  }
});
// TizenBrew runs every module service inside one long-lived Node process, and a new module
// version starts a new copy of this file next to the old one. `process` is shared between them,
// so the newest copy closes the previous copy's server and takes over the port.
var tries = 0;
function listen() {
  server.listen(PORT, '127.0.0.1');
}
server.on('listening', function () {
  process.__tvHomeServer = server;
  process.__tvHomeVersion = VERSION;
});
server.on('error', function (e) {
  // Port still held (an older copy that predates the takeover code). Keep retrying quietly.
  if (e && e.code === 'EADDRINUSE' && tries++ < 120) setTimeout(listen, 1000);
});
var previous = process.__tvHomeServer;
if (previous && previous !== server) {
  try {
    previous.close();
  } catch (e) { /* already closed */ }
  setTimeout(listen, 300);
} else {
  listen();
}
