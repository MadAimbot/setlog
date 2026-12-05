(() => {
  const RING_CIRCUMFERENCE = 2 * Math.PI * 39;
  const CLOUD = window.SETLOG_CLOUD || { enabled: false };
  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* =========================================================================
   * Apple Fluid Spring Physics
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

        const displacement = this.value - this.target;
        const accel = -stiffness * displacement - damping * this.velocity;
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
   * Client-Side 3-Window Calculator (used in Supabase Cloud Mode)
   * ========================================================================= */
  function computeClientWindowInfo(windows) {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const sorted = [...windows].sort((a, b) => a.start_hour - b.start_hour);
    const h = now.getHours();

    for (let i = 0; i < sorted.length; i++) {
      const w = sorted[i];
      if (h >= w.start_hour && h < w.end_hour) {
        const closeDt = new Date(now);
        closeDt.setHours(w.end_hour, 0, 0, 0);

        let nextDt = new Date(now);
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
          seconds_until_close: Math.max(1, Math.floor((closeDt - now) / 1000)),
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
          seconds_until_close: 0,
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
      window_label: "Tag abgeschlossen",
      window_range: first.range,
      logical_date: today,
      seconds_until_close: 0,
      next_window_label: `${first.label} (${first.range})`,
      seconds_until_next: Math.max(1, Math.floor((nextDt - now) / 1000)),
    };
  }

  /* =========================================================================
   * App State
   * ========================================================================= */
  const state = {
    config: null,
    pin: localStorage.getItem("setlog_pin") || "",
    friend: localStorage.getItem("setlog_friend") || "",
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
    sheetSpring: new AppleSpring(0, { dampingRatio: 0.84, response: 0.34 }),
  };

  const el = (id) => document.getElementById(id);

  function bindPressableFeedback(root = document) {
    root.addEventListener("pointerdown", (e) => {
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

  function friendColor(name) {
    const f = (state.config?.friends || []).find((x) => x.name === name);
    return f ? f.color : "#FB923C";
  }

  async function apiFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {}, {
      "X-Group-Pin": state.pin,
    });
    return fetch(url, Object.assign({}, options, { headers }));
  }

  /* =========================================================================
   * Supabase Direct Cloud Adapter (for iPhone & Friends without local Mac)
   * ========================================================================= */
  function sbHeaders(extra = {}) {
    return Object.assign(
      {
        apikey: CLOUD.supabaseAnonKey,
        Authorization: `Bearer ${CLOUD.supabaseAnonKey}`,
      },
      extra
    );
  }

  async function fetchCloudStatus(dateStr) {
    const winInfo = computeClientWindowInfo(CLOUD.windows);
    const baseUrl = CLOUD.supabaseUrl.replace(/\/$/, "");

    const rpcRes = await fetch(`${baseUrl}/rest/v1/rpc/get_setlog_state`, {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        p_pin: state.pin,
        p_day: dateStr,
        p_today: winInfo.logical_date,
      }),
    });

    if (!rpcRes.ok) {
      return { unauthorized: true };
    }
    const payload = await rpcRes.json();
    const slots = payload.slots || { midday: [], afternoon: [], evening: [] };
    const todaySlots = payload.today_slots || { midday: [], afternoon: [], evening: [] };

    return {
      date: dateStr,
      today: winInfo.logical_date,
      active_window: winInfo,
      current_window_friends: winInfo.window_id ? todaySlots[winInfo.window_id] || [] : [],
      slots,
      rendering: false,
      movies: payload.movies || { daily: [], yearly: [] },
    };
  }

  async function uploadToSupabaseCloud(blob, ext) {
    const winInfo = computeClientWindowInfo(CLOUD.windows);
    if (!winInfo.is_open || !winInfo.window_id) {
      throw new Error(`Gerade ist Pause. Nächster Slot: ${winInfo.next_window_label}`);
    }

    const baseUrl = CLOUD.supabaseUrl.replace(/\/$/, "");

    // 1. PIN-geschützte Registrierung in Postgres (erzwingt 1-Clip-Sperre & liefert unerratbaren Pfad)
    const regRes = await fetch(`${baseUrl}/rest/v1/rpc/register_clip_upload`, {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        p_pin: state.pin,
        p_day: winInfo.logical_date,
        p_window_id: winInfo.window_id,
        p_friend: state.friend,
        p_ext: ext,
      }),
    });

    if (!regRes.ok) {
      const errJson = await regRes.json().catch(() => ({}));
      if ((errJson.code || "") === "23505") {
        throw new Error(`Du hast für „${winInfo.window_label}“ schon deinen Clip gepostet.`);
      }
      throw new Error(errJson.message || "Registrierung fehlgeschlagen.");
    }

    const objectPath = await regRes.json();

    // 2. Datei auf den freigeschalteten Pfad in Supabase Storage hochladen
    try {
      const upRes = await fetch(`${baseUrl}/storage/v1/object/${CLOUD.bucket}/${objectPath}`, {
        method: "POST",
        headers: sbHeaders({
          "Content-Type": blob.type || "video/mp4",
          "x-upsert": "false",
        }),
        body: blob,
      });

      if (!upRes.ok) {
        throw new Error("Video-Upload zu Supabase fehlgeschlagen.");
      }
    } catch (uploadErr) {
      await fetch(`${baseUrl}/rest/v1/rpc/cancel_failed_upload`, {
        method: "POST",
        headers: sbHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ p_pin: state.pin, p_storage_path: objectPath }),
      }).catch(() => {});
      throw uploadErr;
    }

    return { window_label: winInfo.window_label };
  }

  function updateUserHeader() {
    el("userNameLabel").textContent = state.friend || "Wählen";
    el("userColorDot").style.background = friendColor(state.friend);
  }

  /* =========================================================================
   * Draggable Bottom Sheet
   * ========================================================================= */
  function setupDraggableSheet() {
    const sheet = el("authSheet");
    const backdrop = el("authModal");
    let dragging = false;
    let grabOffsetY = 0;
    let history = [];

    state.sheetSpring.onUpdate = (y) => {
      sheet.style.transform = `translate3d(0, ${y}px, 0)`;
    };

    sheet.addEventListener("pointerdown", (e) => {
      if (e.target.closest("input, button")) return;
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
      if (projected > 150 && state.pin && state.friend) {
        state.sheetSpring.animateTo(sheet.offsetHeight + 40, velocity);
        setTimeout(() => {
          backdrop.classList.add("hidden");
          state.sheetSpring.stopAt(0);
        }, 240);
      } else {
        state.sheetSpring.animateTo(0, velocity);
      }
    };

    sheet.addEventListener("pointerup", endDrag);
    sheet.addEventListener("pointercancel", endDrag);
  }

  function openAuthModal() {
    const modal = el("authModal");
    el("pinInput").value = state.pin;
    const grid = el("friendPickerGrid");
    grid.innerHTML = "";

    let picked = state.friend || (state.config?.friends?.[0]?.name ?? "");
    (state.config?.friends || []).forEach((f) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "crew-option pressable" + (f.name === picked ? " selected" : "");
      btn.innerHTML = `<span class="avatar-dot" style="background:${f.color}"></span><span>${f.name}</span>`;
      btn.addEventListener("click", () => {
        picked = f.name;
        grid.querySelectorAll(".crew-option").forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
      });
      grid.appendChild(btn);
    });

    el("saveAuthBtn").onclick = async () => {
      const pinVal = el("pinInput").value.trim();
      const err = el("authError");
      err.classList.add("hidden");

      if (CLOUD.enabled) {
        const baseUrl = CLOUD.supabaseUrl.replace(/\/$/, "");
        const res = await fetch(`${baseUrl}/rest/v1/rpc/verify_setlog_pin`, {
          method: "POST",
          headers: sbHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ p_pin: pinVal }),
        });
        const valid = res.ok ? await res.json() : false;
        if (!valid) {
          err.textContent = "Gruppen-PIN stimmt nicht.";
          err.classList.remove("hidden");
          return;
        }
      } else {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin: pinVal }),
        });
        if (!res.ok) {
          err.textContent = "Gruppen-PIN stimmt nicht.";
          err.classList.remove("hidden");
          return;
        }
      }

      state.pin = pinVal;
      state.friend = picked;
      localStorage.setItem("setlog_pin", state.pin);
      localStorage.setItem("setlog_friend", state.friend);
      updateUserHeader();
      modal.classList.add("hidden");
      await refreshStatus();
    };

    modal.classList.remove("hidden");
    state.sheetSpring.stopAt(260);
    state.sheetSpring.animateTo(0, 0);
  }

  /* =========================================================================
   * Camera & 5-Second Capture
   * ========================================================================= */
  async function initCamera() {
    if (state.cameraLocked) {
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
        video: {
          facingMode: state.facingMode,
          width: { ideal: 1080 },
          height: { ideal: 1920 },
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

    const durationMs = (state.config?.clip_duration_seconds || 5) * 1000;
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

      if (elapsed >= durationMs) {
        finishRecording();
      } else {
        state.rafId = requestAnimationFrame(tick);
      }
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
    const winLabel = state.activeWindow?.window_label || "Slot";
    el("slotStatusBanner").textContent = `${winLabel} · Vorschau`;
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
    refreshStatus();
  }

  async function uploadCurrentClip() {
    if (!state.recordedBlob) return;
    const btn = el("uploadClipBtn");
    btn.disabled = true;
    btn.textContent = "Wird gepostet…";

    try {
      if (CLOUD.enabled) {
        const res = await uploadToSupabaseCloud(state.recordedBlob, state.recordedExt);
        showToast(`${res.window_label} im Kasten ✓`);
        exitReviewState();
      } else {
        const qs = new URLSearchParams({
          friend: state.friend,
          ext: state.recordedExt,
        });
        const res = await apiFetch(`/api/upload?${qs.toString()}`, {
          method: "POST",
          body: state.recordedBlob,
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "Upload fehlgeschlagen");
        }
        showToast(`${data.window_label} im Kasten – Tagesfilm wird geschnitten`);
        exitReviewState();
        pollUntilRenderComplete();
      }
    } catch (e) {
      showToast(e.message, 4000);
      await refreshStatus();
    } finally {
      btn.disabled = false;
      btn.textContent = "Clip posten";
    }
  }

  function pollUntilRenderComplete(tries = 0) {
    if (CLOUD.enabled || tries > 12) return;
    setTimeout(async () => {
      const res = await apiFetch(`/api/status?date=${encodeURIComponent(todayStr())}`);
      if (!res.ok) return;
      const data = await res.json();
      renderStatusUI(data);
      if (data.rendering) pollUntilRenderComplete(tries + 1);
    }, 1500);
  }

  function handleFilePicked(file) {
    if (!file || state.cameraLocked) return;
    const ext = (file.name.split(".").pop() || "mp4").toLowerCase();
    enterReviewState(file, ["mp4", "mov", "webm", "m4v"].includes(ext) ? ext : "mp4");
  }

  /* =========================================================================
   * Status & 3-Slot Lock Enforcement
   * ========================================================================= */
  function formatSecondsHMS(totalSec) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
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
        refreshStatus();
      }
    };
    updateClock();
    state.countdownInterval = setInterval(updateClock, 1000);
  }

  async function refreshStatus() {
    if (!state.pin) return;
    const dateVal = el("logDateInput").value || todayStr();

    if (CLOUD.enabled) {
      const data = await fetchCloudStatus(dateVal);
      if (data.unauthorized) {
        openAuthModal();
        return;
      }
      renderStatusUI(data);
      return;
    }

    const res = await apiFetch(`/api/status?date=${encodeURIComponent(dateVal)}`);
    if (res.status === 401) {
      openAuthModal();
      return;
    }
    const data = await res.json();
    renderStatusUI(data);
  }

  function renderStatusUI(data) {
    const win = data.active_window;
    state.activeWindow = win;

    const curFriends = data.current_window_friends || [];
    const uploadedInCurrent = win.is_open && curFriends.includes(state.friend);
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
        el("lockedSubtext").textContent = `Dein 5-Sekunden-Clip für ${win.window_range} ist gespeichert. Nächster Slot: ${win.next_window_label}.`;
        el("nextSlotCaption").textContent = "NÄCHSTER SLOT IN";
      } else {
        el("lockedHeadline").textContent = "Gerade Slot-Pause";
        el("lockedSubtext").textContent = `Unsere 3 Fenster sind 12–15 Uhr, 16–19 Uhr und 20–23 Uhr. Nächstes Fenster: ${win.next_window_label}.`;
        el("nextSlotCaption").textContent = "ÖFFNET IN";
      }

      el("slotStatusBanner").textContent = win.is_open
        ? `${win.window_label} (${win.window_range}) · ${curFriends.length}/7 dabei`
        : `Nächster Slot: ${win.next_window_label}`;
      startCountdownTicker(win.seconds_until_next || 60);
      stopCamera();
    } else {
      el("slotLockedCard").classList.add("hidden");
      if (!state.recordedBlob) {
        el("liveControls").classList.remove("hidden");
        el("slotStatusBanner").textContent = `${win.window_label} (${win.window_range}) · ${curFriends.length}/7 dabei`;
        if ((wasLocked || !state.stream) && state.activeTabIndex === 0) {
          initCamera();
        }
      }
    }

    if (CLOUD.enabled) {
      el("localRenderActions").classList.add("hidden");
      el("renderYearlyBtn").classList.add("hidden");
      el("renderHintText").textContent = "Tages- & Jahresfilme werden abends auf Jonas' Mac geschnitten.";
    } else {
      el("renderHintText").textContent = data.rendering
        ? "Mac schneidet gerade den aktuellen Tagesfilm…"
        : "Wird nach jedem Upload automatisch aktualisiert.";
    }

    // 3 Zeitfenster-Karten rendern
    const slots = data.slots || {};
    const timeline = el("hourlyTimeline");
    timeline.innerHTML = "";
    let totalClips = 0;
    const activeFriends = new Set();

    (state.config?.windows || []).forEach((w) => {
      const names = slots[w.id] || [];
      totalClips += names.length;
      names.forEach((n) => activeFriends.add(n));

      const isCurrent = win.is_open && win.window_id === w.id && data.date === data.today;
      const row = document.createElement("div");
      row.className = "list-row" + (isCurrent ? " is-current-hour" : "");

      const badgesHtml = names.length
        ? names
            .map(
              (n) =>
                `<span class="crew-tag"><span class="avatar-dot" style="background:${friendColor(n)}"></span>${n}</span>`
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

    el("logSummaryText").textContent = `${totalClips} Clips am ${data.date} · ${activeFriends.size}/7 Freunde aktiv.`;
    renderMoviesUI(data.movies || { daily: [], yearly: [] });
  }

  function renderMoviesUI(movies) {
    const dailyList = el("dailyMovieList");
    const yearlyList = el("yearlyMovieList");
    dailyList.innerHTML = "";
    yearlyList.innerHTML = "";

    if (!movies.yearly.length) {
      yearlyList.innerHTML = `<div class="list-row"><span class="empty-caption">Noch kein Jahresfilm vorhanden.</span></div>`;
    } else {
      movies.yearly.forEach((m) => {
        const item = document.createElement("div");
        item.className = "list-row movie-row pressable";
        const daysCount = m.meta?.days_included || 1;
        item.innerHTML = `
          <div>
            <strong>Jahresrückblick ${m.year}</strong>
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
        item.className = "list-row movie-row pressable";
        const winCount = m.meta?.windows_count || m.meta?.hours_count || 1;
        const clipsCount = m.meta?.clips_count || 1;
        item.innerHTML = `
          <div>
            <strong>Tagesfilm ${m.date}</strong>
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

  async function triggerRender(kind) {
    if (CLOUD.enabled) return;
    const isDaily = kind === "daily";
    const btn = el(isDaily ? "renderDailyBtn" : "renderYearlyBtn");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Schneidet…";

    const dateVal = el("logDateInput").value || todayStr();
    const payload = isDaily ? { date: dateVal } : { year: dateVal.slice(0, 4) };

    try {
      const res = await apiFetch(`/api/render/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Schnitt fehlgeschlagen");
      showToast(isDaily ? "Tagesfilm aktualisiert" : "Jahresfilm aktualisiert");
      await refreshStatus();
      const list = isDaily ? data.movies.daily : data.movies.yearly;
      if (list && list.length) {
        const first = list[0];
        openMovieInPlayer(
          isDaily ? `Tagesfilm ${first.date}` : `Jahresfilm ${first.year}`,
          `${first.size_mb} MB`,
          first.url
        );
      }
    } catch (e) {
      showToast(e.message, 3800);
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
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

  function updateTabGliderLayout() {
    const bar = el("tabBar");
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
      refreshStatus();
    } else {
      stopCamera();
      refreshStatus().then(() => {
        if (targetId === "viewMovies" && !state.selectedMovieUrl) {
          const firstRow = el("dailyMovieList").querySelector(".movie-row");
          if (firstRow) firstRow.click();
        }
      });
    }
  }

  async function boot() {
    bindPressableFeedback();
    setupDraggableSheet();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    el("ringProgress").style.strokeDasharray = String(RING_CIRCUMFERENCE);
    el("ringProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    el("logDateInput").value = todayStr();

    window.addEventListener("resize", updateTabGliderLayout);
    requestAnimationFrame(updateTabGliderLayout);

    if (CLOUD.enabled) {
      state.config = {
        app_name: "Setlog",
        clip_duration_seconds: CLOUD.clipDurationSeconds,
        windows: CLOUD.windows,
        friends: CLOUD.friends,
      };
    } else {
      const cfgRes = await fetch("/api/config");
      state.config = await cfgRes.json();
    }

    updateUserHeader();

    document.querySelectorAll(".tab-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.target, Number(btn.dataset.index)));
    });

    el("switchUserBtn").addEventListener("click", openAuthModal);
    el("shutterBtn").addEventListener("click", startRecording);
    el("retakeBtn").addEventListener("click", exitReviewState);
    el("uploadClipBtn").addEventListener("click", uploadCurrentClip);
    el("logDateInput").addEventListener("change", refreshStatus);
    el("renderDailyBtn").addEventListener("click", () => triggerRender("daily"));
    el("renderYearlyBtn").addEventListener("click", () => triggerRender("yearly"));
    el("shareMovieBtn").addEventListener("click", shareCurrentMovie);
    el("goToMoviesFromLockBtn").addEventListener("click", () => switchTab("viewMovies", 2));

    el("flipCamBtn").addEventListener("click", () => {
      state.facingMode = state.facingMode === "user" ? "environment" : "user";
      initCamera();
    });

    el("fallbackFileInput").addEventListener("change", (e) => handleFilePicked(e.target.files[0]));
    el("quickFileInput").addEventListener("change", (e) => handleFilePicked(e.target.files[0]));

    if (!state.pin || !state.friend) {
      openAuthModal();
    } else {
      await refreshStatus();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
