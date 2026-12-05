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

    sheet.addEventListener("pointerdown", (e) => {
      if (e.target.closest("input, button, label, select")) return;
      dragging = true;
      sheet.setPointerCapture(e.pointerId);
      grabOffsetY = e.clientY - state.sheetSpring.value;
      history = [{ y: e.clientY, t: performance.now() }];
    });

    sheet.addEventListener("pointermove", (e) => {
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

    sheet.addEventListener("pointerup", endDrag);
    sheet.addEventListener("pointercancel", endDrag);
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
   * Auth Screen (Register / Login with Fluid Segmented Control)
   * ========================================================================= */
  function setupAuthScreen() {
    const segBar = el("authSegBar");
    const glider = el("authSegGlider");

    const moveAuthSeg = (idx) => {
      const w = (segBar.clientWidth - 6) / 2;
      glider.style.width = `${w}px`;
      state.authSegSpring.onUpdate = (x) => {
        glider.style.transform = `translate3d(${x}px, 0, 0)`;
      };
      state.authSegSpring.animateTo(idx * w);
    };

    segBar.querySelectorAll(".seg-btn").forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        state.authMode = btn.dataset.mode;
        segBar.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
        moveAuthSeg(idx);

        const isReg = state.authMode === "register";
        el("registerExtras").classList.toggle("hidden", !isReg);
        el("authSubmitBtn").textContent = isReg ? "Account erstellen" : "Anmelden";
        el("authFormError").classList.add("hidden");
      });
    });

    // Color swatches for registration
    const swRow = el("colorSwatchRow");
    swRow.innerHTML = "";
    CLOUD.palette.forEach((hex, idx) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swatch-btn pressable" + (idx === 0 ? " selected" : "");
      b.style.background = hex;
      b.addEventListener("click", () => {
        state.pickedColor = hex;
        swRow.querySelectorAll(".swatch-btn").forEach((x) => x.classList.remove("selected"));
        b.classList.add("selected");
      });
      swRow.appendChild(b);
    });

    el("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = el("authNameInput").value.trim();
      const pass = el("authPassInput").value;
      const invite = el("authInviteInput").value.trim();
      const errEl = el("authFormError");
      const submitBtn = el("authSubmitBtn");

      errEl.classList.add("hidden");
      submitBtn.disabled = true;

      try {
        let res;
        if (state.authMode === "register") {
          res = await sbRpc("auth_register", {
            p_display_name: name,
            p_password: pass,
            p_color: state.pickedColor,
          });
          state.token = res.token;
          state.account = res.account;
          state.groups = res.groups || [];
          localStorage.setItem("setlog_token", state.token);

          if (invite) {
            try {
              const joinRes = await sbRpc("group_join", { p_token: state.token, p_invite_code: invite });
              state.groups = joinRes.groups || [];
              selectGroup(joinRes.group.id);
            } catch (joinErr) {
              showToast(joinErr.message, 3600);
            }
          }
        } else {
          res = await sbRpc("auth_login", {
            p_display_name: name,
            p_password: pass,
          });
          state.token = res.token;
          state.account = res.account;
          state.groups = res.groups || [];
          localStorage.setItem("setlog_token", state.token);
        }

        enterAppAfterAuth();
      } catch (err) {
        errEl.textContent = err.message || "Anmeldung fehlgeschlagen.";
        errEl.classList.remove("hidden");
      } finally {
        submitBtn.disabled = false;
      }
    });

    window.addEventListener("resize", () => {
      if (!el("authScreen").classList.contains("hidden")) {
        moveAuthSeg(state.authMode === "register" ? 1 : 0);
      }
    });
  }

  function showAuthScreen() {
    stopCamera();
    el("app").classList.add("hidden");
    el("authScreen").classList.remove("hidden");
    // Pre-fill invite code if shared via URL ?code=SL-...
    const urlCode = new URLSearchParams(window.location.search).get("code");
    if (urlCode) {
      el("authInviteInput").value = urlCode.toUpperCase();
      el("authSegBar").querySelector('[data-mode="register"]').click();
    }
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

    el("userNameLabel").textContent = state.account.display_name;
    el("userColorDot").style.background = state.account.color;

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
      el("noGroupStage").classList.remove("hidden");
      el("mainStage").classList.add("hidden");
      el("tabBar").classList.add("hidden");
    }
  }

  /* =========================================================================
   * Group Switcher, Join, Create & Account Sheets
   * ========================================================================= */
  function openGroupsSheet() {
    const rows = state.groups.length
      ? state.groups
          .map(
            (g) => `
        <div class="list-row is-interactive pressable" data-gid="${g.id}">
          <div>
            <strong class="row-hour">${escapeHtml(g.name)}</strong>
            <span class="cinema-meta">${g.member_count} Mitglieder · Code: ${escapeHtml(g.invite_code)}</span>
          </div>
          ${g.id === state.activeGroupId ? `<span class="camera-time-pill">Aktiv</span>` : `<span class="play-pill">Öffnen</span>`}
        </div>`
          )
          .join("")
      : `<div class="list-row"><span class="empty-caption">Du bist noch in keiner Gruppe.</span></div>`;

    openSheet(
      `
      <span class="micro-label">DEINE GRUPPEN</span>
      <h2 class="sheet-title">Gruppe wechseln</h2>
      <p class="body-secondary">Jede Gruppe hat eigene Clips, eigene Filme und einen privaten Einladungs-Code.</p>
      <div class="ios-grouped-list" style="margin-top:14px">${rows}</div>
      <div class="sheet-stack">
        <button id="shJoinBtn" class="apple-btn apple-btn-yellow pressable full-width" type="button">Mit Code beitreten</button>
        <button id="shCreateBtn" class="apple-btn apple-btn-glass pressable full-width" type="button">Neue Gruppe erstellen</button>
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
        el("shJoinBtn").addEventListener("click", openJoinGroupSheet);
        el("shCreateBtn").addEventListener("click", openCreateGroupSheet);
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
            const res = await sbRpc("group_create", { p_token: state.token, p_name: name });
            state.groups = res.groups || state.groups;
            selectGroup(res.group.id);
            closeSheet();
            await enterAppAfterAuth();
            setTimeout(() => openInviteCodeSheet(res.group), 260);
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
    openSheet(
      `
      <span class="micro-label">DEIN ACCOUNT</span>
      <h2 class="sheet-title" style="display:flex;align-items:center;gap:10px">
        <span class="avatar-dot" style="width:14px;height:14px;background:${escapeHtml(state.account.color)}"></span>
        ${escapeHtml(state.account.display_name)}
      </h2>
      <p class="body-secondary">Nur du kannst unter diesem Account Clips posten.</p>

      ${
        g
          ? `<div class="invite-code-box">
               <span class="micro-label">CODE FÜR ${escapeHtml(g.name)}</span>
               <span class="invite-code-digits">${escapeHtml(g.invite_code)}</span>
             </div>`
          : ""
      }

      <div class="sheet-stack">
        ${g ? `<button id="accInviteBtn" class="apple-btn apple-btn-light pressable full-width" type="button">Freunde einladen</button>` : ""}
        <button id="accLogoutBtn" class="apple-btn apple-btn-danger pressable full-width" type="button">Abmelden</button>
      </div>
    `,
      () => {
        if (el("accInviteBtn")) {
          el("accInviteBtn").addEventListener("click", () => openInviteCodeSheet(g));
        }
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
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: state.facingMode, width: { ideal: 1080 }, height: { ideal: 1920 } },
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
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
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
    preview.src = URL.createObjectURL(blob);
    preview.muted = false;
    preview.classList.remove("hidden");
    preview.play().catch(() => {});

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

    state.recordedBlob = null;
    el("reviewControls").classList.add("hidden");
    el("liveControls").classList.remove("hidden");
    refreshGroupState();
  }

  async function uploadCurrentClip() {
    if (!state.recordedBlob || !state.activeGroupId) return;
    const winInfo = computeWindowInfo(CLOUD.windows);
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

      const upRes = await fetch(`${baseUrl}/storage/v1/object/${CLOUD.bucket}/${objectPath}`, {
        method: "POST",
        headers: sbHeaders({
          "Content-Type": state.recordedBlob.type || "video/mp4",
          "x-upsert": "false",
        }),
        body: state.recordedBlob,
      });

      if (!upRes.ok) throw new Error("Video-Upload fehlgeschlagen.");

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
    const win = computeWindowInfo(CLOUD.windows);
    state.activeWindow = win;
    const dateVal = el("logDateInput").value || win.logical_date;

    try {
      const data = await sbRpc("group_get_state", {
        p_token: state.token,
        p_group_id: state.activeGroupId,
        p_day: dateVal,
        p_today: win.logical_date,
      });

      state.activeGroupMeta = data.group;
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

    // 3 Slots Timeline
    const slots = data.slots || {};
    const timeline = el("hourlyTimeline");
    timeline.innerHTML = "";
    let totalClips = 0;

    CLOUD.windows.forEach((w) => {
      const entries = slots[w.id] || [];
      totalClips += entries.length;
      const isCurrent = win.is_open && win.window_id === w.id && dateVal === win.logical_date;
      const row = document.createElement("div");
      row.className = "list-row" + (isCurrent ? " is-current-hour" : "");

      const badgesHtml = entries.length
        ? entries
            .map(
              (u) =>
                `<span class="crew-tag"><span class="avatar-dot" style="background:${escapeHtml(u.color)}"></span>${escapeHtml(u.name)}</span>`
            )
            .join("")
        : `<span class="empty-caption">Noch niemand</span>`;

      row.innerHTML = `
        <div>
          <span class="row-hour">${w.label}</span>
          <span class="cinema-meta">${w.range}</span>
        </div>
        <div class="crew-badges">${badgesHtml}</div>
      `;
      timeline.appendChild(row);
    });

    el("logSummaryText").textContent = `${totalClips} Clips am ${dateVal} in „${data.group.name}“.`;

    // Members list
    const mList = el("groupMembersList");
    mList.innerHTML = members
      .map(
        (m) => `
      <div class="list-row">
        <div style="display:flex;align-items:center;gap:10px">
          <span class="avatar-dot" style="width:10px;height:10px;background:${escapeHtml(m.color)}"></span>
          <strong>${escapeHtml(m.name)}</strong>
        </div>
        <span class="cinema-meta">${m.id === state.account.id ? "Du" : m.role === "owner" ? "Ersteller" : "Mitglied"}</span>
      </div>`
      )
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
      dailyList.innerHTML = `<div class="list-row"><span class="empty-caption">Noch kein Tagesfilm vorhanden.</span></div>`;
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

    document.querySelectorAll(".tab-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.target, Number(btn.dataset.index)));
    });

    el("groupSwitchBtn").addEventListener("click", openGroupsSheet);
    el("accountBtn").addEventListener("click", openAccountSheet);
    el("obJoinBtn").addEventListener("click", openJoinGroupSheet);
    el("obCreateBtn").addEventListener("click", openCreateGroupSheet);
    el("inviteFriendsInlineBtn").addEventListener("click", () => openInviteCodeSheet());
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
    el("quickFileInput").addEventListener("change", (e) => handleFilePicked(e.target.files[0]));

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
