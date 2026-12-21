// TV Home page. ES5 only (2017 Tizen 3.0 browser). Talks to the helper service
// (service/service.js) on 127.0.0.1:8094, which opens apps and calls Home Assistant.
(function () {
  'use strict';

  var SERVICE = 'http://127.0.0.1:8094';
  var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, EXIT: 10182, INFO: 457 };

  // System helper entries that share an app's name but are not the app itself.
  var NOT_REAL = /(^org\.tizen\.)|cobalt-launcher|launcher$/i;

  // How to recognise each app in the TV's app list (by its display name).
  var MATCH = {
    youtube: function (n) { return /^youtube$/i.test(n); },
    hulu: function (n) { return /^hulu/i.test(n); },
    spotify: function (n) { return /spotify/i.test(n); }
  };

  var rows = [
    toArray(document.querySelectorAll('#apps .tile')),
    toArray(document.querySelectorAll('#controls .tile'))
  ];
  var pos = { r: 0, c: 0 };
  var appIds = {};   // key -> [candidate app ids, best first]
  var allApps = [];
  var serviceUp = false;
  var powerArmedUntil = 0;
  var toastTimer = null;

  function toArray(list) {
    var a = [];
    for (var i = 0; i < list.length; i++) a.push(list[i]);
    return a;
  }

  function get(path, timeout, cb) {
    var xhr = new XMLHttpRequest();
    var done = false;
    function finish(err, data) {
      if (done) return;
      done = true;
      cb(err, data);
    }
    xhr.open('GET', SERVICE + path, true);
    xhr.timeout = timeout;
    xhr.onload = function () {
      try { finish(null, JSON.parse(xhr.responseText)); } catch (e) { finish(e); }
    };
    xhr.onerror = function () { finish(new Error('network')); };
    xhr.ontimeout = function () { finish(new Error('timeout')); };
    xhr.send();
  }

  function toast(text, ms) {
    var el = document.getElementById('toast');
    el.textContent = text;
    el.className = 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = ''; }, ms || 2500);
  }

  // ---------- focus and navigation ----------
  function focus() {
    for (var r = 0; r < rows.length; r++) {
      for (var c = 0; c < rows[r].length; c++) {
        rows[r][c].className = rows[r][c].className.replace(/\s*\bfocus\b/g, '');
      }
    }
    rows[pos.r][pos.c].className += ' focus';
  }

  function centerX(el) {
    var b = el.getBoundingClientRect();
    return b.left + b.width / 2;
  }

  function moveRow(dir) {
    var nr = pos.r + dir;
    if (nr < 0 || nr >= rows.length) return;
    var x = centerX(rows[pos.r][pos.c]);
    var best = 0, bestD = Infinity;
    for (var i = 0; i < rows[nr].length; i++) {
      var d = Math.abs(centerX(rows[nr][i]) - x);
      if (d < bestD) { bestD = d; best = i; }
    }
    pos.r = nr;
    pos.c = best;
    focus();
  }

  function moveCol(dir) {
    var nc = pos.c + dir;
    if (nc < 0 || nc >= rows[pos.r].length) return;
    pos.c = nc;
    focus();
  }

  // ---------- actions ----------
  function openApp(key) {
    var ids = appIds[key];
    if (!serviceUp) return toast('Still starting, try again in a moment');
    if (!ids || !ids.length) return toast('That app is not installed');
    tryLaunch(ids, 0);
  }

  function tryLaunch(ids, i) {
    get('/launch?id=' + encodeURIComponent(ids[i]), 8000, function (err, r) {
      if (!err && r.ok) return;
      if (i + 1 < ids.length) return tryLaunch(ids, i + 1);
      toast('Could not open the app' + (r && r.error ? ': ' + r.error : ''), 5000);
    });
  }

  function showInfo() {
    var lines = [];
    for (var k in appIds) lines.push(k + ': ' + (appIds[k].join(', ') || 'none'));
    toast(lines.join('   |   ') || 'No apps read yet', 12000);
  }

  function homeAssistant(action, label) {
    if (!serviceUp) return toast('Still starting, try again in a moment');
    get('/ha?action=' + action, 8000, function (err, r) {
      if (err || !r.ok) {
        toast('Home Assistant did not respond' + (r && r.error ? ': ' + r.error : ''), 4000);
      } else if (label) {
        toast(label);
      }
    });
  }

  function select() {
    var el = rows[pos.r][pos.c];
    var app = el.getAttribute('data-app');
    var ha = el.getAttribute('data-ha');
    if (app) return openApp(app);
    if (ha === 'power') {
      var now = Date.now();
      if (now < powerArmedUntil) {
        powerArmedUntil = 0;
        el.className = el.className.replace(/\s*\barmed\b/g, '');
        return homeAssistant('power', 'Turning off');
      }
      powerArmedUntil = now + 3000;
      el.className += ' armed';
      toast('Press OK again to turn the TV off', 3000);
      setTimeout(function () {
        el.className = el.className.replace(/\s*\barmed\b/g, '');
      }, 3000);
      return;
    }
    if (ha === 'settings') return homeAssistant('settings');
    if (ha) return homeAssistant(ha, 'Switching to ' + el.textContent.replace(/^\s+|\s+$/g, ''));
  }

  document.addEventListener('keydown', function (e) {
    switch (e.keyCode) {
      case KEY.LEFT: moveCol(-1); break;
      case KEY.RIGHT: moveCol(1); break;
      case KEY.UP: moveRow(-1); break;
      case KEY.DOWN: moveRow(1); break;
      case KEY.ENTER: select(); break;
      case KEY.BACK: break; // stay on the home screen
      case KEY.INFO: showInfo(); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---------- apps ----------
  function rank(a) {
    // Lower is better: real store apps first, system helper entries last.
    var r = 0;
    if (NOT_REAL.test(a.id)) r += 10;
    if (!a.icon || /\/usr\/share\/|default/i.test(a.icon)) r += 1;
    return r;
  }

  function applyApps(list) {
    allApps = list;
    var tiles = rows[0];
    for (var t = 0; t < tiles.length; t++) {
      var key = tiles[t].getAttribute('data-app');
      var found = [];
      for (var i = 0; i < list.length; i++) {
        if (MATCH[key](list[i].name)) found.push(list[i]);
      }
      found.sort(function (a, b) { return rank(a) - rank(b); });
      var iconEl = tiles[t].querySelector('.icon');
      if (!found.length) {
        tiles[t].className += ' missing noicon';
        continue;
      }
      appIds[key] = [];
      for (var j = 0; j < found.length; j++) appIds[key].push(found[j].id);
      if (found[0].icon && rank(found[0]) === 0) {
        iconEl.style.backgroundImage = 'url("' + SERVICE + '/icon?path=' +
          encodeURIComponent(found[0].icon) + '")';
      } else {
        tiles[t].className += ' noicon';
      }
    }
  }

  function start(tries) {
    get('/ping', 2000, function (err) {
      if (err) {
        if (tries < 20) return setTimeout(function () { start(tries + 1); }, 750);
        return toast('Helper service did not start. Reopen Home from TizenBrew.', 8000);
      }
      serviceUp = true;
      get('/apps', 8000, function (err2, r) {
        if (err2 || !r.apps) return toast('Could not read the app list', 5000);
        applyApps(r.apps);
      });
    });
  }

  // ---------- clock ----------
  function clock() {
    var d = new Date();
    var h = d.getHours();
    var m = d.getMinutes();
    var ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    document.getElementById('clock').textContent = h + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
  }

  focus();
  clock();
  setInterval(clock, 15000);
  start(0);
})();
