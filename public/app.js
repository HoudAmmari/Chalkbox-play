/* Chalkbox Play front end. Plain JavaScript, no build step.
   Teacher: drop a game into the console -> settings (+ email) -> PIN screen.
   Student: PIN -> (first name) -> the game, running in a locked-down frame. */
(function () {
  "use strict";

  var FX = window.CBXFX, sfx = FX.sfx;
  var STORE_URL = "https://www.teacherspayteachers.com/store/chalkbox-games";
  var LOCAL = typeof window.__CBX_LOCAL_API__ === "function"; // true only in the single-file preview build
  var ASSET = window.__CBX_ASSETS__ || {};
  var LOGO = ASSET.logo || "/brand/logo-mark.svg";
  var app = document.getElementById("app");
  var toastEl = document.getElementById("toast");
  var state = { config: null, route: { name: "home" }, draft: null, reveal: "" };
  var teardown = [];

  // ---------- small helpers ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function $(sel, root) { return (root || app).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || app).querySelectorAll(sel)); }
  function pinHtml(pin, blank) {
    var d = function (c) { return "<i data-d>" + (blank ? "0" : esc(c)) + "</i>"; };
    return "<span>" + pin.slice(0, 3).split("").map(d).join("") + "</span><span>" + pin.slice(3).split("").map(d).join("") + "</span>";
  }
  function pinText(pin) { return pin.slice(0, 3) + " " + pin.slice(3); }
  function fmtSize(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB"; }
  function fmtUntil(ms) {
    return new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  function fmtLeft(ms) {
    var m = Math.max(0, Math.round((ms - Date.now()) / 60000));
    if (m < 60) return m + " min left";
    var h = Math.round(m / 60);
    return h < 48 ? h + " hours left" : Math.round(h / 24) + " days left";
  }
  function siteHost() { return LOCAL ? "your-site.netlify.app" : location.host; }
  function siteOrigin() { return LOCAL ? "https://your-site.netlify.app" : location.origin; }
  function joinUrl(pin) { return siteOrigin() + "/" + pin; }
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("on");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { toastEl.classList.remove("on"); }, 2600);
  }
  function copy(text, done) {
    var ok = function () { sfx.pop(); toast(done); };
    var fallback = function () {
      try {
        var ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        var worked = document.execCommand("copy");
        ta.remove();
        worked ? ok() : toast(text);
      } catch (e) { toast(text); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  }
  var ls = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked: carry on */ } }
  };
  var ss = {
    get: function (k) { try { var v = sessionStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* fine */ } }
  };
  // The games this device is the teacher for. The host key never leaves this browser except in the teacher link.
  var hosted = {
    all: function () { return ls.get("cbx.hosted", []).filter(function (g) { return g && g.expiresAt > Date.now(); }); },
    find: function (pin) { return hosted.all().filter(function (g) { return g.pin === pin; })[0] || null; },
    add: function (g) {
      var list = hosted.all().filter(function (x) { return x.pin !== g.pin; });
      list.unshift(g);
      ls.set("cbx.hosted", list.slice(0, 30));
    },
    patch: function (pin, change) {
      ls.set("cbx.hosted", hosted.all().map(function (g) { return g.pin === pin ? Object.assign({}, g, change) : g; }));
    },
    remove: function (pin) { ls.set("cbx.hosted", hosted.all().filter(function (g) { return g.pin !== pin; })); }
  };

  function ApiProblem(status, code, message) { this.status = status; this.code = code; this.message = message; }
  function api(method, path, opts) {
    opts = opts || {};
    var headers = {};
    var body;
    if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
    else if (opts.body) { headers["content-type"] = "application/octet-stream"; body = opts.body; }
    if (opts.hostKey) headers["x-host-key"] = opts.hostKey;
    if (opts.adminKey) headers["x-admin-key"] = opts.adminKey;
    var init = { method: method, headers: headers, body: body };
    var send = LOCAL
      ? window.__CBX_LOCAL_API__(new Request("https://preview.local/api" + path, init))
      : fetch("/api" + path, init);
    return send.then(function (res) {
      if (opts.bytes && res.ok) return res.arrayBuffer().then(function (b) { return new Uint8Array(b); });
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.ok && data) return data;
        var e = (data && data.error) || {};
        throw new ApiProblem(res.status, e.code || "server",
          e.message || (res.status === 404 ? "Hosting isn't switched on for this site yet." : "Something went wrong. Try again."));
      });
    }, function () {
      throw new ApiProblem(0, "network", "We couldn't reach the site. Check the internet connection and try again.");
    });
  }
  // Students never need the settings or the QR/zip helpers, so those load only when a teacher does something.
  var configP = null;
  function ensureConfig() {
    if (!configP) configP = api("GET", "/config").then(function (c) { state.config = c; return c; }, function (e) { configP = null; throw e; });
    return configP;
  }
  var loading = {};
  function need(globalName, src) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    if (!loading[src]) {
      loading[src] = new Promise(function (res, rej) {
        var s = document.createElement("script");
        s.src = src;
        s.onload = function () { res(window[globalName]); };
        s.onerror = function () { delete loading[src]; rej(new Error("load")); };
        document.head.appendChild(s);
      });
    }
    return loading[src];
  }
  // Games are sent gzip-compressed: about half the bytes, so half the hosting bandwidth.
  function throughStream(bytes, Kind) { return new Response(new Blob([bytes]).stream().pipeThrough(new Kind("gzip"))).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }
  function gzip(bytes) {
    if (window.CompressionStream) { try { return throughStream(bytes, window.CompressionStream); } catch (e) { /* fall through */ } }
    return need("fflate", "/vendor/fflate.js").then(function (f) { return f.gzipSync(bytes); });
  }
  function gunzip(bytes) {
    if (window.DecompressionStream) { try { return throughStream(bytes, window.DecompressionStream); } catch (e) { /* fall through */ } }
    return need("fflate", "/vendor/fflate.js").then(function (f) { return f.gunzipSync(bytes); });
  }

  // ---------- routing ----------
  function parse(loc) {
    var path = loc.pathname.replace(/\/+$/, "") || "/";
    var q = new URLSearchParams(loc.search);
    var m;
    if (path === "/admin") return { name: "admin" };
    if ((m = /^\/host\/(\d{6})$/.exec(path))) return { name: "host", pin: m[1] };
    if ((m = /^\/(?:p\/)?(\d{6})$/.exec(path))) return { name: "join", pin: m[1], board: q.has("board") };
    if (/^\d{6}$/.test(q.get("pin") || "")) return { name: "join", pin: q.get("pin") };
    return { name: "home" };
  }
  function urlFor(r) {
    if (r.name === "admin") return "/admin";
    if (r.name === "host") return "/host/" + r.pin;
    if (r.name === "join") return "/p/" + r.pin + (r.board ? "?board=1" : "");
    return "/";
  }
  // Screens morph into each other where the browser supports it (the console glides, the game screen grows).
  function swap(fn) {
    if (document.startViewTransition && !FX.reduced()) {
      try { document.startViewTransition(fn); return; } catch (e) { /* fall through */ }
    }
    fn();
  }
  function go(route, replace) {
    state.route = route;
    if (!LOCAL) { try { history[replace ? "replaceState" : "pushState"]({}, "", urlFor(route)); } catch (e) { /* file:// etc. */ } }
    swap(function () { render(); window.scrollTo(0, 0); });
  }
  function mount(html) {
    teardown.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } });
    teardown = [];
    app.innerHTML = html;
  }
  function render() {
    var r = state.route;
    if (r.name === "admin") return viewAdmin();
    if (r.name === "host") return viewHost(r.pin);
    if (r.name === "join") return viewJoin(r.pin, !!r.board);
    return viewHome();
  }

  // ---------- shared chrome ----------
  function soundBtn() {
    var on = !sfx.isMuted();
    return '<button type="button" class="snd" data-act="sound" aria-pressed="' + on + '" aria-label="Sound ' + (on ? "on" : "off") + '" title="Sound ' + (on ? "on" : "off") + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z" fill="currentColor"/>' +
      (on ? '<path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.5a8 8 0 0 1 0 11"/>' : '<path d="M16 9.5l5 5M21 9.5l-5 5"/>') + "</svg></button>";
  }
  function header() {
    return '<header class="wrap top">' +
      '<a class="brand" href="/" data-nav="home"><img src="' + LOGO + '" alt="" width="44" height="44">' +
      '<span class="brand-name">Chalkbox Games</span><span class="brand-tag">Play</span></a>' +
      '<div class="top-right">' + soundBtn() +
      '<a class="top-link" href="' + STORE_URL + '" target="_blank" rel="noopener" aria-label="More games on TPT (opens in a new tab)">' +
      '<span class="long">More games on </span>TPT ↗</a></div></header>';
  }
  function footer() {
    var c = state.config && state.config.contact;
    return '<div class="tray" aria-hidden="true"></div><footer class="foot"><div class="wrap">' +
      "<p>Hosted games close by themselves when their time is up. Students are never asked for an email, and first names are deleted with the game." +
      (c ? " Questions, or want your email removed? Write to " + esc(c) + "." : "") + "</p>" +
      '<p><a href="' + STORE_URL + '" target="_blank" rel="noopener">Follow Chalkbox Games on TPT ↗</a></p></div></footer>';
  }
  function previewNote() {
    return LOCAL ? '<div class="preview-note">Preview: games you host here stay on this device. <button type="button" class="link" style="color:inherit" data-nav="admin">See the owner\'s email list</button></div>' : "";
  }
  function scr(title, sub, cls) {
    return '<div class="scr ' + (cls || "") + '"><b>' + title + "</b>" + (sub ? "<small>" + sub + "</small>" : "") + "</div>";
  }
  function pinForm(label, value) {
    var slots = "";
    for (var i = 0; i < 6; i++) slots += '<span class="pin-slot" style="--i:' + i + '" aria-hidden="true"></span>';
    return '<form class="pin-form" data-form="pin" novalidate>' +
      '<label class="door-lead" for="pin">' + label + "</label>" +
      '<div style="margin-top:16px"><div class="pin-field">' + slots +
      '<input id="pin" name="pin" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" value="' + esc(value || "") + '" aria-describedby="pin-error"></div></div>' +
      '<div class="pin-actions"><button class="btn btn-arcade" type="submit">Join</button></div>' +
      '<p class="form-error" id="pin-error" role="alert"></p></form>';
  }
  // Each digit plays the next note of a scale; the sixth one sends you in.
  function bindPinForm(root) {
    var form = $('[data-form="pin"]', root);
    if (!form) return;
    var input = $("input", form), field = $(".pin-field", form), slots = $all(".pin-slot", form), error = $(".form-error", form);
    var shown = input.value.length, auto = null;
    function paint() {
      var v = input.value.replace(/\D/g, "").slice(0, 6);
      if (v !== input.value) input.value = v;
      slots.forEach(function (s, i) { s.textContent = v[i] || ""; s.classList.toggle("is-next", i === v.length); });
      return v;
    }
    function submit() {
      clearTimeout(auto);
      if (input.value.length !== 6) { sfx.error(); error.textContent = "A PIN has 6 digits. Check the board and try again."; input.focus(); return; }
      sfx.join();
      go({ name: "join", pin: input.value });
    }
    input.addEventListener("input", function () {
      error.textContent = "";
      var v = paint();
      if (v.length > shown) {
        sfx.blip(v.length - 1);
        var s = slots[v.length - 1];
        s.classList.remove("pop"); void s.offsetWidth; s.classList.add("pop");
      } else if (v.length < shown) sfx.back();
      shown = v.length;
      clearTimeout(auto);
      field.classList.toggle("is-full", v.length === 6);
      if (v.length === 6) auto = setTimeout(submit, FX.reduced() ? 150 : 650);
    });
    paint();
    form.addEventListener("submit", function (e) { e.preventDefault(); submit(); });
    teardown.push(function () { clearTimeout(auto); });
  }
  function fillQr(root, text) {
    need("qrcode", "/vendor/qrcode.js").then(function (make) {
      var qr = make(0, "M");
      qr.addData(text);
      qr.make();
      var svg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
      $all("[data-qr]", root).forEach(function (el) { el.innerHTML = svg; });
    }).catch(function () { /* the PIN still works without the QR code */ });
  }

  // ---------- reading a dropped game ----------
  function Problem(message) { this.userMessage = message; }
  // Pick the two most-used vivid colours from the game's own code, so the cartridge matches the game.
  function paletteOf(text) {
    var counts = {}, re = /#([0-9a-f]{6})\b/gi, m, n = 0;
    var sample = text.length > 700000 ? text.slice(0, 700000) : text;
    while ((m = re.exec(sample)) && n++ < 6000) { var h = m[1].toLowerCase(); counts[h] = (counts[h] || 0) + 1; }
    var list = Object.keys(counts).map(function (hex) {
      var r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
      var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
      var s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      var hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return { hex: "#" + hex, s: s, l: l, hue: hue * 60, score: counts[hex] * (0.4 + s) };
    }).filter(function (c) { return c.s > 0.42 && c.l > 0.4 && c.l < 0.8; }).sort(function (a, b) { return b.score - a.score; });
    if (!list.length) return ["#ffd21f", "#ff9db0"];
    var first = list[0];
    var second = list.filter(function (c) { var dh = Math.abs(c.hue - first.hue); return Math.min(dh, 360 - dh) > 45; })[0] || list[1] || first;
    return [first.hex, second.hex];
  }
  function analyse(name, bytes) {
    var cfg = state.config;
    if (bytes.length > cfg.maxBytes) throw new Problem("That file is " + fmtSize(bytes.length) + ". The most this site can host is " + Math.round(cfg.maxBytes / 1048576) + " MB.");
    var text = new TextDecoder().decode(bytes);
    var head = text.slice(0, 4000).toLowerCase();
    if (head.indexOf("<!doctype html") < 0 && head.indexOf("<html") < 0) {
      throw new Problem("That isn't a game file. Use the .html file from your Chalkbox download, or the whole .zip.");
    }
    if (cfg.marker && text.toLowerCase().indexOf(cfg.marker) < 0) {
      throw new Problem("This doesn't look like a Chalkbox game. Only games from the Chalkbox Games store can be hosted here.");
    }
    var m = /<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(text.slice(0, 200000));
    var ta = document.createElement("textarea");
    ta.innerHTML = m ? m[1] : "";
    var title = ta.value.replace(/\s+/g, " ").trim().slice(0, 80) || name.replace(/\.[a-z0-9]+$/i, "");
    return { name: name, bytes: bytes, text: text, title: title, colors: paletteOf(text) };
  }
  // Accepts the .html game, or the .zip from TPT with the game inside. Resolves to a game, or { pick } when a zip holds several.
  function readFile(file) {
    if (file.size > 120 * 1048576) return Promise.reject(new Problem("That file is very large. Unzip it and drop just the game's .html file."));
    return file.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf);
      if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return analyse(file.name || "game.html", bytes);
      return need("fflate", "/vendor/fflate.js").then(function (fflate) {
        var found;
        try {
          found = fflate.unzipSync(bytes, { filter: function (f) { return /\.html?$/i.test(f.name) && !/(^|\/)(__MACOSX\/|\.)/.test(f.name); } });
        } catch (e) { throw new Problem("We couldn't open that zip. Unzip it and drop the game's .html file."); }
        var names = Object.keys(found).filter(function (n) { return found[n].length > 0; });
        if (!names.length) throw new Problem("We couldn't find a game inside that zip. Look for the .html file in your download.");
        if (names.length > 1) return { pick: names.map(function (n) { return { name: n.split("/").pop(), bytes: found[n] }; }) };
        return analyse(names[0].split("/").pop(), found[names[0]]);
      });
    });
  }

  // ---------- home ----------
  function viewHome() {
    var mine = hosted.all();
    var shelf = !mine.length ? "" :
      '<section class="wrap shelf" aria-labelledby="shelf-h"><h2 id="shelf-h" class="display">Games you are hosting</h2><ul class="shelf-list">' +
      mine.map(function (g) {
        var c = g.colors || [];
        return '<li class="game-card"><h3><span class="chip-cart" style="--g1:' + esc(c[0] || "#ffd21f") + ";--g2:" + esc(c[1] || "#ff9db0") + '"></span>' + esc(g.title || "Chalkbox game") + '</h3><p class="pin">' + esc(pinText(g.pin)) + "</p>" +
          '<p class="when">Open until ' + esc(fmtUntil(g.expiresAt)) + '</p><a class="btn btn-chalk btn-small" href="/host/' + g.pin + '" data-nav="host" data-pin="' + g.pin + '">Manage</a></li>';
      }).join("") + "</ul></section>";

    mount(previewNote() + header() +
      '<main><h1 class="vh">Chalkbox Play</h1><div class="wrap doors">' +
      '<section class="door" aria-labelledby="play-h"><h2 id="play-h" class="display chalk">Play a game</h2>' +
      pinForm("Type the 6-digit PIN from your teacher.") + "</section>" +
      '<section class="door" aria-labelledby="host-h"><h2 id="host-h" class="display chalk">Host your game</h2>' +
      '<p class="door-lead">Teachers: put the Chalkbox game you bought in the console and your class plays it with a PIN.</p>' +
      '<div class="drop" data-drop><svg class="drop-outline" aria-hidden="true"><rect width="100%" height="100%" rx="26"/></svg>' +
      '<div data-deck-wrap aria-hidden="true">' + FX.deckHtml({ screen: attract() }) + "</div>" +
      '<p class="drop-text" role="status" data-say>Drop your game file on the console: the .html file, or the .zip you downloaded from TPT.</p>' +
      '<div class="pick-list" data-picks hidden></div>' +
      '<button type="button" class="btn btn-chalk" data-act="pick">Choose a file</button>' +
      '<input type="file" class="vh" data-file accept=".html,.htm,.zip,text/html,application/zip" tabindex="-1" aria-label="Game file"></div>' +
      '<p class="form-error" role="alert" data-host-error></p>' +
      '<p class="aside">No game yet? <button type="button" class="link" data-act="sample">Try it with our sample game</button>, or ' +
      '<a href="' + STORE_URL + '" target="_blank" rel="noopener">find one in our TPT store ↗</a></p></section></div>' +
      shelf +
      '<section class="wrap how" aria-labelledby="how-h"><h2 id="how-h" class="display">How hosting works</h2><ol class="steps">' +
      "<li><div><strong>Buy a Chalkbox game on TPT</strong><span>Each game is one file that runs in any browser.</span></div></li>" +
      "<li><div><strong>Drop it in and get a PIN</strong><span>Choose how long it stays open: a lesson, a day, a week or a month.</span></div></li>" +
      "<li><div><strong>Students type the PIN and play</strong><span>On Chromebooks, tablets, laptops or the classroom board.</span></div></li></ol>" +
      '<ul class="ticks"><li>No student logins</li><li>Nothing to install</li><li>No ads, no tracking</li></ul></section></main>' +
      footer());

    bindPinForm();
    var drop = $("[data-drop]"), fileInput = $("[data-file]"), say = $("[data-say]"), err = $("[data-host-error]"), picks = $("[data-picks]");
    var deck = FX.Deck($("[data-deck]"));
    var idleText = say.textContent, busy = false, depth = 0, restore = null;
    function attract() { return '<div class="scr"><i class="up"></i><b>Insert game</b></div>'; }
    function reset() { busy = false; deck.state("idle").label("Your game", ["#ffd21f", "#ff9db0"]).screen(attract()); say.textContent = idleText; }

    // The whole show: read the file, dress the cartridge, slide it in, power on, play the real game on the screen.
    function run(source, label) {
      if (busy) return;
      busy = true;
      clearTimeout(restore);
      err.textContent = ""; picks.hidden = true;
      deck.state("busy").label(label, null).screen(scr("Reading", "", "dots"));
      say.textContent = "Reading your file…";
      ensureConfig().then(source).then(function (game) {
        if (game.pick) return choose(game.pick);
        return accept(game);
      }).catch(function (e) {
        var msg = e && e.userMessage ? e.userMessage : e && e.code === "network" ? e.message : e instanceof ApiProblem ? "Hosting isn't switched on for this site yet. If this is your site: deploy it from Git or with the Netlify CLI (see the README)." : "We couldn't read that file. Try the .html file from your Chalkbox download.";
        deck.insert().then(function () { deck.screen(scr("Can't use that file", "", "scr-error")); return deck.eject(); }).then(function () {
          err.textContent = msg;
          say.textContent = idleText;
          busy = false;
          restore = setTimeout(function () { if (!busy) reset(); }, 3200);
        });
      });
    }
    function accept(game) {
      deck.label(game.title, game.colors);
      say.textContent = "Found it: " + game.title;
      return FX.wait(300).then(deck.insert).then(deck.powerOn).then(function () {
        teardown.push(deck.preview(withSaveShim(game.text, {}, "preview")));
        sfx.ready();
        deck.sparkle();
        return FX.wait(1100);
      }).then(function () {
        state.draft = game;
        swap(function () { viewSetup(); window.scrollTo(0, 0); });
      });
    }
    function choose(list) {
      busy = false;
      deck.state("idle").screen(scr("Which one?", list.length + " games in that zip"));
      say.textContent = "That zip has more than one game file. Choose the one to host.";
      picks.hidden = false;
      picks.innerHTML = list.map(function (g, i) { return '<button type="button" class="btn btn-chalk btn-small" data-i="' + i + '">' + esc(g.name) + " (" + fmtSize(g.bytes.length) + ")</button>"; }).join("");
      $all("[data-i]", picks).forEach(function (b) {
        b.addEventListener("click", function () {
          var g = list[Number(b.getAttribute("data-i"))];
          sfx.pick();
          run(function () { return analyse(g.name, g.bytes); }, g.name);
        });
      });
    }

    var pick = function () { if (!busy) { sfx.pick(); fileInput.click(); } };
    $('[data-act="pick"]').addEventListener("click", pick);
    $("[data-deck-wrap]").addEventListener("click", pick);
    fileInput.addEventListener("change", function () {
      var f = fileInput.files[0];
      fileInput.value = "";
      if (f) run(function () { return readFile(f); }, f.name);
    });
    $('[data-act="sample"]').addEventListener("click", function () {
      sfx.pick();
      run(function () {
        var get = ASSET.sample != null
          ? Promise.resolve(new TextEncoder().encode(ASSET.sample))
          : fetch("/sample/chalk-sums-sample.html").then(function (r) { if (!r.ok) throw new Problem("We couldn't load the sample game. Try again."); return r.arrayBuffer(); }).then(function (b) { return new Uint8Array(b); });
        return get.then(function (bytes) { return analyse("chalk-sums-sample.html", bytes); });
      }, "Sample game");
    });

    var hasFiles = function (e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], "Files") >= 0; };
    var onEnter = function (e) {
      if (!hasFiles(e) || busy) return;
      e.preventDefault();
      if (!depth++) { drop.classList.add("is-over"); deck.state("over").screen(scr("Drop it in!", "")); sfx.hover(); ensureConfig().catch(function () {}); }
    };
    var onOver = function (e) { if (hasFiles(e)) e.preventDefault(); };
    var onLeave = function () { depth = Math.max(0, depth - 1); if (!depth && !busy) { drop.classList.remove("is-over"); deck.state("idle").screen(attract()); } };
    var onDrop = function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; drop.classList.remove("is-over");
      var f = e.dataTransfer.files[0];
      if (f) run(function () { return readFile(f); }, f.name);
    };
    window.addEventListener("dragenter", onEnter); window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave); window.addEventListener("drop", onDrop);
    teardown.push(function () {
      clearTimeout(restore);
      window.removeEventListener("dragenter", onEnter); window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave); window.removeEventListener("drop", onDrop);
    });
  }

  // ---------- teacher: settings (and email), then upload ----------
  function viewSetup(error) {
    var d = state.draft, cfg = state.config;
    if (!d || !cfg) return go({ name: "home" });
    var times = [[2, "2 hours", "One lesson"], [24, "1 day", "Today's classes"], [168, "7 days", "This week"], [720, "30 days", "A whole unit"]]
      .filter(function (t) { return t[0] <= cfg.maxHours; });
    var mode = cfg.emailMode, savedEmail = ls.get("cbx.email", "");
    var emailBlock = mode === "off" ? "" :
      '<fieldset><legend>Your email' + (mode === "optional" ? " (optional)" : "") + '</legend><label class="vh" for="email">Your email</label>' +
      '<input class="text-input" style="max-width:420px" id="email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="you@school.org" value="' + esc(savedEmail) + '">' +
      (mode === "required"
        ? '<p class="field-note">Hosting is free for teachers on the Chalkbox Games email list. You\'ll get new games, freebies and classroom ideas, and you can unsubscribe any time. Students are never asked for an email.</p>'
        : '<label class="check" style="margin-top:12px"><input type="checkbox" name="subscribe"><span>Email me new Chalkbox games and freebies<small>Unsubscribe any time. Students are never asked for an email.</small></span></label>') +
      "</fieldset>";

    mount(header() + '<main class="wrap page"><p class="back"><button type="button" class="link" data-act="home">Choose a different game</button></p>' +
      '<div class="setup"><div class="setup-deck"><div aria-hidden="true">' + FX.deckHtml({ state: "on", title: d.title, colors: d.colors }) + "</div>" +
      '<p class="found" role="status" data-say>' + esc(d.title) + "<span>Chalkbox game found, " + fmtSize(d.bytes.length) + "</span></p></div>" +
      '<div><h1 class="display chalk">Set up your game</h1>' +
      '<form data-form="setup" novalidate>' +
      '<fieldset><legend>How long should it stay open?</legend><div class="choices">' +
      times.map(function (t) {
        return '<label class="choice"><input type="radio" name="hours" value="' + t[0] + '"' + (t[0] === 24 || times.length === 1 ? " checked" : "") + "><span>" + t[1] + "<small>" + t[2] + "</small></span></label>";
      }).join("") + "</div></fieldset>" +
      '<fieldset><legend>The PIN</legend><div class="choices">' +
      '<label class="choice"><input type="radio" name="pinmode" value="auto" checked><span>Pick one for me<small>A random 6-digit PIN</small></span></label>' +
      '<label class="choice"><input type="radio" name="pinmode" value="own"><span>I\'ll choose my own<small>Any 6 digits that are free</small></span></label></div>' +
      '<div class="reveal" data-own hidden><label class="vh" for="ownpin">Your PIN</label><input class="text-input pin-input" id="ownpin" name="ownpin" inputmode="numeric" maxlength="6" placeholder="6 digits" autocomplete="off"></div></fieldset>' +
      (cfg.requireCode ? '<fieldset><legend>Hosting code</legend><label class="vh" for="code">Hosting code</label><input class="text-input" id="code" name="code" autocomplete="off" placeholder="From your START_HERE file"><p class="field-note">It\'s in the START_HERE file that came with your game.</p></fieldset>' : "") +
      emailBlock +
      '<label class="check" style="margin-top:26px"><input type="checkbox" name="names"><span>Ask students for a first name<small>You\'ll see who has joined. Names are deleted when the game closes.</small></span></label>' +
      '<label class="check"><input type="checkbox" name="agree"><span>I bought this game and I\'m sharing it with my own students<small>Your purchase covers your own classes.</small></span></label>' +
      '<p class="form-error" role="alert" data-setup-error>' + esc(error || "") + "</p>" +
      '<div class="submit-row"><button class="btn btn-arcade" type="submit">Host this game</button></div></form></div></div></main>' + footer());

    var deck = FX.Deck($("[data-deck]"));
    var showPreview = function () { teardown.push(deck.preview(withSaveShim(d.text, {}, "preview"))); };
    showPreview();
    var form = $('[data-form="setup"]'), own = $("[data-own]"), err = $("[data-setup-error]");
    $all('input[name="pinmode"]').forEach(function (r) {
      r.addEventListener("change", function () { sfx.pick(); own.hidden = form.pinmode.value !== "own"; if (!own.hidden) form.ownpin.focus(); });
    });
    $all('input[name="hours"], input[type="checkbox"]', form).forEach(function (r) { r.addEventListener("change", function () { sfx.pick(); }); });
    form.ownpin.addEventListener("input", function () { form.ownpin.value = form.ownpin.value.replace(/\D/g, "").slice(0, 6); });
    $('[data-act="home"]').addEventListener("click", function () { state.draft = null; go({ name: "home" }); });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var stop = function (msg, field) { sfx.error(); err.textContent = msg; if (field) field.focus(); };
      var pin = form.pinmode.value === "own" ? form.ownpin.value : "";
      if (form.pinmode.value === "own" && pin.length !== 6) return stop("Your PIN needs exactly 6 digits.", form.ownpin);
      if (cfg.requireCode && !form.code.value.trim()) return stop("Type the hosting code from your START_HERE file.", form.code);
      var email = mode === "off" ? "" : form.email.value.trim();
      var looksRight = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email);
      if (mode === "required" && !looksRight) return stop("Type your email address to host your game.", form.email);
      if (mode === "optional" && email && !looksRight) return stop("That email address doesn't look right.", form.email);
      if (!form.agree.checked) return stop("Tick the last box to confirm this is your purchased game.", form.agree);
      if (email) ls.set("cbx.email", email);
      err.textContent = "";
      form.setAttribute("aria-busy", "true");
      upload(deck, {
        hours: Number(form.hours.value), pin: pin, askNames: form.names.checked, code: cfg.requireCode ? form.code.value : "",
        email: email, subscribe: mode === "optional" ? !!(form.subscribe && form.subscribe.checked) : undefined
      }, function (message) {
        form.removeAttribute("aria-busy");
        stop(message);
        showPreview();
      });
    });
  }

  function upload(deck, opts, onFail) {
    var d = state.draft, made, packed;
    var say = $("[data-say]");
    deck.el.classList.add("is-working");
    deck.screen('<div class="scr"><b>Sending</b><div class="bar"><i></i></div><small data-step>Packing your game</small></div>');
    var set = function (pct, text) {
      var bar = $(".bar i", deck.el), step = $("[data-step]", deck.el);
      if (bar) bar.style.width = pct + "%";
      if (step) step.textContent = text;
      if (say) say.textContent = text;
    };
    gzip(d.bytes).then(function (gz) {
      packed = gz;
      return api("POST", "/games", { json: {
        fileName: d.name, size: gz.length, rawSize: d.bytes.length, enc: "gzip", hours: opts.hours, pin: opts.pin || undefined,
        askNames: opts.askNames, code: opts.code || undefined, email: opts.email || undefined, subscribe: opts.subscribe, colors: d.colors, agree: true
      } });
    }).then(function (res) {
      made = res;
      var i = 0;
      var next = function (tries) {
        if (i >= made.chunks) return Promise.resolve();
        set(8 + (i / made.chunks) * 80, made.chunks > 1 ? "Sending part " + (i + 1) + " of " + made.chunks : "Sending your game");
        var part = packed.slice(i * made.chunkBytes, (i + 1) * made.chunkBytes);
        return api("PUT", "/games/" + made.pin + "/chunks/" + i, { body: part, hostKey: made.hostKey }).then(function () {
          i++; return next(0);
        }, function (e) {
          if (e.code === "network" && tries < 2) return next(tries + 1);
          throw e;
        });
      };
      return next(0);
    }).then(function () {
      set(92, "Checking the game");
      return api("POST", "/games/" + made.pin + "/publish", { hostKey: made.hostKey });
    }).then(function (live) {
      set(100, "Your PIN is ready");
      hosted.add({ pin: made.pin, hostKey: made.hostKey, title: live.title, expiresAt: live.expiresAt, colors: d.colors });
      state.draft = null;
      state.reveal = made.pin;
      deck.el.classList.remove("is-working");
      deck.screen(scr("PIN ready!", "", "scr-good"));
      sfx.found();
      return FX.wait(450);
    }).then(function () { go({ name: "host", pin: made.pin }); })
      .catch(function (e) { deck.el.classList.remove("is-working"); onFail(e && e.message ? e.message : "That didn't work. Try again."); });
  }

  // ---------- teacher: the PIN screen ----------
  function viewHost(pin) {
    var mine = hosted.find(pin);
    if (!mine) {
      mount(header() + '<main class="wrap page"><div class="panel"><h1 class="display chalk">This device isn\'t the teacher</h1>' +
        '<p class="panel-lead">Game ' + esc(pinText(pin)) + " is managed from the browser that hosted it. Open your private teacher link, or host the game again.</p>" +
        '<div class="submit-row"><a class="btn btn-arcade" href="/" data-nav="home">Back to the start</a></div></div></main>' + footer());
      return;
    }
    var url = joinUrl(pin), reveal = state.reveal === pin, c = mine.colors || [];
    state.reveal = "";
    mount(previewNote() + header() + '<main class="wrap page" data-host>' +
      '<div class="host-head"><h1 class="display"><span class="chip-cart" style="--g1:' + esc(c[0] || "#ffd21f") + ";--g2:" + esc(c[1] || "#ff9db0") + '"></span><span data-slot="title">' + esc(mine.title || "Your game") + '</span></h1><span class="status" data-slot="status">Live</span></div>' +
      '<section class="pinboard" data-live><div><p class="pinboard-say">Students go to <b>' + esc(siteHost()) + "</b> and type this PIN</p>" +
      '<p class="display chalk bigpin' + (reveal ? " is-rolling" : "") + '" data-bigpin aria-label="PIN ' + esc(pin.split("").join(" ")) + '">' + pinHtml(pin, reveal) + "</p>" +
      '<div class="pin-tools"><button type="button" class="btn btn-arcade" data-act="board">Show on the board</button>' +
      '<button type="button" class="btn btn-chalk" data-act="copy">Copy the link</button>' +
      '<button type="button" class="btn btn-chalk" data-act="playhere">Play it here</button></div></div>' +
      '<div class="qr"><div data-qr></div><p>Scan to join</p></div></section>' +
      '<section class="host-grid" data-live><div><h2 class="display">Students joined</h2><p class="display count" data-slot="count">0</p>' +
      '<ul class="names" data-slot="names"></ul><p class="muted" data-slot="names-note"></p></div>' +
      '<div><h2 class="display">Open until</h2><p data-slot="until" style="font-weight:900">' + esc(fmtUntil(mine.expiresAt)) + '</p><p class="muted" data-slot="left">' + esc(fmtLeft(mine.expiresAt)) + "</p>" +
      '<div class="host-actions"><button type="button" class="btn btn-chalk btn-small" data-act="extend" data-hours="24">Add a day</button>' +
      '<button type="button" class="btn btn-chalk btn-small" data-act="extend" data-hours="168">Add a week</button>' +
      '<button type="button" class="btn btn-chalk btn-small btn-danger" data-act="end">End the game now</button></div>' +
      '<div class="confirm" data-confirm hidden><p>End the game? The PIN stops working and the game is removed.</p><div class="host-actions" style="margin:0">' +
      '<button type="button" class="btn btn-chalk btn-small btn-danger" data-act="end-yes">Yes, end it</button><button type="button" class="btn btn-chalk btn-small" data-act="end-no">Keep it open</button></div></div>' +
      '<p class="muted" style="margin-top:18px">Need to manage this from another device? <button type="button" class="link" data-act="teacherlink">Copy your private teacher link</button></p></div></section>' +
      '<section class="panel" data-ended hidden><p class="panel-lead" data-slot="ended-text">This game has ended. The PIN no longer works.</p>' +
      '<div class="submit-row"><a class="btn btn-arcade" href="/" data-nav="home">Host another game</a></div></section></main>' + footer());

    var root = $("[data-host]");
    var slot = function (n) { return $('[data-slot="' + n + '"]', root); };
    fillQr(root, url);
    if (reveal) {
      var big = $("[data-bigpin]", root);
      FX.rollPin(big, pin, function () { big.classList.remove("is-rolling"); });
      if (FX.reduced()) { big.classList.remove("is-rolling"); big.innerHTML = pinHtml(pin); }
    }

    var stopped = false, lastCount = -1, lastChange = Date.now(), timer = null;
    function showEnded(text) {
      stopped = true;
      clearTimeout(timer);
      $all("[data-live]", root).forEach(function (el) { el.hidden = true; });
      $("[data-ended]", root).hidden = false;
      slot("ended-text").textContent = text;
      slot("status").textContent = "Ended";
      slot("status").classList.add("is-ended");
      hosted.remove(pin);
      closeBoard();
    }
    function paint(g) {
      if (g.status === "ended") return showEnded("This game has ended. The PIN no longer works.");
      slot("title").textContent = g.title;
      if (g.joined !== lastCount) {
        if (lastCount >= 0 && g.joined > lastCount) {
          sfx.pop();
          slot("count").classList.remove("bump"); void slot("count").offsetWidth; slot("count").classList.add("bump");
          FX.burst(slot("count"), { n: 10, power: 90 });
        }
        lastCount = g.joined;
        lastChange = Date.now();
      }
      slot("count").textContent = String(g.joined);
      slot("until").textContent = fmtUntil(g.expiresAt);
      slot("left").textContent = fmtLeft(g.expiresAt);
      hosted.patch(pin, { title: g.title, expiresAt: g.expiresAt });
      var names = g.players.filter(function (p) { return p.name; });
      slot("names").innerHTML = names.map(function (p) {
        return "<li>" + esc(p.name) + '<button type="button" data-remove="' + esc(p.id) + '" aria-label="Remove ' + esc(p.name) + '">×</button></li>';
      }).join("");
      slot("names-note").textContent = g.askNames
        ? (names.length ? "" : "First names appear here as students join.")
        : "Counting devices that joined. You didn't ask for names.";
    }
    function refresh() {
      if (stopped) return Promise.resolve();
      return api("GET", "/games/" + pin + "/host", { hostKey: mine.hostKey }).then(paint, function (e) {
        if (e.status === 403 || e.status === 404) showEnded("This game has closed. Its time was up, so the PIN no longer works.");
      });
    }
    // Check often while students are arriving, then ease off: fewer requests keeps hosting costs down.
    function loop() {
      if (stopped) return;
      var quiet = Date.now() - lastChange;
      var delay = quiet < 3 * 60000 ? 4000 : quiet < 15 * 60000 ? 20000 : 60000;
      timer = setTimeout(function () { (document.hidden ? Promise.resolve() : refresh()).then(loop); }, delay);
    }
    var onVis = function () { if (!document.hidden && !stopped) { clearTimeout(timer); lastChange = Date.now(); refresh().then(loop); } };
    document.addEventListener("visibilitychange", onVis);
    teardown.push(function () { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); closeBoard(); });
    refresh().then(loop);

    var board = null;
    function closeBoard() {
      if (!board) return;
      board.remove(); board = null;
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
    }
    function openBoard() {
      board = document.createElement("div");
      board.className = "boardmode";
      board.setAttribute("role", "dialog");
      board.setAttribute("aria-label", "Game PIN");
      board.innerHTML = '<button type="button" class="btn btn-chalk btn-small close">Close</button><div class="boardmode-in">' +
        '<p class="go">Go to <b>' + esc(siteHost()) + "</b> and type</p>" +
        '<p class="display chalk bigpin is-rolling" data-bigpin>' + pinHtml(pin, !FX.reduced()) + '</p><div class="qr"><div data-qr></div></div></div>';
      document.body.appendChild(board);
      fillQr(board, url);
      var big = $("[data-bigpin]", board);
      FX.rollPin(big, pin, function () { big.classList.remove("is-rolling"); });
      if (FX.reduced()) big.classList.remove("is-rolling");
      $(".close", board).addEventListener("click", closeBoard);
      $(".close", board).focus();
      if (board.requestFullscreen) board.requestFullscreen().catch(function () {});
    }
    var onKey = function (e) { if (e.key === "Escape") closeBoard(); };
    var onFs = function () { if (board && !document.fullscreenElement && onFs.was) closeBoard(); onFs.was = !!document.fullscreenElement; };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    teardown.push(function () { document.removeEventListener("keydown", onKey); document.removeEventListener("fullscreenchange", onFs); });

    var act = function (body, then) {
      return api("POST", "/games/" + pin + "/host", { hostKey: mine.hostKey, json: body }).then(then, function (er) { sfx.error(); toast(er.message); });
    };
    root.addEventListener("click", function (e) {
      var rm = e.target.closest("[data-remove]");
      if (rm) return act({ action: "remove", playerId: rm.getAttribute("data-remove") }, refresh);
      var b = e.target.closest("[data-act]");
      if (!b) return;
      var a = b.getAttribute("data-act");
      if (a === "board") openBoard();
      if (a === "copy") copy(url, "Link copied");
      if (a === "playhere") go({ name: "join", pin: pin, board: true });
      if (a === "teacherlink") copy(siteOrigin() + "/host/" + pin + "#k=" + mine.hostKey, "Teacher link copied. Keep it private.");
      if (a === "extend") act({ action: "extend", hours: Number(b.getAttribute("data-hours")) }, function (r) { sfx.pop(); toast("Open until " + fmtUntil(r.expiresAt)); refresh(); });
      if (a === "end") { $("[data-confirm]", root).hidden = false; $('[data-act="end-yes"]', root).focus(); }
      if (a === "end-no") $("[data-confirm]", root).hidden = true;
      if (a === "end-yes") act({ action: "end" }, function () { showEnded("You ended this game. The PIN no longer works."); });
    });
  }

  // ---------- student: the way in ----------
  function viewJoin(pin, board) {
    mount(header() + '<main class="wrap page scene"><div aria-hidden="true">' +
      FX.deckHtml({ state: "busy", title: pinText(pin), screen: scr("Finding your game", "", "dots") }) + "</div>" +
      '<div class="scene-below" data-below><p class="scene-say" role="status" data-say>Looking for game ' + esc(pinText(pin)) + "…</p></div></main>");
    var deck = FX.Deck($("[data-deck]")), below = $("[data-below]");
    var alive = true;
    teardown.push(function () { alive = false; });
    var already = ss.get("cbx.joined." + pin);

    function fail(e) {
      if (!alive) return;
      var ended = e.status === 410;
      var title = ended ? "Game over" : e.status === 429 ? "Too many tries" : e.status === 404 ? "No game here" : "That didn't work";
      deck.state("idle").screen(scr(title, "", "scr-error")).shake();
      sfx.error();
      below.innerHTML = '<p class="scene-say" role="alert">' + esc(ended ? "This game has ended" : e.status === 404 ? "We can't find that game" : title) + '</p><p class="scene-sub">' + esc(e.message || "Try again.") + "</p>" +
        (ended ? '<a class="btn btn-arcade" href="/" data-nav="home">Back to the start</a>' : pinForm("Try the PIN again.", ""));
      bindPinForm(below);
    }
    function askName(info) {
      deck.state("idle").label(info.title, info.colors).screen(scr(esc(info.title), "Found it!", "scr-good"));
      sfx.found();
      below.innerHTML = '<form data-form="name" novalidate><label class="scene-say" for="name">What\'s your first name?</label>' +
        '<input class="text-input" id="name" name="first" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="false" style="text-align:center">' +
        '<p class="scene-sub">Only your teacher sees this.</p><p class="form-error" role="alert" style="margin:0"></p>' +
        '<button class="btn btn-arcade" type="submit">Play</button></form>';
      var form = $('[data-form="name"]', below), err = $(".form-error", form);
      form.first.focus();
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var name = form.first.value.replace(/\s+/g, " ").trim();
        if (!name) { sfx.error(); err.textContent = "Type your first name to join."; form.first.focus(); return; }
        api("POST", "/games/" + pin + "/join", { json: { name: name } }).then(function (r) {
          ss.set("cbx.joined." + pin, { id: r.playerId });
          enter(r, name);
        }, function (er) { if (er.status === 400) { sfx.error(); err.textContent = er.message; } else fail(er); });
      });
    }
    // Cartridge in, power on, lights fill while the game arrives, "Ready, Set, Play!", then the screen grows into the game.
    function enter(info, name) {
      if (!alive) return;
      below.innerHTML = '<p class="scene-say" role="status">' + (name ? "Hi " + esc(name) + "!" : esc(info.title)) + '</p><p class="scene-sub">' + (name ? esc(info.title) : "Getting your game ready") + "</p>";
      deck.label(info.title, info.colors);
      var done = 0, lit = function () { $all(".lights i", deck.el).forEach(function (el, i) { el.classList.toggle("on", i < Math.round((done / info.chunks) * 6)); }); };
      var parts = new Array(info.chunks), next = 0;
      var worker = function () {
        if (next >= info.chunks) return Promise.resolve();
        var i = next++;
        return api("GET", "/games/" + pin + "/chunks/" + i, { bytes: true }).then(function (bytes) { parts[i] = bytes; done++; lit(); return worker(); });
      };
      var loaded = Promise.all([worker(), worker(), worker()]).then(function () {
        var all = new Uint8Array(parts.reduce(function (n, p) { return n + p.length; }, 0)), o = 0;
        parts.forEach(function (p) { all.set(p, o); o += p.length; });
        return info.enc === "gzip" ? gunzip(all) : all;
      }).then(function (bytes) { return new TextDecoder().decode(bytes); });
      var show = FX.wait(250).then(deck.insert).then(deck.powerOn).then(function () {
        deck.screen('<div class="scr"><b>' + esc(info.title) + '</b><div class="lights"><i></i><i></i><i></i><i></i><i></i><i></i></div></div>');
        lit();
      });
      Promise.all([loaded, show]).then(function (r) {
        if (FX.reduced()) return r[0];
        var beat = function (word, last) {
          return function () { deck.screen('<div class="scr scr-count"><b>' + word + "</b></div>"); sfx.count(last); if (last) deck.sparkle(26); return FX.wait(last ? 520 : 400); };
        };
        return FX.wait(250).then(beat("Ready")).then(beat("Set")).then(beat("Play!", true)).then(function () { return r[0]; });
      }).then(function (html) {
        if (!alive) return;
        swap(function () { viewPlay(info, html, { board: board }); });
      }).catch(fail);
    }

    var first = board || already ? api("GET", "/games/" + pin) : api("POST", "/games/" + pin + "/join", { json: {} });
    first.then(function (info) {
      if (!alive) return;
      if (info.needName) return askName(info);
      if (info.playerId) ss.set("cbx.joined." + pin, { id: info.playerId });
      sfx.found();
      enter(info, "");
    }, fail);
  }

  // Games run in a sandboxed frame with no access to this site. Browsers block storage there,
  // so this small shim gives the game a working localStorage and hands saves to the page to keep.
  function withSaveShim(html, saved, saveId) {
    var data = JSON.stringify(saved || {}).replace(/</g, "\\u003c");
    var shim = "<script>(function(){var d=" + data + ",id=" + JSON.stringify(saveId) + ",t;" +
      "function has(k){return Object.prototype.hasOwnProperty.call(d,k)}" +
      'function push(){clearTimeout(t);t=setTimeout(function(){try{parent.postMessage({cbxSave:id,data:d},"*")}catch(e){}},300)}' +
      "var api={getItem:function(k){k=String(k);return has(k)?d[k]:null},setItem:function(k,v){d[String(k)]=String(v);push()}," +
      "removeItem:function(k){delete d[String(k)];push()},clear:function(){d={};push()},key:function(i){return Object.keys(d)[i]||null}};" +
      'Object.defineProperty(api,"length",{get:function(){return Object.keys(d).length}});var s=api;' +
      'try{s=new Proxy(api,{get:function(o,k){return k in o?o[k]:(typeof k==="string"&&has(k)?d[k]:undefined)},' +
      "set:function(o,k,v){d[String(k)]=String(v);push();return true},deleteProperty:function(o,k){delete d[String(k)];push();return true}})}catch(e){}" +
      'try{Object.defineProperty(window,"localStorage",{configurable:true,get:function(){return s}})}catch(e){}})();<\/script>';
    var m = /<head[^>]*>/i.exec(html.slice(0, 20000)) || /<html[^>]*>/i.exec(html.slice(0, 20000)) || /<!doctype[^>]*>/i.exec(html.slice(0, 2000));
    if (!m) return shim + html;
    var at = m.index + m[0].length;
    return html.slice(0, at) + shim + html.slice(at);
  }

  function viewPlay(info, html, who) {
    var saveId = info.id || info.pin;
    var canFs = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
    mount('<div class="play" data-play><div class="play-bar"><img src="' + LOGO + '" alt="Chalkbox Games" width="30" height="30">' +
      '<span class="play-title">' + esc(info.title) + "</span>" +
      (canFs ? '<button type="button" class="btn btn-chalk" data-act="fs">Full screen</button>' : "") +
      '<button type="button" class="btn btn-chalk" data-act="leave">' + (who.board ? "Back to the PIN" : "Leave") + "</button></div>" +
      '<div class="play-stage"><p class="turn-hint">Turn your device sideways for a bigger game.</p></div></div>');
    var frame = document.createElement("iframe");
    frame.title = info.title;
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-pointer-lock allow-orientation-lock allow-popups allow-popups-to-escape-sandbox allow-downloads");
    frame.setAttribute("allow", "fullscreen; autoplay; gamepad");
    frame.setAttribute("allowfullscreen", "");
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem("cbx.save." + saveId) || "{}") || {}; } catch (e) { saved = {}; }
    // Put the frame on the page (and let it take its size) before the game loads,
    // so a game that measures the window on its first line gets real numbers.
    $(".play-stage").insertBefore(frame, $(".turn-hint"));
    void frame.offsetWidth;
    frame.srcdoc = withSaveShim(html, saved, saveId);
    frame.addEventListener("load", function () { try { frame.focus(); } catch (e) { /* fine */ } });

    var onMsg = function (e) {
      if (e.source !== frame.contentWindow || !e.data || e.data.cbxSave !== saveId || typeof e.data.data !== "object") return;
      try {
        var s = JSON.stringify(e.data.data);
        if (s.length < 300000) localStorage.setItem("cbx.save." + saveId, s);
      } catch (er) { /* storage blocked: the game keeps its own in-memory copy */ }
    };
    window.addEventListener("message", onMsg);
    teardown.push(function () { window.removeEventListener("message", onMsg); });

    var play = $("[data-play]");
    play.addEventListener("click", function (e) {
      var b = e.target.closest("[data-act]");
      if (!b) return;
      if (b.getAttribute("data-act") === "fs") {
        var fn = play.requestFullscreen || play.webkitRequestFullscreen;
        if (fn) { try { var p = fn.call(play); if (p && p.catch) p.catch(function () {}); } catch (er) { /* not allowed */ } }
      }
      if (b.getAttribute("data-act") === "leave") {
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
        go(who.board ? { name: "host", pin: info.pin } : { name: "home" });
      }
    });
  }

  // ---------- owner: the teacher email list (/admin) ----------
  function viewAdmin() {
    var key = LOCAL ? "preview" : (ss.get("cbx.admin") || "");
    mount(header() + '<main class="wrap page admin"><h1 class="display chalk" style="font-size:clamp(2rem,5vw,3rem)">Your teacher list</h1>' +
      '<form data-form="key" class="submit-row" style="margin-top:14px"' + (key ? " hidden" : "") + '><label class="vh" for="akey">Owner key</label>' +
      '<input class="text-input" id="akey" name="akey" type="password" autocomplete="off" placeholder="Owner key"><button class="btn btn-arcade" type="submit">Open</button></form>' +
      '<p class="form-error" role="alert" data-err></p><div data-out></div></main>' + footer());
    var out = $("[data-out]"), err = $("[data-err]"), form = $('[data-form="key"]');
    function csvOf(rows) {
      var q = function (v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; };
      return ["email,first_hosted,last_hosted,games_hosted,last_game,country,consent"].concat(rows.map(function (r) {
        return [r.email, new Date(r.firstAt).toISOString(), new Date(r.lastAt).toISOString(), r.hosts, r.lastGame, r.country, r.consent].map(q).join(",");
      })).join("\r\n");
    }
    function load() {
      err.textContent = "";
      out.innerHTML = '<p class="muted">Loading…</p>';
      var rows = [], games = 0;
      var page = function (after) {
        return api("GET", "/admin/emails?limit=500" + (after ? "&after=" + encodeURIComponent(after) : ""), { adminKey: key }).then(function (r) {
          rows = rows.concat(r.items);
          if (r.games != null) games = r.games;
          return r.next ? page(r.next) : null;
        });
      };
      page("").then(function () {
        if (!LOCAL) ss.set("cbx.admin", key);
        form.hidden = true;
        rows.sort(function (a, b) { return b.lastAt - a.lastAt; });
        out.innerHTML = '<div class="stats"><p><b>' + rows.length + "</b>teachers on your list</p><p><b>" + games + "</b>games on the site right now</p></div>" +
          '<div class="host-actions"><button type="button" class="btn btn-arcade" data-act="csv"' + (rows.length ? "" : " disabled") + '>Download the list (CSV)</button></div>' +
          '<p class="field-note">Import the CSV into your email tool (MailerLite, Kit, Brevo and others all accept it). Send from a tool that adds an unsubscribe link.</p><div data-csv></div>' +
          (rows.length ? '<div class="table-scroll"><table><thead><tr><th>Email</th><th>Last hosted</th><th>Games</th><th>Last game</th><th>Country</th><th></th></tr></thead><tbody>' +
            rows.slice(0, 200).map(function (r) {
              return "<tr><td>" + esc(r.email) + "</td><td>" + esc(new Date(r.lastAt).toLocaleDateString()) + "</td><td>" + esc(r.hosts) + "</td><td>" + esc(r.lastGame) + "</td><td>" + esc(r.country) + '</td><td><button type="button" class="link" data-del="' + esc(r.email) + '">Remove</button></td></tr>';
            }).join("") + "</tbody></table></div>" + (rows.length > 200 ? '<p class="muted">Showing the latest 200. The CSV has everyone.</p>' : "")
            : '<p class="muted" style="margin-top:14px">No emails yet. They appear here when a teacher hosts a game.</p>');
        $('[data-act="csv"]', out).addEventListener("click", function () {
          var csv = csvOf(rows);
          if (LOCAL) { $("[data-csv]", out).innerHTML = '<textarea readonly aria-label="CSV">' + esc(csv) + "</textarea>"; return; }
          var a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
          a.download = "chalkbox-teachers-" + new Date().toISOString().slice(0, 10) + ".csv";
          document.body.appendChild(a); a.click(); a.remove();
          sfx.pop();
        });
        $all("[data-del]", out).forEach(function (b) {
          b.addEventListener("click", function () {
            if (b.getAttribute("data-sure") !== "1") { b.setAttribute("data-sure", "1"); b.textContent = "Remove for good?"; return; }
            api("DELETE", "/admin/emails?email=" + encodeURIComponent(b.getAttribute("data-del")), { adminKey: key }).then(load, function (e) { toast(e.message); });
          });
        });
      }, function (e) {
        out.innerHTML = "";
        form.hidden = false;
        err.textContent = e.code === "admin_off" ? "The owner page is switched off. Set ADMIN_KEY in your Netlify environment variables, then redeploy." : e.message;
      });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); key = form.akey.value.trim(); if (key) load(); });
    if (key) load();
  }

  // ---------- start ----------
  document.addEventListener("click", function (e) {
    var snd = e.target.closest('[data-act="sound"]');
    if (snd) {
      sfx.setMuted(!sfx.isMuted());
      snd.outerHTML = soundBtn();
      return;
    }
    var a = e.target.closest("[data-nav]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    var name = a.getAttribute("data-nav");
    go(name === "host" ? { name: "host", pin: a.getAttribute("data-pin") } : name === "admin" ? { name: "admin" } : { name: "home" });
  });
  window.addEventListener("popstate", function () { state.route = parse(location); render(); });
  window.addEventListener("hashchange", function () { if (/[#&]k=/.test(location.hash)) boot(); });

  function boot() {
    var route = LOCAL ? { name: "home" } : parse(location);
    if (route.name === "host") {
      // private teacher link: /host/482913#k=<key>
      var k = /[#&]k=([a-f0-9]{16,96})/.exec(location.hash || "");
      if (k) {
        if (!hosted.find(route.pin)) hosted.add({ pin: route.pin, hostKey: k[1], title: "", expiresAt: Date.now() + 31 * 86400000 });
        try { history.replaceState({}, "", "/host/" + route.pin); } catch (e) { /* fine */ }
      }
    }
    state.route = route;
    render();
  }
  boot();
})();
