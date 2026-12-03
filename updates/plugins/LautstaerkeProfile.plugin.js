/**
 * @name LautstaerkeProfile
 * @author BOSA
 * @version 1.0.0
 * @description Lautstärke-Profile: Für ein Spiel (z. B. Wardogs) oder per Taste die Lautstärke bestimmter Leute im Sprachkanal ändern. Spiel zu oder Taste nochmal = alles wieder wie vorher.
 */

const KEY_BASE = 1985000;   // eigene Nummern für Discords Tasten-System (ScreenShare nutzt 19840xx–19844xx)
const MOD_VK = { ControlLeft: 162, ControlRight: 163, ShiftLeft: 160, ShiftRight: 161, AltLeft: 164, AltRight: 165, MetaLeft: 91, MetaRight: 92 };
const MOD_LABEL = { ControlLeft: "Strg", ControlRight: "Rechts-Strg", ShiftLeft: "Umschalt", ShiftRight: "Rechts-Umschalt", AltLeft: "Alt", AltRight: "Alt Gr", MetaLeft: "Win", MetaRight: "Rechts-Win" };
const MOD_ORDER = ["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"];
const DEFAULTS = { profiles: [], toasts: true };

module.exports = class LautstaerkeProfile {
  constructor(meta) { this.meta = meta; this.registered = {}; this.active = null; this.manual = null; this._detect = []; }

  /* ---------- Einstellungen ---------- */
  get settings() {
    if (!this._s) {
      const saved = BdApi.Data.load("LautstaerkeProfile", "settings") || {};
      this._s = Object.assign({}, DEFAULTS, saved);
      if (!Array.isArray(this._s.profiles)) this._s.profiles = [];
    }
    return this._s;
  }
  save() { BdApi.Data.save("LautstaerkeProfile", "settings", this.settings); }
  toast(t, type) { if (this.settings.toasts !== false) BdApi.UI.showToast(t, { type: type || "info" }); }
  newId() { return Math.random().toString(36).slice(2, 9); }

  /* ---------- Discord-Bausteine ---------- */
  resolve() {
    const W = BdApi.Webpack;
    this.utils = (() => { try { return DiscordNative.nativeModules.requireModule("discord_utils"); } catch { return null; } })();
    this.Media = W.getStore("MediaEngineStore");
    this.Games = W.getStore("RunningGameStore");
    this.Sel = W.getStore("SelectedChannelStore");
    this.Voice = W.getStore("VoiceStateStore");
    this.Users = W.getStore("UserStore");
    this.Members = W.getStore("GuildMemberStore");
    this.Channels = W.getStore("ChannelStore");
    this.AudioAct = W.getByKeys("setLocalVolume") || null;
    this.Conv = W.getByKeys("perceptualToAmplitude", "amplitudeToPerceptual") || null;
    const missing = [];
    if (!this.AudioAct || !this.Media) missing.push("Lautstärke");
    if (!this.Games) missing.push("Spielerkennung");
    if (!this.Voice || !this.Sel) missing.push("Sprachkanal");
    return missing;
  }
  /* Discord speichert die Lautstärke intern anders als der Regler anzeigt – umrechnen, damit 100 % wirklich 100 % sind */
  getVol(uid) {
    try { const a = this.Media.getLocalVolume(uid, "default"); return Math.round(this.Conv ? this.Conv.amplitudeToPerceptual(a) : a); } catch { return 100; }
  }
  setVol(uid, pct) {
    pct = Math.max(0, Math.min(200, Math.round(Number(pct) || 0)));
    const a = this.Conv ? this.Conv.perceptualToAmplitude(pct) : pct;
    try { this.AudioAct.setLocalVolume(uid, a, "default"); return true; } catch (e) { try { this.AudioAct.setLocalVolume(uid, a); return true; } catch { console.error("[LautstaerkeProfile] setLocalVolume", e); return false; } }
  }
  userName(uid, gid) {
    try {
      const u = this.Users.getUser(uid); if (!u) return null;
      const nick = gid && this.Members ? this.Members.getNick(gid, uid) : null;
      return nick || u.globalName || u.global_name || u.username;
    } catch { return null; }
  }
  avatar(uid) { try { const u = this.Users.getUser(uid); return u && u.getAvatarURL ? u.getAvatarURL(null, 32) : ""; } catch { return ""; } }
  /* Leute im eigenen Sprachkanal (ohne mich) */
  voiceMembers() {
    try {
      const cid = this.Sel.getVoiceChannelId(); if (!cid) return [];
      const ch = this.Channels && this.Channels.getChannel(cid), gid = ch && (ch.guild_id || ch.guildId);
      const me = this.Users.getCurrentUser().id;
      return Object.keys(this.Voice.getVoiceStatesForChannel(cid) || {}).filter(id => id !== me).map(id => ({ id, name: this.userName(id, gid) || id }));
    } catch { return []; }
  }

  /* ---------- Spielerkennung ---------- */
  runningGames() { try { return (this.Games.getRunningGames() || []).map(g => String(g.name || g.gameName || "")).filter(Boolean); } catch { return []; } }
  knownGames() {
    const s = new Set(this.runningGames());
    try { (this.Games.getGamesSeen() || []).forEach(g => { const n = g && (g.name || g.gameName); if (n) s.add(n); }); } catch {}
    this.settings.profiles.forEach(p => { if (p.game) s.add(p.game); });
    return [...s].sort((a, b) => a.localeCompare(b));
  }
  profileForGame() {
    const run = this.runningGames().map(n => n.toLowerCase());
    return this.settings.profiles.find(p => p.game && run.includes(p.game.toLowerCase())) || null;
  }

  /* ---------- Profile anwenden / zurücksetzen ---------- */
  /* orig = Lautstärken von vorher, damit „Normal“ genau den alten Stand zurückbringt (auch nach einem Discord-Neustart) */
  get orig() { if (!this._orig) this._orig = BdApi.Data.load("LautstaerkeProfile", "vorher") || {}; return this._orig; }
  saveOrig() { BdApi.Data.save("LautstaerkeProfile", "vorher", this._orig || {}); }

  apply(p, quiet) {
    const keep = new Set(Object.keys((p && p.users) || {}));
    for (const uid of Object.keys(this.orig)) if (!keep.has(uid)) { this.setVol(uid, this.orig[uid]); delete this.orig[uid]; }   /* Leute, die im neuen Profil nicht drin sind */
    if (p) for (const [uid, u] of Object.entries(p.users || {})) {
      if (!(uid in this.orig)) this.orig[uid] = this.getVol(uid);
      this.setVol(uid, u.vol);
    }
    this.saveOrig();
    this.active = p ? p.id : null;
    BdApi.Data.save("LautstaerkeProfile", "aktiv", this.active);
    if (!quiet) this.toast(p ? "Lautstärke-Profil „" + p.name + "“ an" : "Lautstärken wieder normal", p ? "success" : "info");
    this.refreshPanel();
  }
  /* Was gerade gelten soll: Taste schlägt Spiel, Spiel schlägt Normal */
  evaluate() {
    const ps = this.settings.profiles;
    if (this.manual && !ps.some(p => p.id === this.manual)) this.manual = null;
    const want = (this.manual && ps.find(p => p.id === this.manual)) || this.profileForGame();
    const wantId = want ? want.id : null;
    if (wantId !== this.active) this.apply(want);
  }
  onKey(id) {
    this.manual = this.manual === id ? null : id;
    if (!this.manual) {   /* Taste nochmal: zurück auf Normal bzw. Spiel-Profil */
      const g = this.profileForGame();
      if (g && g.id === id) { this.apply(null); this.active = "__aus__"; this.refreshPanel(); return; }   /* Spiel läuft noch, aber Nutzer wollte aus: bis zum nächsten Spielwechsel aus */
    }
    this.evaluate();
  }

  /* ---------- Tasten ---------- */
  registerAll() {
    this.unregisterAll();
    if (!this.utils || !this.utils.inputEventRegister) return;
    this.settings.profiles.forEach((p, i) => {
      if (!p.key || !Array.isArray(p.key.shortcut) || !p.key.shortcut.length) return;
      const id = KEY_BASE + i;
      try { this.utils.inputEventRegister(id, p.key.shortcut, (down) => { if (down !== false) this.onKey(p.id); }, { focused: true, blurred: true, keydown: true, keyup: false }); this.registered[id] = true; }
      catch (e) { this.toast("Taste für „" + p.name + "“ ging nicht: " + e.message, "error"); }
    });
  }
  unregisterAll() { for (const id of Object.keys(this.registered)) { try { this.utils.inputEventUnregister(Number(id)); } catch {} } this.registered = {}; }

  /* ---------- Start / Stopp ---------- */
  start() {
    const missing = this.resolve();
    if (missing.length) { BdApi.UI.showToast("Lautstärke-Profile: passt nicht zu dieser Discord-Version (" + missing.join(", ") + ")", { type: "error", timeout: 8000 }); if (missing.includes("Lautstärke")) return; }
    const last = BdApi.Data.load("LautstaerkeProfile", "aktiv");
    this.active = last || null;
    this._lastGames = "";
    this.onGames = () => {
      const now = this.runningGames().join("|");
      if (now === this._lastGames) return;
      this._lastGames = now;
      if (this.active === "__aus__") this.active = null;   /* Spielwechsel: „aus“ gilt nicht mehr */
      this.evaluate();
    };
    try { this.Games.addChangeListener(this.onGames); } catch {}
    this._timer = setInterval(this.onGames, 5000);   /* falls Discord keine Änderung meldet */
    this.registerAll();
    /* Discord war während eines Profils zu: erst sauber zurück, dann neu prüfen */
    const want = this.profileForGame();
    if (this.active && (!want || want.id !== this.active)) this.apply(null, true);
    this.onGames();
  }
  stop() {
    clearInterval(this._timer); this._timer = null;
    try { this.Games && this.Games.removeChangeListener(this.onGames); } catch {}
    this.unregisterAll();
    this.stopDetect();
    if (this.active && this.active !== "__aus__") this.apply(null, true);   /* Plugin aus = Lautstärken wie vorher */
    this.manual = null;
  }

  /* ---------- Maustasten erkennen (wie ScreenShare) ---------- */
  startDetect(onHit) {
    this.stopDetect(); if (!this.utils || !this.utils.inputEventRegister) return;
    for (let code = 3; code <= 12; code++) { const id = 1985900 + code; try { this.utils.inputEventRegister(id, [[1, code]], (d) => { if (d !== false) onHit(code); }, { focused: true, blurred: true, keydown: true, keyup: false }); this._detect.push(id); } catch {} }
  }
  stopDetect() { for (const id of this._detect) { try { this.utils.inputEventUnregister(id); } catch {} } this._detect = []; }

  /* ---------- Einstellungsseite ---------- */
  refreshPanel() { if (this._render && this._root && this._root.isConnected) this._render(); }

  getSettingsPanel() {
    const s = this.settings;
    const el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
    const brand = "var(--brand-500,var(--brand-experiment,#5865f2))";
    const inputCss = "padding:8px 10px;border-radius:8px;background:var(--input-background,var(--background-tertiary,#1e1f22));color:var(--text-normal,#fff);border:1px solid color-mix(in srgb," + brand + " 45%,transparent);font-size:14px;";
    const btnCss = "padding:8px 12px;border-radius:8px;border:0;background:" + brand + ";color:#fff;font-weight:700;cursor:pointer;white-space:nowrap;";
    const btn2 = btnCss + "background:transparent;border:1px solid color-mix(in srgb," + brand + " 60%,transparent);color:var(--header-primary,var(--text-strong,#f2f3f5));";
    const root = el("div", "padding:8px 4px;color:var(--text-normal,#ddd);font-size:14px;display:flex;flex-direction:column;gap:16px;");
    this._root = root;

    const recorder = (p) => {
      const row = el("div", "display:flex;gap:8px;align-items:center;");
      const show = el("div", "flex:1;font-weight:600;" + inputCss, (p.key && p.key.label) || "keine Taste");
      const rec = el("button", btnCss, "Taste aufnehmen"), clr = el("button", btn2, "Leeren");
      row.append(show, rec, clr);
      let on = false, pressed = [], main = null;
      const label = () => [...MOD_ORDER.filter(c => pressed.includes(c)).map(c => MOD_LABEL[c]), main ? main.label : ""].filter(Boolean).join(" + ");
      const down = (e) => {
        e.preventDefault(); e.stopPropagation(); if (e.repeat) return;
        if (e.code === "Escape") return finish(true);
        if (MOD_VK[e.code]) { if (!pressed.includes(e.code)) pressed.push(e.code); show.textContent = label() + " + …"; return; }
        main = { vk: e.keyCode, label: /^Numpad/.test(e.code) ? "Num " + e.code.replace("Numpad", "") : e.code.replace(/^Key|^Digit/, "") };
        finish(false);
      };
      const up = (e) => { if (on && MOD_VK[e.code] && !main && pressed.length) { e.preventDefault(); finish(false); } };
      const finish = (cancel) => {
        on = false; this.stopDetect();
        window.removeEventListener("keydown", down, true); window.removeEventListener("keyup", up, true);
        rec.textContent = "Taste aufnehmen";
        if (!cancel && (main || pressed.length)) {
          const mods = MOD_ORDER.filter(c => pressed.includes(c));
          let sc = [...mods.map(c => [0, MOD_VK[c]]), ...(main ? [[main.mouse ? 1 : 0, main.vk]] : [])];
          if (sc.some(k => k[1] === 165) && sc.some(k => k[1] === 162)) sc = sc.filter(k => k[1] !== 162);   /* Alt Gr schickt ein falsches Strg mit */
          p.key = { shortcut: sc, label: label() }; this.save();
        }
        show.textContent = (p.key && p.key.label) || "keine Taste";
        this.registerAll();
      };
      rec.onclick = () => {
        if (on) return finish(true);
        on = true; pressed = []; main = null; rec.textContent = "Abbrechen";
        show.textContent = "Taste oder Maus-Seitentaste drücken … (Esc = abbrechen)";
        this.unregisterAll();
        window.addEventListener("keydown", down, true); window.addEventListener("keyup", up, true);
        this.startDetect((code) => { if (!on) return; main = { vk: code, label: "Maustaste " + code, mouse: true }; finish(false); });
      };
      clr.onclick = () => { p.key = null; this.save(); show.textContent = "keine Taste"; this.registerAll(); };
      return row;
    };

    const render = () => {
      root.textContent = "";
      root.append(el("div", "color:var(--text-muted,#aaa);line-height:1.5;", "Lege für ein Spiel oder eine Taste fest, wie laut bestimmte Leute sein sollen. Startest du das Spiel (oder drückst die Taste), werden die Lautstärken umgestellt. Spiel zu oder Taste nochmal = alles wieder wie vorher."));
      const act = s.profiles.find(p => p.id === this.active);
      root.append(el("div", "font-weight:700;color:" + (act ? "var(--text-positive,#23a55a)" : "var(--text-muted,#aaa)") + ";", act ? "Gerade aktiv: „" + act.name + "“" + (this.manual === act.id ? " (per Taste)" : " (Spiel erkannt)") : "Gerade aktiv: Normal"));
      const run = this.runningGames();
      root.append(el("div", "color:var(--text-muted,#aaa);font-size:13px;", "Erkanntes Spiel gerade: " + (run.length ? run.join(", ") : "keins")));

      s.profiles.forEach((p, idx) => {
        const card = el("div", "display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:12px;background:var(--background-secondary,#2b2d31);border:1px solid " + (p.id === this.active ? "var(--text-positive,#23a55a)" : "transparent") + ";");
        const top = el("div", "display:flex;gap:8px;align-items:center;");
        const name = el("input", "flex:1;font-weight:700;" + inputCss); name.value = p.name; name.placeholder = "Name des Profils";
        name.onchange = () => { p.name = name.value.trim() || "Profil"; this.save(); };
        const test = el("button", btn2, this.manual === p.id ? "Ausschalten" : "Jetzt einschalten");
        test.onclick = () => this.onKey(p.id);
        const del = el("button", btn2 + "color:var(--text-danger,#f23f43);", "Löschen");
        del.onclick = () => { if (this.active === p.id) this.apply(null, true); if (this.manual === p.id) this.manual = null; s.profiles.splice(idx, 1); this.save(); this.registerAll(); render(); };
        top.append(name, test, del);

        const gRow = el("div", "display:flex;gap:8px;align-items:center;");
        gRow.append(el("div", "width:130px;font-weight:600;", "Spiel:"));
        const sel = el("select", "flex:1;" + inputCss);
        const opt = (v, t) => { const o = el("option", "", t); o.value = v; return o; };
        sel.append(opt("", "– nur per Taste –"));
        this.knownGames().forEach(g => sel.append(opt(g, g + (run.includes(g) ? "  (läuft gerade)" : ""))));
        sel.value = p.game || "";
        sel.onchange = () => { p.game = sel.value; this.save(); this.evaluate(); render(); };
        gRow.append(sel);
        const kRow = el("div", "display:flex;gap:8px;align-items:center;");
        kRow.append(el("div", "width:130px;font-weight:600;", "Taste (optional):"), recorder(p)); kRow.lastChild.style.flex = "1";

        const list = el("div", "display:flex;flex-direction:column;gap:6px;");
        const ids = Object.keys(p.users || {});
        if (!ids.length) list.append(el("div", "color:var(--text-muted,#aaa);font-size:13px;", "Noch niemand drin. Geh in deinen Sprachkanal und füge Leute hinzu."));
        ids.forEach(uid => {
          const u = p.users[uid], r = el("div", "display:flex;gap:10px;align-items:center;");
          const img = el("img", "width:28px;height:28px;border-radius:50%;background:#0003;"); img.src = this.avatar(uid) || ""; img.onerror = () => { img.style.visibility = "hidden"; };
          const nm = el("div", "width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;", this.userName(uid) || u.name || uid);
          const range = el("input", "flex:1;accent-color:" + brand + ";"); range.type = "range"; range.min = 0; range.max = 200; range.step = 1; range.value = u.vol;
          const num = el("div", "width:52px;text-align:right;font-variant-numeric:tabular-nums;", u.vol + " %");
          range.oninput = () => { u.vol = Number(range.value); num.textContent = u.vol + " %"; if (this.active === p.id) this.setVol(uid, u.vol); };
          range.onchange = () => this.save();
          const x = el("button", "border:0;background:transparent;color:var(--text-muted,#aaa);cursor:pointer;font-size:16px;", "✕"); x.title = "Aus dem Profil nehmen";
          x.onclick = () => { if (this.active === p.id && uid in this.orig) { this.setVol(uid, this.orig[uid]); delete this.orig[uid]; this.saveOrig(); } delete p.users[uid]; this.save(); render(); };
          r.append(img, nm, range, num, x); list.append(r);
        });

        const add = el("button", btn2 + "align-self:flex-start;", "+ Leute aus meinem Sprachkanal");
        const pick = el("div", "display:none;flex-direction:column;gap:6px;padding:10px;border-radius:10px;background:var(--background-tertiary,#1e1f22);");
        add.onclick = () => {
          pick.textContent = "";
          const vm = this.voiceMembers().filter(m => !(p.users || {})[m.id]);
          if (!vm.length) pick.append(el("div", "color:var(--text-muted,#aaa);", this.Sel && this.Sel.getVoiceChannelId() ? "Alle aus deinem Kanal sind schon drin." : "Du bist gerade in keinem Sprachkanal."));
          vm.forEach(m => {
            const b = el("button", btn2 + "text-align:left;", "+ " + m.name);
            b.onclick = () => { p.users = p.users || {}; p.users[m.id] = { vol: 100, name: m.name }; this.save(); if (this.active === p.id) this.apply(p, true); render(); };
            pick.append(b);
          });
          pick.style.display = "flex";
        };
        card.append(top, gRow, kRow, list, add, pick);
        root.append(card);
      });

      const neu = el("button", btnCss + "align-self:flex-start;", "+ Neues Profil");
      neu.onclick = () => { const run2 = this.runningGames(); s.profiles.push({ id: this.newId(), name: run2[0] || "Profil " + (s.profiles.length + 1), game: run2[0] || "", key: null, users: {} }); this.save(); render(); };
      const tRow = el("label", "display:flex;gap:8px;align-items:center;cursor:pointer;");
      const tb = el("input"); tb.type = "checkbox"; tb.checked = s.toasts !== false; tb.onchange = () => { s.toasts = tb.checked; this.save(); };
      tRow.append(tb, el("span", "", "Kurze Meldung beim Umschalten zeigen"));
      root.append(neu, tRow);
    };
    this._render = render;
    render();
    return root;
  }
};
