(() => {
  const RING_CIRCUMFERENCE = 2 * Math.PI * 39;
  const CLOUD = window.SETLOG_CLOUD;
  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* =========================================================================
   * Apple Fluid Spring Physics (WWDC "Designing Fluid Interfaces")
   * ========================================================================= */
  class AppleSpring {
    constructor(initialValue = 0, { dampingRatio = 1.0, response = 0.34 } = {}) {
      this.value = initialValue;
      this.target = initialValue;
      this.velocity = 0;
      this.dampingRatio = dampingRatio;
      this.response = response;
      this.raf = null;
      this.lastTime = 0;
      this.onUpdate = null;
    }

    animateTo(newTarget, initialVelocity = null) {
      this.target = newTarget;
      if (initialVelocity !== null) this.velocity = initialVelocity;
      if (prefersReducedMotion()) {
        this.value = newTarget;
        this.velocity = 0;
        if (this.onUpdate) this.onUpdate(this.value);
        return;
      }
      if (this.raf) return;
      this.lastTime = performance.now();

      const step = (now) => {
        const dt = Math.min(0.032, Math.max(0.001, (now - this.lastTime) / 1000));
        this.lastTime = now;
        const omega = (2 * Math.PI) / this.response;
        const stiffness = omega * omega;
        const damping = 2 * this.dampingRatio * omega;
        const accel = -stiffness * (this.value - this.target) - damping * this.velocity;
        this.velocity += accel * dt;
        this.value += this.velocity * dt;
        if (this.onUpdate) this.onUpdate(this.value);

        if (Math.abs(this.value - this.target) < 0.25 && Math.abs(this.velocity) < 2) {
          this.value = this.target;
          this.velocity = 0;
          if (this.onUpdate) this.onUpdate(this.value);
          this.raf = null;
        } else {
          this.raf = requestAnimationFrame(step);
        }
      };
      this.raf = requestAnimationFrame(step);
    }

    stopAt(val) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
      this.value = val;
      this.target = val;
      this.velocity = 0;
      if (this.onUpdate) this.onUpdate(val);
    }
  }

  function rubberband(overshoot, dimension, constant = 0.55) {
    return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
  }

  function project(initialVelocity, decelerationRate = 0.998) {
    return ((initialVelocity / 1000) * decelerationRate) / (1 - decelerationRate);
  }

  /* =========================================================================
   * 3×3h Time-Window Calculator
   * ========================================================================= */
  function computeWindowInfo(windows) {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const sorted = [...windows].sort((a, b) => a.start_hour - b.start_hour);
    const h = now.getHours();

    for (let i = 0; i < sorted.length; i++) {
      const w = sorted[i];
      if (h >= w.start_hour && h < w.end_hour) {
        const nextDt = new Date(now);
        let nextLabel = "";
        if (i + 1 < sorted.length) {
          const nw = sorted[i + 1];
          nextDt.setHours(nw.start_hour, 0, 0, 0);
          nextLabel = `${nw.label} (${String(nw.start_hour).padStart(2, "0")}:00)`;
        } else {
          const nw = sorted[0];
          nextDt.setDate(nextDt.getDate() + 1);
          nextDt.setHours(nw.start_hour, 0, 0, 0);
          nextLabel = `${nw.label} morgen (${String(nw.start_hour).padStart(2, "0")}:00)`;
        }
        return {
          is_open: true,
          window_id: w.id,
          window_label: w.label,
          window_range: w.range,
          logical_date: today,
          next_window_label: nextLabel,
          seconds_until_next: Math.max(1, Math.floor((nextDt - now) / 1000)),
        };
      }
    }

    for (const w of sorted) {
      if (h < w.start_hour) {
        const nextDt = new Date(now);
        nextDt.setHours(w.start_hour, 0, 0, 0);
        return {
          is_open: false,
          window_id: null,
          window_label: "Pause",
          window_range: w.range,
          logical_date: today,
          next_window_label: `${w.label} (${w.range})`,
          seconds_until_next: Math.max(1, Math.floor((nextDt - now) / 1000)),
        };
      }
    }

    const first = sorted[0];
    const nextDt = new Date(now);
    nextDt.setDate(nextDt.getDate() + 1);
    nextDt.setHours(first.start_hour, 0, 0, 0);
    return {
      is_open: false,
      window_id: null,
      window_label: "Pause",
      window_range: first.range,
      logical_date: today,
      next_window_label: `${first.label} (${first.range})`,
      seconds_until_next: Math.max(1, Math.floor((nextDt - now) / 1000)),
    };
  }

  /* =========================================================================
   * Supabase RPC Helper
   * ========================================================================= */
  const baseUrl = CLOUD.supabaseUrl.replace(/\/$/, "");

  function sbHeaders(extra = {}) {
    return Object.assign(
      {
        apikey: CLOUD.supabaseAnonKey,
        Authorization: `Bearer ${CLOUD.supabaseAnonKey}`,
      },
      extra
    );
  }

  async function sbRpc(fnName, payload) {
    const res = await fetch(`${baseUrl}/rest/v1/rpc/${fnName}`, {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = new Error((data && data.message) || "Aktion fehlgeschlagen.");
      err.code = data && data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* =========================================================================
   * Application State
   * ========================================================================= */
  const state = {
    token: localStorage.getItem("setlog_token") || "",
    account: null,
    groups: [],
    activeGroupId: localStorage.getItem("setlog_group_id") || "",
    activeGroupMeta: null,
    authMode: "login",
    pickedColor: CLOUD.palette[0],
    facingMode: "user",
    stream: null,
    mediaRecorder: null,
    isRecording: false,
    recordedBlob: null,
    recordedExt: "mp4",
    rafId: null,
    recordStartMs: 0,
    activeWindow: null,
    cameraLocked: false,
    countdownDeadlineMs: 0,
    countdownInterval: null,
    selectedMovieUrl: "",
    selectedMovieTitle: "",
    activeTabIndex: 0,
    tabSpring: new AppleSpring(0, { dampingRatio: 0.86, response: 0.32 }),
    authSegSpring: new AppleSpring(0, { dampingRatio: 0.88, response: 0.28 }),
    sheetSpring: new AppleSpring(0, { dampingRatio: 0.85, response: 0.32 }),
  };

  const el = (id) => document.getElementById(id);

  function getActiveWindows() {
    if (state.activeGroupMeta && Array.isArray(state.activeGroupMeta.windows) && state.activeGroupMeta.windows.length === 3) {
      return state.activeGroupMeta.windows;
    }
    return CLOUD.windows;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg, duration = 2900) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), duration);
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function bindPressableFeedback() {
    document.addEventListener("pointerdown", (e) => {
      const target = e.target.closest(".pressable");
      if (!target) return;
      target.classList.add("is-pressed");
      const release = () => {
        target.classList.remove("is-pressed");
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
      };
      window.addEventListener("pointerup", release, { once: true });
      window.addEventListener("pointercancel", release, { once: true });
    });
  }

  /* =========================================================================
   * Draggable Bottom Sheet with iOS Push-Back Depth
   * ========================================================================= */
  function setupSheetPhysics() {
    const sheet = el("dynamicSheet");
    const grabber = sheet.querySelector(".sheet-grabber-zone");
    const backdrop = el("sheetBackdrop");
    let dragging = false;
    let grabOffsetY = 0;
    let history = [];

    state.sheetSpring.onUpdate = (y) => {
      sheet.style.transform = `translate3d(0, ${y}px, 0)`;
    };

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeSheet();
    });

    // Nur die obere Griff-Leiste zieht das Sheet – der Inhalt darunter scrollt nativ auf iOS!
    grabber.addEventListener("pointerdown", (e) => {
      dragging = true;
      grabber.setPointerCapture(e.pointerId);
      grabOffsetY = e.clientY - state.sheetSpring.value;
      history = [{ y: e.clientY, t: performance.now() }];
    });

    grabber.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const rawDelta = e.clientY - grabOffsetY;
      const damped = rawDelta < 0 ? -rubberband(-rawDelta, 220, 0.45) : rawDelta;
      state.sheetSpring.stopAt(damped);

      const now = performance.now();
      history.push({ y: e.clientY, t: now });
      history = history.filter((p) => now - p.t <= 90);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;

      let velocity = 0;
      if (history.length >= 2) {
        const first = history[0];
        const last = history[history.length - 1];
        const dt = (last.t - first.t) / 1000;
        if (dt > 0.005) velocity = (last.y - first.y) / dt;
      }

      const projected = state.sheetSpring.value + project(velocity, 0.996);
      if (projected > 140) {
        closeSheet(velocity);
      } else {
        state.sheetSpring.animateTo(0, velocity);
      }
    };

    grabber.addEventListener("pointerup", endDrag);
    grabber.addEventListener("pointercancel", endDrag);
  }

  function openSheet(html, onMounted) {
    el("sheetContent").innerHTML = html;
    el("sheetBackdrop").classList.remove("hidden");
    el("app").classList.add("is-pushed-back");
    state.sheetSpring.stopAt(300);
    state.sheetSpring.animateTo(0, 0);
    if (onMounted) onMounted();
  }

  function closeSheet(velocity = 0) {
    const sheet = el("dynamicSheet");
    el("app").classList.remove("is-pushed-back");
    state.sheetSpring.animateTo((sheet.offsetHeight || 360) + 40, velocity);
    setTimeout(() => {
      el("sheetBackdrop").classList.add("hidden");
      state.sheetSpring.stopAt(0);
    }, 220);
  }

  /* =========================================================================
   * Login-Only Auth Screen (Accounts created exclusively by Admin)
   * ========================================================================= */
  function setupAuthScreen() {
    el("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = el("authNameInput").value.trim();
      const pass = el("authPassInput").value.trim();
      const errEl = el("authFormError");
      const submitBtn = el("authSubmitBtn");

      errEl.classList.add("hidden");
      submitBtn.disabled = true;

      try {
        const res = await sbRpc("auth_login", {
          p_display_name: name,
          p_password: pass,
        });
        state.token = res.token;
        state.account = res.account;
        state.groups = res.groups || [];
        localStorage.setItem("setlog_token", state.token);
        enterAppAfterAuth();
      } catch (err) {
        errEl.textContent = err.message || "Name oder Zugangs-Code stimmt nicht.";
        errEl.classList.remove("hidden");
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  function showAuthScreen() {
    stopCamera();
    el("app").classList.add("hidden");
    el("authScreen").classList.remove("hidden");
  }

  function selectGroup(groupId) {
    state.activeGroupId = groupId || "";
    if (groupId) localStorage.setItem("setlog_group_id", groupId);
    else localStorage.removeItem("setlog_group_id");
    state.selectedMovieUrl = "";
    el("playerContainer").classList.add("hidden");
  }

  async function enterAppAfterAuth() {
    el("authScreen").classList.add("hidden");
    el("app").classList.remove("hidden");

    el("userNameLabel").textContent = (state.account.display_name || "A").slice(0, 1).toUpperCase();
    el("accountBtn").style.background = state.account.color || "#FFD60A";

    // Auto-join via ?code=... link if logged in
    const urlCode = new URLSearchParams(window.location.search).get("code");
    if (urlCode) {
      try {
        const jRes = await sbRpc("group_join", { p_token: state.token, p_invite_code: urlCode });
        state.groups = jRes.groups || state.groups;
        selectGroup(jRes.group.id);
        window.history.replaceState({}, "", window.location.pathname);
        showToast(`Gruppe „${jRes.group.name}“ beigetreten ✓`);
      } catch (_) {}
    }

    // Ensure activeGroupId belongs to user's groups
    const validGroup = state.groups.find((g) => g.id === state.activeGroupId) || state.groups[0];
    if (validGroup) {
      selectGroup(validGroup.id);
      el("noGroupStage").classList.add("hidden");
      el("mainStage").classList.remove("hidden");
      el("tabBar").classList.remove("hidden");
      requestAnimationFrame(updateTabGliderLayout);
      await refreshGroupState();
    } else {
      selectGroup("");
      el("activeGroupName").textContent = "Keine Gruppe";
      el("noGroupStage").classList.add("hidden");
      el("noGroupStage").classList.remove("hidden");
      el("mainStage").classList.add("hidden");
      el("tabBar").classList.add("hidden");
    }

    // Interaktives Button-Tutorial beim allerersten Login dieses Accounts starten
    const tutKey = `setlog_tour_v2_${state.account.id}`;
    if (!localStorage.getItem(tutKey) && state.activeGroupId) {
      setTimeout(() => startInteractiveTour(0), 320);
    }
  }

  /* =========================================================================
   * Interactive Button-Spotlight Walkthrough (guides through real UI buttons)
   * ========================================================================= */
  function startInteractiveTour(stepIdx = 0) {
    const steps = [
      {
        tab: ["viewCamera", 0],
        selector: "#groupSwitchBtn",
        radius: "999px",
        title: "Deine Räume",
        body: "Hier oben links siehst du deinen aktuellen Raum. Tippe drauf, um zwischen verschiedenen Freundesgruppen zu wechseln.",
      },
      {
        tab: ["viewCamera", 0],
        selector: "#viewCamera .viewfinder-card",
        radius: "32px",
        title: "3× am Tag 5 Sekunden",
        body: "Mittags (12–15), Nachmittags (16–19) und Abends (20–23 Uhr) hast du hier genau 1 Clip pro Fenster. Außerhalb der Fenster läuft der Countdown zum nächsten Slot.",
      },
      {
        tab: ["viewLog", 1],
        selector: '#tabBar [data-index="1"]',
        radius: "999px",
        title: "Slots & Gruppe",
        body: "Hier siehst du live, wer aus deinem Raum schon gepostet hat – die Clips selbst bleiben bis zum fertigen Tagesfilm geheim.",
      },
      {
        tab: ["viewMovies", 2],
        selector: '#tabBar [data-index="2"]',
        radius: "999px",
        title: "Tages- & Jahresfilm",
        body: "Hier landet automatisch euer Split-Screen-Tagesfilm (bleibt sichtbar, bis der nächste Film fertig ist) – und am Jahresende euer Jahresrückblick.",
      },
      {
        tab: ["viewCamera", 0],
        selector: "#accountBtn",
        radius: "999px",
        title: "Dein Account & iPhone-Tipp",
        body: "Hier kannst du diese Tour jederzeit neu starten oder dich abmelden. Tipp fürs iPhone: In Safari auf Teilen → „Zum Home-Bildschirm“ für Vollbild!",
      },
    ];

    const overlay = el("coachOverlay");
    const spot = el("coachSpotlight");
    const card = el("coachCard");
    const s = steps[stepIdx];
    if (!s) {
      finishTour();
      return;
    }

    function finishTour() {
      overlay.classList.add("hidden");
      if (state.account && state.account.id) {
        localStorage.setItem(`setlog_tour_v2_${state.account.id}`, "1");
      }
      switchTab("viewCamera", 0);
    }

    // Automatisch zum passenden Tab wechseln, damit der Nutzer das echte UI sieht
    switchTab(s.tab[0], s.tab[1]);

    requestAnimationFrame(() => {
      const target = document.querySelector(s.selector);
      overlay.classList.remove("hidden");

      if (target) {
        const rect = target.getBoundingClientRect();
        const pad = 6;
        // Bei der großen Kamera-Karte etwas kompakter umrahmen, damit die Erklär-Karte gut Platz hat
        const isBig = rect.height > window.innerHeight * 0.5;
        const top = isBig ? rect.top + 8 : Math.max(4, rect.top - pad);
        const left = isBig ? rect.left + 8 : Math.max(4, rect.left - pad);
        const width = isBig ? rect.width - 16 : rect.width + pad * 2;
        const height = isBig ? Math.min(rect.height - 16, window.innerHeight * 0.44) : rect.height + pad * 2;

        spot.style.top = `${top}px`;
        spot.style.left = `${left}px`;
        spot.style.width = `${width}px`;
        spot.style.height = `${height}px`;
        spot.style.borderRadius = s.radius || "20px";

        // Karte intelligent oberhalb oder unterhalb des hervorgehobenen Buttons positionieren
        const spaceBelow = window.innerHeight - (top + height);
        if (spaceBelow >= 230) {
          card.style.top = `${top + height + 16}px`;
          card.style.bottom = "auto";
        } else {
          card.style.top = "auto";
          card.style.bottom = `${Math.max(20, window.innerHeight - top + 16)}px`;
        }
      }

      const isLast = stepIdx === steps.length - 1;
      el("coachStepLabel").textContent = `SCHRITT ${stepIdx + 1} VON ${steps.length}`;
      el("coachTitle").textContent = s.title;
      el("coachBody").textContent = s.body;
      el("coachDots").innerHTML = steps
        .map((_, i) => `<span class="tut-dot ${i === stepIdx ? "active" : ""}"></span>`)
        .join("");

      const nextBtn = el("coachNextBtn");
      nextBtn.textContent = isLast ? "Los geht's!" : "Weiter";
      nextBtn.onclick = () => {
        if (isLast) finishTour();
        else startInteractiveTour(stepIdx + 1);
      };
      el("coachSkipBtn").onclick = finishTour;
    });
  }

  /* =========================================================================
   * Group Switcher, Join, Create & Account Sheets
   * ========================================================================= */
  function openGroupsSheet() {
    const isAdmin = Boolean(state.account && state.account.is_admin);
    const rows = state.groups.length
      ? state.groups
          .map(
            (g) => `
        <div class="list-row is-interactive pressable" data-gid="${g.id}">
          <div>
            <strong class="row-hour">${escapeHtml(g.name)}</strong>
            <span class="cinema-meta">${g.member_count} Mitglieder</span>
          </div>
          ${g.id === state.activeGroupId ? `<span class="camera-time-pill">Aktiv</span>` : `<span class="play-pill">Öffnen</span>`}
        </div>`
          )
          .join("")
      : `<div class="list-row"><span class="empty-caption">Du wurdest noch keinem Raum zugeteilt.</span></div>`;

    openSheet(
      `
      <span class="micro-label">DEINE RÄUME</span>
      <h2 class="sheet-title">Raum wechseln</h2>
      <p class="body-secondary">Jeder Raum hat komplett getrennte Clips, Tages- und Jahresfilme.</p>
      <div class="ios-grouped-list" style="margin-top:14px">${rows}</div>
      <div class="sheet-stack">
        ${isAdmin ? `<button id="shAdminBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Admin · Räume & Accounts</button>` : ""}
        ${isAdmin ? `<button id="shCreateBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">+ Neuen Raum erstellen</button>` : ""}
        <button id="shJoinBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Mit Raum-Code beitreten</button>
      </div>
    `,
      () => {
        el("sheetContent")
          .querySelectorAll("[data-gid]")
          .forEach((row) => {
            row.addEventListener("click", async () => {
              selectGroup(row.dataset.gid);
              closeSheet();
              await enterAppAfterAuth();
            });
          });
        if (el("shAdminBtn")) el("shAdminBtn").addEventListener("click", openAdminPanelSheet);
        if (el("shCreateBtn")) el("shCreateBtn").addEventListener("click", openCreateGroupSheet);
        el("shJoinBtn").addEventListener("click", openJoinGroupSheet);
      }
    );
  }

  /* =========================================================================
   * Admin Panel (Only visible to Jonas: Create Rooms, Accounts, Assign, Reset)
   * ========================================================================= */
  async function openAdminPanelSheet() {
    openSheet(`<span class="micro-label">ADMIN</span><h2 class="sheet-title">Lade Übersicht…</h2>`);
    try {
      const overview = await sbRpc("admin_list_overview", { p_token: state.token });
      const accounts = overview.accounts || [];
      const groups = overview.groups || [];
      const groupMap = Object.fromEntries(groups.map((g) => [g.id, g.name]));

      const accRows = accounts
        .map((a) => {
          const roomNames = (a.group_ids || []).map((gid) => groupMap[gid]).filter(Boolean);
          return `
          <div class="list-row">
            <div>
              <div style="display:flex;align-items:center;gap:8px">
                <span class="avatar-dot" style="background:${escapeHtml(a.color)}"></span>
                <strong>${escapeHtml(a.display_name)}</strong>
                ${a.is_admin ? `<span class="camera-time-pill">Admin</span>` : ""}
              </div>
              <span class="cinema-meta">${roomNames.length ? escapeHtml(roomNames.join(" · ")) : "Kein Raum"}</span>
            </div>
            <div class="row-actions">
              <button class="mini-pill-btn pressable" data-assign-id="${a.id}" type="button">Räume</button>
              ${!a.is_admin ? `<button class="mini-pill-btn accent pressable" data-reset-id="${a.id}" type="button">Code neu</button>` : ""}
            </div>
          </div>`;
        })
        .join("");

      const roomRows = groups
        .map((g) => {
          const ws = Array.isArray(g.windows) && g.windows.length === 3 ? g.windows : CLOUD.windows;
          const summary = ws.map((w) => `${String(w.start_hour).padStart(2, "0")}–${String(w.end_hour).padStart(2, "0")}`).join(" · ");
          return `
          <div class="list-row">
            <div>
              <strong>${escapeHtml(g.name)}</strong>
              <span class="cinema-meta">${summary} Uhr · ${g.member_count} Mitglieder</span>
            </div>
            <button class="mini-pill-btn accent pressable" data-times-id="${g.id}" type="button">Zeiten</button>
          </div>`;
        })
        .join("");

      openSheet(
        `
        <span class="micro-label">ADMIN-ZENTRALE</span>
        <h2 class="sheet-title">Räume & Accounts</h2>
        <p class="body-secondary">Verwalte Räume, Upload-Zeiten, Accounts und vergessene Zugangs-Codes.</p>

        <div class="sheet-stack" style="margin-top:12px;margin-bottom:14px">
          <button id="admNewAccBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">+ Neuen Freund anlegen</button>
          <button id="admNewRoomBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">+ Neuen Raum erstellen</button>
        </div>

        <span class="field-caption">RÄUME & UPLOAD-ZEITEN (${groups.length})</span>
        <div class="ios-grouped-list" style="margin-bottom:14px">${roomRows}</div>

        <span class="field-caption">ALLE ACCOUNTS (${accounts.length})</span>
        <div class="ios-grouped-list">${accRows}</div>
      `,
        () => {
          el("admNewAccBtn").addEventListener("click", () => openAdminCreateAccountSheet(groups));
          el("admNewRoomBtn").addEventListener("click", openCreateGroupSheet);

          el("sheetContent")
            .querySelectorAll("[data-times-id]")
            .forEach((btn) => {
              const grp = groups.find((x) => x.id === btn.dataset.timesId);
              btn.addEventListener("click", () => openAdminEditWindowsSheet(grp));
            });

          el("sheetContent")
            .querySelectorAll("[data-assign-id]")
            .forEach((btn) => {
              const acc = accounts.find((x) => x.id === btn.dataset.assignId);
              btn.addEventListener("click", () => openAdminAssignRoomsSheet(acc, groups));
            });

          el("sheetContent")
            .querySelectorAll("[data-reset-id]")
            .forEach((btn) => {
              btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                  const res = await sbRpc("admin_reset_code", {
                    p_token: state.token,
                    p_account_id: btn.dataset.resetId,
                  });
                  openGeneratedCodeSheet(res.display_name, res.access_code, "Neuer Zugangs-Code");
                } catch (e) {
                  showToast(e.message, 3600);
                  btn.disabled = false;
                }
              });
            });
        }
      );
    } catch (e) {
      closeSheet();
      showToast(e.message, 3600);
    }
  }

  function openAdminEditWindowsSheet(grp) {
    const ws = Array.isArray(grp.windows) && grp.windows.length === 3 ? grp.windows : CLOUD.windows;
    const hourOptions = (selected, minH, maxH) => {
      let out = "";
      for (let h = minH; h <= maxH; h++) {
        out += `<option value="${h}" ${h === Number(selected) ? "selected" : ""}>${String(h).padStart(2, "0")}:00</option>`;
      }
      return out;
    };

    const rowsHtml = ws
      .map(
        (w, i) => `
      <div class="list-row">
        <strong class="row-hour">${escapeHtml(w.label)}</strong>
        <div class="time-pick-pair">
          <select id="winStart_${i}" class="ios-time-select" aria-label="${escapeHtml(w.label)} Start">${hourOptions(w.start_hour, 0, 23)}</select>
          <span class="cinema-meta">–</span>
          <select id="winEnd_${i}" class="ios-time-select" aria-label="${escapeHtml(w.label)} Ende">${hourOptions(w.end_hour, 1, 24)}</select>
        </div>
      </div>`
      )
      .join("");

    openSheet(
      `
      <span class="micro-label">UPLOAD-ZEITEN</span>
      <h2 class="sheet-title">${escapeHtml(grp.name)}</h2>
      <p class="body-secondary">Stelle ein, wann in diesem Raum Clips hochgeladen werden können (wirkt sofort auf allen Handys).</p>
      <div class="ios-grouped-list" style="margin-top:14px">${rowsHtml}</div>
      <p id="winEditErr" class="form-error hidden"></p>
      <div class="sheet-stack">
        <button id="saveWinBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Zeiten speichern</button>
        <button id="backWinBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Zurück</button>
      </div>
    `,
      () => {
        el("backWinBtn").addEventListener("click", openAdminPanelSheet);
        el("saveWinBtn").addEventListener("click", async () => {
          const err = el("winEditErr");
          err.classList.add("hidden");
          const payload = ws.map((w, i) => ({
            id: w.id,
            label: w.label,
            start_hour: Number(el(`winStart_${i}`).value),
            end_hour: Number(el(`winEnd_${i}`).value),
          }));

          try {
            await sbRpc("admin_update_group_windows", {
              p_token: state.token,
              p_group_id: grp.id,
              p_windows: payload,
            });
            showToast(`Zeiten für „${grp.name}“ gespeichert ✓`);
            openAdminPanelSheet();
            if (grp.id === state.activeGroupId) {
              await refreshGroupState();
            }
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove("hidden");
          }
        });
      }
    );
  }

  function openAdminCreateAccountSheet(groups) {
    let pickedColor = CLOUD.palette[0];
    const selectedRooms = new Set(state.activeGroupId ? [state.activeGroupId] : groups[0] ? [groups[0].id] : []);

    const swatches = CLOUD.palette
      .map(
        (hex, i) =>
          `<button type="button" class="swatch-btn pressable ${i === 0 ? "selected" : ""}" data-hex="${hex}" style="background:${hex}"></button>`
      )
      .join("");

    const roomChips = groups
      .map(
        (g) =>
          `<button type="button" class="room-chip-btn pressable ${selectedRooms.has(g.id) ? "selected" : ""}" data-rid="${g.id}">${escapeHtml(g.name)}</button>`
      )
      .join("");

    openSheet(
      `
      <span class="micro-label">ADMIN · NEUER ACCOUNT</span>
      <h2 class="sheet-title">Freund anlegen</h2>
      <p class="body-secondary">Erzeugt automatisch einen persönlichen Zugangs-Code zum Weitergeben.</p>

      <label class="field-caption" for="admAccName">VORNAME</label>
      <input id="admAccName" class="ios-input" type="text" maxlength="24" placeholder="z. B. Lukas" />

      <span class="field-caption">FARBE</span>
      <div id="admSwatches" class="swatch-row">${swatches}</div>

      <span class="field-caption">RÄUME ZUTEILEN</span>
      <div id="admRoomChips" class="room-toggle-grid">${roomChips}</div>

      <p id="admAccErr" class="form-error hidden"></p>
      <div class="sheet-stack">
        <button id="admSaveAccBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Account & Code erstellen</button>
        <button id="admBackBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Zurück</button>
      </div>
    `,
      () => {
        el("admAccName").focus();
        el("admSwatches")
          .querySelectorAll("[data-hex]")
          .forEach((b) => {
            b.addEventListener("click", () => {
              pickedColor = b.dataset.hex;
              el("admSwatches").querySelectorAll(".swatch-btn").forEach((x) => x.classList.remove("selected"));
              b.classList.add("selected");
            });
          });
        el("admRoomChips")
          .querySelectorAll("[data-rid]")
          .forEach((b) => {
            b.addEventListener("click", () => {
              const id = b.dataset.rid;
              if (selectedRooms.has(id)) selectedRooms.delete(id);
              else selectedRooms.add(id);
              b.classList.toggle("selected", selectedRooms.has(id));
            });
          });
        el("admBackBtn").addEventListener("click", openAdminPanelSheet);
        el("admSaveAccBtn").addEventListener("click", async () => {
          const name = el("admAccName").value.trim();
          const err = el("admAccErr");
          err.classList.add("hidden");
          try {
            const res = await sbRpc("admin_create_account", {
              p_token: state.token,
              p_display_name: name,
              p_color: pickedColor,
              p_group_ids: Array.from(selectedRooms),
            });
            openGeneratedCodeSheet(res.account.display_name, res.access_code, "Account erstellt");
            refreshGroupState();
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove("hidden");
          }
        });
      }
    );
  }

  function openAdminAssignRoomsSheet(acc, groups) {
    const selectedRooms = new Set(acc.group_ids || []);
    const roomChips = groups
      .map(
        (g) =>
          `<button type="button" class="room-chip-btn pressable ${selectedRooms.has(g.id) ? "selected" : ""}" data-rid="${g.id}">${escapeHtml(g.name)}</button>`
      )
      .join("");

    openSheet(
      `
      <span class="micro-label">RÄUME ZUTEILEN</span>
      <h2 class="sheet-title">${escapeHtml(acc.display_name)}</h2>
      <p class="body-secondary">Tippe an, welche Räume ${escapeHtml(acc.display_name)} sehen und nutzen darf.</p>
      <div id="assignRoomChips" class="room-toggle-grid" style="margin-top:14px">${roomChips}</div>
      <div class="sheet-stack">
        <button id="saveAssignBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Zuordnung speichern</button>
        <button id="backAssignBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Zurück</button>
      </div>
    `,
      () => {
        el("assignRoomChips")
          .querySelectorAll("[data-rid]")
          .forEach((b) => {
            b.addEventListener("click", () => {
              const id = b.dataset.rid;
              if (selectedRooms.has(id)) selectedRooms.delete(id);
              else selectedRooms.add(id);
              b.classList.toggle("selected", selectedRooms.has(id));
            });
          });
        el("backAssignBtn").addEventListener("click", openAdminPanelSheet);
        el("saveAssignBtn").addEventListener("click", async () => {
          try {
            await sbRpc("admin_set_member_groups", {
              p_token: state.token,
              p_account_id: acc.id,
              p_group_ids: Array.from(selectedRooms),
            });
            showToast(`Räume für ${acc.display_name} gespeichert ✓`);
            openAdminPanelSheet();
            refreshGroupState();
          } catch (e) {
            showToast(e.message, 3600);
          }
        });
      }
    );
  }

  function openGeneratedCodeSheet(displayName, accessCode, headline) {
    const appUrl = `${window.location.origin}${window.location.pathname}`;
    const shareMsg = `Deine Setlog-Zugangsdaten:\nLink: ${appUrl}\nName: ${displayName}\nCode: ${accessCode}`;

    openSheet(
      `
      <span class="micro-label">ZUGANGSDATEN</span>
      <h2 class="sheet-title">${escapeHtml(headline)}</h2>
      <p class="body-secondary">Schick diese Daten direkt an <strong>${escapeHtml(displayName)}</strong> (der Code wird verschlüsselt gespeichert).</p>
      <div class="invite-code-box">
        <span class="micro-label">${escapeHtml(displayName.toUpperCase())}</span>
        <span class="invite-code-digits">${escapeHtml(accessCode)}</span>
      </div>
      <div class="sheet-stack">
        <button id="shareCredsBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Per WhatsApp / iMessage teilen</button>
        <button id="copyCredsBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Daten kopieren</button>
        <button id="doneCredsBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Zurück zur Übersicht</button>
      </div>
    `,
      () => {
        el("copyCredsBtn").addEventListener("click", async () => {
          await navigator.clipboard?.writeText(shareMsg).catch(() => {});
          showToast("Zugangsdaten kopiert ✓");
        });
        el("shareCredsBtn").addEventListener("click", async () => {
          if (navigator.share) {
            await navigator.share({ title: `Setlog für ${displayName}`, text: shareMsg }).catch(() => {});
          } else {
            await navigator.clipboard?.writeText(shareMsg).catch(() => {});
            showToast("Zugangsdaten kopiert ✓");
          }
        });
        el("doneCredsBtn").addEventListener("click", openAdminPanelSheet);
      }
    );
  }

  function openJoinGroupSheet() {
    openSheet(
      `
      <span class="micro-label">BEITRETEN</span>
      <h2 class="sheet-title">Gruppen-Code eingeben</h2>
      <p class="body-secondary">Gib den privaten Einladungs-Code ein, den du bekommen hast (z. B. CREW-2026).</p>
      <label class="field-caption" for="joinCodeInput">EINLADUNGS-CODE</label>
      <input id="joinCodeInput" class="ios-input code-input" type="text" placeholder="SL-XXXXXX" autocomplete="off" />
      <p id="joinErr" class="form-error hidden"></p>
      <div class="sheet-stack">
        <button id="confirmJoinBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Gruppe beitreten</button>
      </div>
    `,
      () => {
        el("joinCodeInput").focus();
        el("confirmJoinBtn").addEventListener("click", async () => {
          const code = el("joinCodeInput").value.trim();
          const err = el("joinErr");
          err.classList.add("hidden");
          try {
            const res = await sbRpc("group_join", { p_token: state.token, p_invite_code: code });
            state.groups = res.groups || state.groups;
            selectGroup(res.group.id);
            closeSheet();
            showToast(`Du bist jetzt in „${res.group.name}“ ✓`);
            await enterAppAfterAuth();
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove("hidden");
          }
        });
      }
    );
  }

  function openCreateGroupSheet() {
    openSheet(
      `
      <span class="micro-label">NEUE GRUPPE</span>
      <h2 class="sheet-title">Eigene Gruppe starten</h2>
      <p class="body-secondary">Erstellt eine komplett getrennte Gruppe mit eigenem Einladungs-Code.</p>
      <label class="field-caption" for="newGroupNameInput">GRUPPENNAME</label>
      <input id="newGroupNameInput" class="ios-input" type="text" maxlength="28" placeholder="z. B. Urlaub 2027" />
      <p id="createErr" class="form-error hidden"></p>
      <div class="sheet-stack">
        <button id="confirmCreateBtn" class="apple-btn apple-btn-light pressable full-width" type="button">Gruppe erstellen</button>
      </div>
    `,
      () => {
        el("newGroupNameInput").focus();
        el("confirmCreateBtn").addEventListener("click", async () => {
          const name = el("newGroupNameInput").value.trim();
          const err = el("createErr");
          err.classList.add("hidden");
          try {
            const res = await sbRpc("admin_create_group", { p_token: state.token, p_name: name });
            state.groups = res.groups || state.groups;
            selectGroup(res.group.id);
            closeSheet();
            await enterAppAfterAuth();
            showToast(`Raum „${res.group.name}“ erstellt ✓`);
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove("hidden");
          }
        });
      }
    );
  }

  function openInviteCodeSheet(groupObj) {
    const g = groupObj || state.activeGroupMeta;
    if (!g) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?code=${encodeURIComponent(g.invite_code)}`;

    openSheet(
      `
      <span class="micro-label">FREUNDE EINLADEN</span>
      <h2 class="sheet-title">${escapeHtml(g.name)}</h2>
      <p class="body-secondary">Schick diesen privaten Code oder Einladungs-Link an Freunde, die dieser Gruppe beitreten sollen.</p>
      <div class="invite-code-box">
        <span class="micro-label">PRIVATER GRUPPEN-CODE</span>
        <span class="invite-code-digits">${escapeHtml(g.invite_code)}</span>
      </div>
      <div class="sheet-stack">
        <button id="shareInviteLinkBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Einladungs-Link teilen</button>
        <button id="copyInviteCodeBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Code kopieren</button>
      </div>
    `,
      () => {
        el("copyInviteCodeBtn").addEventListener("click", async () => {
          await navigator.clipboard?.writeText(g.invite_code).catch(() => {});
          showToast(`Code ${g.invite_code} kopiert ✓`);
        });
        el("shareInviteLinkBtn").addEventListener("click", async () => {
          const text = `Komm in meine Setlog-Gruppe „${g.name}“! Code: ${g.invite_code}`;
          if (navigator.share) {
            await navigator.share({ title: `Setlog · ${g.name}`, text, url: shareUrl }).catch(() => {});
          } else {
            await navigator.clipboard?.writeText(`${text} — ${shareUrl}`).catch(() => {});
            showToast("Einladungs-Link kopiert ✓");
          }
        });
      }
    );
  }

  function openAccountSheet() {
    const g = state.activeGroupMeta;
    const isAdmin = Boolean(state.account && state.account.is_admin);
    openSheet(
      `
      <span class="micro-label">${isAdmin ? "ADMIN-ACCOUNT" : "DEIN ACCOUNT"}</span>
      <h2 class="sheet-title" style="display:flex;align-items:center;gap:10px">
        <span class="avatar-dot" style="width:14px;height:14px;background:${escapeHtml(state.account.color)}"></span>
        ${escapeHtml(state.account.display_name)}
      </h2>
      <p class="body-secondary">Nur du kannst unter diesem Account Clips posten.</p>

      <div class="sheet-stack">
        ${isAdmin ? `<button id="accAdminBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Admin · Räume & Accounts</button>` : ""}
        ${g && isAdmin ? `<button id="accInviteBtn" class="apple-btn apple-btn-light pressable full-width" type="button">Raum-Code anzeigen</button>` : ""}
        <button id="accTutorialBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Kurze Anleitung ansehen</button>
        <button id="accLogoutBtn" class="apple-btn apple-btn-danger pressable full-width" type="button">Abmelden</button>
      </div>
    `,
      () => {
        if (el("accAdminBtn")) el("accAdminBtn").addEventListener("click", openAdminPanelSheet);
        if (el("accInviteBtn")) el("accInviteBtn").addEventListener("click", () => openInviteCodeSheet(g));
        el("accTutorialBtn").addEventListener("click", () => {
          closeSheet();
          setTimeout(() => startInteractiveTour(0), 250);
        });
        el("accLogoutBtn").addEventListener("click", async () => {
          await sbRpc("auth_logout", { p_token: state.token }).catch(() => {});
          localStorage.removeItem("setlog_token");
          localStorage.removeItem("setlog_group_id");
          state.token = "";
          state.account = null;
          state.groups = [];
          closeSheet();
          showAuthScreen();
        });
      }
    );
  }

  /* =========================================================================
   * Camera & 5-Second Single-Take Capture
   * ========================================================================= */
  async function initCamera() {
    if (state.cameraLocked || !state.activeGroupId) {
      stopCamera();
      return;
    }
    stopCamera();
    const liveVideo = el("liveVideo");
    const fallbackBox = el("cameraFallbackBox");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      liveVideo.classList.add("hidden");
      fallbackBox.classList.remove("hidden");
      return;
    }

    try {
      // Nativer voller 4:3-Sensor-Ausschnitt (verhindert den starken digitalen iPhone-Selfie-Zoom!)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: state.facingMode,
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: true,
      });
      state.stream = stream;
      liveVideo.srcObject = stream;
      liveVideo.classList.toggle("mirrored", state.facingMode === "user");
      liveVideo.classList.remove("hidden");
      fallbackBox.classList.add("hidden");
    } catch (_) {
      liveVideo.classList.add("hidden");
      fallbackBox.classList.remove("hidden");
    }
  }

  function stopCamera() {
    if (state.isRecording) {
      finishRecording();
    }
    if (state.stream) {
      state.stream.getTracks().forEach((t) => {
        t.enabled = false;
        t.stop();
      });
      state.stream = null;
    }
    const lv = el("liveVideo");
    if (lv && lv.srcObject) {
      lv.srcObject = null;
    }
  }

  function pickSupportedMime() {
    const candidates = [
      { mime: "video/mp4", ext: "mp4" },
      { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
      { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
      { mime: "video/webm", ext: "webm" },
    ];
    for (const c of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(c.mime)) return c;
    }
    return { mime: "", ext: "mp4" };
  }

  function startRecording() {
    if (state.cameraLocked || state.isRecording) return;
    if (!state.stream) {
      el("fallbackFileInput").click();
      return;
    }

    const durationMs = CLOUD.clipDurationSeconds * 1000;
    const chosen = pickSupportedMime();
    const chunks = [];

    try {
      state.mediaRecorder = chosen.mime
        ? new MediaRecorder(state.stream, { mimeType: chosen.mime })
        : new MediaRecorder(state.stream);
    } catch (_) {
      state.mediaRecorder = new MediaRecorder(state.stream);
    }
    state.recordedExt = chosen.ext;

    state.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    state.mediaRecorder.onstop = () => {
      const blob = new Blob(chunks, { type: state.mediaRecorder.mimeType || "video/mp4" });
      enterReviewState(blob, state.recordedExt);
    };

    state.isRecording = true;
    state.recordStartMs = performance.now();
    el("shutterBtn").classList.add("recording");
    el("countdownBadge").classList.remove("hidden");
    if (navigator.vibrate) navigator.vibrate(14);

    state.mediaRecorder.start();

    const tick = (now) => {
      if (!state.isRecording) return;
      const elapsed = now - state.recordStartMs;
      const ratio = Math.min(1, elapsed / durationMs);
      const remaining = Math.max(0, (durationMs - elapsed) / 1000);

      el("ringProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
      el("countdownBadge").textContent = `00:0${remaining.toFixed(1).replace(".", ",")}`;

      if (elapsed >= durationMs) finishRecording();
      else state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function finishRecording() {
    if (!state.isRecording) return;
    state.isRecording = false;
    cancelAnimationFrame(state.rafId);
    el("shutterBtn").classList.remove("recording");
    el("ringProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    el("countdownBadge").classList.add("hidden");
    if (navigator.vibrate) navigator.vibrate([10, 30, 10]);

    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
      state.mediaRecorder.stop();
    }
  }

  function enterReviewState(blob, ext) {
    state.recordedBlob = blob;
    state.recordedExt = ext;

    const preview = el("previewVideo");
    const muteBtn = el("previewMuteBtn");
    preview.src = URL.createObjectURL(blob);
    // Auf iOS Safari startet Autoplay nur stumm zuverlässig – Ton-Button schaltet per Tipp direkt ein!
    preview.muted = true;
    preview.playsInline = true;
    preview.loop = true;
    preview.classList.toggle("mirrored", state.facingMode === "user");
    preview.classList.remove("hidden");
    preview.load();
    preview.play().catch(() => {});

    muteBtn.textContent = "🔇 Ton an";
    muteBtn.classList.remove("hidden");

    el("liveVideo").classList.add("hidden");
    el("cameraFallbackBox").classList.add("hidden");
    el("liveControls").classList.add("hidden");
    el("reviewControls").classList.remove("hidden");
    el("slotStatusBanner").textContent = `${state.activeWindow?.window_label || "Slot"} · Vorschau`;
  }

  function exitReviewState() {
    const preview = el("previewVideo");
    preview.pause();
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.removeAttribute("src");
    preview.classList.add("hidden");
    el("previewMuteBtn").classList.add("hidden");

    state.recordedBlob = null;
    el("reviewControls").classList.add("hidden");
    el("liveControls").classList.remove("hidden");
    refreshGroupState();
  }

  async function uploadCurrentClip() {
    if (!state.recordedBlob || !state.activeGroupId) return;
    const winInfo = computeWindowInfo(getActiveWindows());
    if (!winInfo.is_open || !winInfo.window_id) {
      showToast(`Gerade ist Pause. Nächster Slot: ${winInfo.next_window_label}`);
      return;
    }

    const btn = el("uploadClipBtn");
    btn.disabled = true;
    btn.textContent = "Wird gepostet…";
    let objectPath = "";

    try {
      objectPath = await sbRpc("group_register_clip", {
        p_token: state.token,
        p_group_id: state.activeGroupId,
        p_day: winInfo.logical_date,
        p_window_id: winInfo.window_id,
        p_ext: state.recordedExt,
      });

      const cleanMime = (state.recordedBlob.type || "video/mp4").split(";")[0].trim() || "video/mp4";
      const upRes = await fetch(`${baseUrl}/storage/v1/object/${CLOUD.bucket}/${objectPath}`, {
        method: "POST",
        headers: sbHeaders({
          "Content-Type": cleanMime,
          "x-upsert": "false",
        }),
        body: state.recordedBlob,
      });

      if (!upRes.ok) {
        const upErr = await upRes.text().catch(() => "");
        throw new Error(`Upload fehlgeschlagen (${upRes.status}): ${upErr.slice(0, 100)}`);
      }

      showToast(`${winInfo.window_label} im Kasten ✓`);
      exitReviewState();
    } catch (e) {
      if (objectPath) {
        await sbRpc("group_cancel_upload", { p_token: state.token, p_storage_path: objectPath }).catch(() => {});
      }
      showToast(e.message, 3800);
      await refreshGroupState();
    } finally {
      btn.disabled = false;
      btn.textContent = "Clip posten";
    }
  }

  function handleFilePicked(file) {
    if (!file || state.cameraLocked) return;
    const ext = (file.name.split(".").pop() || "mp4").toLowerCase();
    enterReviewState(file, ["mp4", "mov", "webm", "m4v"].includes(ext) ? ext : "mp4");
  }

  /* =========================================================================
   * Group State, Slots, Members & Movies
   * ========================================================================= */
  function formatSecondsHMS(totalSec) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function startCountdownTicker(secondsLeft) {
    state.countdownDeadlineMs = Date.now() + secondsLeft * 1000;
    clearInterval(state.countdownInterval);
    const updateClock = () => {
      const diffSec = Math.max(0, Math.ceil((state.countdownDeadlineMs - Date.now()) / 1000));
      el("nextHourCountdown").textContent = formatSecondsHMS(diffSec);
      if (diffSec <= 0) {
        clearInterval(state.countdownInterval);
        refreshGroupState();
      }
    };
    updateClock();
    state.countdownInterval = setInterval(updateClock, 1000);
  }

  async function refreshGroupState() {
    if (!state.token || !state.activeGroupId) return;
    const initialWin = computeWindowInfo(getActiveWindows());
    const dateVal = el("logDateInput").value || initialWin.logical_date;

    try {
      const data = await sbRpc("group_get_state", {
        p_token: state.token,
        p_group_id: state.activeGroupId,
        p_day: dateVal,
        p_today: initialWin.logical_date,
      });

      state.activeGroupMeta = data.group;
      const win = computeWindowInfo(getActiveWindows());
      state.activeWindow = win;
      el("activeGroupName").textContent = data.group.name;
      renderGroupUI(data, win, dateVal);
    } catch (e) {
      if (e.code === "42501") {
        showAuthScreen();
      } else {
        showToast(e.message);
      }
    }
  }

  function renderGroupUI(data, win, dateVal) {
    const members = data.members || [];
    const todaySlots = data.today_slots || {};
    const curEntries = win.window_id ? todaySlots[win.window_id] || [] : [];
    const uploadedInCurrent =
      win.is_open && curEntries.some((entry) => entry.account_id === state.account.id);

    const wasLocked = state.cameraLocked;
    state.cameraLocked = !win.is_open || uploadedInCurrent;

    el("currentSlotBadge").textContent = win.is_open ? win.window_label : "Pause";
    el("liveDot").style.opacity = win.is_open ? "1" : "0.35";

    if (state.cameraLocked) {
      el("slotLockedCard").classList.remove("hidden");
      el("liveControls").classList.add("hidden");
      el("cameraFallbackBox").classList.add("hidden");

      if (uploadedInCurrent) {
        el("lockedHeadline").textContent = `${win.window_label} im Kasten`;
        el("lockedSubtext").textContent = `Dein Clip in „${data.group.name}“ (${win.window_range}) ist gespeichert.`;
        el("nextSlotCaption").textContent = "NÄCHSTER SLOT IN";
      } else {
        el("lockedHeadline").textContent = "Gerade Slot-Pause";
        el("lockedSubtext").textContent = `Nächstes Zeitfenster: ${win.next_window_label}.`;
        el("nextSlotCaption").textContent = "ÖFFNET IN";
      }
      el("slotStatusBanner").textContent = win.is_open
        ? `${win.window_label} · ${curEntries.length}/${Math.max(1, members.length)} dabei`
        : `Nächster Slot: ${win.next_window_label}`;
      startCountdownTicker(win.seconds_until_next || 60);
      stopCamera();
    } else {
      el("slotLockedCard").classList.add("hidden");
      if (!state.recordedBlob) {
        el("liveControls").classList.remove("hidden");
        el("slotStatusBanner").textContent = `${win.window_label} (${win.window_range}) · ${curEntries.length}/${Math.max(1, members.length)} dabei`;
        if ((wasLocked || !state.stream) && state.activeTabIndex === 0) {
          initCamera();
        }
      }
    }

    // 3 kompakte Zeitfenster-Kacheln + eng zentrierte 3-Punkte-Mitgliederliste
    const slots = data.slots || {};
    const windows = getActiveWindows();
    const nowHour = new Date().getHours();
    const isToday = dateVal === win.logical_date;
    const isPastDay = dateVal < win.logical_date;

    const tilesRow = el("slotTilesRow");
    if (tilesRow) {
      tilesRow.innerHTML = windows
        .map((w) => {
          const isLive = isToday && win.is_open && win.window_id === w.id;
          return `
          <div class="slot-tile ${isLive ? "is-live" : ""}">
            <span class="slot-tile-name">${escapeHtml(w.label)}</span>
            <span class="slot-tile-time">${String(w.start_hour).padStart(2, "0")}–${String(w.end_hour).padStart(2, "0")} Uhr</span>
          </div>`;
        })
        .join("");
    }

    const headerDots = el("matrixWindowLabels");
    if (headerDots) {
      const shortLabels = ["M", "N", "A"];
      headerDots.innerHTML = windows
        .map((w, idx) => `<span title="${escapeHtml(w.label)} (${escapeHtml(w.range)})">${shortLabels[idx] || idx + 1}</span>`)
        .join("");
    }

    let totalClips = 0;
    windows.forEach((w) => {
      totalClips += (slots[w.id] || []).length;
    });

    el("logSummaryText").textContent = `${totalClips} von ${members.length * windows.length} Clips am ${dateVal}`;

    const mList = el("groupMembersList");
    mList.innerHTML = members
      .map((m) => {
        const initial = (m.name || "?").slice(0, 1).toUpperCase();
        const dots = windows
          .map((w) => {
            const entries = slots[w.id] || [];
            const uploaded = entries.some((u) => u.account_id === m.id || u.name === m.name);
            let cls = "is-upcoming";
            let stateHint = "Kommt noch";
            if (uploaded) {
              cls = "is-done";
              stateHint = "Hochgeladen";
            } else if (isPastDay || (isToday && nowHour >= w.end_hour)) {
              cls = "is-missing";
              stateHint = "Verpasst";
            } else if (isToday && nowHour >= w.start_hour && nowHour < w.end_hour) {
              cls = "is-open";
              stateHint = "Läuft gerade";
            }
            return `<span class="matrix-dot-cell" title="${escapeHtml(w.label)}: ${stateHint}"><span class="status-dot ${cls}"></span></span>`;
          })
          .join("");

        return `
        <div class="list-row">
          <div style="display:flex;align-items:center;gap:12px;min-width:0">
            <span class="member-initial-circle" style="background:${escapeHtml(m.color)}">${escapeHtml(initial)}</span>
            <span class="member-label-text">${escapeHtml(m.name)}${m.id === state.account.id ? `<span class="member-you-tag">Du</span>` : ""}</span>
          </div>
          <div class="matrix-col-dots">${dots}</div>
        </div>`;
      })
      .join("");

    renderMoviesUI(data.movies || { daily: [], yearly: [] });
  }

  function renderMoviesUI(movies) {
    const dailyList = el("dailyMovieList");
    const yearlyList = el("yearlyMovieList");
    dailyList.innerHTML = "";
    yearlyList.innerHTML = "";

    if (!movies.yearly.length) {
      yearlyList.innerHTML = `<div class="list-row"><span class="empty-caption">Noch kein Jahresfilm gerendert.</span></div>`;
    } else {
      movies.yearly.forEach((m) => {
        const item = document.createElement("div");
        item.className = "list-row is-interactive pressable";
        const daysCount = m.meta?.days_included || 1;
        item.innerHTML = `
          <div>
            <strong>Jahresrückblick ${escapeHtml(m.year)}</strong>
            <span class="cinema-meta">${daysCount} Tage · ${m.size_mb} MB</span>
          </div>
          <span class="play-pill">Abspielen</span>
        `;
        item.onclick = () => openMovieInPlayer(`Jahresfilm ${m.year}`, `${daysCount} Tage · ${m.size_mb} MB`, m.url);
        yearlyList.appendChild(item);
      });
    }

    if (!movies.daily.length) {
      dailyList.innerHTML = `<div class="list-row"><span class="empty-caption">Noch kein Tagesfilm vorhanden – wird automatisch geschnitten, sobald alle gepostet haben oder ein Fenster endet.</span></div>`;
    } else {
      movies.daily.forEach((m) => {
        const item = document.createElement("div");
        item.className = "list-row is-interactive pressable";
        const winCount = m.meta?.windows_count || 1;
        const clipsCount = m.meta?.clips_count || 1;
        item.innerHTML = `
          <div>
            <strong>Tagesfilm ${escapeHtml(m.date)}</strong>
            <span class="cinema-meta">${winCount}/3 Slots · ${clipsCount} Clips · ${m.size_mb} MB</span>
          </div>
          <span class="play-pill">Abspielen</span>
        `;
        item.onclick = () =>
          openMovieInPlayer(`Tagesfilm ${m.date}`, `${winCount}/3 Slots · ${clipsCount} Clips`, m.url);
        dailyList.appendChild(item);
      });
    }
  }

  function openMovieInPlayer(title, metaText, url) {
    state.selectedMovieUrl = url;
    state.selectedMovieTitle = title;
    el("playerTitle").textContent = title;
    el("playerMeta").textContent = metaText;
    const player = el("moviePlayer");
    player.src = url;
    player.load();
    el("playerContainer").classList.remove("hidden");
    player.play().catch(() => {});
  }

  async function shareCurrentMovie() {
    if (!state.selectedMovieUrl) return;
    try {
      const response = await fetch(state.selectedMovieUrl);
      const blob = await response.blob();
      const fileName = `${state.selectedMovieTitle.replace(/\s+/g, "_")}.mp4`;
      const file = new File([blob], fileName, { type: "video/mp4" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: state.selectedMovieTitle, files: [file] });
        return;
      }
    } catch (_) {}
    const a = document.createElement("a");
    a.href = state.selectedMovieUrl;
    a.download = `${state.selectedMovieTitle.replace(/\s+/g, "_")}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* =========================================================================
   * Tab Switching with Interruptible Spring Pill
   * ========================================================================= */
  function updateTabGliderLayout() {
    const bar = el("tabBar");
    if (!bar || bar.classList.contains("hidden")) return;
    const pill = el("tabSpringPill");
    const slotWidth = (bar.clientWidth - 10) / 3;
    pill.style.width = `${slotWidth}px`;
    state.tabSpring.onUpdate = (x) => {
      pill.style.transform = `translate3d(${x}px, 0, 0)`;
    };
    state.tabSpring.animateTo(state.activeTabIndex * slotWidth);
  }

  function switchTab(targetId, index) {
    state.activeTabIndex = index;
    const slotWidth = (el("tabBar").clientWidth - 10) / 3;
    state.tabSpring.animateTo(index * slotWidth);

    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("is-active", v.id === targetId));
    document.querySelectorAll(".tab-item").forEach((b) => b.classList.toggle("is-active", b.dataset.target === targetId));

    if (targetId === "viewCamera") {
      refreshGroupState();
    } else {
      stopCamera();
      refreshGroupState().then(() => {
        if (targetId === "viewMovies" && !state.selectedMovieUrl) {
          const firstRow = el("dailyMovieList").querySelector(".is-interactive");
          if (firstRow) firstRow.click();
        }
      });
    }
  }

  /* =========================================================================
   * Boot
   * ========================================================================= */
  async function boot() {
    bindPressableFeedback();
    setupSheetPhysics();
    setupAuthScreen();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    el("ringProgress").style.strokeDasharray = String(RING_CIRCUMFERENCE);
    el("ringProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    el("logDateInput").value = todayStr();

    window.addEventListener("resize", updateTabGliderLayout);

    // Kamera & Mikrofon SOFORT trennen, sobald Tab gewechselt, Safari geschlossen oder Handy gesperrt wird!
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopCamera();
      } else if (
        state.token &&
        state.activeGroupId &&
        state.activeTabIndex === 0 &&
        !state.cameraLocked &&
        !state.recordedBlob
      ) {
        initCamera();
      }
    });
    window.addEventListener("pagehide", stopCamera);
    window.addEventListener("beforeunload", stopCamera);

    document.querySelectorAll(".tab-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.target, Number(btn.dataset.index)));
    });

    el("groupSwitchBtn").addEventListener("click", openGroupsSheet);
    el("accountBtn").addEventListener("click", openAccountSheet);
    el("obJoinBtn").addEventListener("click", openJoinGroupSheet);
    el("obCreateBtn").addEventListener("click", openCreateGroupSheet);
    if (el("inviteFriendsInlineBtn")) {
      el("inviteFriendsInlineBtn").addEventListener("click", () => openInviteCodeSheet());
    }
    el("shutterBtn").addEventListener("click", startRecording);
    el("retakeBtn").addEventListener("click", exitReviewState);
    el("uploadClipBtn").addEventListener("click", uploadCurrentClip);
    el("logDateInput").addEventListener("change", refreshGroupState);
    el("shareMovieBtn").addEventListener("click", shareCurrentMovie);
    el("goToMoviesFromLockBtn").addEventListener("click", () => switchTab("viewMovies", 2));

    el("flipCamBtn").addEventListener("click", () => {
      state.facingMode = state.facingMode === "user" ? "environment" : "user";
      initCamera();
    });

    el("fallbackFileInput").addEventListener("change", (e) => handleFilePicked(e.target.files[0]));
    el("previewMuteBtn").addEventListener("click", () => {
      const p = el("previewVideo");
      p.muted = !p.muted;
      el("previewMuteBtn").textContent = p.muted ? "🔇 Ton an" : "🔊 Ton aus";
      p.play().catch(() => {});
    });
    el("previewVideo").addEventListener("click", () => {
      const p = el("previewVideo");
      if (p.paused) p.play().catch(() => {});
      else p.pause();
    });

    if (!state.token) {
      showAuthScreen();
      return;
    }

    try {
      const me = await sbRpc("auth_me", { p_token: state.token });
      state.account = me.account;
      state.groups = me.groups || [];
      await enterAppAfterAuth();
    } catch (_) {
      localStorage.removeItem("setlog_token");
      state.token = "";
      showAuthScreen();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
