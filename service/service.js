// TV Home helper service. Runs inside TizenBrew's Node sandbox on the TV, which has the
// `tizen` object that the page itself does not get. ES5 only (the TV's Node is very old)
// and Node built-in modules only.
//
// Listens on 127.0.0.1 only (port 8100 + minor version), so nothing else on the network can reach it.
//   GET /ping              -> {ok, tizen, version, log}
//   GET /apps              -> {apps: [{id, name, icon}]}
//   GET /launch?id=APP_ID  -> {ok, error}; then watches the app and brings TizenBrew back when it closes
//   GET /icon?path=PATH    -> an app icon file from the TV
//   GET /local-launch?id=APP -> TEST: open a store app through the TV's own remote-control
//                             service on 127.0.0.1 (no Home Assistant). Returns each method's result.
//   GET /ha?action=NAME    -> asks Home Assistant to do NAME (hdmi1, hdmi2, tv, settings, power, youtube)
var http = require('http');
var net = require('net');
var tls = require('tls');
var crypto = require('crypto');
var url = require('url');
var fs = require('fs');

// Each version listens on its own port (8100 + minor version) so an older copy that TizenBrew
// keeps running can never answer for a newer page.
var VERSION = '1.13.0';
var PORT = 8113;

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


// ---------- bring the launcher back when an opened app closes ----------
// Pressing Back on an app's top screen closes it and Samsung shows its own home bar. While an app
// opened from the launcher is running, this checks once a second whether it is still running; when
// it has closed, TizenBrew (which still holds the launcher page) is brought to the front again.
// Pressing Home inside an app does not close it, so Home still reaches Samsung's own screen.
var log = [];
function note(text) {
  var d = new Date();
  log.unshift(d.toTimeString().slice(0, 8) + ' ' + text);
  if (log.length > 12) log.length = 12;
}

var tizenBrewId = null;
function findTizenBrewId(cb) {
  if (tizenBrewId) return cb(tizenBrewId);
  try {
    var pkg = tizen.application.getCurrentApplication().appInfo.packageId;
    tizen.application.getAppsInfo(function (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].packageId === pkg && list[i].show) { tizenBrewId = list[i].id; break; }
      }
      if (!tizenBrewId) tizenBrewId = pkg + '.TizenBrewStandalone';
      cb(tizenBrewId);
    }, function () { cb(pkg + '.TizenBrewStandalone'); });
  } catch (e) {
    cb('xvvl3S1bvH.TizenBrewStandalone');
  }
}

function comeBack() {
  findTizenBrewId(function (id) {
    note('app closed, bringing the launcher back (' + id + ')');
    try {
      var ctl = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, []);
      tizen.application.launchAppControl(ctl, id, null, function () {
        try { tizen.application.launch(id); } catch (e) { note('come back failed: ' + e.message); }
      });
    } catch (e) {
      try { tizen.application.launch(id); } catch (e2) { note('come back failed: ' + e2.message); }
    }
  });
}

var SYSTEM_APP = /^(org\.tizen\.|com\.samsung\.|samsung\.)/;
var watch = null;
function stopWatch() {
  if (watch) clearInterval(watch.timer);
  watch = null;
}
function watchApp(ids, label) {
  if (!hasTizen()) return;
  stopWatch();
  var w = { ids: ids, seen: false, gone: 0, ticks: 0, before: null };
  watch = w;
  note('watching ' + label);
  w.timer = setInterval(function () {
    w.ticks++;
    try {
      tizen.application.getAppsContext(function (ctx) {
        if (watch !== w) return;
        var running = false, now = [];
        for (var i = 0; i < ctx.length; i++) {
          now.push(ctx[i].appId);
          if (w.ids.indexOf(ctx[i].appId) !== -1) running = true;
        }
        if (!w.before) w.before = now;
        if (running) {
          w.seen = true;
          w.gone = 0;
        } else if (w.seen && ++w.gone >= 2) {
          stopWatch();
          // If another app was opened meanwhile (from Samsung's own Home bar), leave it alone.
          var other = null;
          for (var j = 0; j < now.length; j++) {
            if (w.before.indexOf(now[j]) === -1 && !SYSTEM_APP.test(now[j])) { other = now[j]; break; }
          }
          if (other) note(label + ' closed, but ' + other + ' is open now; staying out of the way');
          else comeBack();
        } else if (!w.seen && w.ticks > 30) {
          note(label + ' never showed as running; stopped watching');
          stopWatch();
        }
      }, function (e) {
        note('cannot read running apps: ' + e.message);
        stopWatch();
      });
    } catch (e) {
      note('cannot read running apps: ' + String(e.message || e));
      stopWatch();
    }
  }, 1000);
}

// ---------- "TizenBrew" tile: open TizenBrew's menu without it autolaunching Home again ----------
// TizenBrew reads its autolaunch setting from this file every time its menu connects. For the
// TizenBrew tile the setting is cleared for a short while, then put back exactly as it was.
// A copy is kept in a second file so a power cut in that window cannot lose the setting.
var TB_CONFIG = '/home/owner/share/tizenbrewConfig.json';
var TB_SAVED = '/home/owner/share/tvhome-autolaunch.json';
var restoreTimer = null;

function readJson(path) {
  try { return JSON.parse(fs.readFileSync(path, 'utf8')); } catch (e) { return null; }
}
function writeTbConfig(cfg) {
  fs.writeFileSync(TB_CONFIG, JSON.stringify(cfg, null, 4));
}

function restoreAutolaunch(why) {
  if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null; }
  var saved = readJson(TB_SAVED);
  if (!saved || !saved.module) return;
  var cfg = readJson(TB_CONFIG);
  try { fs.unlinkSync(TB_SAVED); } catch (e) {}
  if (!cfg) return;
  // Only put it back if nobody changed it meanwhile and that module is still installed.
  if (cfg.autoLaunchModule) return note('autolaunch already set to ' + cfg.autoLaunchModule + '; left as is');
  var still = false, mods = cfg.modules || [];
  for (var i = 0; i < mods.length; i++) {
    var m = String(mods[i]);
    if (m === saved.module || m.indexOf(saved.module) !== -1 || saved.module.indexOf(m) !== -1) still = true;
  }
  if (!still) return note('autolaunch not restored: ' + saved.module + ' was removed');
  cfg.autoLaunchModule = saved.module;
  try {
    writeTbConfig(cfg);
    note('autolaunch restored (' + why + ')');
  } catch (e) {
    note('could not restore autolaunch: ' + e.message);
  }
}

function pauseAutolaunch(res) {
  var cfg = readJson(TB_CONFIG);
  if (!cfg) return json(res, 200, { ok: false, error: 'TizenBrew settings not found' });
  if (!cfg.autoLaunchModule) return json(res, 200, { ok: true, paused: false });
  try {
    fs.writeFileSync(TB_SAVED, JSON.stringify({ module: cfg.autoLaunchModule }));
    cfg.autoLaunchModule = '';
    writeTbConfig(cfg);
  } catch (e) {
    return json(res, 200, { ok: false, error: e.message });
  }
  note('autolaunch paused for the TizenBrew menu');
  if (restoreTimer) clearTimeout(restoreTimer);
  restoreTimer = setTimeout(function () { restoreAutolaunch('after 20 s'); }, 20000);
  json(res, 200, { ok: true, paused: true });
}

// A power cut while paused leaves the setting cleared: put it back whenever this helper starts.
restoreAutolaunch('helper start');

function launch(res, id, doWatch) {
  if (!hasTizen()) return json(res, 200, { ok: false, error: 'no tizen object in the service' });
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return json(res, 400, { ok: false, error: 'bad app id' });
  // Method 1: plain launch. Method 2 (if 1 fails): app control with the default operation,
  // which some store apps (YouTube's Cobalt builds) answer to when a plain launch does not.
  function viaAppControl(firstError) {
    try {
      var ctl = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, []);
      tizen.application.launchAppControl(ctl, id, function () {
        if (doWatch) watchApp([id], id);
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
      if (doWatch) watchApp([id], id);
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


// ---------- local remote-control service (TEST) ----------
// Samsung TVs run a remote-control service (ports 8001 / 8002) that phone remotes use. It opens
// store apps such as YouTube's Cobalt build, which ignore tizen.application.launch on 2017 TVs.
// Here the helper talks to it from inside the TV, so no Home Assistant is needed.
var RC_NAME = new Buffer('TV Home').toString('base64');

function restLaunch(appId, cb) {
  var req = http.request({ host: '127.0.0.1', port: 8001, method: 'POST',
    path: '/api/v2/applications/' + appId }, function (r) {
    var body = '';
    r.on('data', function (c) { body += c; });
    r.on('end', function () {
      cb(r.statusCode >= 200 && r.statusCode < 300 ? null : 'HTTP ' + r.statusCode + ' ' + body.slice(0, 80));
    });
  });
  req.setTimeout(4000, function () { req.abort(); });
  req.on('error', function (e) { cb(e.message); });
  req.end();
}

function wsFrame(text) {
  // Client-to-server text frame (masked), single fragment.
  var payload = new Buffer(text, 'utf8');
  var len = payload.length;
  var head;
  if (len < 126) {
    head = new Buffer(2);
    head[1] = 0x80 | len;
  } else {
    head = new Buffer(4);
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  }
  head[0] = 0x81;
  var mask = crypto.randomBytes(4);
  var masked = new Buffer(len);
  for (var i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([head, mask, masked]);
}

function wsLaunch(port, secure, appId, cb) {
  var done = false;
  function finish(err) {
    if (done) return;
    done = true;
    try { sock.destroy(); } catch (e) { /* closed */ }
    cb(err);
  }
  var opts = { host: '127.0.0.1', port: port };
  var sock = secure ? tls.connect({ host: '127.0.0.1', port: port, rejectUnauthorized: false })
                    : net.connect(opts);
  var key = crypto.randomBytes(16).toString('base64');
  var buf = new Buffer(0);
  var upgraded = false;
  sock.setTimeout(8000, function () { finish('timeout (no reply; the TV may be waiting for Allow)'); });
  sock.on('error', function (e) { finish(e.message); });
  sock.on(secure ? 'secureConnect' : 'connect', function () {
    sock.write('GET /api/v2/channels/samsung.remote.control?name=' + RC_NAME + ' HTTP/1.1\r\n' +
      'Host: 127.0.0.1:' + port + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
  });
  sock.on('data', function (chunk) {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      var end = buf.toString('binary').indexOf('\r\n\r\n');
      if (end < 0) return;
      var head = buf.slice(0, end).toString();
      if (!/^HTTP\/1\.1 101/.test(head)) return finish('handshake refused: ' + head.split('\r\n')[0]);
      upgraded = true;
      buf = buf.slice(end + 4);
    }
    var text = buf.toString('utf8');
    if (text.indexOf('ms.channel.connect') !== -1) {
      sock.write(wsFrame(JSON.stringify({ method: 'ms.channel.emit', params: {
        event: 'ed.apps.launch', to: 'host',
        data: { appId: appId, action_type: 'DEEP_LINK' } } })));
      setTimeout(function () { finish(null); }, 1500);
    } else if (text.indexOf('ms.channel.unauthorized') !== -1) {
      finish('unauthorized (TV denied this connection)');
    } else if (text.indexOf('notack') !== -1) {
      finish('notack (TV refused the connection)');
    }
  });
}

function localLaunch(res, appId, watchIds) {
  if (!/^[0-9A-Za-z._-]{1,64}$/.test(appId)) return json(res, 400, { ok: false, error: 'bad app id' });
  var results = [];
  var methods = [
    ['rest:8001', function (cb) { restLaunch(appId, cb); }],
    ['ws:8001', function (cb) { wsLaunch(8001, false, appId, cb); }],
    ['wss:8002', function (cb) { wsLaunch(8002, true, appId, cb); }]
  ];
  (function next(i) {
    if (i >= methods.length) return json(res, 200, { ok: false, results: results });
    methods[i][1](function (err) {
      results.push(methods[i][0] + ': ' + (err || 'sent'));
      if (!err) {
        if (watchIds.length) watchApp(watchIds, 'store app ' + appId);
        return json(res, 200, { ok: true, method: methods[i][0], results: results });
      }
      next(i + 1);
    });
  })(0);
}

var server = http.createServer(function (req, res) {
  var q = url.parse(req.url, true);
  try {
    if (q.pathname === '/pause-autolaunch') return pauseAutolaunch(res);
    if (q.pathname === '/ping') return json(res, 200, { ok: true, tizen: hasTizen(), version: VERSION, log: log });
    if (q.pathname === '/apps') return listApps(res);
    if (q.pathname === '/launch') return launch(res, String(q.query.id || ''), q.query.watch !== '0');
    if (q.pathname === '/icon') return icon(res, q.query.path);
    if (q.pathname === '/ha') return homeAssistant(res, String(q.query.action || ''));
    if (q.pathname === '/local-launch') {
      var w = String(q.query.watch || '').split(',').filter(function (x) { return /^[A-Za-z0-9._-]{1,128}$/.test(x); });
      return localLaunch(res, String(q.query.id || ''), w);
    }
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
