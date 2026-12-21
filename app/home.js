// TV Home page. ES5 only (2017 Tizen 3.0 browser). Talks to the helper service
// (service/service.js) on 127.0.0.1:8094, which opens apps and calls Home Assistant.
(function () {
  'use strict';

  var VERSION = '1.13.0';
  var SERVICE = 'http://127.0.0.1:8113';   // must match service/service.js PORT
  // Tile logos. YouTube: Samsung's store icon, cropped to the play button in CSS.
  // Hulu and Spotify: transparent logos from the selfh.st icon set (CC BY 4.0), pinned to one
  // commit and served by jsDelivr, the same CDN TizenBrew loads this module from.
  var LOGOS = 'https://cdn.jsdelivr.net/gh/selfhst/icons@b50102c/png/';
  var STORE_ICON = {
    youtube: 'https://d1oxlq5h9kq8q5.cloudfront.net/tvstore/contents/111299001912/icon_198x198_20170921013733000.png',
    netflix: LOGOS + 'netflix.png',
    hulu: LOGOS + 'hulu.png',
    spotify: LOGOS + 'spotify.png'
  };
  var ICON_CLASS = { netflix: 'logo-netflix', youtube: 'ytframe', hulu: 'logo-hulu', spotify: 'logo-spotify' };
  var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, EXIT: 10182, INFO: 457 };

  // System helper entries that share an app's name but are not the app itself.
  // Known IDs tried after the ones found in the TV's app list (Samsung store builds).
  var KNOWN = { youtube: ['9Ur5IzDKqV.TizenYouTube'] };
  var NAMES = { netflix: 'Netflix', youtube: 'YouTube', hulu: 'Hulu', spotify: 'Spotify' };
  // Apps the TV accepts a launch for but never brings to the front (YouTube's Cobalt build on
  // 2017 TVs). These open through Home Assistant's Samsung integration instead.
  // YouTube opens through the TV's own remote-control service (no Home Assistant needed).
  var VIA_LOCAL = { youtube: '111299001912' };

  var NOT_REAL = /(^org\.tizen\.)|cobalt-launcher|launcher$/i;

  // How to recognise each app in the TV's app list (by its display name).
  var MATCH = {
    netflix: function (n) { return /^netflix/i.test(n); },
    youtube: function (n) { return /youtube/i.test(n) && !/(tv|kids|music|studio)/i.test(n); },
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
  var helperVersion = '?';
  var helperLog = [];
  var lastLaunch = [];   // recent launch attempts, for the diagnostics screen
  var diagOpen = false;
  // Auto-return: when an app opened from here is closed with Back, come back to this screen.
  // Turned off or on from the diagnostics screen (Up, then OK); remembered on this TV.
  var autoReturn = true;
  try { autoReturn = window.localStorage.getItem('tvhome.autoReturn') !== 'off'; } catch (e) {}
  function setAutoReturn(on) {
    autoReturn = on;
    try { window.localStorage.setItem('tvhome.autoReturn', on ? 'on' : 'off'); } catch (e) {}
  }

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
    if (nr < 0) return showDiag();   // Up from the app row opens diagnostics
    if (nr >= rows.length) return;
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
    var ids = appIds[key] || [];
    if (!serviceUp) return toast('Still starting, try again in a moment');
    if (VIA_LOCAL[key]) return localOpen(key, VIA_LOCAL[key]);
    if (!ids.length) return toast(NAMES[key] + ' is not installed');
    toast('Opening ' + NAMES[key] + ' (' + ids[0] + ')', 6000);
    tryLaunch(key, ids, 0, []);
  }

  function tryLaunch(key, ids, i, errors) {
    get('/launch?id=' + encodeURIComponent(ids[i]) + (autoReturn ? '' : '&watch=0'), 8000, function (err, r) {
      lastLaunch.unshift(ids[i] + ' -> ' + (err ? 'no answer: ' + err.message :
        (r.ok ? 'ok via ' + (r.method || 'launch') : r.error)));
      if (lastLaunch.length > 6) lastLaunch.length = 6;
      if (!err && r.ok) return;
      errors.push(ids[i] + ': ' + (err ? err.message : (r.error || 'failed')));
      if (i + 1 < ids.length) return tryLaunch(key, ids, i + 1, errors);
      toast('Could not open ' + NAMES[key] + '. Tried ' + errors.join('  /  '), 15000);
    });
  }

  function localOpen(key, storeId) {
    toast('Opening ' + NAMES[key] + '...', 20000);
    var watchIds = [];
    if (autoReturn) {
      for (var w = 0; w < (appIds[key] || []).length; w++) {
        if (!NOT_REAL.test(appIds[key][w])) watchIds.push(appIds[key][w]);
      }
    }
    var watch = watchIds.join(',');
    get('/local-launch?id=' + storeId + '&watch=' + encodeURIComponent(watch), 25000, function (err, r) {
      var line = err ? 'no answer: ' + err.message : (r.results || []).join('  /  ');
      lastLaunch.unshift(NAMES[key] + ' local -> ' + line);
      if (lastLaunch.length > 6) lastLaunch.length = 6;
      if (!err && r.ok) return toast('Opening ' + NAMES[key], 4000);
      toast('On-TV test failed: ' + line, 20000);
    });
  }

  function backToTizenBrew() {
    // Ask the helper to pause TizenBrew's autolaunch first, or its menu would open Home again.
    get('/pause-autolaunch', 3000, function (err, r) {
      if (err || !r.ok) toast('Tip: press Up a few times as TizenBrew opens', 5000);
      goBackToTizenBrew();
    });
  }

  function goBackToTizenBrew() {
    if (window.history.length > 1) {
      window.history.back();
      setTimeout(function () {
        toast('If this stays, press Home on the remote and open TizenBrew', 6000);
      }, 2500);
    } else {
      toast('Press Home on the remote and open TizenBrew', 6000);
    }
  }

  function showDiag() {
    get('/ping', 2000, function (e, p) {
      if (!e && p && p.log) helperLog = p.log;
      renderDiag();
    });
  }

  function renderDiag() {
    var out = ['DIAGNOSTICS   OK: turn auto-return ' + (autoReturn ? 'OFF' : 'ON') + '   any other key: close', '',
      'Auto-return to this screen after Back: ' + (autoReturn ? 'ON' : 'OFF'), '',
      'Page ' + VERSION + ', helper ' + helperVersion + ' on ' + SERVICE, '',
      'Matched:', '  netflix: ' + (appIds.netflix || []).join(', '),
      '  youtube: ' + (appIds.youtube || []).join(', '),
      '  hulu: ' + (appIds.hulu || []).join(', '),
      '  spotify: ' + (appIds.spotify || []).join(', '), '',
      'Last launches:'];
    for (var i = 0; i < lastLaunch.length; i++) out.push('  ' + lastLaunch[i]);
    if (!lastLaunch.length) out.push('  (none yet)');
    out.push('', 'Helper log:');
    for (var g = 0; g < helperLog.length; g++) out.push('  ' + helperLog[g]);
    if (!helperLog.length) out.push('  (empty)');
    out.push('', 'Apps on this TV (' + allApps.length + '):');
    for (var j = 0; j < allApps.length; j++) {
      var a = allApps[j];
      out.push('  ' + a.name + '  |  ' + a.id + (a.icon ? '  |  ' + a.icon : ''));
    }
    document.getElementById('diagText').textContent = out.join('\n');
    document.getElementById('diag').className = 'show';
    diagOpen = true;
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
    if (el.getAttribute('data-nav') === 'tizenbrew') return backToTizenBrew();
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
    if (diagOpen) {
      if (e.keyCode === KEY.ENTER) {
        setAutoReturn(!autoReturn);
        toast('Auto-return ' + (autoReturn ? 'on' : 'off'), 3000);
        renderDiag();
        e.preventDefault();
        return;
      }
      diagOpen = false;
      document.getElementById('diag').className = '';
      e.preventDefault();
      return;
    }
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
      if (STORE_ICON[key]) storeIcon(tiles[t], iconEl, STORE_ICON[key], ICON_CLASS[key]);
      if (!found.length) {
        appIds[key] = (KNOWN[key] || []).slice(0);
        tiles[t].className += appIds[key].length ? ' noicon' : ' missing noicon';
        continue;
      }
      appIds[key] = [];
      for (var j = 0; j < found.length; j++) appIds[key].push(found[j].id);
      // Order: real apps from the list, then known store IDs, then system helper entries.
      var real = [], helpers = [];
      for (var h = 0; h < appIds[key].length; h++) {
        (NOT_REAL.test(appIds[key][h]) ? helpers : real).push(appIds[key][h]);
      }
      var known = KNOWN[key] || [];
      for (var k = 0; k < known.length; k++) {
        if (real.indexOf(known[k]) === -1) real.push(known[k]);
      }
      appIds[key] = real.concat(helpers);
      if (STORE_ICON[key]) {
        // logo comes from storeIcon(); until it loads the tile shows its name
        if (!iconEl.style.backgroundImage) tiles[t].className += ' noicon';
      } else if (found[0].icon && rank(found[0]) === 0 && !VIA_LOCAL[key]) {
        iconEl.style.backgroundImage = 'url("' + SERVICE + '/icon?path=' +
          encodeURIComponent(found[0].icon) + '")';
      } else {
        tiles[t].className += ' noicon';
      }
    }
  }

  function storeIcon(tile, iconEl, src, cls) {
    var img = new Image();
    img.onload = function () {
      if (cls) iconEl.className += ' ' + cls;
      iconEl.style.backgroundImage = 'url("' + src + '")';
      tile.className = tile.className.replace(/\s*\b(noicon|missing)\b/g, '');
    };
    img.src = src;   // on error the tile keeps its text label
  }

  function start(tries) {
    get('/ping', 2000, function (err) {
      if (err) {
        if (tries < 20) return setTimeout(function () { start(tries + 1); }, 750);
        return toast('Helper service did not start. Reopen Home from TizenBrew.', 8000);
      }
      serviceUp = true;
      get('/ping', 2000, function (e2, p) {
        if (!e2 && p) helperVersion = p.version || 'unknown';
        if (!e2 && p && p.version !== VERSION) {
          toast('An older helper is still running (' + (p.version || 'before 1.5') + '). Unplug the TV for 30 seconds to finish updating.', 20000);
        }
      });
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
