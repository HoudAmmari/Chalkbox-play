/* Chalkbox Play: sound, sparkles and the cartridge console.
   Every sound is made on the spot with Web Audio (no audio files), like the games themselves. */
(function () {
  "use strict";

  var reduced = function () {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  };
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, reduced() ? 0 : ms); }); };

  // ---------- sound ----------
  var ctx = null, master = null, muted = false;
  try { muted = localStorage.getItem("cbx.mute") === "1"; } catch (e) { /* storage blocked */ }
  function audio() {
    if (muted) return null;
    try {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.16;
        master.connect(ctx.destination);
      }
      if (ctx.state === "suspended") ctx.resume();
      return ctx.state === "running" ? ctx : null;
    } catch (e) { return null; }
  }
  // Browsers only allow sound after a tap, click or key press.
  ["pointerdown", "keydown", "touchend"].forEach(function (ev) {
    window.addEventListener(ev, function () { audio(); }, { passive: true });
  });
  function tone(o) {
    var c = audio();
    if (!c) return;
    var t = c.currentTime + (o.at || 0), d = o.dur || 0.12;
    var osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || "triangle";
    osc.frequency.setValueAtTime(o.f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + d);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.vol || 0.5, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + d + 0.03);
  }
  function noise(o) {
    var c = audio();
    if (!c) return;
    var t = c.currentTime + (o.at || 0), d = o.dur || 0.15;
    var buf = c.createBuffer(1, Math.ceil(c.sampleRate * d), c.sampleRate), data = buf.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    var src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = buf;
    f.type = o.type || "bandpass";
    f.frequency.setValueAtTime(o.f || 1200, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + d);
    g.gain.setValueAtTime(o.vol || 0.4, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t);
  }
  var SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5]; // C major pentatonic, upward
  var sfx = {
    blip: function (i) { tone({ f: SCALE[Math.max(0, Math.min(7, i))], dur: 0.11, type: "square", vol: 0.28 }); },
    back: function () { tone({ f: 330, to: 220, dur: 0.09, type: "square", vol: 0.22 }); },
    hover: function () { tone({ f: 300, to: 640, dur: 0.22, type: "sine", vol: 0.3 }); },
    pick: function () { tone({ f: 700, to: 1000, dur: 0.07, type: "triangle", vol: 0.3 }); },
    insert: function () {
      noise({ f: 2400, to: 500, dur: 0.2, vol: 0.3 });
      tone({ at: 0.19, f: 150, to: 52, dur: 0.16, type: "sine", vol: 0.95 });
      noise({ at: 0.19, f: 300, dur: 0.07, type: "lowpass", vol: 0.5 });
    },
    power: function () {
      tone({ f: 110, to: 880, dur: 0.34, type: "sawtooth", vol: 0.16 });
      tone({ at: 0.3, f: 1320, dur: 0.16, type: "sine", vol: 0.3 });
    },
    ready: function () { [0, 2, 3, 5].forEach(function (n, i) { tone({ at: i * 0.075, f: SCALE[n], dur: 0.16, type: "triangle", vol: 0.42 }); }); },
    found: function () { tone({ f: 659.25, dur: 0.1, vol: 0.4 }); tone({ at: 0.1, f: 987.77, dur: 0.18, vol: 0.4 }); },
    error: function () { tone({ f: 196, dur: 0.14, type: "square", vol: 0.3 }); tone({ at: 0.16, f: 147, dur: 0.24, type: "square", vol: 0.3 }); },
    eject: function () { tone({ f: 240, to: 620, dur: 0.14, type: "triangle", vol: 0.35 }); },
    tick: function () { tone({ f: 1500, dur: 0.02, type: "square", vol: 0.1 }); },
    lock: function (i) { noise({ f: 900, dur: 0.045, vol: 0.4 }); tone({ f: SCALE[i], dur: 0.14, type: "triangle", vol: 0.45 }); },
    fanfare: function () {
      [0, 2, 3, 5, 7].forEach(function (n, i) { tone({ at: i * 0.085, f: SCALE[n], dur: 0.2, type: "triangle", vol: 0.45 }); });
      tone({ at: 0.46, f: 1046.5, dur: 0.5, type: "sine", vol: 0.35 });
      tone({ at: 0.46, f: 1318.5, dur: 0.5, type: "sine", vol: 0.25 });
      tone({ at: 0.46, f: 1568, dur: 0.5, type: "sine", vol: 0.2 });
    },
    join: function () { noise({ f: 500, to: 3200, dur: 0.24, vol: 0.2 }); tone({ at: 0.2, f: 1046.5, dur: 0.22, type: "sine", vol: 0.35 }); },
    count: function (last) { tone({ f: last ? 1046.5 : 523.25, dur: last ? 0.3 : 0.11, type: "square", vol: 0.3 }); if (last) tone({ f: 1318.5, dur: 0.3, type: "square", vol: 0.18 }); },
    pop: function () { tone({ f: 880, to: 1400, dur: 0.06, type: "sine", vol: 0.3 }); },
    isMuted: function () { return muted; },
    setMuted: function (m) {
      muted = !!m;
      try { localStorage.setItem("cbx.mute", muted ? "1" : "0"); } catch (e) { /* fine */ }
      if (!muted) { audio(); sfx.pop(); }
    }
  };

  // ---------- sparkles ----------
  function layer() {
    var el = document.getElementById("fx");
    if (!el) { el = document.createElement("div"); el.id = "fx"; el.setAttribute("aria-hidden", "true"); document.body.appendChild(el); }
    return el;
  }
  function centre(el) { var r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; }
  // A burst of chalk dust, pixels and stars from the middle of an element.
  function burst(target, opts) {
    opts = opts || {};
    if (reduced() || !target || !target.animate) return;
    var c = centre(target), host = layer();
    var colors = opts.colors || ["#ffd21f", "#f4f1e8", "#ff9db0", "#8fd3ff", "#9be28a"];
    var n = opts.n || 34;
    for (var i = 0; i < n; i++) {
      var p = document.createElement("i");
      var kind = i % 3;
      var size = kind === 2 ? 14 + Math.random() * 10 : 5 + Math.random() * 7;
      p.className = "fx-bit fx-" + (kind === 0 ? "dot" : kind === 1 ? "px" : "star");
      p.style.cssText = "left:" + (c.x + (Math.random() - 0.5) * c.w * (opts.wide || 0.5)) + "px;top:" + (c.y + (Math.random() - 0.5) * c.h * 0.3) + "px;width:" + size + "px;height:" + size + "px;background:" + colors[i % colors.length];
      host.appendChild(p);
      var ang = (opts.up ? -Math.PI / 2 : Math.random() * Math.PI * 2) + (Math.random() - 0.5) * (opts.up ? 1.9 : 0);
      var v = (opts.power || 150) * (0.45 + Math.random() * 0.8);
      var dx = Math.cos(ang) * v, dy = Math.sin(ang) * v, fall = 70 + Math.random() * 130, spin = (Math.random() - 0.5) * 720;
      var a = p.animate([
        { transform: "translate(0,0) rotate(0deg) scale(.4)", opacity: 1 },
        { transform: "translate(" + dx * 0.8 + "px," + dy * 0.8 + "px) rotate(" + spin * 0.6 + "deg) scale(1)", opacity: 1, offset: 0.45 },
        { transform: "translate(" + dx + "px," + (dy + fall) + "px) rotate(" + spin + "deg) scale(.7)", opacity: 0 }
      ], { duration: 850 + Math.random() * 600, easing: "cubic-bezier(.15,.7,.3,1)" });
      a.onfinish = (function (el) { return function () { el.remove(); }; })(p);
    }
  }

  // ---------- the cartridge console ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]; });
  }
  function deckHtml(o) {
    o = o || {};
    var colors = o.colors || ["#ffd21f", "#ff9db0"];
    return '<div class="deck" data-deck data-state="' + (o.state || "idle") + '" style="--g1:' + colors[0] + ";--g2:" + colors[1] + '">' +
      '<div class="deck-bay" aria-hidden="true"><div class="cartridge" data-cart><span class="cart-grip"></span>' +
      '<span class="cart-label"><b data-cart-title>' + esc(o.title || "Your game") + "</b></span></div></div>" +
      '<div class="deck-body"><div class="deck-top" aria-hidden="true"><span class="deck-slot"></span></div>' +
      '<div class="deck-face"><div class="deck-screen" data-screen>' + (o.screen || "") + "</div>" +
      '<div class="deck-row" aria-hidden="true"><span class="deck-led"></span><span class="deck-brand">Chalkbox</span><span class="deck-speaker"></span></div></div></div></div>';
  }
  function Deck(el) {
    var cart = el.querySelector("[data-cart]"), screen = el.querySelector("[data-screen]"), body = el.querySelector(".deck-body");
    var depth = function () { return parseFloat(getComputedStyle(el).getPropertyValue("--in")) || 100; };
    var api = {
      el: el,
      state: function (s) { el.setAttribute("data-state", s); return api; },
      // Dress the cartridge for this game: its name and its own colours.
      label: function (title, colors) {
        el.querySelector("[data-cart-title]").textContent = title;
        if (colors && colors[0]) {
          el.style.setProperty("--g1", colors[0]);
          el.style.setProperty("--g2", colors[1] || colors[0]);
          // dark ink on light labels, chalk on dark ones
          var n = parseInt(colors[0].slice(1), 16), lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
          el.style.setProperty("--gt", lum > 0.55 ? "#1b1d1c" : "#f4f1e8");
        }
        if (!reduced() && cart.animate) cart.querySelector(".cart-label").animate([{ transform: "rotateY(90deg)" }, { transform: "rotateY(0)" }], { duration: 260, easing: "ease-out" });
        return api;
      },
      colors: function () { return [el.style.getPropertyValue("--g1") || "#ffd21f", el.style.getPropertyValue("--g2") || "#ff9db0", "#f4f1e8"]; },
      screen: function (html, cls) { screen.className = "deck-screen" + (cls ? " " + cls : ""); screen.innerHTML = html; return api; },
      insert: function () {
        sfx.insert();
        if (reduced() || !cart.animate) { api.state("in"); return Promise.resolve(); }
        var d = depth();
        var a = cart.animate([
          { transform: "translateY(-16px) rotate(-2deg)" },
          { transform: "translateY(" + (d + 5) + "px) rotate(0deg)", offset: 0.72, easing: "ease-out" },
          { transform: "translateY(" + (d - 3) + "px)", offset: 0.86 },
          { transform: "translateY(" + d + "px)" }
        ], { duration: 430, easing: "cubic-bezier(.6,0,.9,.5)" });
        setTimeout(function () {
          body.animate([{ transform: "translateY(0)" }, { transform: "translateY(5px)" }, { transform: "translateY(0)" }], { duration: 210, easing: "ease-out" });
          burst(el.querySelector(".deck-slot"), { n: 12, power: 60, up: true, wide: 1, colors: ["#f4f1e8", "#bcc1b9", "#f4f1e8"] });
        }, 300);
        return a.finished.then(function () { api.state("in"); a.cancel(); }, function () { api.state("in"); });
      },
      powerOn: function () {
        sfx.power();
        api.state("on");
        screen.classList.add("is-booting");
        return wait(430).then(function () { screen.classList.remove("is-booting"); });
      },
      eject: function () {
        sfx.error();
        if (reduced() || !cart.animate) { api.state("idle"); return Promise.resolve(); }
        body.animate([{ transform: "translateX(0)" }, { transform: "translateX(-7px)" }, { transform: "translateX(7px)" }, { transform: "translateX(-5px)" }, { transform: "translateX(4px)" }, { transform: "translateX(0)" }], { duration: 380 });
        return wait(330).then(function () {
          sfx.eject();
          var d = depth();
          var a = cart.animate([{ transform: "translateY(" + d + "px)" }, { transform: "translateY(-30px) rotate(5deg)", offset: 0.6 }, { transform: "translateY(0) rotate(0deg)" }], { duration: 480, easing: "cubic-bezier(.2,.8,.3,1)" });
          return a.finished.then(function () { api.state("idle"); a.cancel(); }, function () { api.state("idle"); });
        });
      },
      shake: function () {
        if (!reduced() && body.animate) body.animate([{ transform: "translateX(0)" }, { transform: "translateX(-7px)" }, { transform: "translateX(7px)" }, { transform: "translateX(-4px)" }, { transform: "translateX(0)" }], { duration: 340 });
        return api;
      },
      // Show the real game, running, on the little screen. It can't be clicked and can't play sound.
      preview: function (html) {
        screen.className = "deck-screen is-live";
        screen.innerHTML = "";
        var f = document.createElement("iframe");
        f.setAttribute("sandbox", "allow-scripts");
        f.setAttribute("tabindex", "-1");
        f.setAttribute("aria-hidden", "true");
        f.title = "Game preview";
        screen.appendChild(f);
        var fit = function () { f.style.transform = "scale(" + screen.clientWidth / 1280 + ")"; };
        fit();
        window.addEventListener("resize", fit);
        f.srcdoc = html;
        return function () { window.removeEventListener("resize", fit); };
      },
      sparkle: function (n) { burst(screen, { n: n || 36, power: 190, colors: api.colors() }); return api; }
    };
    return api;
  }

  // Slot-machine reveal for the teacher's PIN: digits spin, then lock in one by one.
  function rollPin(el, pin, done) {
    var spans = Array.prototype.slice.call(el.querySelectorAll("[data-d]"));
    if (reduced() || !spans.length) { if (done) done(); return; }
    var locked = 0;
    var spin = setInterval(function () {
      for (var i = locked; i < spans.length; i++) spans[i].textContent = String(Math.floor(Math.random() * 10));
      sfx.tick();
    }, 55);
    var lockNext = function () {
      var s = spans[locked];
      s.textContent = pin[locked];
      s.classList.add("is-locked");
      if (s.animate) s.animate([{ transform: "scale(1.45) translateY(-6%)" }, { transform: "scale(1)" }], { duration: 260, easing: "cubic-bezier(.2,1.6,.4,1)" });
      sfx.lock(locked);
      locked++;
      if (locked < spans.length) return setTimeout(lockNext, 230);
      clearInterval(spin);
      setTimeout(function () { sfx.fanfare(); burst(el, { n: 60, power: 260, wide: 0.9 }); if (done) done(); }, 160);
    };
    spans.forEach(function (s) { s.classList.remove("is-locked"); });
    setTimeout(lockNext, 650);
  }

  window.CBXFX = { sfx: sfx, burst: burst, deckHtml: deckHtml, Deck: Deck, rollPin: rollPin, reduced: reduced, wait: wait };
})();
